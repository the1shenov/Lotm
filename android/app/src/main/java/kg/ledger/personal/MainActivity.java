package kg.ledger.personal;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebSettings;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    @SuppressWarnings("deprecation")
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(LedgerNativePlugin.class);
        super.onCreate(savedInstanceState);

        applySavedScreenPrivacy();

        SharedPreferences prefs = getSharedPreferences(LedgerNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        boolean isLight = "light".equals(prefs.getString(LedgerNativePlugin.PREF_THEME, "dark"));
        int bgColor = isLight ? Color.rgb(242, 243, 247) : Color.rgb(11, 11, 13);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        View root = findViewById(android.R.id.content);
        root.setBackgroundColor(bgColor);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), root);
        if (controller != null) {
            controller.setAppearanceLightStatusBars(isLight);
            controller.setAppearanceLightNavigationBars(isLight);
        }
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            Insets safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            view.setPadding(safe.left, safe.top, safe.right, Math.max(safe.bottom, ime.bottom));
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(root);

        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(bgColor);
            WebSettings settings = getBridge().getWebView().getSettings();
            settings.setAllowFileAccess(false);
            settings.setAllowFileAccessFromFileURLs(false);
            settings.setAllowUniversalAccessFromFileURLs(false);
            settings.setGeolocationEnabled(false);
            settings.setSaveFormData(false);
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null || getBridge().getWebView() == null) moveTaskToBack(true);
                else getBridge().triggerWindowJSEvent("ledgerAndroidBack");
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        applySavedScreenPrivacy();
    }

    private void applySavedScreenPrivacy() {
        SharedPreferences prefs = getSharedPreferences(LedgerNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        boolean privacyScreen = prefs.getBoolean(LedgerNativePlugin.PREF_PRIVACY_SCREEN, true);
        if (privacyScreen) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }
}
