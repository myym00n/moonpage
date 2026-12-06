package local.verbtrainer.app;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Color;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Locale;
import java.util.Set;

public class MainActivity extends Activity {
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String ENTRY = "https://" + ASSET_HOST + "/assets/index.html";
    private static final int EXPORT_PROGRESS = 81;
    private static final int IMPORT_PROGRESS = 82;
    private static final int SCAN_KINDLE = 83;
    private static final int CHOOSE_KINDLE_FILE = 84;
    private static final int MAX_BACKUP = 2_000_000;
    private static final int MAX_DECK = 4_000_000;
    private static final int MAX_KNOWN = 275_000;

    private WebView browser;
    private boolean kindle;
    private String module;
    private String fileKind;
    private String usbKind;
    private String usbAction;
    private UsbManager usb;
    private volatile byte[] incomingFile;
    private volatile byte[] incomingProgress;
    private boolean notebookExport;
    private boolean receiving;
    private boolean scanning;
    private volatile byte[] incomingDeck;
    private TextToSpeech speech;
    private boolean speechReady;
    private String pendingSpeech;
    private String pendingAccent;
    private byte[] pendingBackup;
    private final BroadcastReceiver usbReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (!intent.getAction().equals(usbAction) || usbKind == null) return;
            String kind = usbKind;
            usbKind = null;
            UsbDevice device = intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
            if (device != null && device.getVendorId() == KindleUsb.AMAZON && usb.hasPermission(device)) {
                importKindleFile(kind, null, device);
            } else {
                deliverFile(kind, null, "Доступ к Kindle через USB не предоставлен. Можно открыть файл вручную.");
            }
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        module = getIntent().getStringExtra("module");
        if (module == null) module = getIntent().getBooleanExtra("kindle", false) ? "kindle" : "verbs";
        kindle = "kindle".equals(module);
        String entry = kindle || "notebook".equals(module) || "sync".equals(module)
            ? "https://" + ASSET_HOST + "/assets/" + module + ".html" : ENTRY;
        if (kindle || "notebook".equals(module)) {
            usb = (UsbManager) getSystemService(USB_SERVICE);
            usbAction = getPackageName() + ".USB." + java.util.UUID.randomUUID();
            IntentFilter permission = new IntentFilter(usbAction);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) registerReceiver(usbReceiver, permission, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(usbReceiver, permission);
        }
        int background = Color.rgb(246, 247, 241);
        getWindow().setStatusBarColor(background);
        getWindow().setNavigationBarColor(background);
        browser = new WebView(this);
        browser.setBackgroundColor(background);
        setContentView(browser);
        int chrome = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) chrome |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        else getWindow().setNavigationBarColor(Color.rgb(23, 60, 52));
        getWindow().getDecorView().setSystemUiVisibility(chrome);

        WebSettings settings = browser.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportZoom(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        browser.addJavascriptInterface(new Controls(), "VerbAndroid");
        browser.setWebChromeClient(new WebChromeClient());
        browser.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !entry.equals(request.getUrl().toString());
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (!kindle || !entry.equals(url)) return;
                String link = getIntent().getStringExtra("sharedLink");
                if (link != null) {
                    getIntent().removeExtra("sharedLink");
                    view.evaluateJavascript("window.kindleOffer(" + JSONObject.quote(link) + ")", null);
                }
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return offlineAsset(request.getUrl());
            }
        });
        browser.loadUrl(entry);
    }

    private WebResourceResponse offlineAsset(Uri url) {
        if ("https".equals(url.getScheme()) && ASSET_HOST.equals(url.getHost())
            && url.getPort() == -1 && url.getUserInfo() == null) {
            String path = url.getEncodedPath();
            if (kindle && "/assets/incoming-kindle".equals(path)) {
                byte[] deck = incomingDeck;
                incomingDeck = null;
                if (deck != null) {
                    return new WebResourceResponse("application/json", "UTF-8", 200, "OK",
                        Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(deck));
                }
            }
            if (("notebook".equals(module) && "/assets/incoming-notebook".equals(path))
                    || (kindle && "/assets/incoming-dictionary".equals(path))) {
                byte[] file = incomingFile;
                incomingFile = null;
                if (file != null) return inbound("text/plain", file);
            }
            if ("sync".equals(module) && "/assets/incoming-progress".equals(path)) {
                byte[] progress = incomingProgress;
                incomingProgress = null;
                if (progress != null) return inbound("application/json", progress);
            }
            if (path != null && (path.matches("/assets/(index\\.html|style\\.css|app\\.js|engine\\.js|theme\\.js|bank\\.js|(?:kindle|notebook|sync)\\.(html|css|js)|learning-sync\\.js|kindle-(study|dictionary|quiz)\\.js|fsrs\\.js)")
                    || (kindle && path.matches("/assets/lexicon/([a-z_]{2}\\.json|index\\.json|LICENSE\\.txt|SOURCES\\.txt|FSRS-LICENSE\\.txt|ZXING-LICENSE\\.txt)")))) {
                String file = path.substring("/assets/".length());
                String type = file.endsWith(".js") ? "application/javascript"
                    : file.endsWith(".css") ? "text/css" : file.endsWith(".json") ? "application/json"
                    : file.endsWith(".txt") ? "text/plain" : "text/html";
                try {
                    String bundled = file.startsWith("lexicon/") ? "lexicon-" + file.substring("lexicon/".length()) : file;
                    return new WebResourceResponse(type, "UTF-8", 200, "OK",
                        Collections.singletonMap("Cache-Control", "no-store"), getAssets().open(bundled));
                } catch (IOException error) {
                    Log.w("ListPadAssets", "Cannot read packaged asset " + file, error);
                }
            }
        }
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private WebResourceResponse inbound(String type, byte[] bytes) {
        return new WebResourceResponse(type, "UTF-8", 200, "OK",
            Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(bytes));
    }

    private final class Controls {
        @JavascriptInterface public void receiveKindle(String link, String manifest) {
            if (kindle) runOnUiThread(() -> downloadKindle(link, manifest));
        }

        @JavascriptInterface public void closeKindle() {
            if (!"verbs".equals(module)) runOnUiThread(() -> finish());
        }

        @JavascriptInterface public void scanKindle() {
            if (kindle || "sync".equals(module)) runOnUiThread(() -> {
                if (!receiving && !scanning && !isDestroyed()) {
                    scanning = true;
                    startActivityForResult(new Intent(MainActivity.this, QrScanActivity.class).putExtra("mode", module), SCAN_KINDLE);
                }
            });
        }

        @JavascriptInterface public void readKindleUsb(String kind) {
            if (("notebook".equals(module) && "notebook".equals(kind)) || (kindle && "database".equals(kind))) {
                runOnUiThread(() -> startUsb(kind));
            }
        }

        @JavascriptInterface public void chooseKindleFile(String kind) {
            if (!(("notebook".equals(module) && "notebook".equals(kind))
                    || (kindle && ("database".equals(kind) || "dictionary".equals(kind))))) return;
            runOnUiThread(() -> {
                if (fileKind != null || receiving) return;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    fileKind = kind;
                    startActivityForResult(intent, CHOOSE_KINDLE_FILE);
                } catch (ActivityNotFoundException failure) {
                    fileKind = null;
                    deliverFile(kind, null, "На устройстве недоступен выбор файла.");
                }
            });
        }

        @JavascriptInterface public void exportNotebook(String format, String data) {
            if (!"notebook".equals(module) || format == null || !format.matches("md|csv|json")
                    || data == null || data.length() > KindleUsb.LIMIT) return;
            runOnUiThread(() -> {
                byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
                if (bytes.length > KindleUsb.LIMIT) { notice("Выберите меньше записей для выгрузки."); return; }
                String type = "csv".equals(format) ? "text/csv" : "json".equals(format) ? "application/json" : "text/markdown";
                saveFile(bytes, type, "Moonpage-Kindle." + format, true);
            });
        }

        @JavascriptInterface public void openDictionary(String word) {
            if (!kindle || word == null || word.isEmpty() || word.length() > 160) return;
            Uri url = new Uri.Builder().scheme("https").authority("dictionary.cambridge.org")
                .appendPath("dictionary").appendPath("english-russian").appendPath(word).build();
            runOnUiThread(() -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, url)); }
                catch (ActivityNotFoundException failure) { notice("Браузер недоступен."); }
            });
        }

        @JavascriptInterface public void syncProgress(String link, String progress) {
            if ("sync".equals(module)) runOnUiThread(() -> exchangeProgress(link, progress));
        }

        @JavascriptInterface public void speak(String text, String accent) {
            if (text == null || text.isEmpty() || text.length() > 350) return;
            runOnUiThread(() -> requestSpeech(text, accent));
        }

        @JavascriptInterface public void exportProgress(String data) {
            if (data == null || data.length() > MAX_BACKUP) return;
            byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > MAX_BACKUP) {
                runOnUiThread(() -> notice("Файл прогресса слишком большой."));
                return;
            }
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("application/json");
                intent.putExtra(Intent.EXTRA_TITLE, "irregular-verbs-progress.json");
                try {
                    pendingBackup = bytes;
                    startActivityForResult(intent, EXPORT_PROGRESS);
                } catch (ActivityNotFoundException error) {
                    pendingBackup = null;
                    notice("На устройстве недоступен выбор файла.");
                }
            });
        }

        @JavascriptInterface public void importProgress() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("application/json");
                try {
                    startActivityForResult(intent, IMPORT_PROGRESS);
                } catch (ActivityNotFoundException error) {
                    notice("На устройстве недоступен выбор файла.");
                }
            });
        }
    }

    private void saveFile(byte[] bytes, String type, String name, boolean notebook) {
        if (pendingBackup != null) return;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType(type).addCategory(Intent.CATEGORY_OPENABLE);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        try {
            pendingBackup = bytes;
            notebookExport = notebook;
            startActivityForResult(intent, EXPORT_PROGRESS);
        } catch (ActivityNotFoundException error) {
            pendingBackup = null;
            notice("На устройстве недоступен выбор файла.");
        }
    }

    private void startUsb(String kind) {
        if (receiving || usbKind != null) return;
        if (usb != null) for (UsbDevice device : usb.getDeviceList().values()) {
            if (device.getVendorId() != KindleUsb.AMAZON) continue;
            if (usb.hasPermission(device)) importKindleFile(kind, null, device);
            else {
                usbKind = kind;
                int flags = PendingIntent.FLAG_ONE_SHOT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
                Intent permission = new Intent(usbAction).setPackage(getPackageName());
                usb.requestPermission(device, PendingIntent.getBroadcast(this, 0, permission, flags));
            }
            return;
        }
        deliverFile(kind, null, "Kindle не найден по USB. Проверьте кабель с передачей данных или откройте файл вручную.");
    }

    private void importKindleFile(String kind, Uri source, UsbDevice device) {
        if (receiving) return;
        receiving = true;
        new Thread(() -> {
            String result = null, error = null;
            try {
                byte[][] bytes;
                if (device != null) bytes = KindleUsb.read(usb, device, "notebook".equals(kind));
                else {
                    int limit = "dictionary".equals(kind) ? MAX_DECK : KindleUsb.LIMIT;
                    try (InputStream input = getContentResolver().openInputStream(source)) {
                        if (input == null) throw new IOException("Missing input");
                        bytes = new byte[][]{readBytes(input, limit), null};
                    }
                }
                result = "database".equals(kind) ? KindleUsb.vocabulary(getCacheDir(), bytes[0], bytes[1]) : KindleUsb.decode(bytes[0]);
            } catch (Exception failure) {
                error = "Не удалось прочитать файл. Kindle может скрывать его при подключении по USB.";
            }
            deliverFile(kind, result, error);
        }, "moonpage-kindle-file").start();
    }

    private void deliverFile(String kind, String data, String error) {
        if ("database".equals(kind)) { deliverKindle(data, error); return; }
        runOnUiThread(() -> {
            receiving = false;
            if (browser == null || isDestroyed()) return;
            incomingFile = data == null ? null : data.getBytes(StandardCharsets.UTF_8);
            String callback = "notebook".equals(kind) ? "notebookReceived" : "dictionaryReceived";
            browser.evaluateJavascript("window." + callback + "(" + (error == null ? "null" : JSONObject.quote(error)) + ")", null);
        });
    }

    static URI transferAddress(String link) {
        return transferAddress(link, false);
    }

    static URI transferAddress(String link, boolean sync) {
        try {
            if (link == null || link.length() > 200) return null;
            URI uri = URI.create(link.trim());
            if (!"http".equals(uri.getScheme()) || !local.listpad.phone.MainActivity.localHost(uri.getHost())
                    || uri.getPort() < 1 || uri.getPort() > 65535 || uri.getRawUserInfo() != null
                    || !(sync ? "/kindle/sync" : "/kindle/receive").equals(uri.getRawPath()) || uri.getRawQuery() != null
                    || uri.getRawFragment() == null || !uri.getRawFragment().matches("[A-Za-z0-9_-]{32}")) {
                return null;
            }
            return uri;
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    private void exchangeProgress(String link, String progress) {
        if (receiving) return;
        URI address = transferAddress(link, true);
        if (address == null || progress == null || progress.length() > ProgressTransfer.LIMIT) {
            deliverProgress(null, "Используйте QR-код из раздела «Синхронизация» на ПК.");
            return;
        }
        byte[] bytes = progress.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > ProgressTransfer.LIMIT) {
            deliverProgress(null, "Прогресс превышает размер одной передачи.");
            return;
        }
        receiving = true;
        new Thread(() -> {
            try { deliverProgress(ProgressTransfer.exchange(address, bytes), null); }
            catch (Exception failure) {
                deliverProgress(null, "Не удалось обменяться прогрессом. Подключитесь к той же сети и создайте новый QR.");
            }
        }, "moonpage-progress").start();
    }

    private void deliverProgress(byte[] payload, String error) {
        runOnUiThread(() -> {
            receiving = false;
            if (browser == null || isDestroyed()) return;
            incomingProgress = payload;
            browser.evaluateJavascript("window.syncReceived(" + (error == null ? "null" : JSONObject.quote(error)) + ")", null);
        });
    }

    private void downloadKindle(String link, String manifest) {
        if (receiving) return;
        URI uri = transferAddress(link);
        if (uri == null) {
            deliverKindle(null, "Вставьте полную ссылку из раздела «Слова Kindle» на ПК.");
            return;
        }
        if (manifest == null || manifest.length() > MAX_KNOWN) {
            deliverKindle(null, "Не удалось подготовить список уже полученных слов.");
            return;
        }
        receiving = true;
        new Thread(() -> {
            HttpURLConnection connection = null;
            String deck = null;
            String error = "Не удалось связаться с ПК. Проверьте Wi-Fi и обновите ссылку.";
            try {
                URL endpoint = new URL("http", uri.getHost(), uri.getPort(), "/kindle/deck");
                connection = (HttpURLConnection) endpoint.openConnection(Proxy.NO_PROXY);
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(6000);
                connection.setReadTimeout(6000);
                connection.setRequestProperty("Authorization", "Bearer " + uri.getRawFragment());
                byte[] request = manifest.getBytes(StandardCharsets.UTF_8);
                if (request.length > MAX_KNOWN) throw new IOException("Manifest too large");
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setFixedLengthStreamingMode(request.length);
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(request);
                }
                int status = connection.getResponseCode();
                if (status == 401) {
                    error = "Ссылка истекла или закрыта. Покажите новый QR-код на ПК.";
                } else if (status == 405) {
                    error = "Обновите Лист на ПК, чтобы получать только новые и изменённые слова.";
                } else if (status == 200 && connection.getContentType() != null
                        && connection.getContentType().startsWith("application/json")) {
                    try (InputStream input = connection.getInputStream()) {
                        deck = readLimited(input, MAX_DECK);
                    }
                }
            } catch (IOException ignored) {
            } finally {
                if (connection != null) connection.disconnect();
            }
            deliverKindle(deck, error);
        }, "kindle-receive").start();
    }

    private void deliverKindle(String deck, String error) {
        runOnUiThread(() -> {
            receiving = false;
            if (browser == null || isDestroyed()) return;
            incomingDeck = deck == null ? null : deck.getBytes(StandardCharsets.UTF_8);
            browser.evaluateJavascript("window.kindleReceive(" + (deck == null ? JSONObject.quote(error) : "null") + ")", null);
        });
    }

    private void requestSpeech(String text, String accent) {
        pendingSpeech = text;
        pendingAccent = accent;
        if (speech == null) {
            speech = new TextToSpeech(this, code -> runOnUiThread(() -> {
                if (speech == null || isDestroyed()) return;
                speechReady = code == TextToSpeech.SUCCESS;
                if (speechReady) {
                    speech.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) {}
                        @Override public void onDone(String id) {}
                        @Override public void onError(String id) {
                            runOnUiThread(() -> notice("Офлайн-голос не смог воспроизвести слово."));
                        }
                    });
                    playSpeech();
                } else {
                    notice("Офлайн-голос английского недоступен.");
                    speech.shutdown();
                    speech = null;
                }
            }));
        } else if (speechReady) {
            playSpeech();
        }
    }

    private void playSpeech() {
        if (pendingSpeech == null) return;
        Locale preferred = "en-GB".equals(pendingAccent) ? Locale.UK : Locale.US;
        Voice selected = null;
        Set<Voice> voices = speech.getVoices();
        if (voices != null) {
            for (Voice voice : voices) {
                if (voice.isNetworkConnectionRequired() || !"en".equals(voice.getLocale().getLanguage())
                    || (voice.getFeatures() != null
                        && voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))) continue;
                if (selected == null) selected = voice;
                if (preferred.getCountry().equals(voice.getLocale().getCountry())) {
                    selected = voice;
                    break;
                }
            }
        }
        String text = pendingSpeech;
        pendingSpeech = null;
        if (selected == null || speech.setVoice(selected) != TextToSpeech.SUCCESS) {
            notice("Добавьте офлайн-голос английского в настройках синтеза речи Android.");
            return;
        }
        speech.setSpeechRate(.88f);
        if (speech.speak(text, TextToSpeech.QUEUE_FLUSH, null, "example") == TextToSpeech.ERROR) {
            notice("Офлайн-голос не смог воспроизвести слово.");
        }
    }

    private void notice(String text) {
        if (!isDestroyed()) Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == SCAN_KINDLE) {
            scanning = false;
            if (resultCode == RESULT_OK && data != null && browser != null) {
                String link = data.getStringExtra("sharedLink");
                if (transferAddress(link, "sync".equals(module)) != null) {
                    String callback = "sync".equals(module) ? "syncOffer" : "kindleOffer";
                    browser.evaluateJavascript("window." + callback + "(" + JSONObject.quote(link) + ", true)", null);
                }
            }
            return;
        }
        if (requestCode == CHOOSE_KINDLE_FILE) {
            String kind = fileKind;
            fileKind = null;
            if (kind != null && resultCode == RESULT_OK && data != null && data.getData() != null
                    && "content".equals(data.getData().getScheme())) importKindleFile(kind, data.getData(), null);
            return;
        }
        if (requestCode != IMPORT_PROGRESS && requestCode != EXPORT_PROGRESS) return;
        byte[] backup = pendingBackup;
        boolean exportingNotebook = notebookExport;
        pendingBackup = null;
        if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri file = data.getData();
        new Thread(() -> {
            try {
                if (requestCode == EXPORT_PROGRESS && backup != null) {
                    try (OutputStream output = getContentResolver().openOutputStream(file, "wt")) {
                        if (output == null) throw new IOException("Missing output");
                        output.write(backup);
                    }
                    runOnUiThread(() -> notice(exportingNotebook ? "Записи сохранены." : "Копия прогресса сохранена."));
                } else if (requestCode == IMPORT_PROGRESS) {
                    String json = readBackup(file);
                    runOnUiThread(() -> {
                        if (browser != null) {
                            browser.evaluateJavascript("window.verbImport(" + JSONObject.quote(json) + ")", null);
                        }
                    });
                }
            } catch (IOException | SecurityException error) {
                runOnUiThread(() -> notice("Не удалось открыть или сохранить файл."));
            }
        }, "verb-backup").start();
    }

    private String readBackup(Uri file) throws IOException {
        try (InputStream input = getContentResolver().openInputStream(file)) {
            if (input == null) throw new IOException("Missing input");
            return readLimited(input, MAX_BACKUP);
        }
    }

    private String readLimited(InputStream input, int limit) throws IOException {
        return new String(readBytes(input, limit), StandardCharsets.UTF_8);
    }

    private byte[] readBytes(InputStream input, int limit) throws IOException {
        try (ByteArrayOutputStream data = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (data.size() + count > limit) throw new IOException("File too large");
                data.write(buffer, 0, count);
            }
            return data.toByteArray();
        }
    }

    @Override public void onBackPressed() {
        if (browser == null) { super.onBackPressed(); return; }
        browser.evaluateJavascript("Boolean(window.verbBack && window.verbBack())", handled -> {
            if (!"true".equals(handled)) finish();
        });
    }

    @Override protected void onDestroy() {
        if (usbAction != null) unregisterReceiver(usbReceiver);
        if (speech != null) {
            speech.stop();
            speech.shutdown();
            speech = null;
        }
        if (browser != null) {
            browser.removeJavascriptInterface("VerbAndroid");
            setContentView(new View(this));
            browser.destroy();
            browser = null;
        }
        super.onDestroy();
    }
}
