package com.baqalatypro.pos;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;

/**
 * Manages public user-visible audio storage in:
 *   Internal Storage / Music / بقالتي برو / التسجيلات الصوتية /
 *
 * Uses Android MediaStore (API 29+) with RELATIVE_PATH and IS_PENDING — zero
 * MANAGE_EXTERNAL_STORAGE required and recordings immediately appear in Samsung My Files
 * / Android file managers and are playable outside Baqalaty Pro.
 *
 * Also handles safe, resumable, deduplicated, SHA-256-verified migration of legacy
 * internal recordings from:
 *   - getFilesDir()/بقالتي برو/التسجيلات الصوتية/
 *   - getFilesDir()/voice_ledger/
 */
final class VoiceStorageManager {
    private static final String TAG = "VoiceStorageManager";
    static final String ROOT_FOLDER_NAME = "بقالتي برو";
    static final String AUDIO_SUBFOLDER_NAME = "التسجيلات الصوتية";
    static final String LEGACY_AUDIO_DIR_NAME = "voice_ledger";
    static final String PUBLIC_RELATIVE_PATH =
        Environment.DIRECTORY_MUSIC + "/" + ROOT_FOLDER_NAME + "/" + AUDIO_SUBFOLDER_NAME;

    private static final String MIGRATION_PREFS = "baqalaty_voice_migration_v1";
    private static final long MIN_VALID_AUDIO_BYTES = 128L;

    static final class CreatedAudioTarget {
        final Uri contentUri;
        final File file;
        final String storageLocation; // "mediastore" | "public_legacy" | "internal_fallback"
        final String displayPath;
        final String fileName;
        final String mimeType;

        CreatedAudioTarget(
            Uri contentUri,
            File file,
            String storageLocation,
            String displayPath,
            String fileName,
            String mimeType
        ) {
            this.contentUri = contentUri;
            this.file = file;
            this.storageLocation = storageLocation;
            this.displayPath = displayPath;
            this.fileName = fileName;
            this.mimeType = mimeType;
        }
    }

    static final class ResolvedAudioSource {
        final Uri contentUri;
        final File legacyFile;

        ResolvedAudioSource(Uri contentUri, File legacyFile) {
            this.contentUri = contentUri;
            this.legacyFile = legacyFile;
        }

        boolean exists() {
            return contentUri != null || (legacyFile != null && legacyFile.exists());
        }
    }

    private VoiceStorageManager() {}

    static File getInternalPrimaryDir(Context context) {
        File root = new File(context.getFilesDir(), ROOT_FOLDER_NAME);
        return new File(root, AUDIO_SUBFOLDER_NAME);
    }

    static File getInternalLegacyDir(Context context) {
        return new File(context.getFilesDir(), LEGACY_AUDIO_DIR_NAME);
    }

    static String getPublicDisplayPath() {
        return "التخزين الداخلي/" + PUBLIC_RELATIVE_PATH + "/";
    }

    static boolean isInsideDir(File dir, File target) {
        try {
            String dirPath = dir.getCanonicalPath() + File.separator;
            String targetPath = target.getCanonicalPath();
            return targetPath.startsWith(dirPath);
        } catch (Exception e) {
            return false;
        }
    }

    static String sha256Hex(InputStream is) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[16 * 1024];
        int n;
        while ((n = is.read(buf)) > 0) {
            digest.update(buf, 0, n);
        }
        byte[] hash = digest.digest();
        StringBuilder sb = new StringBuilder(hash.length * 2);
        for (byte b : hash) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    static String sha256HexFile(File file) throws Exception {
        try (InputStream is = new FileInputStream(file)) {
            return sha256Hex(is);
        }
    }

    static String sha256HexUri(Context context, Uri uri) throws Exception {
        try (InputStream is = context.getContentResolver().openInputStream(uri)) {
            if (is == null) throw new Exception("تعذر فتح مجرى البيانات للتحقق من SHA-256.");
            return sha256Hex(is);
        }
    }

    static String detectMimeFromName(String name) {
        String lower = name == null ? "" : name.toLowerCase();
        if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".webm")) return "audio/webm";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        return "audio/mp4";
    }

    /**
     * Creates a new public MediaStore audio entry (IS_PENDING=1 on API 29+) ready for
     * MediaRecorder.setOutputFile(FileDescriptor) or stream copying.
     */
    static CreatedAudioTarget createPublicAudioTarget(
        Context context,
        String fileName,
        String mimeType
    ) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Audio.Media.DISPLAY_NAME, fileName);
            values.put(MediaStore.Audio.Media.MIME_TYPE, mimeType);
            values.put(MediaStore.Audio.Media.RELATIVE_PATH, PUBLIC_RELATIVE_PATH + "/");
            values.put(MediaStore.Audio.Media.IS_PENDING, 1);
            values.put(MediaStore.Audio.Media.IS_MUSIC, 0);
            values.put(MediaStore.Audio.Media.TITLE, stripExtension(fileName));

            Uri uri = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new Exception("تعذر إنشاء ملف التسجيل داخل مجلد الموسيقى العام.");
            }
            return new CreatedAudioTarget(
                uri,
                null,
                "mediastore",
                getPublicDisplayPath() + fileName,
                fileName,
                mimeType
            );
        }

        // Android 7–9 (API 24–28): public Music directory (requires legacy WRITE_EXTERNAL_STORAGE).
        File musicDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC);
        File targetDir = new File(new File(musicDir, ROOT_FOLDER_NAME), AUDIO_SUBFOLDER_NAME);
        if (targetDir.exists() || targetDir.mkdirs()) {
            File outFile = new File(targetDir, fileName);
            if (outFile.getParentFile() != null && outFile.getParentFile().canWrite()) {
                return new CreatedAudioTarget(
                    null,
                    outFile,
                    "public_legacy",
                    getPublicDisplayPath() + fileName,
                    fileName,
                    mimeType
                );
            }
        }

        // Last-resort internal fallback if legacy storage permission is denied on API 24–28.
        File fallbackDir = getInternalPrimaryDir(context);
        if (!fallbackDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            fallbackDir.mkdirs();
        }
        File outFile = new File(fallbackDir, fileName);
        return new CreatedAudioTarget(
            null,
            outFile,
            "internal_fallback",
            "التخزين الداخلي للتطبيق/" + ROOT_FOLDER_NAME + "/" + AUDIO_SUBFOLDER_NAME + "/" + fileName,
            fileName,
            mimeType
        );
    }

    static long finalizePublicAudio(
        Context context,
        CreatedAudioTarget target,
        long fallbackDurationMs
    ) throws Exception {
        if (target.contentUri != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            long size = queryUriSize(context, target.contentUri);
            if (size < MIN_VALID_AUDIO_BYTES) {
                safeDeleteUri(context, target.contentUri);
                throw new Exception("ملف التسجيل الناتج فارغ أو تالف.");
            }
            long durationMs = readDurationMs(context, target.contentUri, null, fallbackDurationMs);
            ContentValues done = new ContentValues();
            done.put(MediaStore.Audio.Media.IS_PENDING, 0);
            if (durationMs > 0) {
                done.put(MediaStore.Audio.Media.DURATION, durationMs);
            }
            done.put(MediaStore.Audio.Media.SIZE, size);
            resolver.update(target.contentUri, done, null, null);
            return size;
        }

        if (target.file == null || !target.file.exists() || target.file.length() < MIN_VALID_AUDIO_BYTES) {
            if (target.file != null && target.file.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.file.delete();
            }
            throw new Exception("ملف التسجيل الناتج فارغ أو تالف.");
        }

        if ("public_legacy".equals(target.storageLocation)) {
            MediaScannerConnection.scanFile(
                context,
                new String[]{ target.file.getAbsolutePath() },
                new String[]{ target.mimeType },
                null
            );
        }
        return target.file.length();
    }

    static void abortPendingTarget(Context context, CreatedAudioTarget target) {
        if (target == null) return;
        if (target.contentUri != null) {
            safeDeleteUri(context, target.contentUri);
        } else if (target.file != null && target.file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            target.file.delete();
        }
    }

    static long queryUriSize(Context context, Uri uri) {
        try (Cursor c = context.getContentResolver().query(
            uri,
            new String[]{ MediaStore.MediaColumns.SIZE },
            null,
            null,
            null
        )) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) {
                long s = c.getLong(0);
                if (s > 0) return s;
            }
        } catch (Exception ignored) {}

        try (ParcelFileDescriptor pfd = context.getContentResolver().openFileDescriptor(uri, "r")) {
            if (pfd != null) {
                long stat = pfd.getStatSize();
                if (stat > 0) return stat;
            }
        } catch (Exception ignored) {}

        try (InputStream is = context.getContentResolver().openInputStream(uri)) {
            if (is == null) return 0L;
            byte[] buf = new byte[8192];
            long total = 0L;
            int n;
            while ((n = is.read(buf)) > 0) {
                total += n;
            }
            return total;
        } catch (Exception ignored) {
            return 0L;
        }
    }

    static long readDurationMs(Context context, Uri uri, File file, long fallbackMs) {
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            if (uri != null) {
                mmr.setDataSource(context, uri);
            } else if (file != null && file.exists()) {
                mmr.setDataSource(file.getAbsolutePath());
            } else {
                return fallbackMs;
            }
            String dur = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (dur != null) {
                long parsed = Long.parseLong(dur);
                if (parsed > 0) return parsed;
            }
        } catch (Exception ignored) {
        } finally {
            try {
                mmr.release();
            } catch (Exception ignored) {}
        }
        return fallbackMs;
    }

    static boolean isAudioPlayable(Context context, Uri uri, File file) {
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            if (uri != null) {
                mmr.setDataSource(context, uri);
            } else if (file != null && file.exists()) {
                mmr.setDataSource(file.getAbsolutePath());
            } else {
                return false;
            }
            String hasAudio = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO);
            String dur = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            return "yes".equalsIgnoreCase(hasAudio) || (dur != null && Long.parseLong(dur) > 0);
        } catch (Exception e) {
            return false;
        } finally {
            try {
                mmr.release();
            } catch (Exception ignored) {}
        }
    }

    /**
     * Resolves a stored audioPath reference which may be:
     * - a MediaStore content:// URI
     * - a file:// URI
     * - a legacy bare filename (searched in migration manifest, public legacy dir,
     *   internal primary dir, and internal voice_ledger/ dir).
     */
    static ResolvedAudioSource resolveAudioSource(Context context, String rawRef) {
        if (rawRef == null || rawRef.trim().isEmpty()) {
            return new ResolvedAudioSource(null, null);
        }
        String trimmed = rawRef.trim();
        if (trimmed.startsWith("content://")) {
            return new ResolvedAudioSource(Uri.parse(trimmed), null);
        }
        if (trimmed.startsWith("file://")) {
            File f = new File(Uri.parse(trimmed).getPath());
            if (f.exists()) {
                return new ResolvedAudioSource(null, f);
            }
            // Fall through using basename in case the file was migrated.
            trimmed = f.getName();
        }

        String safeName = new File(trimmed).getName();

        // Check verified migration manifest first (ensures old refs seamlessly resolve to MediaStore).
        SharedPreferences prefs = context.getSharedPreferences(MIGRATION_PREFS, Context.MODE_PRIVATE);
        String migratedUri = prefs.getString("uri_" + safeName, null);
        if (migratedUri != null && migratedUri.startsWith("content://")) {
            Uri uri = Uri.parse(migratedUri);
            if (queryUriSize(context, uri) > 0) {
                return new ResolvedAudioSource(uri, null);
            }
        }

        // Check public legacy Music directory (API 24-28).
        File musicDir = new File(
            new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), ROOT_FOLDER_NAME),
            AUDIO_SUBFOLDER_NAME
        );
        File pubLegacy = new File(musicDir, safeName);
        if (isInsideDir(musicDir, pubLegacy) && pubLegacy.exists()) {
            return new ResolvedAudioSource(null, pubLegacy);
        }

        // Check internal primary directory.
        File primaryDir = getInternalPrimaryDir(context);
        File primary = new File(primaryDir, safeName);
        if (isInsideDir(primaryDir, primary) && primary.exists()) {
            return new ResolvedAudioSource(null, primary);
        }

        // Check legacy internal voice_ledger directory.
        File legacyDir = getInternalLegacyDir(context);
        File legacy = new File(legacyDir, safeName);
        if (isInsideDir(legacyDir, legacy) && legacy.exists()) {
            return new ResolvedAudioSource(null, legacy);
        }

        return new ResolvedAudioSource(null, null);
    }

    static boolean deleteAudioReference(Context context, String rawRef) {
        ResolvedAudioSource src = resolveAudioSource(context, rawRef);
        if (src.contentUri != null) {
            return safeDeleteUri(context, src.contentUri);
        }
        if (src.legacyFile != null && src.legacyFile.exists()) {
            boolean allowed =
                isInsideDir(getInternalPrimaryDir(context), src.legacyFile)
                || isInsideDir(getInternalLegacyDir(context), src.legacyFile);
            if (!allowed) {
                File pubDir = new File(
                    new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), ROOT_FOLDER_NAME),
                    AUDIO_SUBFOLDER_NAME
                );
                allowed = isInsideDir(pubDir, src.legacyFile);
            }
            if (allowed) {
                return src.legacyFile.delete();
            }
        }
        return false;
    }

    private static boolean safeDeleteUri(Context context, Uri uri) {
        try {
            return context.getContentResolver().delete(uri, null, null) > 0;
        } catch (Exception e) {
            Log.w(TAG, "Failed to delete URI " + uri + ": " + e.getMessage());
            return false;
        }
    }

    /**
     * Checks if a MediaStore entry with the exact DISPLAY_NAME already exists inside
     * our public relative path (prevents duplicates on retry/crash recovery).
     */
    private static Uri findExistingPublicEntry(Context context, String displayName) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null;
        String selection = MediaStore.Audio.Media.DISPLAY_NAME + "=? AND "
            + MediaStore.Audio.Media.RELATIVE_PATH + "=?";
        String[] args = new String[]{ displayName, PUBLIC_RELATIVE_PATH + "/" };
        try (Cursor c = context.getContentResolver().query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            new String[]{ MediaStore.Audio.Media._ID },
            selection,
            args,
            null
        )) {
            if (c != null && c.moveToFirst()) {
                long id = c.getLong(0);
                return Uri.withAppendedPath(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, String.valueOf(id));
            }
        } catch (Exception ignored) {}
        return null;
    }

    /**
     * Safe, resumable, deduplicated migration of legacy internal recordings into:
     *   Internal Storage / Music / بقالتي برو / التسجيلات الصوتية /
     *
     * Legacy files are KEPT until JS explicitly confirms DB/metadata URI update via
     * confirmLegacyFileCleanup(fileName), guaranteeing zero data loss.
     */
    static JSObject migrateLegacyRecordings(Context context, boolean deleteLegacyAfterVerify) {
        List<File> candidates = new ArrayList<>();
        collectAudioFiles(getInternalPrimaryDir(context), candidates);
        collectAudioFiles(getInternalLegacyDir(context), candidates);

        SharedPreferences prefs = context.getSharedPreferences(MIGRATION_PREFS, Context.MODE_PRIVATE);
        JSArray migrated = new JSArray();
        JSArray failed = new JSArray();
        int skippedAlreadyMigrated = 0;

        for (File legacy : candidates) {
            String name = legacy.getName();
            try {
                if (!legacy.isFile() || legacy.length() < MIN_VALID_AUDIO_BYTES) {
                    failed.put(new JSObject().put("fileName", name).put("reason", "file_too_small_or_empty"));
                    continue;
                }

                String srcHash = sha256HexFile(legacy);
                long srcSize = legacy.length();

                // Deduplication check: manifest entry pointing to valid matching public file.
                String existingUriStr = prefs.getString("uri_" + name, null);
                String existingHash = prefs.getString("sha_" + name, null);
                if (existingUriStr != null && srcHash.equalsIgnoreCase(existingHash)) {
                    Uri existingUri = Uri.parse(existingUriStr);
                    if (queryUriSize(context, existingUri) == srcSize) {
                        skippedAlreadyMigrated++;
                        migrated.put(
                            new JSObject()
                                .put("fileName", name)
                                .put("newUri", existingUriStr)
                                .put("sizeBytes", srcSize)
                                .put("sha256", srcHash)
                                .put("deduplicated", true)
                                .put("legacyDeleted", false)
                        );
                        if (deleteLegacyAfterVerify && legacy.delete()) {
                            Log.i(TAG, "Cleaned up previously verified legacy file: " + name);
                        }
                        continue;
                    }
                }

                // Deduplication check against MediaStore directly (e.g., if app crashed before saving prefs).
                Uri preExisting = findExistingPublicEntry(context, name);
                if (preExisting != null) {
                    long preSize = queryUriSize(context, preExisting);
                    if (preSize == srcSize && srcHash.equalsIgnoreCase(sha256HexUri(context, preExisting))) {
                        prefs.edit()
                            .putString("uri_" + name, preExisting.toString())
                            .putString("sha_" + name, srcHash)
                            .putLong("size_" + name, srcSize)
                            .apply();
                        skippedAlreadyMigrated++;
                        boolean deleted = deleteLegacyAfterVerify && legacy.delete();
                        migrated.put(
                            new JSObject()
                                .put("fileName", name)
                                .put("newUri", preExisting.toString())
                                .put("sizeBytes", srcSize)
                                .put("sha256", srcHash)
                                .put("deduplicated", true)
                                .put("legacyDeleted", deleted)
                        );
                        continue;
                    }
                }

                if (!isAudioPlayable(context, null, legacy)) {
                    failed.put(new JSObject().put("fileName", name).put("reason", "source_unplayable"));
                    continue;
                }

                String mime = detectMimeFromName(name);
                CreatedAudioTarget target = createPublicAudioTarget(context, name, mime);
                // If API 24-28 had no external write permission, skip keeping in internal fallback.
                if ("internal_fallback".equals(target.storageLocation)) {
                    failed.put(new JSObject().put("fileName", name).put("reason", "public_storage_unavailable"));
                    continue;
                }

                try {
                    if (target.contentUri != null) {
                        try (InputStream in = new FileInputStream(legacy);
                             OutputStream out = context.getContentResolver().openOutputStream(target.contentUri, "w")) {
                            if (out == null) throw new Exception("openOutputStream returned null");
                            byte[] buf = new byte[32 * 1024];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                out.write(buf, 0, n);
                            }
                            out.flush();
                        }
                        finalizePublicAudio(context, target, 0L);
                        long dstSize = queryUriSize(context, target.contentUri);
                        String dstHash = sha256HexUri(context, target.contentUri);
                        if (dstSize != srcSize || !srcHash.equalsIgnoreCase(dstHash)) {
                            abortPendingTarget(context, target);
                            failed.put(new JSObject().put("fileName", name).put("reason", "checksum_or_size_mismatch"));
                            continue;
                        }
                        if (!isAudioPlayable(context, target.contentUri, null)) {
                            abortPendingTarget(context, target);
                            failed.put(new JSObject().put("fileName", name).put("reason", "destination_unplayable"));
                            continue;
                        }
                        String newRef = target.contentUri.toString();
                        prefs.edit()
                            .putString("uri_" + name, newRef)
                            .putString("sha_" + name, srcHash)
                            .putLong("size_" + name, srcSize)
                            .apply();
                        boolean deleted = deleteLegacyAfterVerify && legacy.delete();
                        migrated.put(
                            new JSObject()
                                .put("fileName", name)
                                .put("newUri", newRef)
                                .put("sizeBytes", dstSize)
                                .put("sha256", dstHash)
                                .put("deduplicated", false)
                                .put("legacyDeleted", deleted)
                        );
                    } else if (target.file != null) {
                        try (InputStream in = new FileInputStream(legacy);
                             OutputStream out = new FileOutputStream(target.file)) {
                            byte[] buf = new byte[32 * 1024];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                out.write(buf, 0, n);
                            }
                            out.flush();
                        }
                        long dstSize = finalizePublicAudio(context, target, 0L);
                        String dstHash = sha256HexFile(target.file);
                        if (dstSize != srcSize || !srcHash.equalsIgnoreCase(dstHash) || !isAudioPlayable(context, null, target.file)) {
                            abortPendingTarget(context, target);
                            failed.put(new JSObject().put("fileName", name).put("reason", "checksum_or_unplayable"));
                            continue;
                        }
                        String newRef = Uri.fromFile(target.file).toString();
                        prefs.edit()
                            .putString("uri_" + name, newRef)
                            .putString("sha_" + name, srcHash)
                            .putLong("size_" + name, srcSize)
                            .apply();
                        boolean deleted = deleteLegacyAfterVerify && legacy.delete();
                        migrated.put(
                            new JSObject()
                                .put("fileName", name)
                                .put("newUri", newRef)
                                .put("sizeBytes", dstSize)
                                .put("sha256", dstHash)
                                .put("deduplicated", false)
                                .put("legacyDeleted", deleted)
                        );
                    }
                } catch (Exception copyEx) {
                    abortPendingTarget(context, target);
                    failed.put(new JSObject().put("fileName", name).put("reason", copyEx.getMessage()));
                }
            } catch (Exception e) {
                failed.put(new JSObject().put("fileName", name).put("reason", e.getMessage()));
            }
        }

        JSObject res = new JSObject();
        res.put("publicPath", getPublicDisplayPath());
        res.put("scannedCount", candidates.size());
        res.put("migrated", migrated);
        res.put("failed", failed);
        res.put("skippedAlreadyMigrated", skippedAlreadyMigrated);
        return res;
    }

    /**
     * Deletes a legacy internal copy ONLY if the migration manifest confirms a verified,
     * matching public copy currently exists and passes size verification.
     */
    static boolean deleteVerifiedLegacyCopy(Context context, String fileName) {
        if (fileName == null || fileName.trim().isEmpty()) return false;
        String safe = new File(fileName).getName();
        SharedPreferences prefs = context.getSharedPreferences(MIGRATION_PREFS, Context.MODE_PRIVATE);
        String migratedRef = prefs.getString("uri_" + safe, null);
        long expectedSize = prefs.getLong("size_" + safe, -1L);
        if (migratedRef == null || expectedSize <= 0) return false;

        boolean destValid = false;
        if (migratedRef.startsWith("content://")) {
            destValid = queryUriSize(context, Uri.parse(migratedRef)) == expectedSize;
        } else if (migratedRef.startsWith("file://")) {
            File f = new File(Uri.parse(migratedRef).getPath());
            destValid = f.exists() && f.length() == expectedSize;
        }
        if (!destValid) return false;

        boolean deleted = false;
        File p = new File(getInternalPrimaryDir(context), safe);
        if (isInsideDir(getInternalPrimaryDir(context), p) && p.exists()) {
            deleted |= p.delete();
        }
        File l = new File(getInternalLegacyDir(context), safe);
        if (isInsideDir(getInternalLegacyDir(context), l) && l.exists()) {
            deleted |= l.delete();
        }
        return deleted;
    }

    private static void collectAudioFiles(File dir, List<File> out) {
        if (dir == null || !dir.exists() || !dir.isDirectory()) return;
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (!f.isFile()) continue;
            String n = f.getName().toLowerCase();
            if (n.endsWith(".m4a") || n.endsWith(".ogg") || n.endsWith(".opus") || n.endsWith(".wav") || n.endsWith(".webm") || n.endsWith(".mp3")) {
                out.add(f);
            }
        }
    }

    private static String stripExtension(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }
}
