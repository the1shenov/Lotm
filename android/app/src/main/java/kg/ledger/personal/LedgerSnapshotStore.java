package kg.ledger.personal;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Iterator;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Pure-Java atomic profile snapshot engine with revision CAS and SHA-256 read-back verification.
 * Designed for direct JUnit testing on JVM as well as Android AtomicFile execution.
 */
public final class LedgerSnapshotStore {
    public static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final int MAX_WRAPPER_OVERHEAD = 2 * 1024 * 1024;
    private static final int MAX_ENVELOPE_BYTES = MAX_BYTES + MAX_WRAPPER_OVERHEAD;

    public interface ByteStorage {
        File getBaseFile();
        byte[] readFully() throws IOException;
        void writeAtomically(byte[] bytes) throws IOException;
    }

    public static final class Snapshot {
        public final int revision;
        public final String payload;

        public Snapshot(int revision, String payload) {
            this.revision = revision;
            this.payload = payload;
        }
    }

    public static final class StaleRevisionException extends IOException {
        public StaleRevisionException(String message) {
            super(message);
        }
    }

    public static final class InvalidSnapshotException extends IllegalArgumentException {
        public InvalidSnapshotException(String message) {
            super(message);
        }
    }

    private final ByteStorage storage;

    public LedgerSnapshotStore(ByteStorage storage) {
        this.storage = storage;
    }

    /**
     * JVM-only helper (java.nio.file is used here; never invoked on Android runtime paths).
     * Replaces dst with src, preferring an atomic move, falling back to File.renameTo.
     */
    private static void moveReplacing(File src, File dst) throws IOException {
        Throwable failure;
        try {
            try {
                Files.move(
                    src.toPath(),
                    dst.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE
                );
            } catch (AtomicMoveNotSupportedException ex) {
                Files.move(src.toPath(), dst.toPath(), StandardCopyOption.REPLACE_EXISTING);
            }
            return;
        } catch (IOException | RuntimeException ex) {
            failure = ex;
        }
        if (src.renameTo(dst)) {
            return;
        }
        throw new IOException("Atomic rename failed", failure);
    }

    public static ByteStorage createJvmStorage(File baseFile) {
        return new ByteStorage() {
            @Override
            public File getBaseFile() {
                return baseFile;
            }

            @Override
            public byte[] readFully() throws IOException {
                if (!baseFile.exists()) {
                    throw new FileNotFoundException(baseFile.getAbsolutePath());
                }
                return Files.readAllBytes(baseFile.toPath());
            }

            @Override
            public void writeAtomically(byte[] bytes) throws IOException {
                File parent = baseFile.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    throw new IOException("Unable to create parent directory");
                }
                File tmp = new File(baseFile.getPath() + ".new");
                try (FileOutputStream out = new FileOutputStream(tmp)) {
                    out.write(bytes);
                    out.getFD().sync();
                } catch (IOException ex) {
                    tmp.delete();
                    throw ex;
                }
                try {
                    moveReplacing(tmp, baseFile);
                } catch (IOException ex) {
                    tmp.delete();
                    throw ex;
                }
            }
        };
    }

    public static boolean isAllowedProfileKey(String key) {
        if (key == null) return false;
        return key.equals("pf_data_v2")
            || key.equals("pf_data_v1")
            || key.equals("pf_demo_data")
            || key.equals("pf_demo_active")
            || key.matches("pf_corrupted_backup_[0-9]{1,22}");
    }

    public static boolean isValidExportFilename(String name) {
        if (name == null || name.isEmpty() || name.length() > 100) return false;
        if (name.startsWith(".") || name.contains("..")) return false;
        return name.matches("[A-Za-z0-9][A-Za-z0-9_.-]{0,99}");
    }

    public static void validateProfiles(JSONObject profiles) throws JSONException {
        for (Iterator<String> it = profiles.keys(); it.hasNext();) {
            String key = it.next();
            if (!isAllowedProfileKey(key) || !(profiles.get(key) instanceof String)) {
                throw new JSONException("invalid profile value");
            }
        }
    }

    private static byte[] sha256(byte[] input) throws IOException {
        try {
            return MessageDigest.getInstance("SHA-256").digest(input);
        } catch (NoSuchAlgorithmException ex) {
            throw new IOException("SHA-256 unavailable", ex);
        }
    }

    private static JSONObject emptyEnvelope() throws JSONException {
        return new JSONObject()
            .put("format", 1)
            .put("revision", 0)
            .put("profiles", new JSONObject());
    }

    private static JSONObject parseEnvelope(byte[] data) throws IOException, JSONException {
        if (data == null || data.length == 0 || data.length > MAX_ENVELOPE_BYTES) {
            throw new IOException("invalid snapshot length");
        }
        JSONObject obj = new JSONObject(new String(data, StandardCharsets.UTF_8));
        if (obj.getInt("format") != 1 || obj.getInt("revision") < 1) {
            throw new JSONException("unknown profile format");
        }
        validateProfiles(obj.getJSONObject("profiles"));
        return obj;
    }

    /** Bounded read without java.nio.file (safe on all Android API levels). */
    private static byte[] readFileBounded(File file) throws IOException {
        long length = file.length();
        if (length <= 0 || length > MAX_ENVELOPE_BYTES) {
            throw new IOException("invalid snapshot length");
        }
        byte[] buffer = new byte[(int) length];
        try (FileInputStream in = new FileInputStream(file)) {
            int offset = 0;
            while (offset < buffer.length) {
                int read = in.read(buffer, offset, buffer.length - offset);
                if (read < 0) {
                    throw new IOException("snapshot truncated during read");
                }
                offset += read;
            }
            if (in.read() != -1) {
                throw new IOException("snapshot changed during read");
            }
        }
        return buffer;
    }

    /** Returns a validated envelope from an orphaned ".new" file, or null if it is unusable. */
    private static JSONObject tryReadPending(File pending) {
        try {
            if (!pending.isFile()) return null;
            return parseEnvelope(readFileBounded(pending));
        } catch (IOException | JSONException | RuntimeException ex) {
            return null;
        }
    }

    private JSONObject recoverMissingBase(FileNotFoundException cause) throws IOException, JSONException {
        File base = storage.getBaseFile();
        File backup = new File(base.getPath() + ".bak");
        File pending = new File(base.getPath() + ".new");

        // A leftover backup (or a base that exists but could not be opened) must never be
        // silently reset: surface the failure so no data is overwritten.
        if (base.exists() || backup.exists()) {
            throw cause;
        }

        if (pending.exists()) {
            JSONObject recovered = tryReadPending(pending);
            if (recovered != null) {
                // Crash happened after fsync but before rename: promote best-effort.
                // If promotion fails, the next atomic write rewrites ".new" and renames it anyway.
                if (!base.exists()) {
                    pending.renameTo(base);
                }
                return recovered;
            }
            // Orphaned, incomplete first write: discard it and start fresh.
            if (!pending.delete() && pending.exists()) {
                throw new IOException("unable to discard orphaned snapshot", cause);
            }
        }

        return emptyEnvelope();
    }

    private JSONObject readEnvelope() throws IOException, JSONException {
        byte[] data;
        try {
            data = storage.readFully();
        } catch (FileNotFoundException ex) {
            return recoverMissingBase(ex);
        }
        return parseEnvelope(data);
    }

    public Snapshot readSnapshot() throws IOException, JSONException {
        JSONObject current = readEnvelope();
        return new Snapshot(
            current.getInt("revision"),
            current.getJSONObject("profiles").toString()
        );
    }

    public int writeSnapshot(String payload, int expectedRevision) throws IOException, JSONException {
        if (payload == null || expectedRevision < 0 || expectedRevision == Integer.MAX_VALUE) {
            throw new InvalidSnapshotException("invalid snapshot parameters");
        }
        byte[] payloadBytes = payload.getBytes(StandardCharsets.UTF_8);
        if (payloadBytes.length > MAX_BYTES) {
            throw new InvalidSnapshotException("snapshot exceeds 32 MiB limit");
        }

        JSONObject existing = readEnvelope();
        if (existing.getInt("revision") != expectedRevision) {
            throw new StaleRevisionException("revision mismatch");
        }

        JSONObject values = new JSONObject(payload);
        validateProfiles(values);

        int nextRevision = expectedRevision + 1;
        JSONObject next = new JSONObject()
            .put("format", 1)
            .put("revision", nextRevision)
            .put("profiles", values);

        byte[] serialized = next.toString().getBytes(StandardCharsets.UTF_8);
        if (serialized.length > MAX_ENVELOPE_BYTES) {
            throw new InvalidSnapshotException("encoded snapshot exceeds storage limit");
        }
        byte[] expectedDigest = sha256(serialized);

        storage.writeAtomically(serialized);

        // Verify disk write via SHA-256 byte equality (avoids redundant full JSON re-parsing)
        byte[] committed = storage.readFully();
        if (committed.length != serialized.length || !Arrays.equals(sha256(committed), expectedDigest)) {
            throw new IOException("commit did not verify");
        }

        return nextRevision;
    }
}
