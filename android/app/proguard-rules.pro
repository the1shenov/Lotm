# ProGuard / R8 rules for Ledger Android (Capacitor 7 + LedgerNativePlugin)

# Preserve Capacitor annotations, bridge, and custom plugins
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keep class com.getcapacitor.** { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}

# Preserve Ledger Activity & Native Plugin
-keep class kg.ledger.personal.MainActivity { *; }
-keep class kg.ledger.personal.LedgerNativePlugin { *; }
-keep class kg.ledger.personal.LedgerSnapshotStore { *; }
-keep class kg.ledger.personal.LedgerSnapshotStore$* { *; }

# Keep WebView JavascriptInterface methods
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
