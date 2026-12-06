package local.listpad.phone;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.net.InetAddress;

import local.verbtrainer.app.QrScanActivity;

public class MainActivity extends Activity {
    private static final int SCAN_PDF = 51;
    private static final String SERVICE = "_moonpage._tcp.";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView browser;
    private EditText address;
    private TextView error;
    private String origin;
    private NsdManager.DiscoveryListener discovery;
    private int attempt;
    private boolean automatic;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(20, 33, 54));
        getWindow().setNavigationBarColor(Color.rgb(20, 33, 54));
        showConnection("");
        reconnect();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void showConnection(String message) {
        boolean leavingBrowser = browser != null;
        destroyBrowser();
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setGravity(Gravity.CENTER_VERTICAL);
        form.setPadding(dp(24), dp(16), dp(24), dp(16));
        form.setBackgroundColor(Color.rgb(20, 33, 54));
        form.setFocusableInTouchMode(true);

        TextView title = new TextView(this);
        title.setText("Moonpage PDF");
        title.setTextSize(34);
        form.addView(title);

        TextView hint = new TextView(this);
        hint.setText("На компьютере откройте «Подключить телефон» и покажите QR.");
        hint.setTextSize(16);
        hint.setPadding(0, dp(8), 0, dp(10));
        form.addView(hint);

        Button scan = new Button(this);
        scan.setText("Сканировать QR");
        scan.setOnClickListener(view -> {
            cancelAttempt();
            startActivityForResult(new Intent(this, QrScanActivity.class).putExtra("pdf", true), SCAN_PDF);
        });
        form.addView(scan);

        if (prefs().contains("peer")) {
            Button find = new Button(this);
            find.setText("Найти мой компьютер");
            find.setOnClickListener(view -> reconnect());
            form.addView(find);
            Button forget = new Button(this);
            forget.setText("Забыть компьютер");
            forget.setOnClickListener(view -> {
                cancelAttempt();
                prefs().edit().remove("peer").remove("secret").remove("address").apply();
                showConnection("Для нового подключения отсканируйте QR на компьютере.");
            });
            form.addView(forget);
        }

        address = new EditText(this);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setSingleLine(true);
        address.setHint("192.168.1.10:8765");
        address.setText(prefs().getString("address", ""));
        address.setContentDescription("Адрес компьютера");
        address.setOnEditorActionListener((view, action, event) -> {
            if (event != null && event.getAction() != KeyEvent.ACTION_DOWN) return true;
            connect();
            return true;
        });
        form.addView(address, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52)));

        Button connectButton = new Button(this);
        connectButton.setText("Подключиться по адресу");
        connectButton.setOnClickListener(view -> connect());
        form.addView(connectButton);

        error = new TextView(this);
        error.setText(message);
        error.setTextColor(Color.rgb(255, 171, 171));
        form.addView(error);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.addView(form);
        setContentView(scroll);
        if (leavingBrowser) {
            getWindow().getDecorView().setSystemUiVisibility(0);
        }
        form.requestFocus();
    }

    private SharedPreferences prefs() {
        return getPreferences(MODE_PRIVATE);
    }

    private void reconnect() {
        String identity = prefs().getString("peer", null);
        String key = prefs().getString("secret", null);
        if (identity == null || key == null) return;
        cancelAttempt();
        int generation = attempt;
        error.setText("Ищем ваш компьютер в локальной сети…");
        String lastAddress = prefs().getString("address", "");
        if (!lastAddress.isEmpty()) {
            connectPaired(new PdfPairing(lastAddress, identity, key), false, generation, () -> discover(identity, key, generation));
        } else {
            discover(identity, key, generation);
        }
    }

    private void discover(String identity, String key, int generation) {
        if (generation != attempt || isFinishing()) return;
        NsdManager nsd = (NsdManager) getSystemService(NSD_SERVICE);
        if (nsd == null) { cannotFind(generation); return; }
        discovery = new NsdManager.DiscoveryListener() {
            private boolean resolving;
            @Override public void onDiscoveryStarted(String type) {}
            @Override public void onDiscoveryStopped(String type) {}
            @Override public void onStopDiscoveryFailed(String type, int code) {}
            @Override public void onServiceLost(NsdServiceInfo service) {}
            @Override public void onStartDiscoveryFailed(String type, int code) {
                runOnUiThread(() -> cannotFind(generation));
            }
            @Override public void onServiceFound(NsdServiceInfo service) {
                if (!service.getServiceName().equalsIgnoreCase("Moonpage-" + identity)) return;
                runOnUiThread(() -> {
                    if (generation != attempt || discovery == null || resolving) return;
                    resolving = true;
                    nsd.resolveService(service, new NsdManager.ResolveListener() {
                        @Override public void onResolveFailed(NsdServiceInfo info, int code) {
                            runOnUiThread(() -> { resolving = false; });
                        }
                        @Override public void onServiceResolved(NsdServiceInfo info) {
                            runOnUiThread(() -> {
                                resolving = false;
                                InetAddress address = info.getHost();
                                if (generation != attempt || address == null || !localHost(address.getHostAddress())) return;
                                stopDiscovery();
                                String endpoint = "http://" + address.getHostAddress() + ":" + info.getPort();
                                connectPaired(new PdfPairing(endpoint, identity, key), false, generation, () -> cannotFind(generation));
                            });
                        }
                    });
                });
            }
        };
        try {
            nsd.discoverServices(SERVICE, NsdManager.PROTOCOL_DNS_SD, discovery);
            handler.postDelayed(() -> {
                if (discovery != null && generation == attempt) cannotFind(generation);
            }, 9000);
        } catch (IllegalArgumentException | IllegalStateException error) {
            cannotFind(generation);
        }
    }

    private void cannotFind(int generation) {
        if (generation != attempt || isFinishing()) return;
        stopDiscovery();
        error.setText("Не удалось найти Moonpage. Проверьте Wi-Fi и доступ на компьютере.");
    }

    private void stopDiscovery() {
        if (discovery == null) return;
        NsdManager nsd = (NsdManager) getSystemService(NSD_SERVICE);
        try {
            if (nsd != null) nsd.stopServiceDiscovery(discovery);
        } catch (IllegalArgumentException ignored) {
        } finally {
            discovery = null;
        }
    }

    private void cancelAttempt() {
        attempt++;
        stopDiscovery();
    }

    private void connectPaired(PdfPairing connection, boolean newDevice, int generation, Runnable failed) {
        new Thread(() -> {
            try {
                String cookie = connection.login(newDevice);
                runOnUiThread(() -> {
                    if (generation != attempt || isFinishing() || isDestroyed()) return;
                    CookieManager.getInstance().setCookie(connection.origin, cookie, accepted -> {
                        if (generation != attempt || isFinishing() || isDestroyed()) return;
                        if (!accepted) { failed.run(); return; }
                        prefs().edit().putString("address", connection.origin)
                            .putString("peer", connection.identity).putString("secret", connection.key).apply();
                        automatic = true;
                        openWorkspace(connection.origin);
                    });
                });
            } catch (Exception offline) {
                runOnUiThread(() -> {
                    if (generation == attempt && !isFinishing() && !isDestroyed()) failed.run();
                });
            }
        }, "moonpage-pair").start();
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != SCAN_PDF || resultCode != RESULT_OK || data == null) return;
        PdfPairing connection = PdfPairing.fromQr(data.getStringExtra("sharedLink"));
        if (connection == null) return;
        cancelAttempt();
        error.setText("Сопрягаем телефон с компьютером…");
        connectPaired(connection, true, attempt, () -> error.setText("Не удалось подключиться. Обновите QR-код на компьютере."));
    }

    public static boolean localHost(String host) {
        if (host == null || !host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) return false;
        String[] parts = host.split("\\.");
        int[] octets = new int[4];
        for (int i = 0; i < parts.length; i++) {
            if (parts[i].length() > 1 && parts[i].startsWith("0")) return false;
            octets[i] = Integer.parseInt(parts[i]);
            if (octets[i] > 255) return false;
        }
        return octets[0] == 10 || octets[0] == 127
            || (octets[0] == 192 && octets[1] == 168)
            || (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31)
            || (octets[0] == 169 && octets[1] == 254);
    }

    private void connect() {
        String text = address.getText().toString().trim();
        Uri url = Uri.parse(text.contains("://") ? text : "http://" + text);
        String host = url.getHost();
        int port = url.getPort();
        if (!"http".equals(url.getScheme()) || !localHost(host) || url.getUserInfo() != null
                || port < 1 || port > 65535) {
            error.setText("Нужен локальный IPv4-адрес с портом, как на экране ПК.");
            return;
        }
        cancelAttempt();
        automatic = false;
        origin = "http://" + host + ":" + port;
        if (!prefs().contains("peer")) prefs().edit().putString("address", origin).apply();
        ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE))
            .hideSoftInputFromWindow(address.getWindowToken(), 0);

        openWorkspace(origin);
    }

    private void openWorkspace(String endpoint) {
        destroyBrowser();
        origin = endpoint;
        Uri uri = Uri.parse(endpoint);
        String host = uri.getHost();
        int port = uri.getPort();
        browser = new WebView(this);
        browser.setBackgroundColor(Color.rgb(20, 33, 54));
        WebSettings settings = browser.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportZoom(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(browser, false);
        browser.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                if ("http".equals(target.getScheme()) && host.equals(target.getHost()) && port == target.getPort()) return null;
                return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                return !"http".equals(target.getScheme()) || !host.equals(target.getHost())
                    || port != target.getPort() || target.getUserInfo() != null;
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError failure) {
                if (request.isForMainFrame()) {
                    view.post(() -> {
                        if (view == browser) connectionLost();
                    });
                }
            }
        });
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(browser);
        updateSystemBars();
        browser.loadUrl(origin + "/");
        checkSession(browser);
    }

    private void connectionLost() {
        showConnection("Связь с Moonpage прервалась.");
        if (automatic) reconnect();
    }

    private void checkSession(WebView workspace) {
        if (!automatic) return;
        handler.postDelayed(() -> {
            if (workspace != browser || isDestroyed()) return;
            workspace.evaluateJavascript("window.moonpageSessionLost === true", lost -> {
                if (workspace != browser || isDestroyed()) return;
                if ("true".equals(lost)) connectionLost();
                else checkSession(workspace);
            });
        }, 3500);
    }

    private void updateSystemBars() {
        if (browser == null) return;
        boolean hide = getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        getWindow().getDecorView().setSystemUiVisibility(hide
            ? View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            : 0);
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        updateSystemBars();
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) updateSystemBars();
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        int key = event.getKeyCode();
        if (browser != null && (key == KeyEvent.KEYCODE_VOLUME_UP || key == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                String mode = key == KeyEvent.KEYCODE_VOLUME_UP ? "pen" : "navigate";
                browser.evaluateJavascript("window.listPadSetMode && window.listPadSetMode('" + mode + "')", null);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override public void onBackPressed() {
        if (browser != null) {
            showConnection("");
        } else {
            super.onBackPressed();
        }
    }

    private void destroyBrowser() {
        if (browser == null) return;
        ViewGroup parent = (ViewGroup) browser.getParent();
        if (parent != null) parent.removeView(browser);
        browser.destroy();
        browser = null;
    }

    @Override protected void onDestroy() {
        cancelAttempt();
        handler.removeCallbacksAndMessages(null);
        destroyBrowser();
        super.onDestroy();
    }
}
