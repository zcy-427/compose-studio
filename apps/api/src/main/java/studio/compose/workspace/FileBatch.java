package studio.compose.workspace;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.*;
import java.nio.file.attribute.*;
import java.util.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardOpenOption.*;
import studio.compose.workspace.MountedFiles.Source;

/** All operations are relative to the same verified, held project directory. */
final class FileBatch {
    private final SecureDirectoryStream<Path> dir;
    private final Map<String, PosixFileAttributes> attributes = new HashMap<>();
    private final List<Source> written = new ArrayList<>();

    FileBatch(SecureDirectoryStream<Path> dir, List<Source> originals) throws IOException {
        this.dir = dir;
        for (var file : originals) {
            var leaf = Path.of(file.path());
            var attr = attributes(leaf).readAttributes();
            if (!attr.isRegularFile()) throw new IOException();
            // Check the file itself, not just permission to rename in its parent.
            try (var ignored = dir.newByteChannel(leaf, Set.of(WRITE, NOFOLLOW_LINKS))) {
                attributes.put(file.path(), attr);
            }
        }
    }

    private PosixFileAttributeView attributes(Path name) {
        return dir.getFileAttributeView(name, PosixFileAttributeView.class, NOFOLLOW_LINKS);
    }

    private void requireCurrent(Source expected) throws IOException {
        if (!MountedFiles.read(dir, List.of(expected.path())).getFirst().equals(expected)) throw new IOException();
    }

    private void replace(Source expected, Source next) throws IOException {
        var leaf = Path.of(next.path());
        var temp = Path.of(".studio-" + UUID.randomUUID());
        var attr = attributes.get(next.path());
        var privateFile = PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"));
        var channel = dir.newByteChannel(temp, Set.of(CREATE_NEW, WRITE, NOFOLLOW_LINKS), privateFile);
        boolean moved = false;
        try {
            try (channel) {
                var bytes = ByteBuffer.wrap(next.text().getBytes(UTF_8));
                while (bytes.hasRemaining()) channel.write(bytes);
                ((FileChannel) channel).force(true);
            }
            var view = attributes(temp);
            var created = view.readAttributes();
            if (!created.owner().equals(attr.owner()) || !created.group().equals(attr.group())) throw new IOException();
            view.setPermissions(attr.permissions());
            created = view.readAttributes();
            requireCurrent(expected);
            var current = attributes(leaf).readAttributes();
            if (!current.fileKey().equals(attr.fileKey()) || !current.permissions().equals(attr.permissions())
                    || !current.owner().equals(attr.owner()) || !current.group().equals(attr.group())) throw new IOException();
            dir.move(temp, dir, leaf);
            moved = true;
            attributes.put(next.path(), created);
        } finally {
            if (!moved) dir.deleteFile(temp);
        }
    }

    void write(Map<String, Source> before, List<Source> after, Runnable requireLease) throws IOException {
        for (var file : after) {
            requireLease.run();
            replace(before.get(file.path()), file);
            written.add(file);
            requireCurrent(file);
        }
    }

    boolean restore(Map<String, Source> before) {
        boolean restored = true;
        for (var file : written.reversed()) {
            try {
                var original = before.get(file.path());
                replace(file, original);
                requireCurrent(original);
            } catch (IOException e) {
                restored = false; // Leave the recovery point pending; never overwrite a third version.
            }
        }
        return restored;
    }
}
