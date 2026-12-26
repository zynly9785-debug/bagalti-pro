package com.baqalatypro.pos;

import android.accounts.Account;
import android.accounts.AccountManager;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;

import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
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

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.zip.GZIPInputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/**
 * Native Capacitor plugin for Baqalaty Pro Google Drive backup & restore.
 * Uses official Android AuthorizationClient with least-privilege drive.file scope.
 * No client secrets, passwords, or OAuth tokens are logged or stored in JavaScript or GitHub.
 */
@CapacitorPlugin(name = "GoogleDriveBackup")
public class GoogleDriveBackupPlugin extends Plugin {
    private static final String TAG = "GoogleDriveBackup";
    private static final String DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
    private static final String DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
    private static final String UNIQUE_WORK_NAME = "baqalaty_google_drive_sync";
    private static final String FOLDER_MIME = "application/vnd.google-apps.folder";
    private static final int MAX_PAGINATION_PAGES = 50;
    private static final Pattern DAILY_BACKUP_NAME = Pattern.compile("^\\d{4}-\\d{2}-\\d{2}(?:_[a-z0-9-]+)?\\.json(\\.gz)?$", Pattern.CASE_INSENSITIVE);
    static final int MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MB decompression guard
    static final String DEFAULT_ROOT_FOLDER_NAME = "بقالتي برو";
    static final String DEFAULT_BACKUPS_FOLDER_NAME = "النسخ الاحتياطية";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private ActivityResultLauncher<IntentSenderRequest> authResolutionLauncher;
    private PluginCall pendingConnectCall;
    private String pendingAccountEmail;
    private String pendingStoreKey;

    static class DriveHttpException extends Exception {
        final String code;
        final int httpStatus;
        final String devDetail;

        DriveHttpException(String code, int httpStatus, String devDetail) {
            super(mapDriveErrorToArabic(code, httpStatus));
            this.code = code;
            this.httpStatus = httpStatus;
            this.devDetail = devDetail;
        }
    }

    static class FolderCandidate {
        final String id;
        final String name;
        final String modifiedTime;

        FolderCandidate(String id, String name, String modifiedTime) {
            this.id = id;
            this.name = name;
            this.modifiedTime = modifiedTime;
        }
    }

    static class ResolvedFolderSelection {
        final String folderId;
        final int duplicateCount;

        ResolvedFolderSelection(String folderId, int duplicateCount) {
            this.folderId = folderId;
            this.duplicateCount = duplicateCount;
        }
    }

    static String mapDriveErrorToArabic(String code, int httpStatus) {
        if (code == null) code = "unknown";
        switch (code) {
            case "auth_expired":
                return "انتهت صلاحية ربط حساب Google. يرجى إعادة الربط من الإعدادات.";
            case "permission_denied":
                return "لا توجد صلاحية للوصول إلى ملفات التطبيق في Google Drive. يرجى إعادة ربط الحساب والموافقة على الصلاحية.";
            case "api_disabled":
                return "خدمة النسخ الاحتياطي عبر Google Drive غير متاحة مؤقتاً. حاول مجدداً لاحقاً.";
            case "folder_missing":
                return "مجلد النسخ الاحتياطية غير متاح أو تم نقله. جارٍ إعادة تحديد المجلد الصحيح.";
            case "quota_exceeded":
                return "مساحة Google Drive ممتلئة ولا يمكن رفع نسخ جديدة حالياً. بياناتك المحلية محفوظة بالكامل؛ يرجى تفريغ مساحة أو تفعيل سياسة الاحتفاظ.";
            case "rate_limited":
                return "تم إرسال طلبات كثيرة إلى Google Drive. يرجى الانتظار قليلاً ثم المحاولة مجدداً.";
            case "network_error":
                return "تعذر الاتصال بحساب Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.";
            case "integrity_failed":
                return "فشل التحقق من سلامة النسخة الاحتياطية أثناء الرفع. بياناتك المحلية محفوظة.";
            case "not_connected":
                return "حساب Google Drive غير مرتبط حالياً.";
            case "server_error":
                return "حدث تعذر مؤقت من خادم Google Drive. يرجى المحاولة مجدداً بعد قليل.";
            case "file_missing":
                return "النسخة الاحتياطية المختارة غير متاحة في Google Drive أو تم حذفها.";
            default:
                if (httpStatus == 401) return "انتهت صلاحية ربط حساب Google. يرجى إعادة الربط من الإعدادات.";
                if (httpStatus == 403) return "لا توجد صلاحية للوصول إلى Google Drive. يرجى إعادة ربط الحساب.";
                if (httpStatus == 404) return "المجلد أو الملف غير متاح في Google Drive.";
                if (httpStatus == 429) return "تم إرسال طلبات كثيرة إلى Google Drive. يرجى الانتظار قليلاً ثم المحاولة مجدداً.";
                if (httpStatus >= 500) return "حدث تعذر مؤقت من خادم Google Drive. يرجى المحاولة مجدداً بعد قليل.";
                return "تعذر إكمال العملية مع Google Drive. تحقق من الاتصال وحاول مجدداً.";
        }
    }

    private static String classifyHttpError(int httpStatus, String responseBody) {
        String lower = responseBody == null ? "" : responseBody.toLowerCase(Locale.US);
        if (httpStatus == 401) return "auth_expired";
        if (httpStatus == 403) {
            if (lower.contains("accessnotconfigured") || lower.contains("has not been used in project") || lower.contains("disabled")) {
                return "api_disabled";
            }
            if (lower.contains("storagequotaexceeded") || lower.contains("quotaexceeded")) {
                return "quota_exceeded";
            }
            if (lower.contains("ratelimit") || lower.contains("userratelimitexceeded")) {
                return "rate_limited";
            }
            return "permission_denied";
        }
        if (httpStatus == 404) return "folder_missing";
        if (httpStatus == 429) return "rate_limited";
        if (httpStatus >= 500) return "server_error";
        return "unknown";
    }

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

    private void recordDevError(String code, int httpStatus, String devDetail) {
        String safeDetail = devDetail == null ? "" : devDetail;
        if (safeDetail.length() > 300) safeDetail = safeDetail.substring(0, 300);
        // Never persist or log access tokens or Authorization headers.
        prefs().edit()
                .putInt("lastHttpStatus", httpStatus)
                .putString("lastDevError", "code=" + code + ",http=" + httpStatus + (safeDetail.isEmpty() ? "" : ("," + safeDetail)))
                .putString("lastBackgroundError", mapDriveErrorToArabic(code, httpStatus))
                .apply();
        Log.w(TAG, "Drive error code=" + code + " status=" + httpStatus);
    }

    private void rejectClean(PluginCall call, Exception e, String fallbackCode) {
        if (e instanceof DriveHttpException) {
            DriveHttpException de = (DriveHttpException) e;
            recordDevError(de.code, de.httpStatus, de.devDetail);
            call.reject(mapDriveErrorToArabic(de.code, de.httpStatus), de.code);
            return;
        }
        String code = fallbackCode;
        if (e instanceof UnknownHostException || e instanceof SocketTimeoutException || e instanceof IOException) {
            code = "network_error";
        }
        recordDevError(code, 0, e == null ? "" : e.getClass().getSimpleName());
        call.reject(mapDriveErrorToArabic(code, 0), code);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void recordDiagnostic(PluginCall call) {
        SharedPreferences.Editor ed = prefs().edit();
        String lastFileId = call.getString("lastFileId");
        String lastFolderId = call.getString("lastFolderId");
        String lastFileName = call.getString("lastFileName");
        String lastUploadAt = call.getString("lastUploadAt");
        String lastRestoreAt = call.getString("lastRestoreAt");
        String lastIntegrityResult = call.getString("lastIntegrityResult");
        String lastError = call.getString("lastError");
        Integer lastFileCount = call.getInt("lastFileCount");
        Integer lastPendingCount = call.getInt("lastPendingCount");
        if (lastFileId != null) ed.putString("lastFileId", lastFileId);
        if (lastFolderId != null) ed.putString("lastFolderId", lastFolderId);
        if (lastFileName != null) ed.putString("lastFileName", lastFileName);
        if (lastUploadAt != null) ed.putString("lastUploadAt", lastUploadAt);
        if (lastRestoreAt != null) ed.putString("lastRestoreAt", lastRestoreAt);
        if (lastIntegrityResult != null) ed.putString("lastIntegrityResult", lastIntegrityResult);
        if (lastError != null) ed.putString("lastBackgroundError", lastError);
        if (lastFileCount != null) ed.putInt("lastFileCount", lastFileCount);
        if (lastPendingCount != null) ed.putInt("lastPendingCount", lastPendingCount);
        ed.apply();
        if (lastRestoreAt != null) {
            Log.i(TAG, "Restore completed fileId=" + (lastFileId == null ? "" : lastFileId)
                    + " fileName=" + (lastFileName == null ? "" : lastFileName)
                    + " integrity=" + (lastIntegrityResult == null ? "" : lastIntegrityResult));
        }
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
            Log.w(TAG, "Account picker error: " + e.getClass().getSimpleName());
            call.reject("تعذر فتح نافذة اختيار حساب Google. حاول مجدداً.", "picker_failed");
        }
    }

    @ActivityCallback
    private void handleAccountPickerResult(PluginCall call, ActivityResult result) {
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            pendingConnectCall = null;
            if (call != null) {
                call.reject("تم إلغاء اختيار حساب Google.", "cancelled");
            }
            return;
        }
        String email = result.getData().getStringExtra(AccountManager.KEY_ACCOUNT_NAME);
        if (email == null || email.trim().isEmpty()) {
            pendingConnectCall = null;
            if (call != null) {
                call.reject("لم يتم استلام بريد إلكتروني صالح من حساب Google.", "invalid_account");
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
                            prefs().edit()
                                    .putString("pendingEmail", email)
                                    .putString("pendingStoreKey", pendingStoreKey == null ? "" : pendingStoreKey)
                                    .apply();
                            IntentSenderRequest sender = new IntentSenderRequest.Builder(pi.getIntentSender()).build();
                            authResolutionLauncher.launch(sender);
                        } else {
                            pendingConnectCall = null;
                            call.reject("تعذر فتح شاشة الموافقة على ربط Google Drive.", "auth_ui_failed");
                        }
                    } else if (authResult.getAccessToken() != null) {
                        saveConnectedState(email, pendingStoreKey);
                        pendingConnectCall = null;
                        call.resolve(buildStatusObject());
                    } else {
                        pendingConnectCall = null;
                        call.reject("انتهت صلاحية ربط حساب Google. يرجى إعادة الربط.", "auth_expired");
                    }
                })
                .addOnFailureListener(err -> {
                    pendingConnectCall = null;
                    Log.w(TAG, "Drive authorization failed: " + err.getClass().getSimpleName());
                    call.reject("تعذر تفويض حساب Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.", "auth_failed");
                });
    }

    private void handleAuthResolutionResult(ActivityResult result) {
        PluginCall call = pendingConnectCall;
        pendingConnectCall = null;
        String resolvedEmail = pendingAccountEmail;
        String resolvedStoreKey = pendingStoreKey;
        if (resolvedEmail == null || resolvedEmail.trim().isEmpty()) {
            resolvedEmail = prefs().getString("pendingEmail", null);
        }
        if (resolvedStoreKey == null || resolvedStoreKey.trim().isEmpty()) {
            resolvedStoreKey = prefs().getString("pendingStoreKey", "");
        }
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            prefs().edit().remove("pendingEmail").remove("pendingStoreKey").apply();
            if (call != null) {
                call.reject("تم رفض أو إلغاء صلاحية الوصول إلى Google Drive.", "cancelled");
            }
            return;
        }
        try {
            AuthorizationResult authResult = Identity.getAuthorizationClient(getContext())
                    .getAuthorizationResultFromIntent(result.getData());
            if (authResult.getAccessToken() == null) {
                if (call != null) {
                    call.reject("لم يتم منح صلاحية الوصول إلى Google Drive.", "permission_denied");
                }
                return;
            }
            if (resolvedEmail != null && !resolvedEmail.trim().isEmpty()) {
                saveConnectedState(resolvedEmail, resolvedStoreKey);
            }
            if (call != null) {
                call.resolve(buildStatusObject());
            }
        } catch (Exception e) {
            Log.w(TAG, "Auth resolution error: " + e.getClass().getSimpleName());
            call.reject("تعذر إكمال تفويض حساب Google Drive. حاول مجدداً.", "auth_failed");
        }
    }

    private void saveConnectedState(String email, String storeKey) {
        SharedPreferences.Editor ed = prefs().edit()
                .putString("email", email)
                .putBoolean("needsInteractiveAuth", false)
                .remove("lastBackgroundError")
                .remove("lastDevError");
        if (storeKey != null && !storeKey.isEmpty()) {
            ed.putString("storeKey", storeKey);
        }
        ed.remove("pendingEmail").remove("pendingStoreKey");
        ed.apply();
        ensurePeriodicSyncScheduled(getContext());
        Log.i(TAG, "Google Drive connected for storeKey=" + (storeKey == null ? "" : storeKey));
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        prefs().edit().clear().apply();
        WorkManager wm = WorkManager.getInstance(getContext());
        wm.cancelUniqueWork(UNIQUE_WORK_NAME);
        wm.cancelUniqueWork(GoogleDriveSyncWorker.PERIODIC_WORK_NAME);
        // Clean any staged local upload file so no store data lingers after disconnect
        //noinspection ResultOfMethodCallIgnored
        new File(getContext().getFilesDir(), GoogleDriveSyncWorker.STAGED_CONTENT_FILE).delete();
        //noinspection ResultOfMethodCallIgnored
        new File(getContext().getFilesDir(), GoogleDriveSyncWorker.STAGED_META_FILE).delete();
        JSObject res = new JSObject();
        res.put("disconnected", true);
        call.resolve(res);
        Log.i(TAG, "Google Drive disconnected safely.");
    }

    @PluginMethod
    public void ensureFolders(PluginCall call) {
        String rootName = call.getString("rootName", "بقالتي برو");
        String backupsName = call.getString("backupsName", "النسخ الاحتياطية");
        String storeKey = call.getString("storeKey", "store_local_1");
        String preferredStoreFolderId = call.getString("preferredStoreFolderId", null);
        boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));
        JSArray altKeysRaw = call.getArray("alternateStoreKeys", new JSArray());
        List<String> alternateStoreKeys = new ArrayList<>();
        if (altKeysRaw != null) {
            for (int i = 0; i < altKeysRaw.length(); i++) {
                String k = altKeysRaw.optString(i, "").trim();
                if (!k.isEmpty() && !k.equals(storeKey) && !alternateStoreKeys.contains(k)) {
                    alternateStoreKeys.add(k);
                }
            }
        }

        executor.execute(() -> {
            try {
                String token = acquireSilentToken();

                // Fast-path: reuse cached storeFolderId only after verifying it still exists and is NOT trashed!
                if (!forceRefresh && preferredStoreFolderId != null && !preferredStoreFolderId.trim().isEmpty()) {
                    if (isFolderAlive(token, preferredStoreFolderId.trim())) {
                        String cachedRoot = prefs().getString("rootFolderId", "");
                        String cachedBackups = prefs().getString("backupsFolderId", "");
                        JSArray alts = new JSArray();
                        if (!cachedBackups.isEmpty() && !alternateStoreKeys.isEmpty()) {
                            List<FolderCandidate> backupFolders = findFolderCandidates(token, backupsName, cachedRoot.isEmpty() ? null : cachedRoot);
                            alts = collectAlternateStoreFolders(token, backupFolders, alternateStoreKeys, preferredStoreFolderId.trim());
                        }
                        prefs().edit()
                                .putString("storeFolderId", preferredStoreFolderId.trim())
                                .putString("lastFolderId", preferredStoreFolderId.trim())
                                .putInt("lastHttpStatus", 200)
                                .apply();
                        JSObject res = new JSObject();
                        res.put("rootFolderId", cachedRoot);
                        res.put("backupsFolderId", cachedBackups);
                        res.put("storeFolderId", preferredStoreFolderId.trim());
                        res.put("resolvedStoreKey", storeKey);
                        res.put("duplicateFolderCount", 0);
                        res.put("wasRecreated", false);
                        res.put("alternateStoreFolders", alts);
                        call.resolve(res);
                        return;
                    }
                    Log.w(TAG, "Cached storeFolderId is missing or trashed; re-discovering folder hierarchy.");
                }

                // Discover all matching root folders (handle duplicates across retries/reinstalls!).
                List<FolderCandidate> rootCandidates = findFolderCandidates(token, rootName, null);
                int totalDuplicates = Math.max(0, rootCandidates.size() - 1);
                String rootId;
                List<FolderCandidate> backupsCandidates = new ArrayList<>();
                boolean wasRecreated = false;

                if (rootCandidates.isEmpty()) {
                    rootId = createFolder(token, rootName, null);
                    wasRecreated = true;
                } else {
                    for (FolderCandidate rootCand : rootCandidates) {
                        backupsCandidates.addAll(findFolderCandidates(token, backupsName, rootCand.id));
                    }
                    totalDuplicates += Math.max(0, backupsCandidates.size() - 1);
                    if (backupsCandidates.isEmpty()) {
                        rootId = rootCandidates.get(0).id;
                    } else {
                        rootId = rootCandidates.get(0).id;
                    }
                }

                String backupsId;
                if (backupsCandidates.isEmpty()) {
                    backupsId = createFolder(token, backupsName, rootId);
                    backupsCandidates.add(new FolderCandidate(backupsId, backupsName, ""));
                    wasRecreated = true;
                } else {
                    ResolvedFolderSelection bestBackups = pickBestBackupsFolder(token, backupsCandidates, storeKey, alternateStoreKeys);
                    backupsId = bestBackups.folderId;
                }

                // Collect store folders across ALL matching backups folders so we never pick an empty duplicate!
                List<FolderCandidate> storeCandidates = new ArrayList<>();
                Set<String> seenStoreFolderIds = new HashSet<>();
                for (FolderCandidate bCand : backupsCandidates) {
                    for (FolderCandidate sCand : findFolderCandidates(token, storeKey, bCand.id)) {
                        if (seenStoreFolderIds.add(sCand.id)) {
                            storeCandidates.add(sCand);
                        }
                    }
                }
                totalDuplicates += Math.max(0, storeCandidates.size() - 1);

                String storeId;
                if (storeCandidates.isEmpty()) {
                    storeId = createFolder(token, storeKey, backupsId);
                    wasRecreated = true;
                } else {
                    ResolvedFolderSelection selectedStore = pickBestStoreFolder(token, storeCandidates);
                    storeId = selectedStore.folderId;
                }

                JSArray alternateFolders = collectAlternateStoreFolders(token, backupsCandidates, alternateStoreKeys, storeId);

                // Include any duplicate store folders for the same storeKey so restore can list all real backups.
                for (FolderCandidate extra : storeCandidates) {
                    if (!extra.id.equals(storeId)) {
                        JSObject altObj = new JSObject();
                        altObj.put("storeKey", storeKey);
                        altObj.put("folderId", extra.id);
                        alternateFolders.put(altObj);
                    }
                }

                prefs().edit()
                        .putString("rootFolderId", rootId)
                        .putString("backupsFolderId", backupsId)
                        .putString("storeFolderId", storeId)
                        .putString("lastFolderId", storeId)
                        .putString("storeKey", storeKey)
                        .putInt("lastHttpStatus", 200)
                        .putBoolean("needsInteractiveAuth", false)
                        .remove("lastDevError")
                        .apply();

                Log.i(TAG, "Resolved Drive folders root=" + rootId + " backups=" + backupsId
                        + " store=" + storeId + " duplicates=" + totalDuplicates + " alts=" + alternateFolders.length());

                JSObject res = new JSObject();
                res.put("rootFolderId", rootId);
                res.put("backupsFolderId", backupsId);
                res.put("storeFolderId", storeId);
                res.put("resolvedStoreKey", storeKey);
                res.put("duplicateFolderCount", totalDuplicates);
                res.put("wasRecreated", wasRecreated);
                res.put("alternateStoreFolders", alternateFolders);
                call.resolve(res);
            } catch (Exception e) {
                rejectClean(call, e, "network_error");
            }
        });
    }

    private JSArray collectAlternateStoreFolders(
            String token,
            List<FolderCandidate> backupsCandidates,
            List<String> alternateStoreKeys,
            String primaryStoreFolderId
    ) throws Exception {
        JSArray out = new JSArray();
        Set<String> seen = new HashSet<>();
        seen.add(primaryStoreFolderId);
        for (String altKey : alternateStoreKeys) {
            for (FolderCandidate bCand : backupsCandidates) {
                List<FolderCandidate> found = findFolderCandidates(token, altKey, bCand.id);
                for (FolderCandidate cand : found) {
                    if (seen.add(cand.id)) {
                        JSObject item = new JSObject();
                        item.put("storeKey", altKey);
                        item.put("folderId", cand.id);
                        out.put(item);
                    }
                }
            }
        }
        return out;
    }

    @PluginMethod
    public void uploadSnapshotAtomic(PluginCall call) {
        String storeFolderId = call.getString("storeFolderId");
        String fileName = call.getString("fileName");
        String content = call.getString("content");
        String base64 = call.getString("base64");
        String encoding = call.getString("encoding", "utf8");
        String contentType = call.getString("contentType", "gzip".equalsIgnoreCase(encoding) ? "application/gzip" : "application/json; charset=UTF-8");
        String innerSha256 = call.getString("sha256", "");
        JSObject propsObj = call.getObject("appProperties", new JSObject());

        boolean hasGzipPayload = "gzip".equalsIgnoreCase(encoding) && base64 != null && !base64.trim().isEmpty();
        if (storeFolderId == null || fileName == null || (!hasGzipPayload && content == null)) {
            call.reject("بيانات رفع النسخة الاحتياطية غير مكتملة.", "invalid_request");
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
                if (!isFolderAlive(token, storeFolderId)) {
                    throw new DriveHttpException("folder_missing", 404, "storeFolderId_not_alive");
                }
                byte[] payloadBytes = hasGzipPayload
                        ? Base64.decode(base64, Base64.DEFAULT)
                        : content.getBytes(StandardCharsets.UTF_8);
                boolean isGzip = hasGzipPayload || isGzipBytes(payloadBytes);
                JSONObject uploaded = performAtomicUploadBytes(token, storeFolderId, fileName, payloadBytes, contentType, isGzip, innerSha256, appProps);
                String uploadedFileId = uploaded.optString("fileId", "");
                String uploadedName = uploaded.optString("name", fileName);
                String nowIso = GoogleDriveSyncWorker.utcIsoNow();
                prefs().edit()
                        .putString("lastFileId", uploadedFileId)
                        .putString("lastFolderId", storeFolderId)
                        .putString("lastFileName", uploadedName)
                        .putString("lastUploadAt", nowIso)
                        .putString("lastIntegrityResult", "verified")
                        .putInt("lastHttpStatus", 200)
                        .remove("lastBackgroundError")
                        .remove("lastDevError")
                        .apply();
                Log.i(TAG, "Uploaded snapshot fileId=" + uploadedFileId
                        + " folderId=" + storeFolderId + " name=" + uploadedName);
                JSObject res = JSObject.fromJSONObject(uploaded);
                call.resolve(res);
            } catch (Exception e) {
                rejectClean(call, e, "network_error");
            }
        });
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        String fileId = call.getString("fileId");
        if (fileId == null || fileId.trim().isEmpty()) {
            call.reject("معرّف الملف غير محدد.", "invalid_request");
            return;
        }
        executor.execute(() -> {
            try {
                String token = acquireSilentToken();
                httpRequest("DELETE", DRIVE_API_BASE + "/files/" + Uri.encode(fileId.trim()), token, null, null);
                JSObject res = new JSObject();
                res.put("deleted", true);
                res.put("fileId", fileId.trim());
                call.resolve(res);
            } catch (DriveHttpException e) {
                if (e.httpStatus == 404) {
                    JSObject res = new JSObject();
                    res.put("deleted", true);
                    res.put("fileId", fileId.trim());
                    call.resolve(res);
                    return;
                }
                rejectClean(call, e, "network_error");
            } catch (Exception e) {
                rejectClean(call, e, "network_error");
            }
        });
    }

    @PluginMethod
    public void listFiles(PluginCall call) {
        String storeFolderId = call.getString("storeFolderId");
        if (storeFolderId == null || storeFolderId.trim().isEmpty()) {
            call.reject("مجلد النسخ الاحتياطية غير محدد.", "folder_missing");
            return;
        }
        executor.execute(() -> {
            try {
                String token = acquireSilentToken();
                if (!isFolderAlive(token, storeFolderId.trim())) {
                    throw new DriveHttpException("folder_missing", 404, "listFiles_folder_missing_or_trashed");
                }
                String query = "'" + escapeDriveQuery(storeFolderId.trim())
                        + "' in parents and trashed = false and mimeType != '" + FOLDER_MIME + "'";
                String fields = "nextPageToken,files(id,name,size,modifiedTime,md5Checksum,sha256Checksum,appProperties)";
                JSONArray rawFiles = fetchAllPages(token, query, fields, "name desc");

                JSArray files = new JSArray();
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

                prefs().edit()
                        .putString("lastFolderId", storeFolderId.trim())
                        .putInt("lastFileCount", files.length())
                        .putInt("lastHttpStatus", 200)
                        .apply();
                Log.i(TAG, "Listed Drive files folderId=" + storeFolderId.trim() + " count=" + files.length());

                JSObject res = new JSObject();
                res.put("files", files);
                res.put("totalCount", files.length());
                res.put("folderValid", true);
                res.put("nextPageChecked", true);
                call.resolve(res);
            } catch (Exception e) {
                rejectClean(call, e, "network_error");
            }
        });
    }

    @PluginMethod
    public void downloadFile(PluginCall call) {
        String fileId = call.getString("fileId");
        if (fileId == null || fileId.trim().isEmpty()) {
            call.reject("معرّف النسخة الاحتياطية غير محدد.", "file_missing");
            return;
        }
        executor.execute(() -> {
            try {
                String token = acquireSilentToken();
                String metaUrl = DRIVE_API_BASE + "/files/" + Uri.encode(fileId) + "?fields=name,size,trashed";
                JSONObject meta = new JSONObject(httpRequest("GET", metaUrl, token, null, null));
                if (meta.optBoolean("trashed", false)) {
                    throw new DriveHttpException("file_missing", 404, "file_is_trashed");
                }
                String contentUrl = DRIVE_API_BASE + "/files/" + Uri.encode(fileId) + "?alt=media";
                byte[] rawBytes = httpRequestBytes("GET", contentUrl, token, null, null, MAX_DECOMPRESSED_BYTES);
                boolean wasCompressed = isGzipBytes(rawBytes);
                byte[] jsonBytes = wasCompressed ? gunzipBytesBounded(rawBytes, MAX_DECOMPRESSED_BYTES) : rawBytes;
                String content = new String(jsonBytes, StandardCharsets.UTF_8);
                if (content.startsWith("\uFEFF")) {
                    content = content.substring(1);
                }
                prefs().edit()
                        .putString("lastFileId", fileId)
                        .putString("lastFileName", meta.optString("name", ""))
                        .putInt("lastHttpStatus", 200)
                        .apply();
                JSObject res = new JSObject();
                res.put("name", meta.optString("name", ""));
                res.put("sizeBytes", rawBytes.length);
                res.put("rawSizeBytes", jsonBytes.length);
                res.put("wasCompressed", wasCompressed);
                res.put("content", content);
                call.resolve(res);
            } catch (Exception e) {
                rejectClean(call, e, "network_error");
            }
        });
    }

    /**
     * Opens Google Drive directly so the user can manually select their saved backup file
     * (even after reinstalling the app or switching phones, bypassing drive.file visibility limits
     * without requesting broader OAuth scopes or changing Google Cloud settings).
     * Falls back cleanly to the Android document picker if the Drive app is unavailable.
     */
    @PluginMethod
    public void pickBackupFileFromDrive(PluginCall call) {
        try {
            Intent driveIntent = new Intent(Intent.ACTION_GET_CONTENT);
            driveIntent.addCategory(Intent.CATEGORY_OPENABLE);
            driveIntent.setType("*/*");
            driveIntent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                    "application/gzip",
                    "application/x-gzip",
                    "application/json",
                    "text/json",
                    "text/plain",
                    "application/octet-stream"
            });
            driveIntent.putExtra(Intent.EXTRA_LOCAL_ONLY, false);
            driveIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            driveIntent.setPackage("com.google.android.apps.docs");
            if (driveIntent.resolveActivity(getContext().getPackageManager()) != null) {
                startActivityForResult(call, driveIntent, "handlePickBackupResult");
                return;
            }
        } catch (Exception e) {
            Log.w(TAG, "Direct Google Drive picker unavailable, falling back to system picker: " + e.getClass().getSimpleName());
        }

        try {
            Intent fallbackIntent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            fallbackIntent.addCategory(Intent.CATEGORY_OPENABLE);
            fallbackIntent.setType("*/*");
            fallbackIntent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                    "application/json",
                    "text/json",
                    "text/plain",
                    "application/octet-stream"
            });
            fallbackIntent.putExtra(Intent.EXTRA_LOCAL_ONLY, false);
            fallbackIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(call, fallbackIntent, "handlePickBackupResult");
        } catch (Exception e) {
            Log.w(TAG, "Fallback document picker failed: " + e.getClass().getSimpleName());
            call.reject("تعذر فتح تطبيق Google Drive أو متصفح الملفات. تأكد من تثبيت Google Drive وحاول مجدداً.", "picker_failed");
        }
    }

    @ActivityCallback
    private void handlePickBackupResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("تم إلغاء اختيار ملف النسخة الاحتياطية.", "cancelled");
            return;
        }
        Uri uri = result.getData().getData();
        executor.execute(() -> {
            final int maxBytes = 32 * 1024 * 1024; // 32 MB safety limit
            try {
                ContentResolver resolver = getContext().getContentResolver();
                String fileName = queryDisplayName(resolver, uri);
                if (fileName == null || fileName.trim().isEmpty()) {
                    fileName = "backup.json";
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                try (InputStream in = resolver.openInputStream(uri)) {
                    if (in == null) {
                        throw new IOException("null_input_stream");
                    }
                    byte[] buf = new byte[16384];
                    int total = 0;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        total += n;
                        if (total > maxBytes) {
                            call.reject("حجم ملف النسخة الاحتياطية كبير جداً ولا يمكن فتحه بأمان.", "integrity_failed");
                            return;
                        }
                        out.write(buf, 0, n);
                    }
                }
                byte[] rawData = out.toByteArray();
                boolean wasCompressed = isGzipBytes(rawData);
                byte[] jsonBytes = wasCompressed ? gunzipBytesBounded(rawData, MAX_DECOMPRESSED_BYTES) : rawData;
                String content = new String(jsonBytes, StandardCharsets.UTF_8);
                if (content.startsWith("\uFEFF")) {
                    content = content.substring(1);
                }
                prefs().edit()
                        .putString("lastFileName", fileName)
                        .apply();
                Log.i(TAG, "Picked backup file from Drive name=" + fileName + " bytes=" + rawData.length + " gzip=" + wasCompressed);
                JSObject res = new JSObject();
                res.put("fileName", fileName);
                res.put("sizeBytes", rawData.length);
                res.put("rawSizeBytes", jsonBytes.length);
                res.put("wasCompressed", wasCompressed);
                res.put("content", content);
                res.put("uri", uri.toString());
                call.resolve(res);
            } catch (Exception e) {
                Log.w(TAG, "Failed reading picked backup URI: " + e.getClass().getSimpleName());
                call.reject("تعذر قراءة الملف المختار من Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.", "network_error");
            }
        });
    }

    private static String queryDisplayName(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    return cursor.getString(idx);
                }
            }
        } catch (Exception ignored) {
        }
        String last = uri.getLastPathSegment();
        if (last != null && !last.trim().isEmpty()) {
            int slash = last.lastIndexOf('/');
            return slash >= 0 ? last.substring(slash + 1) : last;
        }
        return "backup.json";
    }

    @PluginMethod
    public void stageAndScheduleBackgroundSync(PluginCall call) {
        String storeFolderId = call.getString("storeFolderId");
        String fileName = call.getString("fileName");
        String content = call.getString("content");
        String base64 = call.getString("base64");
        String encoding = call.getString("encoding", "utf8");
        String contentType = call.getString("contentType", "gzip".equalsIgnoreCase(encoding) ? "application/gzip" : "application/json; charset=UTF-8");
        String sha256 = call.getString("sha256", "");
        int pendingCount = call.getInt("pendingCount", 0);
        int syncedSeq = call.getInt("syncedSeq", 0);
        JSObject appProperties = call.getObject("appProperties", new JSObject());

        boolean hasGzipPayload = "gzip".equalsIgnoreCase(encoding) && base64 != null && !base64.trim().isEmpty();
        if (storeFolderId == null || fileName == null || (!hasGzipPayload && content == null)) {
            call.reject("بيانات جدولة المزامنة الخلفية غير مكتملة.", "invalid_request");
            return;
        }

        try {
            byte[] stagedBytes = hasGzipPayload
                    ? Base64.decode(base64, Base64.DEFAULT)
                    : content.getBytes(StandardCharsets.UTF_8);
            File contentFile = new File(getContext().getFilesDir(), GoogleDriveSyncWorker.STAGED_CONTENT_FILE);
            try (FileOutputStream out = new FileOutputStream(contentFile, false)) {
                out.write(stagedBytes);
            }
            JSONObject meta = new JSONObject();
            meta.put("storeFolderId", storeFolderId);
            meta.put("fileName", fileName);
            meta.put("encoding", hasGzipPayload ? "gzip" : "utf8");
            meta.put("contentType", contentType);
            meta.put("sha256", sha256);
            meta.put("pendingCount", pendingCount);
            meta.put("syncedSeq", syncedSeq);
            meta.put("storeKey", prefs().getString("storeKey", "store_local_1"));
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
            ensurePeriodicSyncScheduled(getContext());

            prefs().edit().putInt("lastPendingCount", pendingCount).apply();
            Log.i(TAG, "Scheduled background Drive sync folderId=" + storeFolderId + " fileName=" + fileName);

            JSObject res = new JSObject();
            res.put("scheduled", true);
            res.put("workId", work.getId().toString());
            call.resolve(res);
        } catch (Exception e) {
            Log.w(TAG, "Failed to schedule background sync: " + e.getClass().getSimpleName());
            call.reject("تعذر جدولة المزامنة التلقائية في الخلفية. بياناتك المحلية محفوظة.", "schedule_failed");
        }
    }

    private String acquireSilentToken() throws Exception {
        String email = prefs().getString("email", null);
        if (email == null || email.trim().isEmpty()) {
            throw new DriveHttpException("not_connected", 401, "missing_email_pref");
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
            throw new DriveHttpException("auth_expired", 401, "silent_token_needs_resolution");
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
        obj.put("lastFileId", p.getString("lastFileId", null));
        obj.put("lastFolderId", p.getString("lastFolderId", null));
        obj.put("lastFileName", p.getString("lastFileName", null));
        obj.put("lastUploadAt", p.getString("lastUploadAt", null));
        obj.put("lastRestoreAt", p.getString("lastRestoreAt", null));
        obj.put("lastHttpStatus", p.getInt("lastHttpStatus", 0));
        obj.put("lastFileCount", p.getInt("lastFileCount", 0));
        obj.put("lastPendingCount", p.getInt("lastPendingCount", 0));
        obj.put("lastIntegrityResult", p.getString("lastIntegrityResult", null));
        obj.put("lastWorkerSyncedSeq", p.getInt("lastWorkerSyncedSeq", 0));
        obj.put("lastWorkerUploadedFileName", p.getString("lastWorkerUploadedFileName", null));
        obj.put("needsInteractiveAuth", p.getBoolean("needsInteractiveAuth", false));
        return obj;
    }

    /**
     * Fetches ALL pages matching a Drive v3 query using nextPageToken pagination.
     */
    private static JSONArray fetchAllPages(String token, String query, String fields, String orderBy) throws Exception {
        JSONArray combined = new JSONArray();
        String pageToken = null;
        int pages = 0;
        do {
            StringBuilder url = new StringBuilder(DRIVE_API_BASE)
                    .append("/files?q=").append(Uri.encode(query))
                    .append("&fields=").append(Uri.encode(fields))
                    .append("&pageSize=100");
            if (orderBy != null && !orderBy.isEmpty()) {
                url.append("&orderBy=").append(Uri.encode(orderBy));
            }
            if (pageToken != null && !pageToken.isEmpty()) {
                url.append("&pageToken=").append(Uri.encode(pageToken));
            }
            JSONObject json = new JSONObject(httpRequest("GET", url.toString(), token, null, null));
            JSONArray pageFiles = json.optJSONArray("files");
            if (pageFiles != null) {
                for (int i = 0; i < pageFiles.length(); i++) {
                    combined.put(pageFiles.getJSONObject(i));
                }
            }
            pageToken = json.optString("nextPageToken", "");
            pages += 1;
        } while (!pageToken.isEmpty() && pages < MAX_PAGINATION_PAGES);
        return combined;
    }

    private static boolean isFolderAlive(String token, String folderId) throws Exception {
        String url = DRIVE_API_BASE + "/files/" + Uri.encode(folderId) + "?fields=id,name,mimeType,trashed";
        try {
            JSONObject meta = new JSONObject(httpRequest("GET", url, token, null, null));
            boolean isFolder = FOLDER_MIME.equals(meta.optString("mimeType", ""));
            boolean trashed = meta.optBoolean("trashed", false);
            return isFolder && !trashed;
        } catch (DriveHttpException e) {
            if (e.httpStatus == 404) {
                return false;
            }
            // Do NOT mask auth, permission, rate limit, or network errors as missing folder!
            throw e;
        }
    }

    private static List<FolderCandidate> findFolderCandidates(String token, String name, String parentId) throws Exception {
        StringBuilder q = new StringBuilder();
        q.append("mimeType = '").append(FOLDER_MIME).append("' and trashed = false and name = '")
                .append(escapeDriveQuery(name)).append("'");
        if (parentId != null && !parentId.isEmpty()) {
            q.append(" and '").append(escapeDriveQuery(parentId)).append("' in parents");
        } else {
            q.append(" and 'root' in parents");
        }
        JSONArray found = fetchAllPages(token, q.toString(), "nextPageToken,files(id,name,modifiedTime)", "modifiedTime desc");
        List<FolderCandidate> out = new ArrayList<>();
        for (int i = 0; i < found.length(); i++) {
            JSONObject f = found.getJSONObject(i);
            out.add(new FolderCandidate(f.getString("id"), f.optString("name", name), f.optString("modifiedTime", "")));
        }
        return out;
    }

    private static int countDailyJsonFiles(String token, String folderId) throws Exception {
        String query = "'" + escapeDriveQuery(folderId)
                + "' in parents and trashed = false and mimeType != '" + FOLDER_MIME + "'";
        JSONArray files = fetchAllPages(token, query, "nextPageToken,files(id,name)", "name desc");
        int count = 0;
        for (int i = 0; i < files.length(); i++) {
            String name = files.getJSONObject(i).optString("name", "");
            if (DAILY_BACKUP_NAME.matcher(name).matches()) {
                count += 1;
            }
        }
        return count;
    }

    private static ResolvedFolderSelection pickBestStoreFolder(String token, List<FolderCandidate> candidates) throws Exception {
        if (candidates.size() == 1) {
            return new ResolvedFolderSelection(candidates.get(0).id, 0);
        }
        String bestId = candidates.get(0).id;
        int bestCount = -1;
        for (FolderCandidate cand : candidates) {
            int count = countDailyJsonFiles(token, cand.id);
            if (count > bestCount) {
                bestCount = count;
                bestId = cand.id;
            }
        }
        return new ResolvedFolderSelection(bestId, candidates.size() - 1);
    }

    private static ResolvedFolderSelection pickBestBackupsFolder(
            String token,
            List<FolderCandidate> backupsCandidates,
            String primaryStoreKey,
            List<String> alternateStoreKeys
    ) throws Exception {
        if (backupsCandidates.size() == 1) {
            return new ResolvedFolderSelection(backupsCandidates.get(0).id, 0);
        }
        String bestId = backupsCandidates.get(0).id;
        int bestScore = -1;
        for (FolderCandidate cand : backupsCandidates) {
            int score = 0;
            List<FolderCandidate> primaryStores = findFolderCandidates(token, primaryStoreKey, cand.id);
            for (FolderCandidate s : primaryStores) {
                score += countDailyJsonFiles(token, s.id) * 10 + 1;
            }
            for (String altKey : alternateStoreKeys) {
                List<FolderCandidate> altStores = findFolderCandidates(token, altKey, cand.id);
                for (FolderCandidate s : altStores) {
                    score += countDailyJsonFiles(token, s.id);
                }
            }
            if (score > bestScore) {
                bestScore = score;
                bestId = cand.id;
            }
        }
        return new ResolvedFolderSelection(bestId, backupsCandidates.size() - 1);
    }

    private static String createFolder(String token, String name, String parentId) throws Exception {
        JSONObject meta = new JSONObject();
        meta.put("name", name);
        meta.put("mimeType", FOLDER_MIME);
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

    /**
     * Atomic Google Drive upload:
     * 1) Uploads content to a temporary file inside storeFolderId.
     * 2) Reads back the uploaded file bytes and verifies raw UTF-8 SHA-256 and exact byte length.
     * 3) Deletes temporary file on any mismatch (never corrupting the previous healthy file!).
     * 4) Lists existing final copies with full nextPageToken pagination.
     * 5) Promotes temp file to YYYY-MM-DD.json, removing superseded duplicates only after verification.
     */
    static boolean isGzipBytes(byte[] data) {
        return data != null && data.length >= 2 && (data[0] & 0xFF) == 0x1F && (data[1] & 0xFF) == 0x8B;
    }

    static byte[] gunzipBytesBounded(byte[] gzData, int maxBytes) throws Exception {
        try (GZIPInputStream gis = new GZIPInputStream(new ByteArrayInputStream(gzData));
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int total = 0;
            int n;
            while ((n = gis.read(buf)) != -1) {
                total += n;
                if (total > maxBytes) {
                    throw new DriveHttpException("integrity_failed", 0, "decompressed_size_exceeded");
                }
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        }
    }

    private static void ensurePeriodicSyncScheduled(Context context) {
        try {
            Constraints constraints = new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build();
            PeriodicWorkRequest periodic = new PeriodicWorkRequest.Builder(
                    GoogleDriveSyncWorker.class,
                    6,
                    TimeUnit.HOURS
            )
                    .setConstraints(constraints)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.MINUTES)
                    .build();
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                    GoogleDriveSyncWorker.PERIODIC_WORK_NAME,
                    ExistingPeriodicWorkPolicy.KEEP,
                    periodic
            );
        } catch (Exception ignored) {
            // Scheduling must not block foreground operations
        }
    }

    static String recoverStoreFolderInBackground(String token, String storeKey, SharedPreferences prefs) {
        try {
            List<FolderCandidate> roots = findFolderCandidates(token, DEFAULT_ROOT_FOLDER_NAME, null);
            String rootId = roots.isEmpty() ? createFolder(token, DEFAULT_ROOT_FOLDER_NAME, null) : roots.get(0).id;
            List<FolderCandidate> backups = findFolderCandidates(token, DEFAULT_BACKUPS_FOLDER_NAME, rootId);
            String backupsId = backups.isEmpty() ? createFolder(token, DEFAULT_BACKUPS_FOLDER_NAME, rootId) : backups.get(0).id;
            List<FolderCandidate> stores = findFolderCandidates(token, storeKey, backupsId);
            String storeId = stores.isEmpty()
                    ? createFolder(token, storeKey, backupsId)
                    : pickBestStoreFolder(token, stores).folderId;
            prefs.edit()
                    .putString("rootFolderId", rootId)
                    .putString("backupsFolderId", backupsId)
                    .putString("storeFolderId", storeId)
                    .apply();
            return storeId;
        } catch (Exception e) {
            return null;
        }
    }

    static JSONObject performAtomicUpload(
            String token,
            String storeFolderId,
            String finalFileName,
            String content,
            String innerSha256,
            Map<String, String> appProps
    ) throws Exception {
        byte[] payloadBytes = content.getBytes(StandardCharsets.UTF_8);
        return performAtomicUploadBytes(token, storeFolderId, finalFileName, payloadBytes, "application/json; charset=UTF-8", false, innerSha256, appProps);
    }

    static JSONObject performAtomicUploadBytes(
            String token,
            String storeFolderId,
            String finalFileName,
            byte[] payloadBytes,
            String payloadContentType,
            boolean isGzip,
            String innerSha256,
            Map<String, String> appProps
    ) throws Exception {
        if (isGzip) {
            // Pre-upload sanity check: ensure gzip stream decompresses cleanly before wasting Drive bandwidth.
            gunzipBytesBounded(payloadBytes, MAX_DECOMPRESSED_BYTES);
        }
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

        // Step 1: Multipart upload of temp file (binary-safe for gzip)
        String boundary = "baqalaty_" + UUID.randomUUID().toString().replace("-", "");
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        body.write(("--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        body.write(tempMeta.toString().getBytes(StandardCharsets.UTF_8));
        body.write(("\r\n--" + boundary + "\r\nContent-Type: " + payloadContentType + "\r\n\r\n").getBytes(StandardCharsets.UTF_8));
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

        // Step 2: Read back raw bytes and verify SHA-256 + byte length (+ gzip decompress sanity) BEFORE promoting!
        byte[] readBackBytes = httpRequestBytes("GET", DRIVE_API_BASE + "/files/" + Uri.encode(tempFileId) + "?alt=media", token, null, null, MAX_DECOMPRESSED_BYTES);
        String actualRawSha256 = sha256Hex(readBackBytes);
        boolean gzipOk = true;
        if (isGzip) {
            try {
                gunzipBytesBounded(readBackBytes, MAX_DECOMPRESSED_BYTES);
            } catch (Exception ex) {
                gzipOk = false;
            }
        }
        if (!gzipOk || !actualRawSha256.equalsIgnoreCase(expectedRawSha256) || readBackBytes.length != payloadBytes.length) {
            try {
                httpRequest("DELETE", DRIVE_API_BASE + "/files/" + Uri.encode(tempFileId), token, null, null);
            } catch (Exception ignored) {
            }
            throw new DriveHttpException("integrity_failed", 0, gzipOk ? "temp_sha256_mismatch" : "temp_gzip_corrupt");
        }

        // Step 3: Check existing final file(s) with the same name using pagination
        String existingQuery = "'" + escapeDriveQuery(storeFolderId) + "' in parents and name = '"
                + escapeDriveQuery(finalFileName) + "' and trashed = false";
        JSONArray existingFiles = fetchAllPages(token, existingQuery, "nextPageToken,files(id,name)", null);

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

        // Step 5: Remove superseded older copy of the SAME file name only after new verified copy is promoted.
        for (int i = 0; i < existingFiles.length(); i++) {
            String oldId = existingFiles.getJSONObject(i).optString("id");
            if (!oldId.isEmpty() && !oldId.equals(tempFileId)) {
                try {
                    httpRequest("DELETE", DRIVE_API_BASE + "/files/" + Uri.encode(oldId), token, null, null);
                } catch (Exception ignored) {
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
        result.put("compressed", isGzip);
        result.put("verified", true);
        result.put("verifiedSha256", innerSha256 == null || innerSha256.isEmpty() ? actualRawSha256 : innerSha256);
        return result;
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
            String errCode = classifyHttpError(code, responseText);
            throw new DriveHttpException(errCode, code, "drive_http_" + code);
        }
        return responseText;
    }

    private static byte[] httpRequestBytes(String method, String urlStr, String token, String contentType, byte[] body, int maxBytes) throws Exception {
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
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (stream != null) {
            try (InputStream in = stream) {
                byte[] buf = new byte[16384];
                int total = 0;
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (maxBytes > 0 && total > maxBytes) {
                        conn.disconnect();
                        throw new DriveHttpException("integrity_failed", 0, "download_size_exceeded");
                    }
                    out.write(buf, 0, n);
                }
            }
        }
        conn.disconnect();
        byte[] data = out.toByteArray();
        if (code < 200 || code >= 300) {
            String errText = new String(data, StandardCharsets.UTF_8);
            String errCode = classifyHttpError(code, errText);
            throw new DriveHttpException(errCode, code, "drive_http_" + code);
        }
        return data;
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
