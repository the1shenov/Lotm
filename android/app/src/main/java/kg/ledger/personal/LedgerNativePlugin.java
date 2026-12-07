package kg.ledger.personal;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.AtomicFile;
import androidx.activity.result.ActivityResult;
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
import java.util.Iterator;
import org.json.JSONException;
import org.json.JSONObject;

/** Private, atomic profile snapshots and Android's Storage Access Framework. */
@CapacitorPlugin(name = "LedgerNative")
public class LedgerNativePlugin extends Plugin {
    private static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final Object STORE_LOCK = new Object();

    private AtomicFile profiles() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "ledger-profiles-v1.json"));
    }

    private static JSONObject read(AtomicFile path) throws IOException, JSONException {
        try {
            byte[] data = path.readFully();
            if (data.length == 0 || data.length > MAX_BYTES + 1024) {
                throw new IOException("invalid snapshot length");
            }
            JSONObject obj = new JSONObject(new String(data, StandardCharsets.UTF_8));
            if (obj.getInt("format") != 1 || obj.getInt("revision") < 1) {
                throw new JSONException("unknown profile format");
            }
            validate(obj.getJSONObject("profiles"));
            return obj;
        } catch (FileNotFoundException ex) {
            File base = path.getBaseFile();
            if (base.exists() || new File(base.getPath() + ".bak").exists() || new File(base.getPath() + ".new").exists()) throw ex;
            return new JSONObject().put("format", 1).put("revision", 0).put("profiles", new JSONObject());
        }
    }

    private static void validate(JSONObject profiles) throws JSONException {
        for (Iterator<String> it = profiles.keys(); it.hasNext();) {
            String key = it.next();
            boolean known = key.equals("pf_data_v2") || key.equals("pf_data_v1")
                || key.equals("pf_demo_data") || key.equals("pf_demo_active")
                || key.matches("pf_corrupted_backup_[0-9]{1,22}");
            if (!known || !(profiles.get(key) instanceof String)) throw new JSONException("invalid profile value");
        }
    }

    @PluginMethod
    public void readProfiles(PluginCall call) {
        synchronized (STORE_LOCK) {
            try {
                JSONObject current = read(profiles());
                JSObject result = new JSObject();
                result.put("revision", current.getInt("revision"));
                result.put("payload", current.getJSONObject("profiles").toString());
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
        if (payload == null || expected == null || expected < 0 || expected == Integer.MAX_VALUE
            || payload.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
            call.reject("Внутреннее хранилище превышает лимит или недопустимо.", "INVALID_SNAPSHOT");
            return;
        }
        synchronized (STORE_LOCK) {
            AtomicFile path = profiles();
            FileOutputStream out = null;
            try {
                JSONObject existing = read(path);
                if (existing.getInt("revision") != expected) {
                    call.reject("Данные изменились. Перезапустите Ledger и повторите действие.", "STALE_REVISION");
                    return;
                }
                JSONObject values = new JSONObject(payload);
                validate(values);
                JSONObject next = new JSONObject().put("format", 1).put("revision", expected + 1).put("profiles", values);
                out = path.startWrite();
                out.write(next.toString().getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
                path.finishWrite(out);
                out = null;
                JSONObject committed = read(path);
                if (committed.getInt("revision") != expected + 1 ||
                    !committed.getJSONObject("profiles").toString().equals(values.toString())) {
                    throw new IOException("commit did not verify");
                }
                JSObject result = new JSObject();
                result.put("revision", expected + 1);
                call.resolve(result);
            } catch (Exception error) {
                if (out != null) path.failWrite(out);
                call.reject("Не удалось подтвердить сохранение. Перезапустите Ledger.", "WRITE_FAILED");
            }
        }
    }

    @PluginMethod
    public void saveDocument(PluginCall call) {
        String mime = call.getString("mimeType");
        String name = call.getString("filename");
        String content = call.getString("text");
        if ((! "application/json".equals(mime) && !"text/csv".equals(mime)) ||
             name == null || !name.matches("[A-Za-z0-9_.-]{1,100}") || content == null ||
             content.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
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
        if (selected) {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("destination unavailable");
                out.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            } catch (Exception error) {
                call.reject("Не удалось записать выбранный файл.", "EXPORT_FAILED");
                return;
            }
        }
        JSObject answer = new JSObject();
        answer.put("saved", selected);
        call.resolve(answer);
    }

    @PluginMethod
    public void minimize(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            getActivity().moveTaskToBack(true);
            call.resolve();
        });
    }
}
