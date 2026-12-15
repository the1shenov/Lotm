package kg.ledger.personal;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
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
                if (!tmp.renameTo(baseFile)) {
                    tmp.delete();
                    throw new IOException("Atomic rename failed");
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

    private JSONObject readEnvelope() throws IOException, JSONException {
        try {
            byte[] data = storage.readFully();
            if (data.length == 0 || data.length > MAX_BYTES + MAX_WRAPPER_OVERHEAD) {
                throw new IOException("invalid snapshot length");
            }
            JSONObject obj = new JSONObject(new String(data, StandardCharsets.UTF_8));
            if (obj.getInt("format") != 1 || obj.getInt("revision") < 1) {
                throw new JSONException("unknown profile format");
            }
            validateProfiles(obj.getJSONObject("profiles"));
            return obj;
        } catch (FileNotFoundException ex) {
            File base = storage.getBaseFile();
            if (base.exists()
                || new File(base.getPath() + ".bak").exists()
                || new File(base.getPath() + ".new").exists()) {
                throw ex;
            }
            return new JSONObject()
                .put("format", 1)
                .put("revision", 0)
                .put("profiles", new JSONObject());
        }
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
        if (serialized.length > MAX_BYTES + MAX_WRAPPER_OVERHEAD) {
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
