package studio.compose.settings;

import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import studio.compose.ApiErrors.Problem;
import studio.compose.settings.InstanceSettings.Preferences;

@RestController
@RequestMapping("/api/v1/settings")
class SettingsController {
    private final EntityManager db;

    SettingsController(EntityManager db) {
        this.db = db;
    }

    record Patch(Long expectedRevision, Preferences preferences) {}
    record View(long revision, Preferences preferences, List<?> providers, Map<String, ?> backupPolicy) {
        View(InstanceSettings s) {
            this(s.revision, s.preferences, List.of(), Map.of());
        }
    }

    @GetMapping
    View read() {
        return new View(db.find(InstanceSettings.class, (short) 1));
    }

    @PatchMapping
    @Transactional
    ResponseEntity<?> change(@RequestBody Patch patch) {
        Preferences p = patch.preferences();
        if (patch.expectedRevision() == null || p == null ||
                !valid(p.language(), "zh-CN", "en") || !valid(p.theme(), "light", "dark") ||
                !valid(p.panel(), "expanded", "collapsed")) {
            return ResponseEntity.badRequest().body(new Problem("INVALID_REQUEST"));
        }
        InstanceSettings settings = db.find(InstanceSettings.class, (short) 1);
        if (settings.revision != patch.expectedRevision()) return conflict();
        settings.preferences = p;
        db.flush();
        return ResponseEntity.ok(new View(settings));
    }

    private boolean valid(String value, String a, String b) {
        return value != null && Set.of(a, b).contains(value);
    }

    @ExceptionHandler({OptimisticLockingFailureException.class, jakarta.persistence.OptimisticLockException.class})
    ResponseEntity<Problem> conflict() {
        return ResponseEntity.status(409).body(new Problem("REVISION_CONFLICT"));
    }
}
