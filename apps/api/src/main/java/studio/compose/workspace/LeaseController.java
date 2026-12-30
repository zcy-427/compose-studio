package studio.compose.workspace;

import jakarta.servlet.http.HttpSession;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import studio.compose.ApiErrors.Problem;
import studio.compose.workspace.EditLeases.*;

@RestController
@RequestMapping("/api/v1/projects/{id}")
class LeaseController {
    private final EditLeases leases;

    LeaseController(EditLeases leases) { this.leases = leases; }

    @ExceptionHandler(Rejected.class)
    ResponseEntity<Problem> rejected(Rejected error) {
        return ResponseEntity.status(error.status).body(new Problem(error.getMessage()));
    }

    @GetMapping("/lease")
    Status status(@PathVariable UUID id, @RequestParam UUID rootId, @RequestParam String relativePath) {
        return leases.inspect(id, new Entry(rootId, relativePath));
    }

    @PostMapping("/leases")
    ResponseEntity<Grant> acquire(@PathVariable UUID id, @RequestBody Claim claim,
            @RequestParam(defaultValue = "false") boolean takeover, HttpSession session,
            @RequestHeader(value = "User-Agent", defaultValue = "") String agent) {
        var grant = leases.acquire(id, claim, session, takeover,
                agent.contains("Mobile") || agent.contains("Android") ? "mobile" : "desktop");
        return ResponseEntity.status(takeover ? 202 : 200).body(grant);
    }

    @PutMapping("/lease")
    Status renew(@PathVariable UUID id, @RequestBody Claim claim, HttpSession session,
                 @RequestHeader("X-Edit-Lease") String token) {
        return leases.renew(id, claim, session, token);
    }

    @DeleteMapping("/lease")
    ResponseEntity<Void> release(@PathVariable UUID id, @RequestBody Claim claim, HttpSession session,
                                 @RequestHeader("X-Edit-Lease") String token) {
        leases.release(id, claim, session, token);
        return ResponseEntity.noContent().build();
    }
}
