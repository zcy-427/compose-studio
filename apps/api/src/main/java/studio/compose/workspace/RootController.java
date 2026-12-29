package studio.compose.workspace;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/roots")
class RootController {
    enum Mode { RO, RW }
    record Mount(String key, String name, Mode mode) {}
    record Root(UUID id, String name, Mode mode, boolean available) {}
    record Page(List<Root> items, Integer nextCursor) {}

    private final JdbcClient db;
    private final List<Mount> mounts;

    RootController(JdbcClient db, ObjectMapper mapper, @Value("${studio.roots}") Path config) {
        this.db = db;
        try {
            mounts = List.of(mapper.readValue(Files.readAllBytes(config), Mount[].class));
        } catch (IOException | RuntimeException e) {
            throw new IllegalStateException("Cannot read root declarations");
        }
        Set<String> keys = new HashSet<>();
        for (Mount m : mounts) {
            if (m.key() == null || !m.key().matches("[a-zA-Z0-9_-]{1,64}") || !keys.add(m.key())
                    || m.name() == null || m.name().isBlank() || m.name().length() > 80
                    || m.name().matches("(?s).*[\\\\/\\p{Cntrl}].*") || m.mode() == null) {
                throw new IllegalStateException("Invalid root declaration");
            }
            db.sql("""
                INSERT INTO workspace_roots (mount_key, name, mode) VALUES (?, ?, ?)
                ON CONFLICT (mount_key) DO UPDATE SET name = excluded.name, mode = excluded.mode
                """).params(m.key(), m.name(), m.mode().name()).update();
        }
    }

    @GetMapping
    Page list(@RequestParam(defaultValue = "0") int cursor, @RequestParam(defaultValue = "20") int limit) {
        int start = Math.clamp(cursor, 0, mounts.size());
        int end = Math.min(start + Math.clamp(limit, 1, 100), mounts.size());
        return new Page(mounts.subList(start, end).stream().map(this::inspect).toList(),
                end < mounts.size() ? end : null);
    }

    record Location(Root root, Path path) {}

    List<Location> locations() {
        return mounts.stream().map(m -> new Location(inspect(m), Path.of("/workspace", m.key()))).toList();
    }

    private Root inspect(Mount mount) {
        UUID id = db.sql("SELECT id FROM workspace_roots WHERE mount_key = ?")
                .param(mount.key()).query(UUID.class).single();
        Path path = Path.of("/workspace", mount.key());
        boolean available = Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)
                && Files.isReadable(path) && Files.isExecutable(path);
        Mode mode = available && mount.mode() == Mode.RW && Files.isWritable(path) ? Mode.RW : Mode.RO;
        return new Root(id, mount.name(), mode, available);
    }
}
