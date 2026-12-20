package com.caesura.app;

import android.media.AudioManager;
import android.os.Bundle;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;
import org.libsdl.app.SDLActivity;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.UUID;

/** Stable JNI class. The application ID and data namespace belong to the game. */
public final class MainActivity extends SDLActivity {
    private static final String INDEX = "@@INDEX_SHA256@@";
    private static final String GAME = "@@GAME_ID@@";
    private String contentPath;
    private String playerPath;
    private AudioManager audio;
    public static native void nativeOnAudioFocusChanged(int code);
    private final AudioManager.OnAudioFocusChangeListener listener = MainActivity::nativeOnAudioFocusChanged;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        if (audio != null) {
            audio.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
        }
    }

    @Override
    protected void onDestroy() {
        if (audio != null) audio.abandonAudioFocus(listener);
        super.onDestroy();
    }

    @Override
    protected String[] getLibraries() {
        return new String[] {"SDL3", "CaesuraAmeKAG"};
    }

    @Override
    protected String[] getArguments() {
        if (contentPath == null || playerPath == null) throw new IllegalStateException("Missing player data");
        return new String[] {"--resource-root", contentPath, "--player-data-root", playerPath, "--backend", "gles"};
    }

    // SDL invokes main on SDLThread. Large bundles never block Activity.onCreate.
    @Override
    protected void main() {
        try {
            prepare();
        } catch (Exception failure) {
            Log.e("Caesura", "Game content verification failed: " + failure.getClass().getSimpleName());
            runOnUiThread(() -> Toast.makeText(getApplicationContext(),
                    "游戏资源缺失或损坏，请检查空间并重新安装。原有存档已保留。", Toast.LENGTH_LONG).show());
            return;
        }
        super.main();
    }

    private static void require(boolean ok) throws IOException {
        if (!ok) throw new IOException("Invalid game bundle");
    }

    private static File child(File parent, String name) throws IOException {
        require(!name.isEmpty() && !name.equals(".") && !name.equals("..") && !name.contains("/")
                && !name.contains("\\") && !name.contains(":") && name.indexOf(0) == -1);
        File file = new File(parent, name);
        require(file.getAbsoluteFile().equals(file.getCanonicalFile()));
        return file;
    }

    private static File folder(File parent, String name, boolean create) throws IOException {
        File file = child(parent, name);
        if (!file.isDirectory()) require(create && file.mkdir());
        return file;
    }

    private static String hex(byte[] bytes) {
        StringBuilder value = new StringBuilder(64);
        for (byte b : bytes) {
            value.append(Character.forDigit((b & 255) >>> 4, 16));
            value.append(Character.forDigit(b & 15, 16));
        }
        return value.toString();
    }

    private JSONObject index() throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        try (InputStream in = getAssets().open("game/index.json")) {
            int n;
            while ((n = in.read(buf)) != -1) {
                require(n > 0 && bytes.size() + n <= 16 * 1024 * 1024);
                bytes.write(buf, 0, n);
            }
        }
        byte[] raw = bytes.toByteArray();
        require(INDEX.equals(hex(MessageDigest.getInstance("SHA-256").digest(raw))));
        JSONObject data = new JSONObject(new String(raw, StandardCharsets.UTF_8));
        require(data.getInt("schema") == 1 && GAME.equals(data.getString("gameId")));
        return data;
    }

    private void verifyOrCopy(File root, JSONObject item, byte[] buffer, boolean create) throws Exception {
        String digest = item.getString("sha256");
        require(digest.matches("[0-9a-f]{64}"));
        String[] parts = item.getString("path").split("/", -1);
        File directory = root;
        for (int i = 0; i + 1 < parts.length; ++i) directory = folder(directory, parts[i], create);
        File file = child(directory, parts[parts.length - 1]);
        long size = item.getLong("size");
        require(size >= 0);
        if (create) {
            require(file.createNewFile());
            try (InputStream in = getAssets().open("game/data/" + digest);
                 FileOutputStream stream = new FileOutputStream(file)) {
                long total = 0;
                int n;
                while ((n = in.read(buffer)) != -1) {
                    total += n;
                    require(n > 0 && total <= size);
                    stream.write(buffer, 0, n);
                }
                require(total == size);
                stream.getFD().sync();
            }
        }
        require(file.isFile() && file.length() == size);
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        try (FileInputStream in = new FileInputStream(file)) {
            int n;
            while ((n = in.read(buffer)) != -1) {
                require(n > 0);
                hash.update(buffer, 0, n);
            }
        }
        require(hex(hash.digest()).equals(digest));
    }

    private void prepare() throws Exception {
        JSONObject data = index();
        JSONArray files = data.getJSONArray("files");
        require(files.length() > 0 && files.length() <= 50000);
        File home = getFilesDir().getCanonicalFile();
        File builds = folder(home, "builds", true);
        File profiles = folder(home, "profiles", true);
        File target = child(builds, INDEX);
        try (RandomAccessFile lock = new RandomAccessFile(child(builds, ".lock"), "rw");
             FileLock held = lock.getChannel().lock()) {
            require(held.isValid());
            boolean create = !target.exists();
            File stage = create ? child(builds, ".stage-" + UUID.randomUUID()) : target;
            if (create) require(stage.mkdir());
            require(stage.isDirectory());
            byte[] buffer = new byte[65536];
            for (int i = 0; i < files.length(); ++i) verifyOrCopy(stage, files.getJSONObject(i), buffer, create);
            if (create) {
                folder(stage, "logs", true);
                folder(folder(stage, "cache", true), "ksc", true);
                // The old build and all player data remain untouched, even
                // if extraction stops before this same-directory rename.
                require(!target.exists() && stage.renameTo(target));
            }
        }
        contentPath = target.getAbsolutePath();
        playerPath = profiles.getAbsolutePath();
    }
}
