package local.verbtrainer.app;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbManager;
import android.mtp.MtpDevice;
import android.mtp.MtpObjectInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

final class KindleUsb {
    static final int LIMIT = 32 * 1024 * 1024;
    static final int AMAZON = 0x1949;

    static byte[][] read(UsbManager manager, UsbDevice device, boolean notebook) throws IOException {
        UsbDeviceConnection connection = manager.openDevice(device);
        if (connection == null) throw new IOException("USB connection unavailable");
        MtpDevice mtp = new MtpDevice(device);
        try {
            if (!mtp.open(connection)) throw new IOException("MTP unavailable");
            int[] storage = mtp.getStorageIds();
            if (storage == null) throw new IOException("Storage unavailable");
            for (int id : storage) {
                MtpObjectInfo documents = find(mtp, id, -1, "documents");
                int[] parents = documents == null ? new int[]{-1} : new int[]{documents.getObjectHandle(), -1};
                for (int parent : parents) {
                    if (notebook) {
                        MtpObjectInfo file = find(mtp, id, parent, "My Clippings.txt");
                        if (file != null) return new byte[][]{read(mtp, file), null};
                    } else {
                        MtpObjectInfo system = find(mtp, id, parent, "system");
                        if (system == null) continue;
                        MtpObjectInfo folder = find(mtp, id, system.getObjectHandle(), "vocabulary");
                        if (folder == null) continue;
                        MtpObjectInfo file = find(mtp, id, folder.getObjectHandle(), "vocab.db");
                        if (file == null) continue;
                        MtpObjectInfo wal = find(mtp, id, folder.getObjectHandle(), "vocab.db-wal");
                        return new byte[][]{read(mtp, file), wal == null || wal.getCompressedSizeLong() == 0 ? null : read(mtp, wal)};
                    }
                }
            }
        } finally { mtp.close(); }
        throw new IOException("Kindle file unavailable");
    }

    private static MtpObjectInfo find(MtpDevice mtp, int storage, int parent, String name) {
        int[] handles = mtp.getObjectHandles(storage, 0, parent);
        if (handles == null || handles.length > 20000) return null;
        for (int handle : handles) {
            MtpObjectInfo item = mtp.getObjectInfo(handle);
            if (item != null && name.equalsIgnoreCase(item.getName())) return item;
        }
        return null;
    }

    private static byte[] read(MtpDevice mtp, MtpObjectInfo file) throws IOException {
        long length = file.getCompressedSizeLong();
        if (length <= 0 || length > LIMIT) throw new IOException("Invalid Kindle file size");
        byte[] data = mtp.getObject(file.getObjectHandle(), (int) length);
        if (data == null || data.length != length) throw new IOException("Incomplete USB transfer");
        return data;
    }

    static String decode(byte[] bytes) {
        if (bytes.length > 1 && ((bytes[0] == -1 && bytes[1] == -2) || (bytes[0] == -2 && bytes[1] == -1))) {
            return new String(bytes, StandardCharsets.UTF_16);
        }
        int even = 0, odd = 0;
        for (int index = 0; index < Math.min(bytes.length, 48); index++) {
            if (bytes[index] == 0) {
                if (index % 2 == 0) even++; else odd++;
            }
        }
        return new String(bytes, odd > 10 ? StandardCharsets.UTF_16LE : even > 10 ? StandardCharsets.UTF_16BE : StandardCharsets.UTF_8);
    }

    private static Set<String> columns(SQLiteDatabase database, String table) {
        Set<String> names = new HashSet<>();
        try (Cursor cursor = database.rawQuery("PRAGMA table_info(" + table + ")", null)) {
            while (cursor.moveToNext()) names.add(cursor.getString(1).toLowerCase(Locale.ROOT));
        }
        return names;
    }

    private static String field(Set<String> columns, String name) {
        return columns.contains(name) ? name : "NULL";
    }

    private static String clean(String value, int limit) {
        return value == null ? "" : value.substring(0, Math.min(value.length(), limit)).trim().replaceAll("\\s+", " ");
    }

    private static String withoutCopyNumber(String value) {
        return value.replaceFirst("(?:\\s*\\(\\d{1,3}\\))+$", "").trim();
    }

    private static long stamp(Cursor cursor, int index) {
        long value = cursor.getLong(index);
        return value >= 0 && value <= 9_999_999_999_999L ? value : 0;
    }

    static String vocabulary(File cache, byte[] bytes, byte[] walBytes) throws Exception {
        File copy = File.createTempFile("moonpage-kindle-", ".db", cache);
        File wal = new File(copy.getPath() + "-wal");
        File shm = new File(copy.getPath() + "-shm");
        try {
            try (FileOutputStream stream = new FileOutputStream(copy)) { stream.write(bytes); }
            if (walBytes != null) {
                try (FileOutputStream stream = new FileOutputStream(wal)) { stream.write(walBytes); }
            }
            try (SQLiteDatabase database = SQLiteDatabase.openDatabase(copy.getPath(), null,
                    SQLiteDatabase.OPEN_READONLY | SQLiteDatabase.NO_LOCALIZED_COLLATORS)) {
                database.execSQL("PRAGMA query_only=ON");
                return deck(database);
            }
        } finally {
            shm.delete();
            wal.delete();
            copy.delete();
        }
    }

    private static String deck(SQLiteDatabase database) throws Exception {
        Set<String> columns = columns(database, "WORDS");
        if (!columns.contains("word") || !columns.contains("id")) throw new IOException("Missing Kindle WORDS table");
        Map<String, JSONObject> cards = new HashMap<>();
        Map<String, String> words = new HashMap<>();
        String selection = "SELECT id, word, " + field(columns, "stem") + ", " + field(columns, "lang") + ", "
            + field(columns, "timestamp") + " FROM WORDS LIMIT 16000";
        try (Cursor rows = database.rawQuery(selection, null)) {
            while (rows.moveToNext()) {
                String language = clean(rows.getString(3), 16).toLowerCase(Locale.ROOT).split("[-_]", 2)[0];
                boolean spanish = "es".equals(language) || "spa".equals(language);
                if (!spanish && !language.isEmpty() && !"en".equals(language) && !"eng".equals(language)) continue;
                String word = withoutCopyNumber(clean(rows.getString(1), 120));
                String stem = withoutCopyNumber(clean(rows.getString(2), 120));
                if (stem.isEmpty()) stem = word;
                String key = Normalizer.normalize(stem, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT).replace('’', '\'');
                if (key.isEmpty()) continue;
                if (spanish) key = "es:" + key;
                words.put(rows.getString(0), key);
                long saved = stamp(rows, 4);
                if (!cards.containsKey(key) || saved >= cards.get(key).getLong("saved")) {
                    cards.put(key, new JSONObject().put("id", key).put("word", word.isEmpty() ? stem : word)
                        .put("stem", stem).put("context", "").put("book", "").put("saved", saved));
                }
            }
        }
        attachContext(database, words, cards);
        ArrayList<JSONObject> sorted = new ArrayList<>(cards.values());
        sorted.sort((a, b) -> {
            int byDate = Long.compare(b.optLong("saved"), a.optLong("saved"));
            return byDate == 0 ? a.optString("id").compareTo(b.optString("id")) : byDate;
        });
        JSONArray result = new JSONArray();
        for (int index = 0; index < Math.min(sorted.size(), 4000); index++) result.put(sorted.get(index));
        return new JSONObject().put("version", 1).put("cards", result).toString();
    }

    private static void attachContext(SQLiteDatabase database, Map<String, String> words,
            Map<String, JSONObject> cards) throws Exception {
        Set<String> columns = columns(database, "LOOKUPS");
        if (!columns.contains("word_key")) return;
        Set<String> books = columns(database, "BOOK_INFO");
        Map<String, String> titles = new HashMap<>();
        if (books.contains("id") && books.contains("title")) {
            try (Cursor rows = database.rawQuery("SELECT id, title FROM BOOK_INFO LIMIT 16000", null)) {
                while (rows.moveToNext()) titles.put(rows.getString(0), withoutCopyNumber(clean(rows.getString(1), 180)));
            }
        }
        Set<String> seen = new HashSet<>();
        String order = columns.contains("timestamp") ? " ORDER BY timestamp DESC" : "";
        String selection = "SELECT word_key, " + field(columns, "usage") + ", " + field(columns, "book_key") + ", "
            + field(columns, "timestamp") + " FROM LOOKUPS" + order + " LIMIT 64000";
        try (Cursor rows = database.rawQuery(selection, null)) {
            while (rows.moveToNext()) {
                String key = words.get(rows.getString(0));
                if (key == null) continue;
                String context = clean(rows.getString(1), 650);
                String title = titles.getOrDefault(rows.getString(2), "");
                if (context.isEmpty() && title.isEmpty()) continue;
                JSONObject card = cards.get(key);
                if (seen.contains(key)) {
                    if (!title.isEmpty() && card.optString("book").isEmpty()) card.put("book", title);
                    if (title.isEmpty() || title.equals(card.optString("book"))) continue;
                    JSONArray origins = card.optJSONArray("books");
                    if (origins == null) {
                        origins = new JSONArray();
                        if (!card.optString("book").isEmpty()) origins.put(card.optString("book"));
                    }
                    boolean known = false;
                    for (int i = 0; i < origins.length(); i++) {
                        if (title.equals(origins.optString(i))) { known = true; break; }
                    }
                    if (!known && origins.length() < 16) card.put("books", origins.put(title));
                    continue;
                }
                card.put("context", context).put("book", title).put("saved", Math.max(card.getLong("saved"), stamp(rows, 3)));
                seen.add(key);
            }
        }
    }
}
