package studio.compose.workspace;

import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import studio.compose.workspace.EditLeases.Rejected;

@Service
class SaveJournal {
    private final JdbcClient db;

    SaveJournal(JdbcClient db) { this.db = db; }

    // The caller holds the project lock. A crash or failed final commit must leave
    // a durable recovery point, even when the caller's transaction rolls back.
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    void prepare(UUID project, ProjectSaves.Request request, String recovery, String targets) {
        int inserted = db.sql("""
            INSERT INTO save_batches (project_id, request_id, base_revision, state, recovery, results)
            VALUES (?, ?, ?, 'PREPARED', CAST(? AS jsonb), CAST(? AS jsonb)) ON CONFLICT DO NOTHING
            """).params(project, request.requestId(), request.expectedRevision(), recovery, targets).update();
        if (inserted != 1) throw new Rejected(409, "SAVE_ALREADY_EXISTS");
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    void rolledBack(UUID project, UUID request) {
        finish(project, request, "ROLLED_BACK");
    }

    void finish(UUID project, UUID request, String state) {
        int updated = db.sql("""
            UPDATE save_batches SET state = ?
            WHERE project_id = ? AND request_id = ? AND state = 'PREPARED'
            """).params(state, project, request).update();
        if (updated != 1) throw new Rejected(409, "SAVE_UNCERTAIN");
    }
}
