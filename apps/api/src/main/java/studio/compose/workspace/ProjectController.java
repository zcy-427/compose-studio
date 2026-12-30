package studio.compose.workspace;

import java.io.IOException;
import java.nio.file.DirectoryIteratorException;
import java.time.Instant;
import java.util.*;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.http.ResponseEntity;
import studio.compose.ApiErrors.Problem;
import studio.compose.workspace.RootController.*;

@RestController
@RequestMapping("/api/v1")
class ProjectController {
    record Summary(UUID id, UUID rootId, String relativePath, String name, Mode mode,
                   boolean available, List<String> candidates, Instant modifiedAt) {}
    record Page(List<Summary> items, Integer nextCursor) {}
    record Open(UUID rootId, String relativePath, List<String> files) {}
    record Entry(String key, List<String> candidates) {}
    record Opened(UUID id, UUID rootId, String relativePath, Mode mode, List<MountedFiles.Source> files) {}

    private final JdbcClient db;
    private final RootController roots;

    ProjectController(JdbcClient db, RootController roots) {
        this.db = db;
        this.roots = roots;
    }

    private Optional<Location> online(UUID id) {
        return roots.locations().stream().filter(l -> l.root().id().equals(id) && l.root().available()).findFirst();
    }

    private ResponseEntity<Problem> unavailable() {
        return ResponseEntity.status(409).body(new Problem("ENTRY_UNAVAILABLE"));
    }

    @PostMapping("/roots/{rootId}/scans")
    @Transactional
    ResponseEntity<?> scan(@PathVariable UUID rootId, @RequestBody(required = false) Map<String, Object> options) {
        if (options != null && !options.isEmpty()) return ResponseEntity.badRequest().body(new Problem("INVALID_REQUEST"));
        var location = online(rootId);
        if (location.isEmpty()) return unavailable();
        db.sql("SELECT id FROM workspace_roots WHERE id = ? FOR UPDATE").param(rootId).query(UUID.class).single();
        MountedFiles.Scan scan;
        try {
            scan = MountedFiles.discover(location.get().path());
        } catch (IOException | DirectoryIteratorException e) {
            return unavailable();
        }
        // A failed traversal is not evidence that any directory was deleted.
        if (!scan.incomplete())
            db.sql("UPDATE project_entries SET present = false WHERE root_id = ? AND present").param(rootId).update();
        var folders = scan.folders();
        folders.sort(Comparator.comparing(MountedFiles.Folder::key));
        for (var folder : folders) {
            db.sql("INSERT INTO projects (physical_key) VALUES (?) ON CONFLICT DO NOTHING").param(folder.key()).update();
            db.sql("""
                INSERT INTO project_entries (root_id, relative_path, project_id, candidates, modified_at)
                SELECT ?, ?, id, string_to_array(?, chr(10)), ? FROM projects WHERE physical_key = ?
                ON CONFLICT (root_id, relative_path) DO UPDATE
                SET project_id = excluded.project_id, candidates = excluded.candidates,
                    modified_at = excluded.modified_at, present = true
                """).params(rootId, folder.path(), String.join("\n", folder.names()),
                        java.sql.Timestamp.from(folder.modified()), folder.key()).update();
        }
        return ResponseEntity.ok(Map.of("count", folders.size(), "incomplete", scan.incomplete()));
    }

    @GetMapping("/projects")
    Page list(@RequestParam(required = false) UUID rootId, @RequestParam(defaultValue = "") String q,
              @RequestParam(defaultValue = "0") int cursor, @RequestParam(defaultValue = "20") int limit) {
        Map<UUID, Root> declared = new HashMap<>();
        for (var location : roots.locations()) {
            var root = location.root();
            if (rootId == null || root.id().equals(rootId)) declared.put(root.id(), root);
        }
        if (declared.isEmpty()) return new Page(List.of(), null);
        int size = Math.clamp(limit, 1, 100);
        int offset = Math.max(cursor, 0);
        var rows = db.sql("""
            SELECT project_id, root_id, relative_path, candidates, modified_at
              FROM project_entries JOIN workspace_roots ON workspace_roots.id = root_id
             WHERE present AND root_id IN (:roots)
               AND strpos(lower(name || '/' || relative_path), lower(:q)) > 0
             ORDER BY name, root_id, relative_path LIMIT :size OFFSET :offset
            """).param("roots", declared.keySet()).param("q", q.trim()).param("size", size + 1).param("offset", offset)
            .query((rs, n) -> {
                Root root = declared.get(rs.getObject("root_id", UUID.class));
                String path = rs.getString("relative_path");
                String name = path.isEmpty() ? root.name() : path.substring(path.lastIndexOf('/') + 1);
                return new Summary(rs.getObject("project_id", UUID.class), root.id(), path, name,
                    root.mode(), root.available(), List.of((String[]) rs.getArray("candidates").getArray()),
                    rs.getTimestamp("modified_at").toInstant());
            }).list();
        return rows.size() > size ? new Page(rows.subList(0, size), offset + size) : new Page(rows, null);
    }

    @PostMapping("/projects/{id}/open")
    ResponseEntity<?> open(@PathVariable UUID id, @RequestBody Open request) {
        try {
            return ResponseEntity.ok(read(id, request));
        } catch (IOException e) {
            return unavailable();
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(new Problem("INVALID_REQUEST"));
        }
    }

    Opened read(UUID id, Open request) throws IOException {
        return access(id, request, (dir, mode) -> new Opened(id, request.rootId(), request.relativePath(),
                mode, MountedFiles.read(dir, request.files())));
    }

    <T> T access(UUID id, Open request, MountedFiles.Operation<T> operation) throws IOException {
        return access(id, request, Set.of(), operation);
    }

    <T> T access(UUID id, Open request, Set<String> previouslyOpened, MountedFiles.Operation<T> operation) throws IOException {
        var location = online(request.rootId()).orElseThrow(IOException::new);
        var files = request.files();
        if (request.relativePath() == null || files == null || files.isEmpty() || files.size() > 50)
            throw new IllegalArgumentException();
        var entry = db.sql("""
            SELECT physical_key, candidates FROM project_entries JOIN projects ON projects.id = project_id
             WHERE root_id = ? AND relative_path = ? AND project_id = ? AND present
            """).params(request.rootId(), request.relativePath(), id)
            .query((rs, n) -> new Entry(rs.getString(1), List.of((String[]) rs.getArray(2).getArray()))).optional();
        if (entry.isEmpty()) throw new IOException();
        for (String file : files) {
            if (file == null || (!entry.get().candidates().contains(file) && !previouslyOpened.contains(file)))
                throw new IOException();
        }
        return MountedFiles.access(location.path(), request.relativePath(), entry.get().key(), location.root().mode(), operation);
    }
}
