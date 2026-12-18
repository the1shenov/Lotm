package kg.ledger.personal;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class LedgerSnapshotStoreTest {
    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    @Test
    public void emptyStoreReturnsRevisionZero() throws Exception {
        File file = new File(tempFolder.getRoot(), "ledger-profiles-v1.json");
        LedgerSnapshotStore store = new LedgerSnapshotStore(LedgerSnapshotStore.createJvmStorage(file));

        LedgerSnapshotStore.Snapshot snap = store.readSnapshot();
        assertEquals(0, snap.revision);
        assertEquals("{}", snap.payload);
    }

    @Test
    public void writesAndVerifiesSnapshotWithMonotonicRevision() throws Exception {
        File file = new File(tempFolder.getRoot(), "ledger-profiles-v1.json");
        LedgerSnapshotStore store = new LedgerSnapshotStore(LedgerSnapshotStore.createJvmStorage(file));

        JSONObject payload = new JSONObject().put("pf_data_v2", "{\"schemaVersion\":2,\"accounts\":[]}");
        int rev1 = store.writeSnapshot(payload.toString(), 0);
        assertEquals(1, rev1);

        LedgerSnapshotStore.Snapshot readBack = store.readSnapshot();
        assertEquals(1, readBack.revision);
        assertEquals(payload.getString("pf_data_v2"), new JSONObject(readBack.payload).getString("pf_data_v2"));
    }

    @Test
    public void rejectsStaleRevisionConflict() throws Exception {
        File file = new File(tempFolder.getRoot(), "ledger-profiles-v1.json");
        LedgerSnapshotStore store = new LedgerSnapshotStore(LedgerSnapshotStore.createJvmStorage(file));

        store.writeSnapshot("{\"pf_data_v2\":\"first\"}", 0);
        try {
            store.writeSnapshot("{\"pf_data_v2\":\"stale\"}", 0);
            fail("Expected StaleRevisionException");
        } catch (LedgerSnapshotStore.StaleRevisionException expected) {
            // Expected conflict
        }
    }

    @Test
    public void rejectsDisallowedKeysAndNonStringValues() throws Exception {
        File file = new File(tempFolder.getRoot(), "ledger-profiles-v1.json");
        LedgerSnapshotStore store = new LedgerSnapshotStore(LedgerSnapshotStore.createJvmStorage(file));

        try {
            store.writeSnapshot("{\"arbitrary_key\":\"bad\"}", 0);
            fail("Expected JSONException for disallowed key");
        } catch (JSONException expected) {
            // Expected
        }

        try {
            store.writeSnapshot("{\"pf_data_v2\":123}", 0);
            fail("Expected JSONException for non-string value");
        } catch (JSONException expected) {
            // Expected
        }

        assertTrue(LedgerSnapshotStore.isAllowedProfileKey("pf_corrupted_backup_1700000000000"));
        assertFalse(LedgerSnapshotStore.isAllowedProfileKey("pf_corrupted_backup_abc"));
    }

    @Test
    public void refusesFreshResetWhenLeftoverBackupFileExists() throws Exception {
        File file = new File(tempFolder.getRoot(), "ledger-profiles-v1.json");
        File bak = new File(file.getPath() + ".bak");
        Files.write(bak.toPath(), "partial".getBytes(StandardCharsets.UTF_8));
        LedgerSnapshotStore store = new LedgerSnapshotStore(LedgerSnapshotStore.createJvmStorage(file));

        try {
            store.readSnapshot();
            fail("Expected FileNotFoundException when .bak exists without primary file");
        } catch (FileNotFoundException expected) {
            // Expected safety block
        }
    }

    @Test
    public void recoversCleanlyWhenOrphanedCorruptPendingFileExistsWithoutBase() throws Exception {
        File file = new File(tempFolder.getRoot(), "ledger-profiles-v1.json");
        File pending = new File(file.getPath() + ".new");
        Files.write(pending.toPath(), "{\"partial\":".getBytes(StandardCharsets.UTF_8));
        LedgerSnapshotStore store = new LedgerSnapshotStore(LedgerSnapshotStore.createJvmStorage(file));

        LedgerSnapshotStore.Snapshot snap = store.readSnapshot();
        assertEquals(0, snap.revision);
        assertEquals("{}", snap.payload);
        assertFalse(pending.exists());
    }

    @Test
    public void promotesValidOrphanedPendingFileWhenBaseMissing() throws Exception {
        File file = new File(tempFolder.getRoot(), "ledger-profiles-v1.json");
        File pending = new File(file.getPath() + ".new");
        JSONObject envelope = new JSONObject()
            .put("format", 1)
            .put("revision", 1)
            .put("profiles", new JSONObject().put("pf_data_v2", "{\"schemaVersion\":2}"));
        Files.write(pending.toPath(), envelope.toString().getBytes(StandardCharsets.UTF_8));
        LedgerSnapshotStore store = new LedgerSnapshotStore(LedgerSnapshotStore.createJvmStorage(file));

        LedgerSnapshotStore.Snapshot snap = store.readSnapshot();
        assertEquals(1, snap.revision);
        assertEquals("{\"schemaVersion\":2}", new JSONObject(snap.payload).getString("pf_data_v2"));
        assertTrue(file.exists());
    }

    @Test
    public void detectsReadBackCorruptionViaSha256() throws Exception {
        File file = new File(tempFolder.getRoot(), "ledger-profiles-v1.json");
        LedgerSnapshotStore store = new LedgerSnapshotStore(new LedgerSnapshotStore.ByteStorage() {
            private byte[] written;

            @Override
            public File getBaseFile() {
                return file;
            }

            @Override
            public byte[] readFully() throws IOException {
                if (written == null) throw new FileNotFoundException();
                byte[] corrupted = written.clone();
                corrupted[0] ^= 0x01;
                return corrupted;
            }

            @Override
            public void writeAtomically(byte[] bytes) {
                written = bytes.clone();
            }
        });

        try {
            store.writeSnapshot("{\"pf_data_v2\":\"ok\"}", 0);
            fail("Expected IOException when read-back bytes mismatch");
        } catch (IOException expected) {
            assertTrue(expected.getMessage().contains("verify"));
        }
    }

    @Test
    public void validatesExportFilenamesStrictly() {
        assertTrue(LedgerSnapshotStore.isValidExportFilename("ledger-backup-2026-12-15.json"));
        assertTrue(LedgerSnapshotStore.isValidExportFilename("personal-finance_2026.csv"));
        assertFalse(LedgerSnapshotStore.isValidExportFilename("."));
        assertFalse(LedgerSnapshotStore.isValidExportFilename(".."));
        assertFalse(LedgerSnapshotStore.isValidExportFilename(".hidden.json"));
        assertFalse(LedgerSnapshotStore.isValidExportFilename("a..b.json"));
        assertFalse(LedgerSnapshotStore.isValidExportFilename("../escape.json"));
        assertFalse(LedgerSnapshotStore.isValidExportFilename(""));
    }
}
