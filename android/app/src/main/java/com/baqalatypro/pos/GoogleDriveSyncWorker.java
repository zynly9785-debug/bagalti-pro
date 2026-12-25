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

import java.io.File;
import java.io.FileInputStream;
import java.io.ByteArrayOutputStream;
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
                prefs.edit()
                        .putBoolean("needsInteractiveAuth", true)
                        .putString("lastBackgroundError", "انتهت صلاحية تفويض Google Drive؛ يرجى إعادة ربط الحساب من الإعدادات.")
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
                prefs.edit().putString("lastBackgroundError", "فشل التحقق من سلامة النسخة المرفوعة في الخلفية.").apply();
                return Result.retry();
            }

            // Confirmed verified on Drive → safe to remove staged file and update timestamp.
            //noinspection ResultOfMethodCallIgnored
            contentFile.delete();
            //noinspection ResultOfMethodCallIgnored
            metaFile.delete();

            SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            iso.setTimeZone(TimeZone.getTimeZone("UTC"));
            prefs.edit()
                    .putBoolean("needsInteractiveAuth", false)
                    .putString("lastBackgroundSyncAt", iso.format(new Date()))
                    .remove("lastBackgroundError")
                    .apply();

            return Result.success();
        } catch (Exception e) {
            Log.w(TAG, "Background Google Drive sync retry needed: " + e.getMessage());
            prefs.edit().putString("lastBackgroundError", e.getMessage()).apply();
            return Result.retry();
        }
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
