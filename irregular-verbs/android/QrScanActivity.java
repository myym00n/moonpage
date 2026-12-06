package local.verbtrainer.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.Gravity;
import android.view.TextureView;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import local.listpad.phone.PdfPairing;

import java.io.IOException;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@SuppressWarnings("deprecation")
public class QrScanActivity extends Activity implements TextureView.SurfaceTextureListener {
    private static final int REQUEST_CAMERA = 41;
    private final ExecutorService decoder = Executors.newSingleThreadExecutor();
    private TextureView preview;
    private TextView message;
    private Camera camera;
    private Camera.Size cameraSize;
    private boolean rotated;
    private boolean active;
    private boolean pdf;
    private boolean sync;
    private int generation;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        pdf = getIntent().getBooleanExtra("pdf", false);
        sync = "sync".equals(getIntent().getStringExtra("mode"));
        getWindow().setStatusBarColor(Color.rgb(13, 30, 25));
        getWindow().setNavigationBarColor(Color.rgb(13, 30, 25));

        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setBackgroundColor(Color.rgb(13, 30, 25));
        layout.setPadding(dp(16), dp(12), dp(16), dp(12));
        Button close = new Button(this);
        close.setText(pdf ? "← К подключению PDF" : sync ? "← К синхронизации" : "← К словам Kindle");
        close.setAllCaps(false);
        close.setOnClickListener(view -> finish());
        layout.addView(close);

        FrameLayout cameraFrame = new FrameLayout(this);
        cameraFrame.setBackgroundColor(Color.BLACK);
        preview = new TextureView(this);
        preview.setSurfaceTextureListener(this);
        cameraFrame.addView(preview, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        layout.addView(cameraFrame, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        message = new TextView(this);
        message.setTextSize(17);
        message.setTextColor(Color.WHITE);
        message.setGravity(Gravity.CENTER);
        message.setPadding(0, dp(12), 0, dp(8));
        message.setText(pdf ? "Наведите камеру на QR-код подключения PDF."
            : sync ? "Наведите камеру на QR-код синхронизации." : "Наведите камеру на QR-код со словами Kindle.");
        layout.addView(message);
        setContentView(layout);

        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED && state == null) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQUEST_CAMERA);
        }
    }

    @Override protected void onResume() {
        super.onResume();
        active = true;
        if (preview.isAvailable()) openCamera();
    }

    @Override protected void onPause() {
        active = false;
        releaseCamera();
        super.onPause();
    }

    @Override protected void onDestroy() {
        decoder.shutdownNow();
        super.onDestroy();
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != REQUEST_CAMERA) return;
        if (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED) {
            message.setText("Доступ к камере закрыт. Можно вставить ссылку с ПК.");
        } else if (preview.isAvailable()) {
            openCamera();
        }
    }

    @Override public void onSurfaceTextureAvailable(SurfaceTexture texture, int width, int height) {
        openCamera();
    }

    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int width, int height) {
        fitPreview();
    }

    @Override public void onSurfaceTextureUpdated(SurfaceTexture texture) {}

    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) {
        releaseCamera();
        return true;
    }

    private void openCamera() {
        if (!active || camera != null || !preview.isAvailable()
                || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return;
        try {
            Camera.CameraInfo info = new Camera.CameraInfo();
            int id = -1;
            for (int candidate = 0; candidate < Camera.getNumberOfCameras(); candidate++) {
                Camera.getCameraInfo(candidate, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) { id = candidate; break; }
            }
            if (id < 0) { message.setText("Задняя камера недоступна. Можно вставить ссылку с ПК."); return; }
            camera = Camera.open(id);
            Camera.Parameters settings = camera.getParameters();
            List<Camera.Size> sizes = settings.getSupportedPreviewSizes();
            if (sizes != null && !sizes.isEmpty()) {
                Camera.Size choice = Collections.min(sizes, (a, b) ->
                    Integer.compare(Math.abs(a.width * a.height - 307200), Math.abs(b.width * b.height - 307200)));
                settings.setPreviewSize(choice.width, choice.height);
            }
            settings.setPreviewFormat(ImageFormat.NV21);
            List<String> focus = settings.getSupportedFocusModes();
            if (focus != null && focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                settings.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            }
            camera.setParameters(settings);
            cameraSize = camera.getParameters().getPreviewSize();
            camera.setErrorCallback((error, source) -> {
                if (camera == source) {
                    releaseCamera();
                    message.setText("Камера недоступна. Можно вставить ссылку с ПК.");
                }
            });
            int angle = (info.orientation - getWindowManager().getDefaultDisplay().getRotation() * 90 + 360) % 360;
            rotated = angle % 180 != 0;
            camera.setDisplayOrientation(angle);
            camera.setPreviewTexture(preview.getSurfaceTexture());
            fitPreview();
            camera.startPreview();
            requestFrame(generation);
        } catch (IOException | RuntimeException error) {
            releaseCamera();
            message.setText("Камера недоступна. Можно вставить ссылку с ПК.");
        }
    }

    private void fitPreview() {
        if (cameraSize == null || preview.getWidth() == 0 || preview.getHeight() == 0) return;
        float frameWidth = preview.getWidth(), frameHeight = preview.getHeight();
        float imageWidth = rotated ? cameraSize.height : cameraSize.width;
        float imageHeight = rotated ? cameraSize.width : cameraSize.height;
        float scale = Math.min(frameWidth / imageWidth, frameHeight / imageHeight);
        Matrix matrix = new Matrix();
        matrix.setScale(imageWidth * scale / frameWidth, imageHeight * scale / frameHeight, frameWidth / 2, frameHeight / 2);
        preview.setTransform(matrix);
    }

    private void requestFrame(int cycle) {
        if (camera == null || cycle != generation) return;
        int width = cameraSize.width, height = cameraSize.height;
        try {
            camera.setOneShotPreviewCallback((pixels, source) -> {
                if (cycle != generation || camera != source) return;
                decoder.execute(() -> {
                    String link = decode(pixels, width, height);
                    runOnUiThread(() -> process(link, cycle));
                });
            });
        } catch (RuntimeException error) {
            releaseCamera();
            message.setText("Не удалось получить кадр. Можно вставить ссылку с ПК.");
        }
    }

    private void process(String link, int cycle) {
        if (!active || camera == null || generation != cycle) return;
        if (link != null) {
            if (pdf ? PdfPairing.fromQr(link) != null : MainActivity.transferAddress(link, sync) != null) {
                setResult(RESULT_OK, new Intent().putExtra("sharedLink", link));
                finish();
                return;
            }
            message.setText(pdf ? "Нужен QR-код из окна «Подключить телефон» на компьютере."
                : "Нужен QR-код из раздела «Слова Kindle» на компьютере.");
        }
        preview.postDelayed(() -> requestFrame(cycle), 140);
    }

    private static String decode(byte[] pixels, int width, int height) {
        if (pixels == null || pixels.length < width * height) return null;
        PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(pixels, width, height, 0, 0, width, height, false);
        try {
            return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(source)),
                Collections.singletonMap(DecodeHintType.TRY_HARDER, Boolean.TRUE)).getText();
        } catch (ReaderException ignored) {
            return null;
        }
    }

    private void releaseCamera() {
        generation++;
        if (camera == null) return;
        camera.release();
        camera = null;
        cameraSize = null;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
