package kg.ledger.personal;

import android.app.Activity;
import android.content.ContentResolver;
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
import java.io.FileNotFoundException;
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

    private static final String MSG_READ_FAILED =
        "Не удалось прочитать внутреннее хранилище. Исходный файл не изменён.";
    private static final String MSG_INVALID_SNAPSHOT =
        "Внутреннее хранилище превышает лимит или недопустимо.";
    private static final String MSG_STALE_REVISION =
        "Данные изменились. Перезапустите Ledger и повторите действие.";
    private static final String MSG_WRITE_FAILED =
        "Не удалось подтвердить сохранение. Перезапустите Ledger.";
    private static final String MSG_EXPORT_FAILED = "Не удалось записать выбранный файл.";

    private static final Object STORE_LOCK = new Object();
    private static final ExecutorService IO_EXECUTOR = Executors.newSingleThreadExecutor();

    private static LedgerSnapshotStore snapshotStore(Context context) {
        AtomicFile atomicFile = new AtomicFile(
            new File(context.getNoBackupFilesDir(), "ledger-profiles-v1.json")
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

    private static void safeReject(PluginCall call, String message, String code) {
        try {
            call.reject(message, code);
        } catch (Throwable ignored) {
            // Bridge may already be torn down; never crash the process from a rejection.
        }
    }

    private static void safeResolve(PluginCall call, JSObject result, String failMessage, String failCode) {
        try {
            call.resolve(result);
        } catch (Throwable error) {
            safeReject(call, failMessage, failCode);
        }
    }

    @PluginMethod
    public void readProfiles(PluginCall call) {
        final Context appContext;
        try {
            appContext = getContext().getApplicationContext();
        } catch (Throwable error) {
            safeReject(call, MSG_READ_FAILED, "READ_FAILED");
            return;
        }
        try {
            IO_EXECUTOR.execute(() -> {
                synchronized (STORE_LOCK) {
                    JSObject result;
                    try {
                        LedgerSnapshotStore.Snapshot current = snapshotStore(appContext).readSnapshot();
                        result = new JSObject();
                        result.put("revision", current.revision);
                        result.put("payload", current.payload);
                    } catch (Throwable error) {
                        safeReject(call, MSG_READ_FAILED, "READ_FAILED");
                        return;
                    }
                    safeResolve(call, result, MSG_READ_FAILED, "READ_FAILED");
                }
            });
        } catch (Throwable error) {
            safeReject(call, MSG_READ_FAILED, "READ_FAILED");
        }
    }

    @PluginMethod
    public void writeProfiles(PluginCall call) {
        final String payload;
        final Integer expected;
        final Context appContext;
        try {
            payload = call.getString("payload");
            expected = call.getInt("revision");
            appContext = getContext().getApplicationContext();
        } catch (Throwable error) {
            safeReject(call, MSG_WRITE_FAILED, "WRITE_FAILED");
            return;
        }
        if (payload == null || expected == null || expected < 0 || expected == Integer.MAX_VALUE) {
            safeReject(call, MSG_INVALID_SNAPSHOT, "INVALID_SNAPSHOT");
            return;
        }
        final int expectedRevision = expected;
        try {
            IO_EXECUTOR.execute(() -> {
                synchronized (STORE_LOCK) {
                    JSObject result;
                    try {
                        int nextRevision = snapshotStore(appContext).writeSnapshot(payload, expectedRevision);
                        result = new JSObject();
                        result.put("revision", nextRevision);
                    } catch (LedgerSnapshotStore.InvalidSnapshotException error) {
                        safeReject(call, MSG_INVALID_SNAPSHOT, "INVALID_SNAPSHOT");
                        return;
                    } catch (LedgerSnapshotStore.StaleRevisionException error) {
                        safeReject(call, MSG_STALE_REVISION, "STALE_REVISION");
                        return;
                    } catch (Throwable error) {
                        safeReject(call, MSG_WRITE_FAILED, "WRITE_FAILED");
                        return;
                    }
                    safeResolve(call, result, MSG_WRITE_FAILED, "WRITE_FAILED");
                }
            });
        } catch (Throwable error) {
            safeReject(call, MSG_WRITE_FAILED, "WRITE_FAILED");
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

    /**
     * Opens the SAF destination with truncation ("wt"); falls back to "w" for
     * DocumentsProviders that reject or do not support the truncate mode.
     */
    private static OutputStream openExportStream(ContentResolver resolver, Uri uri) throws IOException {
        OutputStream out = null;
        try {
            out = resolver.openOutputStream(uri, "wt");
        } catch (FileNotFoundException | IllegalArgumentException | UnsupportedOperationException error) {
            out = null;
        }
        if (out == null) {
            out = resolver.openOutputStream(uri, "w");
        }
        if (out == null) {
            throw new IOException("destination unavailable");
        }
        return out;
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
        try {
            IO_EXECUTOR.execute(() -> {
                try (OutputStream out = openExportStream(appContext.getContentResolver(), uri)) {
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                } catch (Throwable error) {
                    safeReject(call, MSG_EXPORT_FAILED, "EXPORT_FAILED");
                    return;
                }
                JSObject answer = new JSObject();
                answer.put("saved", true);
                safeResolve(call, answer, MSG_EXPORT_FAILED, "EXPORT_FAILED");
            });
        } catch (Throwable error) {
            safeReject(call, MSG_EXPORT_FAILED, "EXPORT_FAILED");
        }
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
