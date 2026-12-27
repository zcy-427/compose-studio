package studio.compose.settings;

import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.*;
import studio.compose.settings.InstanceSettings.Preferences;

@RestController
@RequestMapping("/api/v1/settings")
class SettingsController {
    private final EntityManager db;

    SettingsController(EntityManager db) {
        this.db = db;
    }

    record View(long revision, Preferences preferences, List<?> providers, Map<String, ?> backupPolicy) {
        View(InstanceSettings s) {
            this(s.revision, s.preferences, List.of(), Map.of());
        }
    }

    @GetMapping
    View read() {
        return new View(db.find(InstanceSettings.class, (short) 1));
    }
}
