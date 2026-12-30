package studio.compose.access;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
class Access {
    enum Mode { local, password, proxy }

    final Mode mode;
    private final byte[] secret;
    private final String localPeer;

    Access(@Value("${studio.mode}") Mode mode, @Value("${studio.secret}") Path path,
           @Value("${studio.local-peer:}") String localPeer) {
        this.mode = mode;
        this.localPeer = localPeer;
        if (mode == Mode.local) {
            secret = null;
            return;
        }
        try {
            secret = Files.readString(path).stripTrailing().getBytes(StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException("Instance access secret unavailable");
        }
        if (secret.length < (mode == Mode.proxy ? 32 : 12)) {
            throw new IllegalStateException("Instance access secret too short");
        }
    }

    boolean matches(String value) {
        return secret != null && value != null &&
            MessageDigest.isEqual(secret, value.getBytes(StandardCharsets.UTF_8));
    }

    boolean permitsEntry(HttpServletRequest request) {
        return switch (mode) {
            case password -> true;
            case proxy -> matches(request.getHeader("X-Studio-Proxy"));
            case local -> Set.of("localhost", "127.0.0.1", "[::1]").contains(request.getServerName())
                && (request.getRemoteAddr().equals(localPeer) || request.getRemoteAddr().equals("127.0.0.1")
                    || request.getRemoteAddr().equals("0:0:0:0:0:0:0:1"))
                && request.getHeader("Forwarded") == null && request.getHeader("X-Forwarded-For") == null;
        };
    }

    boolean granted(HttpServletRequest request) {
        var session = request.getSession(false);
        if (!permitsEntry(request) || session == null || !Boolean.TRUE.equals(session.getAttribute("granted")))
            return false;
        // Servlet idle timers count even background polls. A lease heartbeat alone is not user activity.
        if (mode == Mode.password) {
            long now = System.currentTimeMillis();
            int idle = session.getMaxInactiveInterval();
            if (idle > 0 && session.getAttribute("interactive") instanceof Long last && now - last >= idle * 1000L) {
                session.invalidate();
                return false;
            }
            if (!"1".equals(request.getHeader("X-Studio-Background"))) session.setAttribute("interactive", now);
        }
        return true;
    }
}
