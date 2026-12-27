package studio.compose.access;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
class Access {
    enum Mode { local }
    final Mode mode = Mode.local;
    private final String localPeer;

    Access(@Value("${studio.local-peer:}") String localPeer) {
        this.localPeer = localPeer;
    }

    boolean permitsEntry(HttpServletRequest request) {
        return Set.of("localhost", "127.0.0.1", "[::1]").contains(request.getServerName())
                && (request.getRemoteAddr().equals(localPeer) || request.getRemoteAddr().equals("127.0.0.1")
                    || request.getRemoteAddr().equals("0:0:0:0:0:0:0:1"))
                && request.getHeader("Forwarded") == null && request.getHeader("X-Forwarded-For") == null;
    }

    boolean granted(HttpServletRequest request) {
        var session = request.getSession(false);
        return permitsEntry(request) && session != null && Boolean.TRUE.equals(session.getAttribute("granted"));
    }
}
