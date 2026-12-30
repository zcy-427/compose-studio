package studio.compose.workspace;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.util.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import studio.compose.workspace.EditLeases.Claim;
import studio.compose.workspace.EditLeases.Rejected;
import studio.compose.workspace.MountedFiles.Source;
import studio.compose.workspace.ProjectDrafts.*;

@Service
class ProjectSaves {
    record Target(String fileId, String path, String diskRevision) {}
    record Request(Claim claim, Long expectedRevision, UUID requestId, List<Target> baseFiles,
                   List<Object> confirmations, List<Object> risks, List<String> confirmedRiskIds) {}
    record Result(String fileId, String path, String state, String diskRevision) {}
    record Receipt(UUID requestId, String state, long revision, List<Result> results) {}

    private final ProjectController projects;
    private final ProjectDrafts drafts;
    private final SaveChecks checks;
    private final SaveJournal journal;
    private final JdbcClient db;
    private final ObjectMapper mapper;

    ProjectSaves(ProjectController projects, ProjectDrafts drafts, SaveChecks checks,
                 SaveJournal journal, JdbcClient db, ObjectMapper mapper) {
        this.projects = projects;
        this.drafts = drafts;
        this.checks = checks;
        this.journal = journal;
        this.db = db;
        this.mapper = mapper;
    }

    // Called under EditLeases.whileHeld. The request names targets, never replacement bytes.
    Receipt write(UUID id, Request request) {
        if (request.requestId() == null || request.baseFiles() == null || request.confirmations() == null
                || request.risks() == null || request.confirmedRiskIds() == null)
            throw new Rejected(400, "INVALID_REQUEST");
        var draft = drafts.load(id);
        if (!Objects.equals(draft.revision(), request.expectedRevision())) throw new Rejected(409, "REVISION_CONFLICT");
        var snapshot = draft.snapshot();
        if (snapshot == null || snapshot.scopes() == null) throw new Rejected(409, "CHECK_INCOMPLETE");
        var targets = targets(snapshot, request.baseFiles());
        var entry = request.claim().entry();
        var paths = snapshot.baseFiles().stream().map(Base::path).toList();
        var open = new ProjectController.Open(entry.rootId(), entry.relativePath(), paths);
        try {
            return projects.access(id, open, Set.copyOf(paths), (dir, mode) -> {
                if (mode != RootController.Mode.RW) throw new Rejected(403, "READ_ONLY");
                var before = new LinkedHashMap<String, Source>();
                for (var file : MountedFiles.read(dir, paths, true)) {
                    if (!snapshot.baseFiles().contains(new Base(file.path(), file.diskRevision())))
                        throw new SaveConflicts.Blocked(file.text() == null ? "FILE_DELETED" : "DISK_CONFLICT", file.path());
                    before.put(file.path(), file);
                }
                var after = new LinkedHashMap<>(before);
                for (var change : snapshot.files()) {
                    var original = before.get(change.path());
                    var next = reconstruct(original, change);
                    if (original.equals(next)) throw new Rejected(409, "MODIFICATION_SET_MISMATCH");
                    after.put(change.path(), next);
                }
                var originals = targets.keySet().stream().map(before::get).toList();
                var updates = targets.keySet().stream().map(after::get).toList();
                checks.verify(List.copyOf(after.values()), originals, snapshot, targets);
                if (!request.confirmations().isEmpty()) throw new Rejected(409, "PROTECTION_PENDING");
                if (!request.risks().isEmpty() || !request.confirmedRiskIds().isEmpty())
                    throw new Rejected(409, "RISK_CONFIRMATION_REQUIRED");
                for (var original : originals) {
                    if (original.text() == null) continue;
                    try { ProjectDrafts.checkRecovery(original); }
                    catch (Rejected ex) { throw new SaveConflicts.Blocked("UNSAFE_SOURCE", original.path()); }
                }
                var batch = new FileBatch(dir, originals);
                var results = updates.stream().map(f -> new Result(targets.get(f.path()).fileId(),
                        f.path(), "WRITTEN", f.diskRevision())).toList();
                if (!MountedFiles.read(dir, paths, true).equals(List.copyOf(before.values())))
                    throw new Rejected(409, "BASE_CHANGED");
                var planned = results.stream().map(r -> new Target(r.fileId(), r.path(), r.diskRevision())).toList();
                journal.prepare(id, request, mapper.writeValueAsString(originals), mapper.writeValueAsString(planned));
                try {
                    batch.write(before, updates, () -> requireActive(id));
                    if (!MountedFiles.read(dir, paths).equals(List.copyOf(after.values()))) throw new IOException();
                } catch (IOException | RuntimeException e) {
                    if (!batch.restore(before)) throw new Rejected(409, "SAVE_UNCERTAIN");
                    journal.rolledBack(id, request.requestId());
                    throw new Rejected(409, "WRITE_FAILED");
                }
                db.sql("DELETE FROM project_drafts WHERE project_id = ?").param(id).update();
                db.sql("UPDATE projects SET revision = revision + 1 WHERE id = ?").param(id).update();
                journal.finish(id, request.requestId(), "SAVED");
                return new Receipt(request.requestId(), "SAVED", draft.revision() + 1, results);
            });
        } catch (IOException e) {
            throw new Rejected(409, "WRITE_FAILED");
        }
    }

    private void requireActive(UUID id) {
        if (!db.sql("SELECT expires_at > clock_timestamp() FROM edit_leases WHERE project_id = ?")
                .param(id).query(Boolean.class).single()) throw new Rejected(409, "LEASE_LOST");
    }

    private static Map<String, Target> targets(Snapshot snapshot, List<Target> requested) {
        var result = new LinkedHashMap<String, Target>();
        var ids = new HashSet<String>();
        for (var target : requested) {
            if (target != null && (target.path() == null || target.path().contains("/") || target.path().contains("\\")
                    || target.path().startsWith("."))) throw new Rejected(409, "OUTSIDE_PROJECT");
            if (target == null || target.fileId() == null || !target.fileId().matches("f[0-9]{1,9}")
                    || !ids.add(target.fileId()) || result.put(target.path(), target) != null
                    || !snapshot.baseFiles().contains(new Base(target.path(), target.diskRevision())))
                throw new Rejected(409, "BASE_CHANGED");
        }
        if (result.size() != snapshot.files().size() || snapshot.files().stream()
                .anyMatch(f -> f.overlayFor() != null || !result.containsKey(f.path())))
            throw new Rejected(409, "MODIFICATION_SET_MISMATCH");
        return result;
    }

    private static Source reconstruct(Source original, Change change) {
        var lines = original.text() == null ? new String[]{""} : original.text().split("\n", -1);
        var output = new StringJoiner("\n");
        for (var line : change.lines()) {
            if (line == null) throw new SaveConflicts.Blocked("UNSAFE_SOURCE", change.path());
            output.add(line instanceof Integer index ? lines[index] : (String) line);
        }
        String text = output.toString();
        return new Source(change.path(), text, MountedFiles.revision(text.getBytes(UTF_8)));
    }
}
