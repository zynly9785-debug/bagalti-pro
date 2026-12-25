package com.baqalatypro.pos;

import android.accounts.Account;
import android.accounts.AccountManager;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;

import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Native Capacitor plugin for Baqalaty Pro Google Drive backup & restore.
 * Uses official Android AuthorizationClient with least-privilege drive.file scope.
 * No client secrets or refresh tokens are stored in JavaScript or GitHub.
 */
@CapacitorPlugin(name = "GoogleDriveBackup")
public class GoogleDriveBackupPlugin extends Plugin {
    private static final String DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
    private static final String DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
    private static final String UNIQUE_WORK_NAME = "baqalaty_google_drive_sync";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private ActivityResultLauncher<IntentSenderRequest> authResolutionLauncher;
    private PluginCall pendingConnectCall;
    private String pendingAccountEmail;
    private String pendingStoreKey;

    @Override
    public void load() {
        super.load();
        AppCompatActivity activity = getActivity();
        if (activity != null) {
            authResolutionLauncher = activity.registerForActivityResult(
                    new ActivityResultContracts.StartIntentSenderForResult(),
                    this::handleAuthResolutionResult
            );
        }
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(GoogleDriveSyncWorker.PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String storeKey = call.getString("storeKey", "store_local_1");
        boolean switchAccount = Boolean.TRUE.equals(call.getBoolean("switchAccount", false));
        pendingConnectCall = call;
        pendingStoreKey = storeKey;

        String existingEmail = switchAccount ? null : prefs().getString("email", null);
        if (existingEmail != null && !existingEmail.trim().isEmpty()) {
            pendingAccountEmail = existingEmail.trim();
            requestDriveAuthorization(pendingAccountEmail);
            return;
        }

        try {
            Intent picker = AccountManager.newChooseAccountIntent(
                    null,
                    null,
                    new String[]{"com.google"},
                    null,
                    null,
                    null,
                    null
            );
            startActivityForResult(call, picker, "handleAccountPickerResult");
        } catch (Exception e) {
            pendingConnectCall = null;
            call.reject("تعذر فتح منتقي حساب Google: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void handleAccountPickerResult(PluginCall call, ActivityResult result) {
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            pendingConnectCall = null;
            if (call != null) {
                call.reject("تم إلغاء اختيار حساب Google.");
            }
            return;
        }
        String email = result.getData().getStringExtra(AccountManager.KEY_ACCOUNT_NAME);
        if (email == null || email.trim().isEmpty()) {
            pendingConnectCall = null;
            if (call != null) {
                call.reject("لم يتم استلام بريد إلكتروني صالح من حساب Google.");
            }
            return;
        }
        pendingAccountEmail = email.trim();
        pendingConnectCall = call;
        requestDriveAuthorization(pendingAccountEmail);
    }

    private void requestDriveAuthorization(String email) {
        PluginCall call = pendingConnectCall;
        if (call == null) return;

        AuthorizationRequest request = AuthorizationRequest.builder()
                .setRequestedScopes(Collections.singletonList(new Scope(GoogleDriveSyncWorker.DRIVE_FILE_SCOPE)))
                .setAccount(new Account(email, "com.google"))
                .build();

        AuthorizationClient client = Identity.getAuthorizationClient(getContext());
        client.authorize(request)
                .addOnSuccessListener(authResult -> {
                    if (authResult.hasResolution()) {
                        PendingIntent pi = authResult.getPendingIntent();
                        if (pi != null && authResolutionLauncher != null) {
                            IntentSenderRequest sender = new IntentSenderRequest.Builder(pi.getIntentSender()).build();
                            authResolutionLauncher.launch(sender);
                        } else {
                            pendingConnectCall = null;
                            call.reject("تعذر بدء شاشة موافقة Google Drive.");
                        }
                    } else if (authResult.getAccessToken() != null) {
                        saveConnectedState(email, pendingStoreKey);
                        pendingConnectCall = null;
                        call.resolve(buildStatusObject());
                    } else {
                        pendingConnectCall = null;
                        call.reject("لم يرجع Google رمز تفويض صالحاً.");
                    }
                })
                .addOnFailureListener(err -> {
                    pendingConnectCall = null;
                    call.reject("فشل تفويض Google Drive: " + err.getMessage());
                });
    }

    private void handleAuthResolutionResult(ActivityResult result) {
        PluginCall call = pendingConnectCall;
        pendingConnectCall = null;
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("تم رفض أو إلغاء صلاحية الوصول إلى Google Drive.");
            return;
        }
        try {
            AuthorizationResult authResult = Identity.getAuthorizationClient(getContext())
                    .getAuthorizationResultFromIntent(result.getData());
            if (authResult.getAccessToken() == null) {
                call.reject("لم يتم منح صلاحية الوصول إلى Google Drive.");
                return;
            }
            saveConnectedState(pendingAccountEmail, pendingStoreKey);
            call.resolve(buildStatusObject());
        } catch (Exception e) {
            call.reject("تعذر إكمال تفويض Google Drive: " + e.getMessage());
        }
    }

    private void saveConnectedState(String email, String storeKey) {
        SharedPreferences.Editor ed = prefs().edit()
                .putString("email", email)
                .putBoolean("needsInteractiveAuth", false)
                .remove("lastBackgroundError");
        if (storeKey != null && !storeKey.isEmpty()) {
            ed.putString("storeKey", storeKey);
        }
        ed.apply();
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        prefs().edit().clear().apply();
        WorkManager.getInstance(getContext()).cancelUniqueWork(UNIQUE_WORK_NAME);
        JSObject res = new JSObject();
        res.put("disconnected", true);
        call.resolve(res);
    }

    @PluginMethod
    public void ensureFolders(PluginCall call) {
        String rootName = call.getString("rootName", "بقالتي برو");
        String backupsName = call.getString("backupsName", "النسخ الاحتياطية");
        String storeKey = call.getString("storeKey", "store_local_1");

        executor.execute(() -> {
            try {
                String token = acquireSilentToken();
                String rootId = findOrCreateFolder(token, rootName, null);
                String backupsId = findOrCreateFolder(token, backupsName, rootId);
                String storeId = findOrCreateFolder(token, storeKey, backupsId);

                prefs().edit()
                        .putString("rootFolderId", rootId)
                        .putString("backupsFolderId", backupsId)
                        .putString("storeFolderId", storeId)
                        .putString("storeKey", storeKey)
                        .putBoolean("needsInteractiveAuth", false)
                        .apply();

                JSObject res = new JSObject();
                res.put("rootFolderId", rootId);
                res.put("backupsFolderId", backupsId);
                res.put("storeFolderId", storeId);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void uploadSnapshotAtomic(PluginCall call) {
        String storeFolderId = call.getString("storeFolderId");
        String fileName = call.getString("fileName");
        String content = call.getString("content");
        String innerSha256 = call.getString("sha256", "");
        JSObject propsObj = call.getObject("appProperties", new JSObject());

        if (storeFolderId == null || fileName == null || content == null) {
            call.reject("بيانات الرفع غير مكتملة.");
            return;
        }

        Map<String, String> appProps = new HashMap<>();
        Iterator<String> keys = propsObj.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            appProps.put(k, propsObj.optString(k, ""));
        }

        executor.execute(() -> {
            try {
                String token = acquireSilentToken();
                JSONObject uploaded = performAtomicUpload(token, storeFolderId, fileName, content, innerSha256, appProps);
                JSObject res = JSObject.fromJSONObject(uploaded);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void listFiles(PluginCall call) {
        String storeFolderId = call.getString("storeFolderId");
        if (storeFolderId == null || storeFolderId.trim().isEmpty()) {
            call.reject("معرّف مجلد المتجر غير محدد.");
            return;
        }
        executor.execute(() -> {
            try {
                String token = acquireSilentToken();
                String query = "'" + escapeDriveQuery(storeFolderId) + "' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'";
                String url = DRIVE_API_BASE + "/files?q=" + Uri.encode(query)
                        + "&fields=files(id,name,size,modifiedTime,md5Checksum,sha256Checksum,appProperties)&pageSize=100&orderBy=name desc";
                JSONObject json = new JSONObject(httpRequest("GET", url, token, null, null));
                JSONArray rawFiles = json.optJSONArray("files");
                JSArray files = new JSArray();
                if (rawFiles != null) {
                    for (int i = 0; i < rawFiles.length(); i++) {
                        JSONObject f = rawFiles.getJSONObject(i);
                        JSObject mapped = new JSObject();
                        mapped.put("fileId", f.optString("id"));
                        mapped.put("name", f.optString("name"));
                        mapped.put("sizeBytes", f.optLong("size", 0));
                        mapped.put("modifiedTime", f.optString("modifiedTime"));
                        mapped.put("md5Checksum", f.optString("md5Checksum", ""));
                        mapped.put("sha256Checksum", f.optString("sha256Checksum", ""));
                        JSONObject ap = f.optJSONObject("appProperties");
                        if (ap != null) {
                            mapped.put("appProperties", JSObject.fromJSONObject(ap));
                        }
                        files.put(mapped);
                    }
                }
                JSObject res = new JSObject();
                res.put("files", files);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void downloadFile(PluginCall call) {
        String fileId = call.getString("fileId");
        if (fileId == null || fileId.trim().isEmpty()) {
            call.reject("معرّف الملف غير محدد.");
            return;
        }
        executor.execute(() -> {
            try {
                String token = acquireSilentToken();
                String metaUrl = DRIVE_API_BASE + "/files/" + Uri.encode(fileId) + "?fields=name,size";
                JSONObject meta = new JSONObject(httpRequest("GET", metaUrl, token, null, null));
                String contentUrl = DRIVE_API_BASE + "/files/" + Uri.encode(fileId) + "?alt=media";
                String content = httpRequest("GET", contentUrl, token, null, null);
                JSObject res = new JSObject();
                res.put("name", meta.optString("name", ""));
                res.put("sizeBytes", content.getBytes(StandardCharsets.UTF_8).length);
                res.put("content", content);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void stageAndScheduleBackgroundSync(PluginCall call) {
        String storeFolderId = call.getString("storeFolderId");
        String fileName = call.getString("fileName");
        String content = call.getString("content");
        String sha256 = call.getString("sha256", "");
        JSObject appProperties = call.getObject("appProperties", new JSObject());

        if (storeFolderId == null || fileName == null || content == null) {
            call.reject("بيانات الجدولة الخلفية غير مكتملة.");
            return;
        }

        try {
            File contentFile = new File(getContext().getFilesDir(), GoogleDriveSyncWorker.STAGED_CONTENT_FILE);
            try (FileOutputStream out = new FileOutputStream(contentFile, false)) {
                out.write(content.getBytes(StandardCharsets.UTF_8));
            }
            JSONObject meta = new JSONObject();
            meta.put("storeFolderId", storeFolderId);
            meta.put("fileName", fileName);
            meta.put("sha256", sha256);
            meta.put("appProperties", new JSONObject(appProperties.toString()));
            File metaFile = new File(getContext().getFilesDir(), GoogleDriveSyncWorker.STAGED_META_FILE);
            try (FileOutputStream out = new FileOutputStream(metaFile, false)) {
                out.write(meta.toString().getBytes(StandardCharsets.UTF_8));
            }

            Constraints constraints = new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build();

            OneTimeWorkRequest work = new OneTimeWorkRequest.Builder(GoogleDriveSyncWorker.class)
                    .setConstraints(constraints)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                    .build();

            WorkManager.getInstance(getContext()).enqueueUniqueWork(
                    UNIQUE_WORK_NAME,
                    ExistingWorkPolicy.REPLACE,
                    work
            );

            JSObject res = new JSObject();
            res.put("scheduled", true);
            res.put("workId", work.getId().toString());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("تعذر جدولة المزامنة الخلفية: " + e.getMessage());
        }
    }

    private String acquireSilentToken() throws Exception {
        String email = prefs().getString("email", null);
        if (email == null || email.trim().isEmpty()) {
            throw new Exception("حساب Google Drive غير مرتبط حالياً.");
        }
        AuthorizationRequest request = AuthorizationRequest.builder()
                .setRequestedScopes(Collections.singletonList(new Scope(GoogleDriveSyncWorker.DRIVE_FILE_SCOPE)))
                .setAccount(new Account(email.trim(), "com.google"))
                .build();
        AuthorizationResult authResult = Tasks.await(
                Identity.getAuthorizationClient(getContext()).authorize(request)
        );
        if (authResult.hasResolution() || authResult.getAccessToken() == null) {
            prefs().edit().putBoolean("needsInteractiveAuth", true).apply();
            throw new Exception("انتهت صلاحية تفويض Google Drive؛ يرجى إعادة ربط الحساب من الإعدادات.");
        }
        prefs().edit().putBoolean("needsInteractiveAuth", false).apply();
        return authResult.getAccessToken();
    }

    private JSObject buildStatusObject() {
        SharedPreferences p = prefs();
        String email = p.getString("email", null);
        JSObject obj = new JSObject();
        obj.put("available", true);
        obj.put("connected", email != null && !email.trim().isEmpty());
        obj.put("email", email);
        obj.put("storeKey", p.getString("storeKey", null));
        obj.put("rootFolderId", p.getString("rootFolderId", null));
        obj.put("backupsFolderId", p.getString("backupsFolderId", null));
        obj.put("storeFolderId", p.getString("storeFolderId", null));
        obj.put("lastBackgroundSyncAt", p.getString("lastBackgroundSyncAt", null));
        obj.put("lastBackgroundError", p.getString("lastBackgroundError", null));
        obj.put("needsInteractiveAuth", p.getBoolean("needsInteractiveAuth", false));
        return obj;
    }

    /**
     * Atomic Google Drive upload:
     * 1) Uploads content to a temporary file inside storeFolderId.
     * 2) Reads back the uploaded file bytes and verifies raw UTF-8 SHA-256 and exact byte length.
     * 3) Deletes temporary file on any mismatch (never corrupting the previous healthy file!).
     * 4) Promotes temp file to the final YYYY-MM-DD.json name, removing any superseded duplicate only after verification.
     */
    static JSONObject performAtomicUpload(
            String token,
            String storeFolderId,
            String finalFileName,
            String content,
            String innerSha256,
            Map<String, String> appProps
    ) throws Exception {
        byte[] payloadBytes = content.getBytes(StandardCharsets.UTF_8);
        String expectedRawSha256 = sha256Hex(payloadBytes);
        String tempName = finalFileName + ".tmp." + System.currentTimeMillis();

        JSONObject tempMeta = new JSONObject();
        tempMeta.put("name", tempName);
        JSONArray parents = new JSONArray();
        parents.put(storeFolderId);
        tempMeta.put("parents", parents);
        if (appProps != null && !appProps.isEmpty()) {
            tempMeta.put("appProperties", new JSONObject(appProps));
        }

        // Step 1: Multipart upload of temp file
        String boundary = "baqalaty_" + UUID.randomUUID().toString().replace("-", "");
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        body.write(("--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        body.write(tempMeta.toString().getBytes(StandardCharsets.UTF_8));
        body.write(("\r\n--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        body.write(payloadBytes);
        body.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));

        String uploadUrl = DRIVE_UPLOAD_BASE + "/files?uploadType=multipart&fields=id,name,size,modifiedTime,md5Checksum,sha256Checksum";
        JSONObject created = new JSONObject(httpRequest(
                "POST",
                uploadUrl,
                token,
                "multipart/related; boundary=" + boundary,
                body.toByteArray()
        ));
        String tempFileId = created.getString("id");

        // Step 2: Read back and verify raw SHA-256 + byte length BEFORE promoting!
        String readBack = httpRequest("GET", DRIVE_API_BASE + "/files/" + Uri.encode(tempFileId) + "?alt=media", token, null, null);
        byte[] readBackBytes = readBack.getBytes(StandardCharsets.UTF_8);
        String actualRawSha256 = sha256Hex(readBackBytes);
        if (!actualRawSha256.equalsIgnoreCase(expectedRawSha256) || readBackBytes.length != payloadBytes.length) {
            try {
                httpRequest("DELETE", DRIVE_API_BASE + "/files/" + Uri.encode(tempFileId), token, null, null);
            } catch (Exception ignored) {}
            throw new Exception("فشل التحقق من مطابقة بصمة SHA-256 للملف المؤقت على Google Drive.");
        }

        // Step 3: Check existing final file(s) with the same name
        String existingQuery = "'" + escapeDriveQuery(storeFolderId) + "' in parents and name = '"
                + escapeDriveQuery(finalFileName) + "' and trashed = false";
        String listUrl = DRIVE_API_BASE + "/files?q=" + Uri.encode(existingQuery) + "&fields=files(id,name)";
        JSONArray existingFiles = new JSONObject(httpRequest("GET", listUrl, token, null, null)).optJSONArray("files");

        // Step 4: Promote temp file to final name
        JSONObject renamePayload = new JSONObject();
        renamePayload.put("name", finalFileName);
        if (appProps != null && !appProps.isEmpty()) {
            renamePayload.put("appProperties", new JSONObject(appProps));
        }
        String patchUrl = DRIVE_API_BASE + "/files/" + Uri.encode(tempFileId)
                + "?fields=id,name,size,modifiedTime,md5Checksum,sha256Checksum";
        JSONObject promoted = new JSONObject(httpRequest(
                "PATCH",
                patchUrl,
                token,
                "application/json; charset=UTF-8",
                renamePayload.toString().getBytes(StandardCharsets.UTF_8)
        ));

        // Step 5: Remove superseded older copy of the SAME day file only after new verified copy is promoted.
        if (existingFiles != null) {
            for (int i = 0; i < existingFiles.length(); i++) {
                String oldId = existingFiles.getJSONObject(i).optString("id");
                if (!oldId.isEmpty() && !oldId.equals(tempFileId)) {
                    try {
                        httpRequest("DELETE", DRIVE_API_BASE + "/files/" + Uri.encode(oldId), token, null, null);
                    } catch (Exception ignored) {}
                }
            }
        }

        JSONObject result = new JSONObject();
        result.put("fileId", promoted.optString("id"));
        result.put("name", promoted.optString("name", finalFileName));
        result.put("sizeBytes", promoted.optLong("size", payloadBytes.length));
        result.put("modifiedTime", promoted.optString("modifiedTime", ""));
        result.put("md5Checksum", promoted.optString("md5Checksum", ""));
        result.put("sha256Checksum", promoted.optString("sha256Checksum", actualRawSha256));
        result.put("verified", true);
        result.put("verifiedSha256", innerSha256 == null || innerSha256.isEmpty() ? actualRawSha256 : innerSha256);
        return result;
    }

    private static String findOrCreateFolder(String token, String name, String parentId) throws Exception {
        StringBuilder q = new StringBuilder();
        q.append("mimeType = 'application/vnd.google-apps.folder' and trashed = false and name = '")
                .append(escapeDriveQuery(name)).append("'");
        if (parentId != null && !parentId.isEmpty()) {
            q.append(" and '").append(escapeDriveQuery(parentId)).append("' in parents");
        } else {
            q.append(" and 'root' in parents");
        }
        String searchUrl = DRIVE_API_BASE + "/files?q=" + Uri.encode(q.toString()) + "&fields=files(id,name)&pageSize=5";
        JSONArray found = new JSONObject(httpRequest("GET", searchUrl, token, null, null)).optJSONArray("files");
        if (found != null && found.length() > 0) {
            return found.getJSONObject(0).getString("id");
        }

        JSONObject meta = new JSONObject();
        meta.put("name", name);
        meta.put("mimeType", "application/vnd.google-apps.folder");
        if (parentId != null && !parentId.isEmpty()) {
            JSONArray parents = new JSONArray();
            parents.put(parentId);
            meta.put("parents", parents);
        }
        String createdJson = httpRequest(
                "POST",
                DRIVE_API_BASE + "/files?fields=id,name",
                token,
                "application/json; charset=UTF-8",
                meta.toString().getBytes(StandardCharsets.UTF_8)
        );
        return new JSONObject(createdJson).getString("id");
    }

    private static String httpRequest(String method, String urlStr, String token, String contentType, byte[] body) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(45000);
        if ("PATCH".equals(method)) {
            conn.setRequestMethod("POST");
            conn.setRequestProperty("X-HTTP-Method-Override", "PATCH");
        } else {
            conn.setRequestMethod(method);
        }
        conn.setRequestProperty("Authorization", "Bearer " + token);
        if (contentType != null) {
            conn.setRequestProperty("Content-Type", contentType);
        }
        if (body != null) {
            conn.setDoOutput(true);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(body);
            }
        }
        int code = conn.getResponseCode();
        InputStream stream = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        String responseText = "";
        if (stream != null) {
            try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = stream.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                responseText = new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
        }
        conn.disconnect();
        if (code < 200 || code >= 300) {
            throw new Exception("Google Drive HTTP " + code + (responseText.isEmpty() ? "" : (": " + responseText)));
        }
        return responseText;
    }

    private static String escapeDriveQuery(String input) {
        return input.replace("\\", "\\\\").replace("'", "\\'");
    }

    private static String sha256Hex(byte[] bytes) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(bytes);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.US, "%02x", b));
        }
        return sb.toString();
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
