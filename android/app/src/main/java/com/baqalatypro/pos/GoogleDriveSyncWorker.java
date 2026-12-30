package com.baqalatypro.pos;

import android.Manifest;
import android.accounts.Account;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

/**
 * Background WorkManager worker that uploads staged Google Drive snapshots reliably
 * even after the app is closed or the device is restarted.
 * Supports both gzip-compressed (.json.gz) and legacy plain UTF-8 (.json) staged payloads.
 * Never deletes the staged file until Drive confirms atomic upload + SHA-256 verification.
 * Strictly preserves least-privilege drive.file scope and never logs OAuth tokens or secrets.
 */
public class GoogleDriveSyncWorker extends Worker {
    private static final String TAG = "GoogleDriveSyncWorker";
    static final String PREFS_NAME = "baqalaty_drive_prefs";
    static final String STAGED_CONTENT_FILE = "drive_pending_upload.json";
    static final String STAGED_META_FILE = "drive_pending_meta.json";
    static final String DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
    static final String PERIODIC_WORK_NAME = "baqalaty_google_drive_periodic_sync";
    private static final String NOTIF_CHANNEL_ID = "baqalaty_drive_sync_alerts";
    private static final int NOTIF_ID = 4812;

    public GoogleDriveSyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String email = prefs.getString("email", null);
        if (email == null || email.trim().isEmpty()) {
            return Result.success();
        }

        File contentFile = new File(context.getFilesDir(), STAGED_CONTENT_FILE);
        File metaFile = new File(context.getFilesDir(), STAGED_META_FILE);
        if (!contentFile.exists() || !metaFile.exists()) {
            return Result.success();
        }

        try {
            byte[] payloadBytes = readBytesFile(contentFile);
            JSONObject meta = new JSONObject(new String(readBytesFile(metaFile), StandardCharsets.UTF_8));
            String storeFolderId = meta.getString("storeFolderId");
            String fileName = meta.getString("fileName");
            String innerSha256 = meta.optString("sha256", "");
            String encoding = meta.optString("encoding", "utf8");
            String contentType = meta.optString("contentType", "gzip".equalsIgnoreCase(encoding) ? "application/gzip" : "application/json; charset=UTF-8");
            boolean isGzip = "gzip".equalsIgnoreCase(encoding) || GoogleDriveBackupPlugin.isGzipBytes(payloadBytes);
            int pendingCount = meta.optInt("pendingCount", 0);
            int syncedSeq = meta.optInt("syncedSeq", 0);
            String storeKey = meta.optString("storeKey", prefs.getString("storeKey", "store_local_1"));
            Map<String, String> appProps = new HashMap<>();
            JSONObject propsObj = meta.optJSONObject("appProperties");
            if (propsObj != null) {
                Iterator<String> keys = propsObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    appProps.put(k, propsObj.optString(k, ""));
                }
            }

            AuthorizationRequest authRequest = AuthorizationRequest.builder()
                    .setRequestedScopes(Collections.singletonList(new Scope(DRIVE_FILE_SCOPE)))
                    .setAccount(new Account(email.trim(), "com.google"))
                    .build();

            AuthorizationResult authResult = Tasks.await(
                    Identity.getAuthorizationClient(context).authorize(authRequest)
            );
            if (authResult.hasResolution() || authResult.getAccessToken() == null) {
                Log.w(TAG, "Background sync requires interactive re-authorization.");
                String arabicMsg = "انتهت صلاحية ربط حساب Google. يرجى فتح الإعدادات وإعادة الربط لاستكمال النسخ التلقائي.";
                prefs.edit()
                        .putBoolean("needsInteractiveAuth", true)
                        .putInt("lastHttpStatus", 401)
                        .putString("lastBackgroundError", arabicMsg)
                        .putString("lastDevError", "auth_resolution_required")
                        .apply();
                showSyncAlertNotification(context, "توقف النسخ الاحتياطي التلقائي", arabicMsg);
                return Result.failure();
            }

            String token = authResult.getAccessToken();
            JSONObject uploaded;
            try {
                uploaded = GoogleDriveBackupPlugin.performAtomicUploadBytes(
                        token,
                        storeFolderId,
                        fileName,
                        payloadBytes,
                        contentType,
                        isGzip,
                        innerSha256,
                        appProps
                );
            } catch (GoogleDriveBackupPlugin.DriveHttpException folderErr) {
                if ("folder_missing".equals(folderErr.code)) {
                    // Self-heal deleted/moved store folder once in background before giving up
                    String recoveredFolderId = GoogleDriveBackupPlugin.recoverStoreFolderInBackground(token, storeKey, prefs);
                    if (recoveredFolderId != null && !recoveredFolderId.isEmpty()) {
                        storeFolderId = recoveredFolderId;
                        uploaded = GoogleDriveBackupPlugin.performAtomicUploadBytes(
                                token,
                                storeFolderId,
                                fileName,
                                payloadBytes,
                                contentType,
                                isGzip,
                                innerSha256,
                                appProps
                        );
                    } else {
                        throw folderErr;
                    }
                } else {
                    throw folderErr;
                }
            }

            if (!uploaded.optBoolean("verified", false)) {
                Log.w(TAG, "Background upload integrity verification failed for file=" + fileName);
                prefs.edit()
                        .putString("lastBackgroundError", "فشل التحقق من سلامة النسخة الاحتياطية أثناء المزامنة. بياناتك المحلية محفوظة.")
                        .putString("lastDevError", "background_integrity_mismatch")
                        .apply();
                return Result.retry();
            }

            String uploadedFileId = uploaded.optString("fileId", "");
            String uploadedFileName = uploaded.optString("name", fileName);
            String nowIso = utcIsoNow();

            // Confirmed verified on Drive -> safe to remove staged file and update diagnostics.
            //noinspection ResultOfMethodCallIgnored
            contentFile.delete();
            //noinspection ResultOfMethodCallIgnored
            metaFile.delete();

            int prevSyncedSeq = prefs.getInt("lastWorkerSyncedSeq", 0);
            int nextSyncedSeq = Math.max(prevSyncedSeq, syncedSeq);
            prefs.edit()
                    .putBoolean("needsInteractiveAuth", false)
                    .putString("lastBackgroundSyncAt", nowIso)
                    .putString("lastUploadAt", nowIso)
                    .putString("lastFileId", uploadedFileId)
                    .putString("lastFolderId", storeFolderId)
                    .putString("storeFolderId", storeFolderId)
                    .putString("lastFileName", uploadedFileName)
                    .putString("lastWorkerUploadedFileName", uploadedFileName)
                    .putInt("lastWorkerSyncedSeq", nextSyncedSeq)
                    .putInt("lastPendingCount", 0)
                    .putInt("lastHttpStatus", 200)
                    .putString("lastIntegrityResult", "verified")
                    .remove("lastBackgroundError")
                    .remove("lastDevError")
                    .apply();

            Log.i(TAG, "Background Drive upload verified fileId=" + uploadedFileId
                    + " bytes=" + payloadBytes.length + " gzip=" + isGzip + " prevPending=" + pendingCount);
            return Result.success();
        } catch (GoogleDriveBackupPlugin.DriveHttpException e) {
            String arabicMessage = GoogleDriveBackupPlugin.mapDriveErrorToArabic(e.code, e.httpStatus);
            Log.w(TAG, "Background Drive sync HTTP error code=" + e.code + " status=" + e.httpStatus);
            prefs.edit()
                    .putInt("lastHttpStatus", e.httpStatus)
                    .putString("lastBackgroundError", arabicMessage)
                    .putString("lastDevError", "code=" + e.code + ",http=" + e.httpStatus)
                    .apply();
            if ("auth_expired".equals(e.code)) {
                prefs.edit().putBoolean("needsInteractiveAuth", true).apply();
                showSyncAlertNotification(context, "توقف النسخ الاحتياطي التلقائي", arabicMessage);
                return Result.failure();
            }
            if ("quota_exceeded".equals(e.code)) {
                showSyncAlertNotification(context, "مساحة Google Drive ممتلئة", arabicMessage);
                return Result.failure();
            }
            if ("folder_missing".equals(e.code)) {
                showSyncAlertNotification(context, "تعذر العثور على مجلد النسخ", arabicMessage);
                return Result.failure();
            }
            return Result.retry();
        } catch (Exception e) {
            String arabicMessage = GoogleDriveBackupPlugin.mapDriveErrorToArabic("network_error", 0);
            Log.w(TAG, "Background Google Drive sync retry needed: " + e.getClass().getSimpleName());
            prefs.edit()
                    .putInt("lastHttpStatus", 0)
                    .putString("lastBackgroundError", arabicMessage)
                    .putString("lastDevError", e.getClass().getSimpleName())
                    .apply();
            return Result.retry();
        }
    }

    private static void showSyncAlertNotification(Context context, String title, String message) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    return;
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = context.getSystemService(NotificationManager.class);
                if (nm != null) {
                    NotificationChannel channel = new NotificationChannel(
                            NOTIF_CHANNEL_ID,
                            "تنبيهات النسخ الاحتياطي",
                            NotificationManager.IMPORTANCE_DEFAULT
                    );
                    channel.setDescription("تنبيهات توقف المزامنة التلقائية أو امتلاء مساحة Google Drive.");
                    nm.createNotificationChannel(channel);
                }
            }
            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, NOTIF_CHANNEL_ID)
                    .setSmallIcon(context.getApplicationInfo().icon)
                    .setContentTitle(title)
                    .setContentText(message)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(message))
                    .setAutoCancel(true)
                    .setPriority(NotificationCompat.PRIORITY_DEFAULT);
            NotificationManagerCompat.from(context).notify(NOTIF_ID, builder.build());
        } catch (Exception ignored) {
            // Notifications must never crash background sync
        }
    }

    static String utcIsoNow() {
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        return iso.format(new Date());
    }

    private static byte[] readBytesFile(File file) throws Exception {
        try (FileInputStream in = new FileInputStream(file);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        }
    }
}
