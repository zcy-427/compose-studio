package studio.compose.workspace;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.Channels;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.*;
import java.text.Normalizer;
import java.time.Instant;
import java.util.*;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

/** Resolve each component against a held directory, including on the second (open) request. */
final class MountedFiles {
    record Folder(String path, String key, List<String> names, Instant modified) {}
    record Scan(List<Folder> folders, boolean incomplete) {}
    record Source(String path, String text, String diskRevision) {}

    // Line references are valid only for the exact bytes opened, even after an
    // external editor preserves the size and modification time of a file.
    static String revision(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
    private static final int MIB = 1024 * 1024;
    private static final Set<String> RESERVED = Set.of(
        "data", "database", "pgdata", "credentials", "volume", "volumes", "backup", "backups", "node_modules");

    private static boolean safe(String name) {
        return name != null && !name.isBlank() && !name.startsWith(".")
            && !name.matches("(?s).*[\\\\/:\\p{Cntrl}].*");
    }

    private static boolean directory(String name) {
        return safe(name) && !RESERVED.contains(name.toLowerCase(Locale.ROOT));
    }

    private static boolean yaml(String name) {
        return safe(name) && name.matches("(?i).+\\.ya?ml");
    }

    private static SecureDirectoryStream<Path> root(Path path) throws IOException {
        try (var parent = Files.newDirectoryStream(path.getParent())) {
            if (parent instanceof SecureDirectoryStream<Path> dir)
                return dir.newDirectoryStream(path.getFileName(), NOFOLLOW_LINKS);
            throw new IOException();
        }
    }

    private static String identity(SecureDirectoryStream<Path> dir) throws IOException {
        Object key = dir.getFileAttributeView(BasicFileAttributeView.class).readAttributes().fileKey();
        if (key == null) throw new IOException();
        return key.toString();
    }

    private static BasicFileAttributes attributes(SecureDirectoryStream<Path> dir, Path name) throws IOException {
        return dir.getFileAttributeView(name, BasicFileAttributeView.class, NOFOLLOW_LINKS).readAttributes();
    }

    static Scan discover(Path path) throws IOException {
        try (var dir = root(path)) {
            var folders = new ArrayList<Folder>();
            boolean complete = walk(dir, "", 0, folders);
            return new Scan(folders, !complete);
        }
    }

    private static boolean walk(SecureDirectoryStream<Path> dir, String path, int depth, List<Folder> folders)
            throws IOException {
        var names = new ArrayList<String>();
        Instant modified = Instant.MIN;
        boolean complete = true;
        for (Path child : dir) {
            Path leaf = child.getFileName();
            String name = leaf.toString();
            if (!directory(name)) continue;
            try {
                var attrs = attributes(dir, leaf);
                if (attrs.isDirectory()) {
                    String relative = path.isEmpty() ? name : path + "/" + name;
                    if (depth >= 64 || relative.getBytes(StandardCharsets.UTF_8).length > 2048) {
                        complete = false;
                        continue;
                    }
                    try (var nested = dir.newDirectoryStream(leaf, NOFOLLOW_LINKS)) {
                        complete &= walk(nested, relative, depth + 1, folders);
                    }
                } else if (attrs.isRegularFile() && yaml(name)) {
                    names.add(name);
                    Instant time = attrs.lastModifiedTime().toInstant();
                    if (time.isAfter(modified)) modified = time;
                }
            } catch (IOException | DirectoryIteratorException ex) {
                complete = false;
            }
        }
        if (!names.isEmpty()) {
            names.sort(String::compareTo);
            folders.add(new Folder(path, identity(dir), names, modified));
        }
        return complete;
    }

    static void checkDirectory(Path path, String relative, String key) throws IOException {
        // Traverse and check the directory identity without opening any files.
        access(path, relative, key, RootController.Mode.RO, (dir, mode) -> null);
    }

    interface Operation<T> {
        T apply(SecureDirectoryStream<Path> dir, RootController.Mode mode) throws IOException;
    }

    static <T> T access(Path path, String relative, String key, RootController.Mode mode, Operation<T> op) throws IOException {
        try (var dir = root(path)) {
            return descend(dir, relative, key, mode, op);
        }
    }

    private static <T> T descend(SecureDirectoryStream<Path> dir, String relative, String key, RootController.Mode mode, Operation<T> op)
            throws IOException {
        if (!relative.isEmpty()) {
            String[] parts = relative.split("/", 2);
            if (!directory(parts[0])) throw new IOException();
            try (var nested = dir.newDirectoryStream(Path.of(parts[0]), NOFOLLOW_LINKS)) {
                return descend(nested, parts.length == 1 ? "" : parts[1], key, mode, op);
            }
        }
        if (!identity(dir).equals(key)) throw new IOException();
        return op.apply(dir, mode);
    }

    static List<Source> read(SecureDirectoryStream<Path> dir, List<String> names) throws IOException {
        return read(dir, names, false);
    }

    static List<Source> read(SecureDirectoryStream<Path> dir, List<String> names, boolean allowMissing) throws IOException {
        var sources = new ArrayList<Source>();
        var seen = new HashSet<String>();
        int remaining = 5 * MIB;
        for (String name : names) {
            if (!yaml(name) || !seen.add(Normalizer.normalize(name, Normalizer.Form.NFC).toLowerCase(Locale.ROOT)))
                throw new IOException();
            Path leaf = Path.of(name);
            BasicFileAttributes attrs;
            try {
                attrs = attributes(dir, leaf);
            } catch (NoSuchFileException e) {
                if (!allowMissing) throw e;
                sources.add(new Source(name, null, null));
                continue;
            }
            int limit = Math.min(MIB, remaining);
            if (!attrs.isRegularFile() || attrs.size() > limit) {
                if (allowMissing) throw new SaveConflicts.Blocked("TARGET_UNAVAILABLE", name);
                throw new IOException();
            }
            try (var channel = dir.newByteChannel(leaf, Set.of(StandardOpenOption.READ, NOFOLLOW_LINKS))) {
                byte[] bytes = Channels.newInputStream(channel).readNBytes(limit + 1);
                if (bytes.length > limit) throw new IOException();
                remaining -= bytes.length;
                String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
                if (text.indexOf(0) >= 0) throw new IOException();
                sources.add(new Source(name, text, revision(bytes)));
            }
        }
        return sources;
    }

    static void requireAbsent(SecureDirectoryStream<Path> dir, String name) throws IOException {
        if (!yaml(name)) throw new IOException();
        try {
            attributes(dir, Path.of(name));
            throw new SaveConflicts.Blocked("TARGET_EXISTS", name);
        } catch (NoSuchFileException absent) {
            // Never read the contents of a new or unregistered target.
        }
    }
}
