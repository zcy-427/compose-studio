package studio.compose;

import org.springframework.dao.DataAccessException;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.transaction.TransactionException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
public class ApiErrors {
    public record Problem(String code) {}

    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<Problem> invalid() {
        return ResponseEntity.badRequest().body(new Problem("INVALID_REQUEST"));
    }

    @ExceptionHandler({DataAccessException.class, TransactionException.class, jakarta.persistence.PersistenceException.class})
    ResponseEntity<Problem> unavailable() {
        return ResponseEntity.status(503).body(new Problem("SERVICE_UNAVAILABLE"));
    }
}
