package com.baqalatypro.pos;

import android.accounts.Account;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import androidx.annotation.NonNull;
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
 * Never deletes the staged file until Drive confirms atomic upload + SHA-256 verification.
 * Strictly preserves least-privilege drive.file scope and never logs OAuth tokens or secrets.
 */
public class GoogleDriveSyncWorker extends Worker {
    private static final String TAG = "GoogleDriveSyncWorker";
    static final String PREFS_NAME = "baqalaty_drive_prefs";
    static final String STAGED_CONTENT_FILE = "drive_pending_upload.json";
    static final String STAGED_META_FILE = "drive_pending_meta.json";
    static final String DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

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
            String content = readUtf8File(contentFile);
            JSONObject meta = new JSONObject(readUtf8File(metaFile));
            String storeFolderId = meta.getString("storeFolderId");
            String fileName = meta.getString("fileName");
            String innerSha256 = meta.optString("sha256", "");
            int pendingCount = meta.optInt("pendingCount", 0);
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
                prefs.edit()
                        .putBoolean("needsInteractiveAuth", true)
                        .putInt("lastHttpStatus", 401)
                        .putString("lastBackgroundError", "انتهت صلاحية ربط حساب Google. يرجى إعادة الربط من الإعدادات.")
                        .putString("lastDevError", "auth_resolution_required")
                        .apply();
                return Result.failure();
            }

            String token = authResult.getAccessToken();
            JSONObject uploaded = GoogleDriveBackupPlugin.performAtomicUpload(
                    token,
                    storeFolderId,
                    fileName,
                    content,
                    innerSha256,
                    appProps
            );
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

            prefs.edit()
                    .putBoolean("needsInteractiveAuth", false)
                    .putString("lastBackgroundSyncAt", nowIso)
                    .putString("lastUploadAt", nowIso)
                    .putString("lastFileId", uploadedFileId)
                    .putString("lastFolderId", storeFolderId)
                    .putString("lastFileName", uploadedFileName)
                    .putInt("lastPendingCount", pendingCount)
                    .putInt("lastHttpStatus", 200)
                    .putString("lastIntegrityResult", "verified")
                    .remove("lastBackgroundError")
                    .remove("lastDevError")
                    .apply();

            Log.i(TAG, "Background Drive upload verified fileId=" + uploadedFileId
                    + " folderId=" + storeFolderId + " fileName=" + uploadedFileName);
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
                return Result.failure();
            }
            if ("folder_missing".equals(e.code)) {
                // Keep staged file intact so the foreground app can re-resolve the folder and retry safely.
                return Result.failure();
            }
            return Result.retry();
        } catch (Exception e) {
            String msg = e.getMessage() == null ? "" : e.getMessage();
            String arabicMessage = GoogleDriveBackupPlugin.mapDriveErrorToArabic("network_error", 0);
            Log.w(TAG, "Background Google Drive sync retry needed: " + e.getClass().getSimpleName() + " " + msg);
            prefs.edit()
                    .putInt("lastHttpStatus", 0)
                    .putString("lastBackgroundError", arabicMessage)
                    .putString("lastDevError", e.getClass().getSimpleName())
                    .apply();
            return Result.retry();
        }
    }

    static String utcIsoNow() {
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        return iso.format(new Date());
    }

    private static String readUtf8File(File file) throws Exception {
        try (FileInputStream in = new FileInputStream(file);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
