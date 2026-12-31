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

    private final ProjectDrafts drafts;

    private final ProjectSaves saves;

    LeaseController(EditLeases leases, ProjectDrafts drafts, ProjectSaves saves) {
        this.leases = leases;
        this.drafts = drafts;
        this.saves = saves;
    }

    @PostMapping("/saves")
    ProjectSaves.Receipt write(@PathVariable UUID id, @RequestBody ProjectSaves.Request request,
            HttpSession session, @RequestHeader("X-Edit-Lease") String token) {
        return leases.whileHeld(id, request.claim(), session, token, () -> {
            var result = saves.write(id, request);
            SaveConflicts.current(id, request.claim(), session).written(result.results());
            return result;
        });
    }

    record OpenDraft(Claim claim, java.util.List<ProjectDrafts.Base> baseFiles) {}

    @PostMapping("/draft/open")
    ProjectDrafts.Draft open(@PathVariable UUID id, @RequestBody OpenDraft request, HttpSession session,
            @RequestHeader("X-Edit-Lease") String token) {
        return leases.whileHeld(id, request.claim(), session, token, () ->
                drafts.open(id, request.claim(), request.baseFiles(), SaveConflicts.current(id, request.claim(), session)));
    }

    @PostMapping("/draft/comparisons")
    SaveConflicts.Comparison compare(@PathVariable UUID id, @RequestBody SaveConflicts.Inspect request,
            HttpSession session, @RequestHeader("X-Edit-Lease") String token) {
        return leases.whileHeld(id, request.claim(), session, token, () ->
                drafts.compare(id, request, SaveConflicts.current(id, request.claim(), session)));
    }

    @GetMapping("/draft")
    ProjectDrafts.Draft read(@PathVariable UUID id, @RequestParam UUID rootId, @RequestParam String relativePath,
            @RequestParam UUID tabId, @RequestParam long generation, HttpSession session,
            @RequestHeader("X-Edit-Lease") String token) {
        var claim = new Claim(new Entry(rootId, relativePath), tabId, generation);
        return leases.whileHeld(id, claim, session, token, () -> drafts.load(id));
    }

    @PutMapping("/draft")
    ProjectDrafts.Receipt save(@PathVariable UUID id, @RequestBody ProjectDrafts.Update update,
            HttpSession session, @RequestHeader("X-Edit-Lease") String token) {
        return leases.whileHeld(id, update.claim(), session, token, () ->
                drafts.save(id, update, SaveConflicts.current(id, update.claim(), session)));
    }

    @ExceptionHandler(SaveConflicts.Blocked.class)
    ResponseEntity<?> blocked(SaveConflicts.Blocked error) {
        return ResponseEntity.status(error.status).body(java.util.Map.of("code", error.getMessage(), "path", error.path));
    }

    @ExceptionHandler(SaveChecks.Syntax.class)
    ResponseEntity<?> syntax(SaveChecks.Syntax error) {
        var first = error.issues.getFirst();
        return ResponseEntity.unprocessableEntity().body(java.util.Map.of("code", error.getMessage(),
                "issues", error.issues, "fileId", first.fileId(), "line", first.line(), "column", first.column()));
    }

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
