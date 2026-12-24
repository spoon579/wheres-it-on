package com.spoon579.wheresiton;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.TreeMap;

/**
 * Shows the TV version of the site and does the few things a web page can't:
 * open other apps, switch the WireGuard VPN, and check which country the TV
 * appears to be in. Everything on screen comes from the site, so it can be
 * improved without installing this app again.
 */
public class MainActivity extends Activity {

    private static final String HOST = "wheres-it-on.robsofficetips.com";
    private static final String HOME = "https://" + HOST + "/tv/";
    private static final String WIREGUARD = "com.wireguard.android";
    private static final String CONTROL = "com.wireguard.android.permission.CONTROL_TUNNELS";
    private static final long STALE_MS = 6 * 60 * 60 * 1000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable retry = this::load;
    private WebView web;
    private boolean pageReady = false;   // our page is showing, rather than a message
    private boolean failed = false;
    private long loadedAt = 0;
    private int permissionAsk = 0;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(0x12, 0x34, 0x3a));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUseWideViewPort(true);          // the page is laid out 960 wide
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new Client());
        setContentView(web);
        web.requestFocus();
        load();
    }

    private void load() {
        handler.removeCallbacks(retry);
        failed = false;
        pageReady = false;
        loadedAt = SystemClock.elapsedRealtime();
        web.loadUrl(HOME);
    }

    /** Shows a message instead of the page, and tries again shortly. */
    private void message(String text) {
        failed = true;
        pageReady = false;
        web.loadDataWithBaseURL(null, "<meta name=viewport content='width=960'><body style='margin:0;height:100vh;display:grid;"
                + "place-content:center;text-align:center;background:#12343a;color:#eef4ee;font:22px sans-serif'>"
                + "<div style='max-width:640px'>" + text + "</div>", "text/html", "utf-8", null);
        handler.removeCallbacks(retry);
        handler.postDelayed(retry, 8000);
    }

    private class Client extends WebViewClient {
        /** Only our own site may be shown, because the page can open apps and switch the VPN. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if ("https".equals(u.getScheme()) && HOST.equals(u.getHost())) return false;
            if (request.isForMainFrame() && String.valueOf(u.getHost()).endsWith(".cloudflareaccess.com")) {
                message("The TV address isn't open yet.<br><br>In Cloudflare Access, add an application for "
                        + HOST + "/tv with a Bypass policy.");
            }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) message("Can't reach Where's It On?<br><br>Check the TV's internet connection. Trying again…");
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame()) message("Where's It On? returned an error (" + response.getStatusCode() + "). Trying again…");
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!failed && url != null && url.startsWith(HOME)) pageReady = true;
        }
    }

    // ---- The remote ----

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        // The page treats OK as Enter.
        if (e.getKeyCode() == KeyEvent.KEYCODE_DPAD_CENTER) {
            e = new KeyEvent(e.getDownTime(), e.getEventTime(), e.getAction(), KeyEvent.KEYCODE_ENTER, e.getRepeatCount());
        }
        return super.dispatchKeyEvent(e);
    }

    @Override
    public void onBackPressed() {
        if (pageReady) web.evaluateJavascript("window.onBack && onBack()", null);
        else finish();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        // After a long time away, start afresh so changes to the site are picked up.
        if (failed || SystemClock.elapsedRealtime() - loadedAt > STALE_MS) load();
    }

    @Override
    protected void onPause() {
        web.onPause();
        handler.removeCallbacks(retry);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        web.destroy();
        super.onDestroy();
    }

    private void answer(int n, String value) {
        handler.post(() -> {
            if (!isDestroyed()) web.evaluateJavascript("window.answer && answer(" + n + "," + JSONObject.quote(value) + ")", null);
        });
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        answer(permissionAsk, results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED ? "yes" : "no");
    }

    private boolean has(String pkg) {
        try {
            getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    private void tunnel(String action, String name) {
        Intent i = new Intent("com.wireguard.android.action." + action);
        i.setComponent(new ComponentName(WIREGUARD, WIREGUARD + ".model.TunnelManager$IntentReceiver"));
        i.putExtra("tunnel", name);
        i.addFlags(Intent.FLAG_RECEIVER_FOREGROUND | Intent.FLAG_INCLUDE_STOPPED_PACKAGES);
        sendBroadcast(i);
    }

    /** What the page can ask for. These run on a background thread. */
    private class Bridge {
        @JavascriptInterface
        public boolean installed(String pkg) {
            return has(pkg);
        }

        /** The apps that can be opened on this TV, as [{"pkg":…,"name":…}] in name order. */
        @JavascriptInterface
        public String apps() {
            PackageManager pm = getPackageManager();
            Map<String, String> found = new TreeMap<>();        // "name, then package" -> package
            Map<String, String> names = new TreeMap<>();
            for (String kind : new String[]{Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER}) {
                for (ResolveInfo r : pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(kind), 0)) {
                    String pkg = r.activityInfo.packageName;
                    if (pkg.equals(getPackageName()) || names.containsKey(pkg)) continue;
                    String name = String.valueOf(r.activityInfo.applicationInfo.loadLabel(pm)).trim();
                    names.put(pkg, name);
                    found.put(name.toLowerCase() + "\n" + pkg, pkg);
                }
            }
            JSONArray out = new JSONArray();
            try {
                for (String pkg : found.values()) out.put(new JSONObject().put("pkg", pkg).put("name", names.get(pkg)));
            } catch (org.json.JSONException e) {
                // Can't happen with plain text values.
            }
            return out.toString();
        }

        /** Searches the Play Store by name, for an app whose package isn't known. */
        @JavascriptInterface
        public void find(String name) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://search?c=apps&q=" + Uri.encode(name))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception e) {
                // No Play Store on this device.
            }
        }

        /** Opens an app, at a link if one is given and the app accepts it. */
        @JavascriptInterface
        public String open(String pkg, String link) {
            if (link != null && !link.isEmpty()) {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(link));
                    i.setPackage(pkg);
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (pkg.startsWith("com.netflix.")) i.putExtra("source", "30");   // Netflix ignores links without this
                    startActivity(i);
                    return "ok";
                } catch (Exception e) {
                    // Not a link this app takes, so just open the app.
                }
            }
            try {
                Intent i = getPackageManager().getLeanbackLaunchIntentForPackage(pkg);
                if (i == null) i = getPackageManager().getLaunchIntentForPackage(pkg);
                if (i == null) return "missing";
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
                return "ok";
            } catch (Exception e) {
                return "failed";
            }
        }

        @JavascriptInterface
        public void store(String pkg) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + pkg)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception e) {
                // No Play Store on this device.
            }
        }

        @JavascriptInterface
        public String vpnReady() {
            if (!has(WIREGUARD)) return "no-app";
            try {
                getPackageManager().getPermissionInfo(CONTROL, 0);
            } catch (PackageManager.NameNotFoundException e) {
                return "ok";                 // older WireGuard versions only use their own setting
            }
            return checkSelfPermission(CONTROL) == PackageManager.PERMISSION_GRANTED ? "ok" : "no-permission";
        }

        @JavascriptInterface
        public void askVpn(int n) {
            handler.post(() -> {
                permissionAsk = n;
                requestPermissions(new String[]{CONTROL}, 1);
            });
        }

        @JavascriptInterface
        public void vpnUp(String name) {
            tunnel("SET_TUNNEL_UP", name);
        }

        @JavascriptInterface
        public void vpnDown(String name) {
            tunnel("SET_TUNNEL_DOWN", name);
        }

        /** Answers with the country the TV appears to be in, over a new connection each time. */
        @JavascriptInterface
        public void where(int n) {
            new Thread(() -> {
                String country = "";
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(HOME + "api/where").openConnection();
                    c.setConnectTimeout(4000);
                    c.setReadTimeout(4000);
                    c.setUseCaches(false);
                    c.setInstanceFollowRedirects(false);
                    c.setRequestProperty("Connection", "close");
                    if (c.getResponseCode() == 200) {
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        try (InputStream in = c.getInputStream()) {
                            byte[] b = new byte[1024];
                            for (int k; (k = in.read(b)) > 0 && out.size() < 4096; ) out.write(b, 0, k);
                        }
                        country = new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8)).optString("country");
                    }
                } catch (Exception e) {
                    // Offline for a moment, which is normal while the VPN switches.
                } finally {
                    if (c != null) c.disconnect();
                }
                answer(n, country);
            }).start();
        }

        @JavascriptInterface
        public void exit() {
            handler.post(MainActivity.this::finish);
        }
    }
}
