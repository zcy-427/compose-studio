package studio.compose.workspace;

import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.nio.file.Files;
import java.time.Instant;
import java.util.*;
import java.util.function.Supplier;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class EditLeases {
    record Entry(UUID rootId, String relativePath) {}
    record Claim(Entry entry, UUID tabId, Long generation) {}
    record Status(long generation, boolean occupied, String device, Instant lastActive, Instant expiresAt,
                  boolean requested) {}
    record Grant(String lease, Status status) {}
    private record Owner(UUID ref, String token) {}
    private record State(Status status, UUID ref, Entry entry, UUID tabId) {}

    static class Rejected extends RuntimeException {
        final int status;
        Rejected(int status, String code) { super(code); this.status = status; }
    }

    private final JdbcClient db;
    private final RootController roots;

    EditLeases(JdbcClient db, RootController roots) {
        this.db = db;
        this.roots = roots;
    }

    private void verifyEntry(UUID project, Entry entry, boolean edit) {
        if (entry == null || entry.rootId() == null || entry.relativePath() == null)
            throw new Rejected(400, "INVALID_REQUEST");
        var mount = roots.locations().stream().filter(l -> l.root().id().equals(entry.rootId()) && l.root().available())
                .findFirst().orElseThrow(() -> new Rejected(409, "ENTRY_UNAVAILABLE"));
        String key = db.sql("""
            SELECT physical_key FROM projects JOIN project_entries ON projects.id = project_id
             WHERE project_id = ? AND root_id = ? AND relative_path = ? AND present
            """).params(project, entry.rootId(), entry.relativePath()).query(String.class)
                .optional().orElseThrow(() -> new Rejected(409, "ENTRY_UNAVAILABLE"));
        try {
            MountedFiles.checkDirectory(mount.path(), entry.relativePath(), key);
        } catch (IOException e) {
            throw new Rejected(409, "ENTRY_UNAVAILABLE");
        }
        if (edit && (mount.root().mode() != RootController.Mode.RW
                || !Files.isWritable(mount.path().resolve(entry.relativePath()))))
            throw new Rejected(403, "READ_ONLY");
    }

    // All transitions and protected operations lock the same physical project, even before the first grant.
    private State lock(UUID project, Claim claim) {
        if (claim == null || claim.tabId() == null || claim.generation() == null || claim.generation() < 0)
            throw new Rejected(400, "INVALID_REQUEST");
        db.sql("SELECT id FROM projects WHERE id = ? FOR NO KEY UPDATE").param(project)
                .query(UUID.class).optional().orElseThrow(() -> new Rejected(404, "NOT_FOUND"));
        verifyEntry(project, claim.entry(), true);
        var state = state(project);
        if (state.status().generation() != claim.generation()) throw new Rejected(409, "LEASE_LOST");
        return state;
    }

    private State state(UUID project) {
        return db.sql("""
            SELECT *, holder_ref IS NOT NULL AND expires_at > clock_timestamp() AS active,
                   requested_until > clock_timestamp() AS requested
              FROM edit_leases WHERE project_id = ?
            """).param(project).query((rs, n) -> {
                long generation = rs.getLong("generation");
                if (!rs.getBoolean("active")) {
                    // Expiry also fences acquisition requests issued against the previously occupied generation.
                    return free(rs.getObject("holder_ref") == null ? generation : generation + 1);
                }
                var status = new Status(generation, true, rs.getString("device"),
                        rs.getTimestamp("last_active").toInstant(), rs.getTimestamp("expires_at").toInstant(),
                        rs.getBoolean("requested"));
                return new State(status, rs.getObject("holder_ref", UUID.class),
                        new Entry(rs.getObject("root_id", UUID.class), rs.getString("relative_path")),
                        rs.getObject("tab_id", UUID.class));
            }).optional().orElseGet(() -> free(0));
    }

    private State free(long generation) {
        return new State(new Status(generation, false, null, null, null, false), null, null, null);
    }

    Status inspect(UUID project, Entry entry) {
        verifyEntry(project, entry, false);
        return state(project).status();
    }

    @Transactional
    Grant acquire(UUID project, Claim claim, HttpSession session, boolean takeover, String device) {
        State current = lock(project, claim);
        if (takeover) {
            if (!current.status().occupied()) throw new Rejected(409, "LEASE_LOST");
            db.sql("UPDATE edit_leases SET requested_until = clock_timestamp() + interval '1 minute' WHERE project_id = ?")
                    .param(project).update();
            return new Grant(null, state(project).status());
        }
        if (current.status().occupied()) throw new Rejected(409, "LEASE_BUSY");
        // The database never receives the HTTP session id or the bearer credential.
        Owner owner = new Owner(UUID.randomUUID(), UUID.randomUUID().toString());
        db.sql("""
            INSERT INTO edit_leases (project_id, generation, root_id, relative_path, holder_ref, tab_id,
                                     device, last_active, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, clock_timestamp(), clock_timestamp() + interval '20 seconds')
            ON CONFLICT (project_id) DO UPDATE SET generation = excluded.generation,
                root_id = excluded.root_id, relative_path = excluded.relative_path, holder_ref = excluded.holder_ref,
                tab_id = excluded.tab_id, device = excluded.device, last_active = excluded.last_active,
                expires_at = excluded.expires_at, requested_until = NULL
            """).params(project, claim.generation() + 1, claim.entry().rootId(), claim.entry().relativePath(),
                        owner.ref(), claim.tabId(), device).update();
        session.setAttribute("edit:" + project, owner);
        return new Grant(owner.token(), state(project).status());
    }

    // Never return an unlocked "can write" boolean. Hold this transaction through the caller's operation.
    @Transactional
    <T> T whileHeld(UUID project, Claim claim, HttpSession session, String token, Supplier<T> operation) {
        State current = lock(project, claim);
        if (!current.status().occupied() || !current.tabId().equals(claim.tabId()) || !current.entry().equals(claim.entry())
                || !(session.getAttribute("edit:" + project) instanceof Owner owner)
                || !current.ref().equals(owner.ref()) || !owner.token().equals(token))
            throw new Rejected(409, "LEASE_LOST");
        return operation.get();
    }

    @Transactional
    Status renew(UUID project, Claim claim, HttpSession session, String token) {
        return whileHeld(project, claim, session, token, () -> {
            int updated = db.sql("""
                UPDATE edit_leases SET last_active = clock_timestamp(), expires_at = clock_timestamp() + interval '20 seconds'
                 WHERE project_id = ? AND expires_at > clock_timestamp()
                """).param(project).update();
            if (updated == 0) throw new Rejected(409, "LEASE_LOST");
            return state(project).status();
        });
    }

    @Transactional
    void release(UUID project, Claim claim, HttpSession session, String token) {
        whileHeld(project, claim, session, token, () -> {
            db.sql("""
                UPDATE edit_leases SET holder_ref = NULL, generation = generation + 1,
                       expires_at = clock_timestamp(), requested_until = NULL WHERE project_id = ?
                """).param(project).update();
            session.removeAttribute("edit:" + project);
            return null;
        });
    }
}
