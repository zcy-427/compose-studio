package studio.compose.workspace;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import studio.compose.workspace.EditLeases.*;

// Called inside whileHeld, under the same project row lock as handoff.
@Service
class ProjectDrafts {
    record Base(String path, String diskRevision) {}
    record Change(String path, String overlayFor, List<Object> lines) {}
    record Scope(List<String> paths, Boolean guarded) {}
    record Snapshot(List<Base> baseFiles, List<Change> files, List<Scope> scopes) {}
    record Draft(long revision, Snapshot snapshot) {}
    record Update(Claim claim, Long expectedRevision, Snapshot snapshot, SaveConflicts.Resolution resolution) {}
    record Receipt(long revision, List<String> omissions) {}

    private final JdbcClient db;
    private final ObjectMapper mapper;
    private final ProjectController projects;

    ProjectDrafts(JdbcClient db, ObjectMapper mapper, ProjectController projects) {
        this.db = db;
        this.mapper = mapper;
        this.projects = projects;
    }

    Draft load(UUID id) {
        return db.sql("""
            SELECT revision, snapshot FROM projects LEFT JOIN project_drafts ON projects.id = project_id
             WHERE projects.id = ?
            """).param(id).query((rs, n) -> {
                String json = rs.getString("snapshot");
                try {
                    return new Draft(rs.getLong("revision"), json == null ? null : mapper.readValue(json, Snapshot.class));
                } catch (JsonProcessingException e) {
                    throw new Rejected(503, "DRAFT_UNAVAILABLE");
                }
            }).single();
    }

    Draft open(UUID id, Claim claim, List<Base> files, SaveConflicts guard) {
        var draft = load(id);
        require(files != null && !files.isEmpty() && files.size() <= 50 && !files.contains(null));
        var entry = claim.entry();
        var paths = files.stream().map(Base::path).toList();
        try {
            var actual = projects.read(id, new ProjectController.Open(entry.rootId(), entry.relativePath(), paths));
            if (!files.equals(actual.files().stream().map(f -> new Base(f.path(), f.diskRevision())).toList()))
                throw new Rejected(409, "BASE_CHANGED");
        } catch (IOException e) {
            throw new Rejected(409, "ENTRY_UNAVAILABLE");
        }
        var previous = draft.snapshot() == null ? null : draft.snapshot().baseFiles();
        guard.opened(previous != null && paths.equals(previous.stream().map(Base::path).toList()) ? previous : files);
        return draft;
    }

    SaveConflicts.Comparison compare(UUID id, SaveConflicts.Inspect request, SaveConflicts guard) {
        return guard.compare(id, request, load(id), projects);
    }

    Receipt save(UUID id, Update update, SaveConflicts guard) {
        var old = load(id);
        if (!Objects.equals(update.expectedRevision(), old.revision()))
            throw new Rejected(409, "REVISION_CONFLICT");
        var next = update.snapshot();
        require(next != null && next.files() != null && next.files().size() <= 50 && next.baseFiles() != null
                && !next.baseFiles().isEmpty() && next.baseFiles().size() <= 50 && !next.baseFiles().contains(null));
        guard.authorize(old, next, update.resolution());
        var entry = update.claim().entry();
        var paths = next.baseFiles().stream().map(Base::path).toList();
        if (next.scopes() != null) {
            require(!next.scopes().isEmpty() && next.scopes().size() <= 50);
            var assigned = new HashSet<String>();
            for (Scope scope : next.scopes()) {
                require(scope != null && scope.guarded() != null && scope.paths() != null
                        && !scope.paths().isEmpty() && scope.paths().size() <= paths.size()
                        && paths.containsAll(scope.paths()) && new HashSet<>(scope.paths()).size() == scope.paths().size());
                assigned.addAll(scope.paths());
            }
            require(assigned.containsAll(paths));
        }
        Map<String, String> originals = new HashMap<>();
        try {
            var request = new ProjectController.Open(entry.rootId(), entry.relativePath(), paths);
            projects.access(id, request, guard.paths(), (dir, mode) -> {
                for (var source : MountedFiles.read(dir, paths, true)) {
                    if (!next.baseFiles().contains(new Base(source.path(), source.diskRevision())))
                        throw new SaveConflicts.Blocked(source.text() == null ? "FILE_DELETED" : "BASE_CHANGED", source.path());
                    originals.put(source.path(), source.text() == null ? "" : source.text());
                }
                for (var change : next.files()) {
                    require(change != null && change.path() != null);
                    if (!originals.containsKey(change.path())) {
                        if (!change.path().matches("(?i)[a-z0-9][a-z0-9_.-]{0,240}\\.ya?ml") || PRIVATE.matcher(change.path()).find())
                            throw new Rejected(409, "OUTSIDE_PROJECT");
                        MountedFiles.requireAbsent(dir, change.path());
                    }
                }
                return null;
            });
        } catch (IOException e) {
            throw new Rejected(409, "TARGET_UNAVAILABLE");
        }

        var seen = new HashSet<String>();
        var known = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
        known.addAll(db.sql("""
            SELECT unnest(candidates) FROM project_entries
             WHERE project_id = ? AND root_id = ? AND relative_path = ? AND present
            """).params(id, entry.rootId(), entry.relativePath()).query(String.class).list());
        var omissions = new ArrayList<String>();
        int total = 0;
        for (var file : next.files()) {
            require(file != null && file.path() != null && seen.add(file.path()) && file.lines() != null
                    && !file.lines().isEmpty() && file.lines().size() <= 100_000);
            String original = originals.remove(file.path());
            if (original == null) {
                require(file.overlayFor() != null && file.overlayFor().matches("dev|prod|override|default|env-[0-9]{1,5}")
                        && file.path().matches("(?i)[a-z0-9][a-z0-9_.-]{0,240}\\.ya?ml")
                        && !PRIVATE.matcher(file.path()).find() && known.add(file.path()));
            } else require(file.overlayFor() == null);
            total += check(file, original == null ? new String[0] : original.split("\n", -1), omissions);
        }
        require(next.baseFiles().stream().noneMatch(b -> b.diskRevision() == null && originals.containsKey(b.path())));
        for (var text : originals.values()) total += text.getBytes(StandardCharsets.UTF_8).length;
        require(total <= 5 * 1024 * 1024 && originals.size() + seen.size() <= 50);
        if (seen.isEmpty()) {
            db.sql("DELETE FROM project_drafts WHERE project_id = ?").param(id).update();
        } else {
            try {
                db.sql("""
                    INSERT INTO project_drafts (project_id, snapshot) VALUES (?, CAST(? AS jsonb))
                    ON CONFLICT (project_id) DO UPDATE SET snapshot = excluded.snapshot, updated_at = now()
                    """).params(id, mapper.writeValueAsString(next)).update();
            } catch (JsonProcessingException e) {
                throw new Rejected(400, "INVALID_DRAFT");
            }
        }
        db.sql("UPDATE projects SET revision = revision + 1 WHERE id = ?").param(id).update();
        guard.pin(next.baseFiles());
        return new Receipt(old.revision() + 1, omissions);
    }

    private static void require(boolean ok) {
        if (!ok) throw new Rejected(400, "INVALID_DRAFT");
    }

    // Numeric entries reference the verified baseline. Never copy those bytes
    // into PostgreSQL. New literals must pass independently of YAML validity.
    private static final Pattern PRIVATE = Pattern.compile(
        "(?i)pass|secret|token|key|credential|auth|pwd|bearer|basic |gh[pousr]_|github_pat_|sk-|://|-----");
    private static final Pattern LITERAL = Pattern.compile(
        " *(?:[\\w.-]+: *(?:\\{\\})?|(?:image|restart|container_name|cpus|mem_limit|retries|interval|timeout|"
        + "ports|expose|profiles|target|published|protocol|host_ip|mode|condition|replicas): *[\\w.:/\"' ,\\[\\]-]*"
        + "|- *[\\w.:/\"'\\[\\]-]*|[\\w.-]+: *[\"']?\\$\\{\\w+\\}[\"']?)?\\r?");
    private static final Pattern LIST = Pattern.compile(
        " *(?:ports|profiles|expose|depends_on|networks|volumes): *\\r?");
    private static final Pattern BLOCK = Pattern.compile(
        "(?i)(?:environment|env_file|args|labels|command|entrypoint|secrets|configs|content|test)[\"']? *:|: *[|>]|:\\s*[\"'][^\"']*$");

    // Recovery must be safe as literals, not just safe as references to external bytes.
    static void checkRecovery(MountedFiles.Source original) {
        try {
            check(new Change(original.path(), null, Arrays.asList(original.text().split("\n", -1))),
                    new String[0], new ArrayList<>());
        } catch (Rejected ex) {
            throw new Rejected(409, "UNSAFE_SOURCE");
        }
    }

    private static int check(Change file, String[] base, List<String> omissions) {
        int bytes = file.lines().size() - 1;
        int excluded = Integer.MAX_VALUE, list = Integer.MAX_VALUE;
        boolean missing = false;
        for (var item : file.lines()) {
            String line;
            if (item == null) {
                missing = true;
                line = "# <omitted>";
            } else if (item instanceof Integer i && i >= 0 && i < base.length) {
                line = base[i];
            } else if (item instanceof String s) {
                require(s.length() <= 4096 && !PRIVATE.matcher(s).find() && LITERAL.matcher(s).matches());
                line = s;
            } else throw new Rejected(400, "INVALID_DRAFT");
            bytes += line.getBytes(StandardCharsets.UTF_8).length;
            require(bytes <= 1024 * 1024);
            if (line.isBlank() || line.stripLeading().startsWith("#")) continue;
            int indent = line.length() - line.stripLeading().length();
            if (indent <= excluded && !line.stripLeading().startsWith("-")) excluded = Integer.MAX_VALUE;
            if (indent <= list && !line.stripLeading().startsWith("-")) list = Integer.MAX_VALUE;
            if (item instanceof String) {
                require(indent < excluded && (!line.stripLeading().startsWith("-") || indent >= list));
            }
            if (BLOCK.matcher(line).find() || PRIVATE.matcher(line).find()) excluded = Math.min(excluded, indent);
            if (LIST.matcher(line).matches()) list = indent;
            else if (!line.stripLeading().startsWith("-")) list = Integer.MAX_VALUE;
        }
        if (missing) omissions.add(file.path());
        return bytes;
    }
}
