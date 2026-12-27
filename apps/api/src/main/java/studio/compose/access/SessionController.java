package studio.compose.access;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.*;
import studio.compose.ApiErrors.Problem;

@RestController
@RequestMapping("/api/v1/session")
class SessionController {
    private final Access access;

    SessionController(Access access) {
        this.access = access;
    }

    record Session(Access.Mode accessMode, boolean granted, String csrfToken) {}
    record Credentials(String password) {}

    @GetMapping
    Session current(HttpServletRequest request, CsrfToken csrf) {
        if (access.mode != Access.Mode.password) {
            request.getSession().setAttribute("granted", true);
        }
        return new Session(access.mode, access.granted(request), csrf.getToken());
    }

    @PostMapping
    ResponseEntity<?> unlock(@RequestBody Credentials credentials, HttpServletRequest request, CsrfToken csrf) {
        if (access.mode != Access.Mode.password || !access.matches(credentials.password())) {
            return ResponseEntity.status(401).body(new Problem("ACCESS_REQUIRED"));
        }
        request.changeSessionId();
        request.getSession().setAttribute("granted", true);
        return ResponseEntity.ok(current(request, csrf));
    }

    @DeleteMapping
    ResponseEntity<Void> close(HttpServletRequest request) {
        request.getSession().invalidate();
        return ResponseEntity.noContent().build();
    }
}
