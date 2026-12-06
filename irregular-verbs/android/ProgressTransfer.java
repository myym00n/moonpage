package local.verbtrainer.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Locale;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class ProgressTransfer {
    static final int LIMIT = 2_000_000;

    private static byte[] hash(String text) throws Exception {
        return MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
    }

    static byte[] exchange(URI address, byte[] snapshot) throws Exception {
        String capability = address.getRawFragment();
        SecretKeySpec key = new SecretKeySpec(hash("moonpage-progress-v1:key:" + capability), "AES");
        byte[] nonce = new byte[12];
        new SecureRandom().nextBytes(nonce);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
        cipher.updateAAD("moonpage-progress-v1:phone".getBytes(StandardCharsets.UTF_8));
        byte[] encrypted = cipher.doFinal(snapshot);
        StringBuilder proof = new StringBuilder(64);
        for (byte value : hash("moonpage-progress-v1:proof:" + capability)) proof.append(String.format(Locale.ROOT, "%02x", value & 255));
        HttpURLConnection connection = (HttpURLConnection) new URL("http", address.getHost(), address.getPort(), "/kindle/sync")
            .openConnection(Proxy.NO_PROXY);
        byte[] reply;
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(12000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/octet-stream");
            connection.setRequestProperty("X-Moonpage-Transfer", proof.toString());
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(nonce.length + encrypted.length);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(nonce);
                output.write(encrypted);
            }
            if (connection.getResponseCode() != 200) throw new IOException("Sync unavailable");
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (output.size() + count > LIMIT + 28) throw new IOException("Progress too large");
                    output.write(buffer, 0, count);
                }
                reply = output.toByteArray();
            }
        } finally { connection.disconnect(); }
        if (reply.length < 28) throw new IOException("Incomplete response");
        Cipher decrypt = Cipher.getInstance("AES/GCM/NoPadding");
        decrypt.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Arrays.copyOf(reply, 12)));
        decrypt.updateAAD("moonpage-progress-v1:desktop".getBytes(StandardCharsets.UTF_8));
        decrypt.updateAAD(nonce);
        return decrypt.doFinal(reply, 12, reply.length - 12);
    }
}
