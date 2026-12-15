package kg.ledger.personal;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.util.AtomicFile;
import android.view.View;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Private atomic profile snapshots, SAF export on background thread, FLAG_SECURE & theme sync. */
@CapacitorPlugin(name = "LedgerNative")
public class LedgerNativePlugin extends Plugin {
    static final String PREFS_NAME = "ledger_prefs";
    static final String PREF_PRIVACY_SCREEN = "privacy_screen";
    static final String PREF_THEME = "theme";

    private static final Object STORE_LOCK = new Object();
    private static final ExecutorService IO_EXECUTOR = Executors.newSingleThreadExecutor();

    private LedgerSnapshotStore snapshotStore() {
        AtomicFile atomicFile = new AtomicFile(
            new File(getContext().getNoBackupFilesDir(), "ledger-profiles-v1.json")
        );
        return new LedgerSnapshotStore(new LedgerSnapshotStore.ByteStorage() {
            @Override
            public File getBaseFile() {
                return atomicFile.getBaseFile();
            }

            @Override
            public byte[] readFully() throws IOException {
                return atomicFile.readFully();
            }

            @Override
            public void writeAtomically(byte[] bytes) throws IOException {
                FileOutputStream out = null;
                try {
                    out = atomicFile.startWrite();
                    out.write(bytes);
                    out.getFD().sync();
                    atomicFile.finishWrite(out);
                    out = null;
                } catch (IOException ex) {
                    if (out != null) atomicFile.failWrite(out);
                    throw ex;
                }
            }
        });
    }

    @PluginMethod
    public void readProfiles(PluginCall call) {
        synchronized (STORE_LOCK) {
            try {
                LedgerSnapshotStore.Snapshot current = snapshotStore().readSnapshot();
                JSObject result = new JSObject();
                result.put("revision", current.revision);
                result.put("payload", current.payload);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Не удалось прочитать внутреннее хранилище. Исходный файл не изменён.", "READ_FAILED");
            }
        }
    }

    @PluginMethod
    public void writeProfiles(PluginCall call) {
        String payload = call.getString("payload");
        Integer expected = call.getInt("revision");
        if (payload == null || expected == null || expected < 0 || expected == Integer.MAX_VALUE) {
            call.reject("Внутреннее хранилище превышает лимит или недопустимо.", "INVALID_SNAPSHOT");
            return;
        }
        synchronized (STORE_LOCK) {
            try {
                int nextRevision = snapshotStore().writeSnapshot(payload, expected);
                JSObject result = new JSObject();
                result.put("revision", nextRevision);
                call.resolve(result);
            } catch (LedgerSnapshotStore.InvalidSnapshotException error) {
                call.reject("Внутреннее хранилище превышает лимит или недопустимо.", "INVALID_SNAPSHOT");
            } catch (LedgerSnapshotStore.StaleRevisionException error) {
                call.reject("Данные изменились. Перезапустите Ledger и повторите действие.", "STALE_REVISION");
            } catch (Exception error) {
                call.reject("Не удалось подтвердить сохранение. Перезапустите Ledger.", "WRITE_FAILED");
            }
        }
    }

    @PluginMethod
    public void saveDocument(PluginCall call) {
        String mime = call.getString("mimeType");
        String name = call.getString("filename");
        String content = call.getString("text");
        if ((!"application/json".equals(mime) && !"text/csv".equals(mime))
            || !LedgerSnapshotStore.isValidExportFilename(name)
            || content == null
            || content.getBytes(StandardCharsets.UTF_8).length > LedgerSnapshotStore.MAX_BYTES) {
            call.reject("Не удалось подготовить файл для экспорта.", "INVALID_DOCUMENT");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        intent.setType(mime);
        try {
            startActivityForResult(call, intent, "documentCreated");
        } catch (Exception error) {
            call.reject("Системный выбор места сохранения недоступен.", "PICKER_FAILED");
        }
    }

    @ActivityCallback
    private void documentCreated(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        boolean selected = result.getResultCode() == Activity.RESULT_OK && uri != null;
        if (!selected) {
            JSObject answer = new JSObject();
            answer.put("saved", false);
            call.resolve(answer);
            return;
        }
        final Context appContext = getContext().getApplicationContext();
        final String text = call.getString("text", "");
        IO_EXECUTOR.execute(() -> {
            boolean written = false;
            try (OutputStream out = appContext.getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("destination unavailable");
                out.write(text.getBytes(StandardCharsets.UTF_8));
                out.flush();
                written = true;
            } catch (Exception error) {
                call.reject("Не удалось записать выбранный файл.", "EXPORT_FAILED");
                return;
            }
            if (written) {
                JSObject answer = new JSObject();
                answer.put("saved", true);
                call.resolve(answer);
            }
        });
    }

    @PluginMethod
    public void setScreenPrivacy(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Окно приложения недоступно для изменения защиты экрана.", "NO_ACTIVITY");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                if (enabled) {
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                } else {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                }
                boolean actual = (activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit().putBoolean(PREF_PRIVACY_SCREEN, actual).apply();
                JSObject res = new JSObject();
                res.put("enabled", actual);
                call.resolve(res);
            } catch (Exception error) {
                call.reject("Не удалось изменить защиту экрана.", "PRIVACY_FAILED");
            }
        });
    }

    @PluginMethod
    public void setSystemBarsTheme(PluginCall call) {
        String theme = "light".equals(call.getString("theme")) ? "light" : "dark";
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(PREF_THEME, theme).apply();

        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                boolean isLight = "light".equals(theme);
                int bgColor = isLight ? Color.rgb(242, 243, 247) : Color.rgb(11, 11, 13);
                View root = activity.findViewById(android.R.id.content);
                if (root != null) {
                    root.setBackgroundColor(bgColor);
                    WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(activity.getWindow(), root);
                    if (controller != null) {
                        controller.setAppearanceLightStatusBars(isLight);
                        controller.setAppearanceLightNavigationBars(isLight);
                    }
                }
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().setBackgroundColor(bgColor);
                }
                call.resolve();
            });
        } else {
            call.resolve();
        }
    }

    @PluginMethod
    public void minimize(PluginCall call) {
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                activity.moveTaskToBack(true);
                call.resolve();
            });
        } else {
            call.resolve();
        }
    }
}
