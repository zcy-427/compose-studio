package studio.compose.workspace;

import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.util.*;
import static studio.compose.workspace.EditLeases.*;
import static studio.compose.workspace.ProjectDrafts.*;
import studio.compose.workspace.MountedFiles.Source;

/** A comparison belongs to one holder, project revision and exact set of disk bytes.
 * Only versions are retained here; the three source panes live in the browser. */
final class SaveConflicts {
    static class Blocked extends Rejected {
        final String path;
        Blocked(String code, String path) {
            super(409, code);
            this.path = path;
        }
    }

    record Inspect(Claim claim, Long expectedRevision, List<Base> baseFiles) {}
    record Comparison(UUID comparisonId, List<Source> files) {}
    record Decision(String path, String choice) {}
    record Resolution(UUID comparisonId, List<Decision> decisions) {}
    private record Ticket(UUID id, long revision, List<Base> actual, Set<String> changed) {}

    private final Claim owner;
    private List<Base> pinned;
    private Ticket ticket;

    private SaveConflicts(Claim owner) { this.owner = owner; }

    // Always called inside whileHeld, after the session and generation checks.
    static SaveConflicts current(UUID project, Claim owner, HttpSession session) {
        String key = "baseline:" + project;
        if (session.getAttribute(key) instanceof SaveConflicts guard && owner.equals(guard.owner)) return guard;
        var guard = new SaveConflicts(owner);
        session.setAttribute(key, guard);
        return guard;
    }

    void pin(List<Base> files) {
        pinned = List.copyOf(files);
        ticket = null;
    }

    void opened(List<Base> files) {
        if (pinned == null) pin(files);
        else if (!pinned.equals(files)) throw new Rejected(409, "BASE_CHANGED");
    }

    void written(List<ProjectSaves.Result> results) {
        if (pinned != null) pin(pinned.stream().map(base -> results.stream()
                .filter(r -> r.path().equals(base.path())).findFirst()
                .map(r -> new Base(r.path(), r.diskRevision())).orElse(base)).toList());
    }

    Set<String> paths() {
        var known = new HashSet<String>();
        if (pinned != null) for (var file : pinned) known.add(file.path());
        return known;
    }

    Comparison compare(UUID id, Inspect query, Draft old, ProjectController projects) {
        if (!Objects.equals(old.revision(), query.expectedRevision())) throw new Rejected(409, "REVISION_CONFLICT");
        var files = query.baseFiles();
        if (files == null || !files.equals(pinned)) throw new Rejected(409, "BASE_CHANGED");
        var entry = owner.entry();
        var open = new ProjectController.Open(entry.rootId(), entry.relativePath(), files.stream().map(Base::path).toList());
        try {
            var sources = projects.access(id, open, paths(), (dir, mode) -> MountedFiles.read(dir, open.files(), true));
            var actual = sources.stream().map(f -> new Base(f.path(), f.diskRevision())).toList();
            var changed = new HashSet<String>();
            for (var file : actual) if (!files.contains(file)) changed.add(file.path());
            ticket = new Ticket(UUID.randomUUID(), old.revision(), actual, changed);
            return new Comparison(ticket.id(), sources);
        } catch (IOException e) {
            throw new Rejected(409, "TARGET_UNAVAILABLE");
        }
    }

    void authorize(Draft old, Snapshot next, Resolution resolution) {
        if (resolution == null) {
            if (old.snapshot() != null && !old.snapshot().baseFiles().equals(next.baseFiles()))
                throw new Rejected(409, "BASE_CHANGED");
            if (pinned != null && !pinned.equals(next.baseFiles())) throw new Rejected(409, "BASE_CHANGED");
            if (pinned == null && next.baseFiles().stream().anyMatch(b -> b.diskRevision() == null))
                throw new Rejected(409, "BASE_CHANGED");
            return;
        }
        if (ticket == null || !ticket.id().equals(resolution.comparisonId()) || ticket.revision() != old.revision()
                || ticket.changed().isEmpty() || resolution.decisions() == null)
            throw new Rejected(409, "COMPARISON_EXPIRED");
        var unresolved = new HashSet<>(ticket.changed());
        var accepted = new ArrayList<>(ticket.actual());
        for (var d : resolution.decisions()) {
            if (d == null || !unresolved.remove(d.path())) throw new Rejected(400, "INVALID_REQUEST");
            var missing = new Base(d.path(), null);
            boolean edited = next.files().stream().anyMatch(f -> f != null && d.path().equals(f.path()));
            if (accepted.contains(missing)) {
                if ("delete".equals(d.choice()) && !edited) accepted.remove(missing);
                else if (!"restore".equals(d.choice()) || !edited) throw new Blocked("FILE_DELETED", d.path());
            } else if (!("disk".equals(d.choice()) && !edited || "local".equals(d.choice()) || "merge".equals(d.choice()))) {
                throw new Blocked("DISK_CONFLICT", d.path());
            }
        }
        if (!unresolved.isEmpty() || !accepted.equals(next.baseFiles())) throw new Rejected(409, "COMPARISON_EXPIRED");
    }
}
