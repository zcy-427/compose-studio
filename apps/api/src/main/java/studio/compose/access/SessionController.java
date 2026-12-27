package studio.compose.access;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/session")
class SessionController {
    private final Access access;

    SessionController(Access access) {
        this.access = access;
    }

    record Session(Access.Mode accessMode, boolean granted, String csrfToken) {}

    @GetMapping
    Session current(HttpServletRequest request, CsrfToken csrf) {
        request.getSession().setAttribute("granted", true);
        return new Session(access.mode, access.granted(request), csrf.getToken());
    }
}
