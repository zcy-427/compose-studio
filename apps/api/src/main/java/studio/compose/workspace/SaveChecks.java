package studio.compose.workspace;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.springframework.stereotype.Service;
import studio.compose.workspace.EditLeases.Rejected;
import studio.compose.workspace.MountedFiles.Source;

@Service
class SaveChecks {
    record Result(String code, int index, int line, int column) {}
    static class Syntax extends Rejected {
        final String fileId;
        final Result result;
        Syntax(String fileId, Result result) {
            super(422, "YAML_SYNTAX_ERROR");
            this.fileId = fileId;
            this.result = result;
        }
    }

    private final ObjectMapper mapper;

    SaveChecks(ObjectMapper mapper) { this.mapper = mapper; }

    void verify(List<Source> files, List<Source> originals, ProjectDrafts.Snapshot snapshot,
                Map<String, ProjectSaves.Target> targets) {
        // Same pure parser and diagnostics as the browser. No shell, inherited
        // variables, file paths as arguments, or configuration execution.
        var builder = new ProcessBuilder("/usr/local/bin/node", "--max-old-space-size=192",
                "/packages/compose-core/src/save-check.mjs");
        builder.environment().clear();
        builder.redirectError(ProcessBuilder.Redirect.DISCARD);
        try {
            var process = builder.start();
            try {
                try (var input = process.getOutputStream()) {
                    mapper.writeValue(input, Map.of("files", files, "originals", originals, "scopes", snapshot.scopes()));
                }
                if (!process.waitFor(5, TimeUnit.SECONDS) || process.exitValue() != 0) throw new IOException();
                var result = mapper.readValue(process.getInputStream(), Result.class);
                if ("YAML_SYNTAX_ERROR".equals(result.code()))
                    throw new Syntax(targets.get(files.get(result.index()).path()).fileId(), result);
                if (!"OK".equals(result.code())) throw new Rejected(409, result.code());
            } finally {
                if (process.isAlive()) process.destroyForcibly();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new Rejected(503, "CHECK_INCOMPLETE");
        } catch (IOException e) {
            throw new Rejected(503, "CHECK_INCOMPLETE");
        }
    }
}
