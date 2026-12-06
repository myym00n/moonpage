package local.listpad.phone;

import org.json.JSONObject;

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

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

public final class PdfPairing {
    private static final SecureRandom RANDOM = new SecureRandom();

    public final String origin;
    public final String identity;
    public final String key;

    PdfPairing(String origin, String identity, String key) {
        this.origin = origin;
        this.identity = identity;
        this.key = key;
    }

    public static PdfPairing fromQr(String link) {
        try {
            if (link == null || link.length() > 200) return null;
            URI value = URI.create(link);
            String fragment = value.getRawFragment();
            if (!"http".equals(value.getScheme()) || !MainActivity.localHost(value.getHost())
                    || value.getPort() < 1 || value.getPort() > 65535 || value.getRawUserInfo() != null
                    || value.getRawQuery() != null || !"/".equals(value.getRawPath()) || fragment == null
                    || !fragment.matches("moonpage=[0-9a-f]{16}\\.[0-9a-f]{64}")) return null;
            return new PdfPairing("http://" + value.getHost() + ":" + value.getPort(),
                fragment.substring(9, 25), fragment.substring(26));
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    String login(boolean newDevice) throws Exception {
        byte[] random = new byte[16];
        RANDOM.nextBytes(random);
        String client = hex(random);
        JSONObject request = new JSONObject().put("kind", newDevice ? "QR" : "saved")
            .put("id", identity).put("nonce", client);
        JSONObject challenge = post("/device/challenge", request, false);
        String server = challenge.getString("challenge");
        String proof = challenge.getString("proof");
        if (!server.matches("[0-9a-f]{32}") || !MessageDigest.isEqual(
            signature("server", client, server).getBytes(StandardCharsets.US_ASCII),
            proof.getBytes(StandardCharsets.US_ASCII))) {
            throw new IOException("Unknown server");
        }
        request.put("challenge", server).put("proof", signature("phone", client, server));
        return post("/device/session", request, true).getString("cookie");
    }

    private JSONObject post(String path, JSONObject request, boolean session) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(origin + path).openConnection(Proxy.NO_PROXY);
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(2500);
            connection.setReadTimeout(3000);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            byte[] data = request.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(data.length);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(data);
            }
            if (connection.getResponseCode() != 200) throw new IOException("Pairing not accepted");
            if (session) {
                String cookie = connection.getHeaderField("Set-Cookie");
                if (cookie == null || !cookie.matches("listpad=[A-Za-z0-9_-]{43}(;[^\\r\\n]*)?")) {
                    throw new IOException("Invalid session cookie");
                }
                return new JSONObject().put("cookie", cookie);
            }
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream body = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[512];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (body.size() + count > 4096) throw new IOException("Invalid reply");
                    body.write(buffer, 0, count);
                }
                return new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private String signature(String side, String client, String server) throws Exception {
        byte[] secret = new byte[32];
        for (int i = 0; i < secret.length; i++) secret[i] = (byte) Integer.parseInt(key.substring(i * 2, i * 2 + 2), 16);
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret, "HmacSHA256"));
        return hex(mac.doFinal(("moonpage/1:" + side + ":" + identity + ":" + client + ":" + server).getBytes(StandardCharsets.US_ASCII)));
    }

    private static String hex(byte[] bytes) {
        char[] result = new char[bytes.length * 2];
        String alphabet = "0123456789abcdef";
        for (int i = 0; i < bytes.length; i++) {
            result[i * 2] = alphabet.charAt((bytes[i] & 255) >>> 4);
            result[i * 2 + 1] = alphabet.charAt(bytes[i] & 15);
        }
        return new String(result);
    }
}
