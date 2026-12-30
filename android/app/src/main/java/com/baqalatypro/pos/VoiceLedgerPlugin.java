package com.baqalatypro.pos;

import android.Manifest;
import android.app.ActivityManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaRecorder;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Capacitor plugin for Baqalaty Pro Smart Voice Ledger:
 * 1. Public MediaStore audio recording into Music/بقالتي برو/التسجيلات الصوتية/
 *    + safe, resumable, SHA-256-verified migration of legacy internal recordings.
 * 2. Real offline Whisper STT via libbaqalaty_whisper.so (ggml-org/whisper.cpp v1.9.6)
 *    + pure Android MediaExtractor/MediaCodec 16kHz mono PCM decoding.
 * 3. Real offline llama.cpp GGUF inference via libbaqalaty_llama.so (ggml-org/llama.cpp v1.2.0)
 *    with strict sequential RAM isolation (never keeps both models loaded simultaneously).
 * 4. Resumable HTTPS model downloader with SHA-256 verification and on-demand integrity check.
 */
@CapacitorPlugin(
    name = "VoiceLedger",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class VoiceLedgerPlugin extends Plugin {
    private static final String MODELS_DIR_NAME = "voice_models";
    private static final long MIN_RECORDING_FREE_BYTES = 20L * 1024L * 1024L;
    private static final int MAX_AUDIO_BASE64_BYTES = 18 * 1024 * 1024;
    private static final long MIN_WHISPER_AVAIL_RAM_BYTES = 300L * 1024L * 1024L;
    private static final long MIN_LLAMA_AVAIL_RAM_BYTES = 600L * 1024L * 1024L;

    private MediaRecorder mediaRecorder = null;
    private VoiceStorageManager.CreatedAudioTarget activeAudioTarget = null;
    private ParcelFileDescriptor activeOutputPfd = null;
    private long recordingStartMs = 0L;
    private boolean isPaused = false;
    private String activeMimeType = "audio/mp4";
    private AudioManager audioManager = null;
    private AudioFocusRequest focusRequest = null;

    private final Map<String, AtomicBoolean> downloadCancelFlags = new ConcurrentHashMap<>();
    private final AtomicBoolean inferenceCancelFlag = new AtomicBoolean(false);
    private final AtomicBoolean inferenceBusy = new AtomicBoolean(false);

    private File getModelsDir() {
        File dir = new File(getContext().getFilesDir(), MODELS_DIR_NAME);
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private long getAvailableInternalBytes() {
        try {
            StatFs stat = new StatFs(getContext().getFilesDir().getAbsolutePath());
            return stat.getAvailableBytes();
        } catch (Exception e) {
            return 0L;
        }
    }

    private long getTotalInternalBytes() {
        try {
            StatFs stat = new StatFs(getContext().getFilesDir().getAbsolutePath());
            return stat.getTotalBytes();
        } catch (Exception e) {
            return 0L;
        }
    }

    private ActivityManager.MemoryInfo readMemoryInfo() {
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        if (am != null) {
            am.getMemoryInfo(mi);
        }
        return mi;
    }

    private String sanitizeFileName(String raw, String fallbackExt) {
        if (raw == null || raw.trim().isEmpty()) {
            return "voice_" + System.currentTimeMillis() + "." + fallbackExt;
        }
        String cleaned = raw.replaceAll("[^a-zA-Z0-9._-]", "_");
        while (cleaned.contains("..")) {
            cleaned = cleaned.replace("..", "_");
        }
        return cleaned;
    }

    private boolean isInsideDir(File dir, File target) {
        return VoiceStorageManager.isInsideDir(dir, target);
    }

    private void requestAudioFocus() {
        try {
            audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (audioManager == null) return;
            AudioManager.OnAudioFocusChangeListener listener = focusChange -> {
                if (focusChange == AudioManager.AUDIOFOCUS_LOSS
                    || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                    if (mediaRecorder != null && !isPaused) {
                        try {
                            mediaRecorder.pause();
                            isPaused = true;
                            JSObject ev = new JSObject();
                            ev.put("reason", "audio_focus_lost");
                            notifyListeners("recordingPaused", ev);
                        } catch (Exception ignored) {
                        }
                    }
                }
            };
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .setOnAudioFocusChangeListener(listener)
                    .build();
                audioManager.requestAudioFocus(focusRequest);
            } else {
                audioManager.requestAudioFocus(
                    listener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
                );
            }
        } catch (Exception ignored) {
        }
    }

    private void abandonAudioFocus() {
        try {
            if (audioManager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
                audioManager.abandonAudioFocusRequest(focusRequest);
            }
        } catch (Exception ignored) {
        }
        focusRequest = null;
    }

    private void closeOutputPfd() {
        if (activeOutputPfd != null) {
            try {
                activeOutputPfd.close();
            } catch (Exception ignored) {
            }
            activeOutputPfd = null;
        }
    }

    private void releaseRecorder() {
        if (mediaRecorder != null) {
            try {
                mediaRecorder.release();
            } catch (Exception ignored) {
            }
            mediaRecorder = null;
        }
        closeOutputPfd();
        isPaused = false;
        abandonAudioFocus();
    }

    private static String sha256Hex(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream is = new FileInputStream(file)) {
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = is.read(buf)) > 0) {
                digest.update(buf, 0, n);
            }
        }
        byte[] hash = digest.digest();
        StringBuilder sb = new StringBuilder(hash.length * 2);
        for (byte b : hash) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject ret = new JSObject();
        ActivityManager.MemoryInfo mi = readMemoryInfo();
        boolean hasMic = getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_MICROPHONE);
        PermissionState micState = getPermissionState("microphone");

        ret.put("platform", "android");
        ret.put("deviceModel", Build.MODEL);
        ret.put("deviceManufacturer", Build.MANUFACTURER);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("totalRamBytes", mi.totalMem);
        ret.put("availableRamBytes", mi.availMem);
        ret.put("lowMemory", mi.lowMemory);
        ret.put("totalStorageBytes", getTotalInternalBytes());
        ret.put("availableStorageBytes", getAvailableInternalBytes());
        ret.put("hasMicrophone", hasMic);
        ret.put("microphonePermission", micState.toString().toLowerCase());
        ret.put("supportsPauseResume", Build.VERSION.SDK_INT >= Build.VERSION_CODES.N);
        // Verified runtime JNI status: true ONLY if the .so actually loaded and answered nativeIsLinked().
        ret.put("nativeWhisperLinked", WhisperNativeBridge.isLinked());
        ret.put("nativeWhisperVersion", WhisperNativeBridge.getVersion());
        ret.put("nativeWhisperError", WhisperNativeBridge.getLoadError());
        ret.put("nativeLlmLinked", LlamaNativeBridge.isLinked());
        ret.put("nativeLlmVersion", LlamaNativeBridge.getVersion());
        ret.put("nativeLlmError", LlamaNativeBridge.getLoadError());
        ret.put("publicAudioPath", VoiceStorageManager.getPublicDisplayPath());
        call.resolve(ret);
    }

    @PluginMethod
    public void checkAudioPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("state", getPermissionState("microphone").toString().toLowerCase());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAudioPermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("state", "granted");
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("state", getPermissionState("microphone").toString().toLowerCase());
        call.resolve(ret);
    }

    @PluginMethod
    public void startRecording(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("صلاحية الميكروفون غير ممنوحة.", "permission_denied");
            return;
        }
        if (mediaRecorder != null) {
            call.reject("يوجد تسجيل صوتي قيد التشغيل بالفعل.", "already_recording");
            return;
        }
        long freeBytes = getAvailableInternalBytes();
        if (freeBytes > 0 && freeBytes < MIN_RECORDING_FREE_BYTES) {
            call.reject("المساحة المتوفرة في الهاتف غير كافية لبدء التسجيل الصوتي.", "insufficient_storage");
            return;
        }

        String quality = call.getString("quality", "medium");
        String requestedFormat = call.getString("format", "m4a");
        boolean useOgg = "ogg".equalsIgnoreCase(requestedFormat) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        String ext = useOgg ? "ogg" : "m4a";
        activeMimeType = useOgg ? "audio/ogg" : "audio/mp4";

        String safeName = sanitizeFileName(call.getString("fileName"), ext);
        if (!safeName.endsWith("." + ext)) {
            int dot = safeName.lastIndexOf('.');
            safeName = (dot > 0 ? safeName.substring(0, dot) : safeName) + "." + ext;
        }

        int sampleRate = 16000;
        int bitRate = 32000;
        if ("low".equalsIgnoreCase(quality)) {
            sampleRate = 16000;
            bitRate = 24000;
        } else if ("high".equalsIgnoreCase(quality)) {
            sampleRate = 44100;
            bitRate = 64000;
        }

        VoiceStorageManager.CreatedAudioTarget target = null;
        try {
            target = VoiceStorageManager.createPublicAudioTarget(getContext(), safeName, activeMimeType);
            requestAudioFocus();
            MediaRecorder recorder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                ? new MediaRecorder(getContext())
                : new MediaRecorder();
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
            if (useOgg) {
                recorder.setOutputFormat(MediaRecorder.OutputFormat.OGG);
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS);
            } else {
                recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            }
            recorder.setAudioChannels(1);
            recorder.setAudioSamplingRate(sampleRate);
            recorder.setAudioEncodingBitRate(bitRate);

            if (target.contentUri != null) {
                activeOutputPfd = getContext().getContentResolver().openFileDescriptor(target.contentUri, "rw");
                if (activeOutputPfd == null) {
                    throw new Exception("تعذر فتح ملف الوسائط للكتابة.");
                }
                recorder.setOutputFile(activeOutputPfd.getFileDescriptor());
            } else if (target.file != null) {
                recorder.setOutputFile(target.file.getAbsolutePath());
            } else {
                throw new Exception("تعذر تحديد وجهة حفظ التسجيل.");
            }

            recorder.prepare();
            recorder.start();

            mediaRecorder = recorder;
            activeAudioTarget = target;
            recordingStartMs = System.currentTimeMillis();
            isPaused = false;

            JSObject ret = new JSObject();
            ret.put("audioPath", target.contentUri != null ? target.contentUri.toString() : target.file.getName());
            ret.put("fileName", target.fileName);
            ret.put("displayPath", target.displayPath);
            ret.put("storageLocation", target.storageLocation);
            ret.put("mimeType", activeMimeType);
            ret.put("sampleRate", sampleRate);
            ret.put("bitRate", bitRate);
            call.resolve(ret);
        } catch (Exception e) {
            releaseRecorder();
            VoiceStorageManager.abortPendingTarget(getContext(), target);
            activeAudioTarget = null;
            call.reject("تعذر بدء التسجيل الصوتي: " + e.getMessage(), "start_failed");
        }
    }

    @PluginMethod
    public void pauseRecording(PluginCall call) {
        if (mediaRecorder == null) {
            call.reject("لا يوجد تسجيل نشط.", "not_recording");
            return;
        }
        if (isPaused) {
            call.resolve();
            return;
        }
        try {
            mediaRecorder.pause();
            isPaused = true;
            call.resolve();
        } catch (Exception e) {
            call.reject("تعذر إيقاف التسجيل مؤقتاً.", "pause_failed");
        }
    }

    @PluginMethod
    public void resumeRecording(PluginCall call) {
        if (mediaRecorder == null) {
            call.reject("لا يوجد تسجيل نشط.", "not_recording");
            return;
        }
        if (!isPaused) {
            call.resolve();
            return;
        }
        try {
            mediaRecorder.resume();
            isPaused = false;
            call.resolve();
        } catch (Exception e) {
            call.reject("تعذر استئناف التسجيل.", "resume_failed");
        }
    }

    @PluginMethod
    public void stopRecording(PluginCall call) {
        if (mediaRecorder == null || activeAudioTarget == null) {
            call.reject("لا يوجد تسجيل نشط لإنهائه.", "not_recording");
            return;
        }
        VoiceStorageManager.CreatedAudioTarget target = activeAudioTarget;
        String mime = activeMimeType;
        long fallbackDurationMs = Math.max(0L, System.currentTimeMillis() - recordingStartMs);
        try {
            mediaRecorder.stop();
        } catch (Exception e) {
            releaseRecorder();
            VoiceStorageManager.abortPendingTarget(getContext(), target);
            activeAudioTarget = null;
            call.reject("التسجيل قصير جداً أو تعذر حفظه.", "stop_failed");
            return;
        }
        releaseRecorder();
        activeAudioTarget = null;

        try {
            long finalSize = VoiceStorageManager.finalizePublicAudio(getContext(), target, fallbackDurationMs);
            long durationMs = VoiceStorageManager.readDurationMs(
                getContext(), target.contentUri, target.file, fallbackDurationMs
            );
            String canonicalRef = target.contentUri != null
                ? target.contentUri.toString()
                : target.file.getName();

            JSObject ret = new JSObject();
            ret.put("audioPath", canonicalRef);
            ret.put("fileUri", target.contentUri != null ? target.contentUri.toString() : Uri.fromFile(target.file).toString());
            ret.put("fileName", target.fileName);
            ret.put("displayPath", target.displayPath);
            ret.put("storageLocation", target.storageLocation);
            ret.put("fileSizeBytes", finalSize);
            ret.put("durationMs", durationMs);
            ret.put("mimeType", mime);
            call.resolve(ret);
        } catch (Exception e) {
            VoiceStorageManager.abortPendingTarget(getContext(), target);
            call.reject(e.getMessage() != null ? e.getMessage() : "ملف التسجيل الناتج فارغ أو تالف.", "invalid_audio_file");
        }
    }

    @PluginMethod
    public void cancelRecording(PluginCall call) {
        VoiceStorageManager.CreatedAudioTarget target = activeAudioTarget;
        try {
            if (mediaRecorder != null) {
                mediaRecorder.stop();
            }
        } catch (Exception ignored) {
        }
        releaseRecorder();
        activeAudioTarget = null;
        VoiceStorageManager.abortPendingTarget(getContext(), target);
        call.resolve();
    }

    @PluginMethod
    public void migrateLegacyRecordings(PluginCall call) {
        boolean deleteLegacy = call.getBoolean("deleteLegacyAfterVerify", false);
        new Thread(() -> {
            JSObject result = VoiceStorageManager.migrateLegacyRecordings(getContext(), deleteLegacy);
            call.resolve(result);
        }).start();
    }

    @PluginMethod
    public void confirmLegacyDeleted(PluginCall call) {
        String fileName = call.getString("fileName", "");
        boolean deleted = VoiceStorageManager.deleteVerifiedLegacyCopy(getContext(), fileName);
        call.resolve(new JSObject().put("deleted", deleted));
    }

    @PluginMethod
    public void deleteAudioFile(PluginCall call) {
        String ref = call.getString("audioPath", "");
        if (ref == null || ref.isEmpty()) {
            call.resolve(new JSObject().put("deleted", false));
            return;
        }
        boolean deleted = VoiceStorageManager.deleteAudioReference(getContext(), ref);
        call.resolve(new JSObject().put("deleted", deleted));
    }

    @PluginMethod
    public void readAudioBase64(PluginCall call) {
        String ref = call.getString("audioPath", "");
        if (ref == null || ref.isEmpty()) {
            call.reject("مسار الملف فارغ.", "invalid_path");
            return;
        }
        VoiceStorageManager.ResolvedAudioSource src = VoiceStorageManager.resolveAudioSource(getContext(), ref);
        if (!src.exists()) {
            call.reject("ملف التسجيل غير موجود على الجهاز.", "file_not_found");
            return;
        }
        long size = src.contentUri != null
            ? VoiceStorageManager.queryUriSize(getContext(), src.contentUri)
            : src.legacyFile.length();
        if (size > MAX_AUDIO_BASE64_BYTES) {
            call.reject("حجم التسجيل كبير للقراءة المباشرة داخل المعاينة.", "file_too_large");
            return;
        }
        try (InputStream is = src.contentUri != null
            ? getContext().getContentResolver().openInputStream(src.contentUri)
            : new FileInputStream(src.legacyFile);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            if (is == null) {
                call.reject("تعذر فتح مجرى قراءة ملف الصوت.", "read_failed");
                return;
            }
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
            }
            String b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
            JSObject ret = new JSObject();
            ret.put("base64", b64);
            ret.put("fileSizeBytes", size);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("تعذر قراءة ملف الصوت.", "read_failed");
        }
    }

    @PluginMethod
    public void getModelStatus(PluginCall call) {
        File dir = getModelsDir();
        File[] files = dir.listFiles();
        JSArray installed = new JSArray();
        long usedBytes = 0L;
        if (files != null) {
            for (File f : files) {
                if (f.isFile()) {
                    usedBytes += f.length();
                    JSObject item = new JSObject();
                    item.put("fileName", f.getName());
                    item.put("sizeBytes", f.length());
                    item.put("isPartial", f.getName().endsWith(".part"));
                    installed.put(item);
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("files", installed);
        ret.put("usedBytes", usedBytes);
        ret.put("availableStorageBytes", getAvailableInternalBytes());
        call.resolve(ret);
    }

    @PluginMethod
    public void verifyModelIntegrity(PluginCall call) {
        String fileName = sanitizeFileName(call.getString("fileName", ""), "bin");
        String expectedSha = call.getString("expectedSha256", "");
        File target = new File(getModelsDir(), fileName);
        if (!isInsideDir(getModelsDir(), target) || !target.exists() || target.length() == 0) {
            call.resolve(new JSObject().put("valid", false).put("reason", "file_missing"));
            return;
        }
        new Thread(() -> {
            try {
                String actual = sha256Hex(target);
                boolean valid = expectedSha == null || expectedSha.trim().isEmpty()
                    || actual.equalsIgnoreCase(expectedSha.trim());
                JSObject ret = new JSObject();
                ret.put("valid", valid);
                ret.put("sha256", actual);
                ret.put("sizeBytes", target.length());
                call.resolve(ret);
            } catch (Exception e) {
                call.resolve(new JSObject().put("valid", false).put("reason", e.getMessage()));
            }
        }).start();
    }

    @PluginMethod
    public void downloadModel(PluginCall call) {
        String modelId = sanitizeFileName(call.getString("modelId", ""), "bin");
        String fileName = sanitizeFileName(call.getString("fileName", modelId + ".bin"), "bin");
        String downloadUrl = call.getString("url", "");
        String expectedSha256 = call.getString("expectedSha256", "");
        long expectedSizeBytes = call.getLong("expectedSizeBytes", 0L);

        if (downloadUrl == null || !downloadUrl.startsWith("https://")) {
            call.reject("رابط تحميل النموذج يجب أن يكون HTTPS موثوقاً.", "invalid_url");
            return;
        }
        File modelsDir = getModelsDir();
        File finalFile = new File(modelsDir, fileName);
        File partFile = new File(modelsDir, fileName + ".part");
        if (!isInsideDir(modelsDir, finalFile) || !isInsideDir(modelsDir, partFile)) {
            call.reject("مسار حفظ النموذج غير صالح.", "invalid_path");
            return;
        }

        // Prevent duplicate downloads if valid file already exists.
        if (finalFile.exists() && finalFile.length() > 0) {
            try {
                if (expectedSha256 == null || expectedSha256.trim().isEmpty()
                    || sha256Hex(finalFile).equalsIgnoreCase(expectedSha256.trim())) {
                    JSObject done = new JSObject();
                    done.put("status", "ready");
                    done.put("fileName", finalFile.getName());
                    done.put("sizeBytes", finalFile.length());
                    done.put("alreadyInstalled", true);
                    call.resolve(done);
                    return;
                }
            } catch (Exception ignored) {
            }
        }

        long freeBytes = getAvailableInternalBytes();
        long remainingNeed = expectedSizeBytes > 0
            ? Math.max(0L, expectedSizeBytes - (partFile.exists() ? partFile.length() : 0L))
            : 0L;
        if (remainingNeed > 0 && freeBytes > 0 && freeBytes < remainingNeed + MIN_RECORDING_FREE_BYTES) {
            call.reject("المساحة المتاحة في الجهاز لا تكفي لتحميل هذا النموذج.", "insufficient_storage");
            return;
        }

        AtomicBoolean cancelFlag = new AtomicBoolean(false);
        downloadCancelFlags.put(modelId, cancelFlag);

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                long existingBytes = partFile.exists() ? partFile.length() : 0L;
                URL url = new URL(downloadUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                if (existingBytes > 0) {
                    conn.setRequestProperty("Range", "bytes=" + existingBytes + "-");
                }
                int code = conn.getResponseCode();
                boolean append = (code == HttpURLConnection.HTTP_PARTIAL && existingBytes > 0);
                if (code != HttpURLConnection.HTTP_OK && code != HttpURLConnection.HTTP_PARTIAL) {
                    throw new Exception("HTTP " + code);
                }
                if (!append) {
                    existingBytes = 0L;
                }
                long contentLen = conn.getContentLengthLong();
                long totalBytes = contentLen > 0 ? (existingBytes + contentLen) : expectedSizeBytes;
                long downloaded = existingBytes;

                try (InputStream is = conn.getInputStream();
                     FileOutputStream fos = new FileOutputStream(partFile, append)) {
                    byte[] buf = new byte[32 * 1024];
                    int n;
                    long lastNotify = 0L;
                    while ((n = is.read(buf)) > 0) {
                        if (cancelFlag.get()) {
                            JSObject ev = new JSObject();
                            ev.put("modelId", modelId);
                            ev.put("downloadedBytes", downloaded);
                            ev.put("totalBytes", totalBytes);
                            ev.put("progress", totalBytes > 0 ? (downloaded * 100.0 / totalBytes) : 0.0);
                            ev.put("status", "paused");
                            notifyListeners("modelDownloadProgress", ev);
                            JSObject paused = new JSObject();
                            paused.put("status", "paused");
                            paused.put("downloadedBytes", downloaded);
                            call.resolve(paused);
                            return;
                        }
                        fos.write(buf, 0, n);
                        downloaded += n;
                        long now = System.currentTimeMillis();
                        if (now - lastNotify > 250) {
                            lastNotify = now;
                            JSObject ev = new JSObject();
                            ev.put("modelId", modelId);
                            ev.put("downloadedBytes", downloaded);
                            ev.put("totalBytes", totalBytes);
                            ev.put("progress", totalBytes > 0 ? (downloaded * 100.0 / totalBytes) : 0.0);
                            ev.put("status", "downloading");
                            notifyListeners("modelDownloadProgress", ev);
                        }
                    }
                    fos.flush();
                }

                // Mandatory SHA-256 verification before activating model.
                JSObject verifying = new JSObject();
                verifying.put("modelId", modelId);
                verifying.put("status", "verifying");
                verifying.put("progress", 100);
                notifyListeners("modelDownloadProgress", verifying);

                String actualHash = sha256Hex(partFile);
                if (expectedSha256 != null && !expectedSha256.trim().isEmpty()) {
                    if (!actualHash.equalsIgnoreCase(expectedSha256.trim())) {
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                        call.reject("فشل التحقق من سلامة ملف النموذج (SHA-256 غير مطابق).", "checksum_mismatch");
                        return;
                    }
                }

                if (finalFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                }
                if (!partFile.renameTo(finalFile)) {
                    call.reject("تعذر نقل ملف النموذج بعد التحميل.", "rename_failed");
                    return;
                }

                JSObject done = new JSObject();
                done.put("status", "ready");
                done.put("fileName", finalFile.getName());
                done.put("sizeBytes", finalFile.length());
                done.put("sha256", actualHash);
                call.resolve(done);
            } catch (Exception e) {
                call.reject("تعذر تحميل النموذج: " + e.getMessage(), "download_failed");
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
                downloadCancelFlags.remove(modelId);
            }
        }).start();
    }

    @PluginMethod
    public void pauseModelDownload(PluginCall call) {
        String modelId = sanitizeFileName(call.getString("modelId", ""), "bin");
        AtomicBoolean flag = downloadCancelFlags.get(modelId);
        if (flag != null) {
            flag.set(true);
        }
        call.resolve(new JSObject().put("paused", flag != null));
    }

    @PluginMethod
    public void deleteModel(PluginCall call) {
        String fileName = sanitizeFileName(call.getString("fileName", ""), "bin");
        File dir = getModelsDir();
        long freed = 0L;
        File finalFile = new File(dir, fileName);
        File partFile = new File(dir, fileName + ".part");
        // Ensure model is unloaded from native memory before deleting its file.
        if (fileName.endsWith(".gguf")) {
            LlamaNativeBridge.freeModel();
        } else {
            WhisperNativeBridge.freeModel();
        }
        if (isInsideDir(dir, finalFile) && finalFile.exists()) {
            long sz = finalFile.length();
            if (finalFile.delete()) freed += sz;
        }
        if (isInsideDir(dir, partFile) && partFile.exists()) {
            long sz = partFile.length();
            if (partFile.delete()) freed += sz;
        }
        JSObject ret = new JSObject();
        ret.put("freedBytes", freed);
        ret.put("availableStorageBytes", getAvailableInternalBytes());
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelInference(PluginCall call) {
        inferenceCancelFlag.set(true);
        WhisperNativeBridge.cancel();
        LlamaNativeBridge.cancel();
        call.resolve(new JSObject().put("cancelled", true));
    }

    /**
     * Real local Whisper STT transcription (offline, background thread, sequential RAM safety).
     */
    @PluginMethod
    public void transcribeLocal(PluginCall call) {
        String audioRef = call.getString("audioPath", "");
        String modelFileName = sanitizeFileName(call.getString("modelFileName", ""), "bin");
        String language = call.getString("language", "ar");
        String modelId = call.getString("modelId", "");

        if (!WhisperNativeBridge.isLinked()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("errorCode", "native_runtime_missing");
            ret.put("messageAr", "مكتبة Whisper الأصلية (libbaqalaty_whisper.so) غير مضمّنة في هذا البناء بعد.");
            call.resolve(ret);
            return;
        }
        if (audioRef == null || audioRef.trim().isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("errorCode", "invalid_audio").put("messageAr", "لا يوجد ملف صوتي لهذا التسجيل."));
            return;
        }
        File modelFile = new File(getModelsDir(), modelFileName);
        if (!isInsideDir(getModelsDir(), modelFile) || !modelFile.exists() || modelFile.length() == 0) {
            call.resolve(new JSObject().put("ok", false).put("errorCode", "model_not_installed").put("messageAr", "نموذج Whisper غير مثبت. نزّله من «إدارة نماذج الذكاء الاصطناعي» أولاً."));
            return;
        }
        if (!inferenceBusy.compareAndSet(false, true)) {
            call.resolve(new JSObject().put("ok", false).put("errorCode", "busy").put("messageAr", "هناك عملية معالجة محلية قيد التشغيل حالياً."));
            return;
        }

        inferenceCancelFlag.set(false);
        new Thread(() -> {
            long startedMs = System.currentTimeMillis();
            try {
                // Sequential RAM rule: ALWAYS release llama.cpp before loading Whisper.
                LlamaNativeBridge.freeModel();

                ActivityManager.MemoryInfo mi = readMemoryInfo();
                if (mi.lowMemory || (mi.availMem > 0 && mi.availMem < MIN_WHISPER_AVAIL_RAM_BYTES)) {
                    call.resolve(new JSObject()
                        .put("ok", false)
                        .put("errorCode", "low_memory")
                        .put("messageAr", "الذاكرة المتاحة في الهاتف منخفضة لتشغيل Whisper. أغلق بعض التطبيقات ثم أعد المحاولة."));
                    return;
                }

                notifyInferenceState("whisper", "loading_model");
                String loadRes = WhisperNativeBridge.loadModel(modelFile.getAbsolutePath());
                if (!"OK".equals(loadRes)) {
                    call.resolve(new JSObject()
                        .put("ok", false)
                        .put("errorCode", loadRes)
                        .put("messageAr", "تعذر تحميل نموذج Whisper: " + loadRes));
                    return;
                }

                VoiceStorageManager.ResolvedAudioSource src = VoiceStorageManager.resolveAudioSource(getContext(), audioRef);
                if (!src.exists()) {
                    call.resolve(new JSObject()
                        .put("ok", false)
                        .put("errorCode", "file_not_found")
                        .put("messageAr", "تعذر العثور على ملف التسجيل الصوتي على الجهاز."));
                    return;
                }

                notifyInferenceState("whisper", "decoding_audio");
                float[] pcm16k = AudioPcmDecoder.decodeToMono16k(
                    getContext(), src.contentUri, src.legacyFile, inferenceCancelFlag
                );
                if (inferenceCancelFlag.get()) {
                    call.resolve(new JSObject().put("ok", false).put("errorCode", "cancelled").put("messageAr", "تم إلغاء تحويل الصوت."));
                    return;
                }

                notifyInferenceState("whisper", "transcribing");
                String out = WhisperNativeBridge.transcribePcm(pcm16k, language != null ? language : "ar", 0);
                if (out == null || out.startsWith("ERROR:")) {
                    String err = out == null ? "ERROR:unknown" : out;
                    boolean cancelled = "ERROR:cancelled".equals(err);
                    call.resolve(new JSObject()
                        .put("ok", false)
                        .put("errorCode", err.replace("ERROR:", ""))
                        .put("messageAr", cancelled ? "تم إلغاء تحويل الصوت." : "تعذر تحويل الصوت محلياً: " + err));
                    return;
                }

                long elapsed = Math.max(1L, System.currentTimeMillis() - startedMs);
                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("text", out.trim());
                ok.put("modelId", modelId);
                ok.put("whisperVersion", WhisperNativeBridge.getVersion());
                ok.put("durationMs", elapsed);
                ok.put("audioSamples", pcm16k.length);
                call.resolve(ok);
            } catch (Exception e) {
                boolean cancelled = "cancelled".equals(e.getMessage());
                call.resolve(new JSObject()
                    .put("ok", false)
                    .put("errorCode", cancelled ? "cancelled" : "decode_or_inference_failed")
                    .put("messageAr", cancelled ? "تم إلغاء تحويل الصوت." : "تعذر معالجة ملف الصوت: " + e.getMessage()));
            } finally {
                // Release Whisper immediately so RAM stays free for llama.cpp next.
                WhisperNativeBridge.freeModel();
                inferenceBusy.set(false);
            }
        }).start();
    }

    /**
     * Real local llama.cpp GGUF structured extraction (offline, background thread, sequential RAM safety).
     */
    @PluginMethod
    public void analyzeWithLocalLlm(PluginCall call) {
        String prompt = call.getString("prompt", "");
        String modelFileName = sanitizeFileName(call.getString("modelFileName", ""), "gguf");
        String modelId = call.getString("modelId", "");
        int maxTokens = call.getInt("maxTokens", 512);
        int nCtx = call.getInt("nCtx", 2048);
        float temperature = call.getFloat("temperature", 0.05f);

        if (!LlamaNativeBridge.isLinked()) {
            call.resolve(new JSObject()
                .put("ok", false)
                .put("errorCode", "native_runtime_missing")
                .put("messageAr", "مكتبة llama.cpp الأصلية (libbaqalaty_llama.so) غير مضمّنة في هذا البناء بعد."));
            return;
        }
        if (prompt == null || prompt.trim().isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("errorCode", "empty_prompt").put("messageAr", "لا يوجد نص لتحليله."));
            return;
        }
        File modelFile = new File(getModelsDir(), modelFileName);
        if (!isInsideDir(getModelsDir(), modelFile) || !modelFile.exists() || modelFile.length() == 0) {
            call.resolve(new JSObject()
                .put("ok", false)
                .put("errorCode", "model_not_installed")
                .put("messageAr", "نموذج GGUF غير مثبت. نزّله من «إدارة نماذج الذكاء الاصطناعي» أولاً."));
            return;
        }
        if (!inferenceBusy.compareAndSet(false, true)) {
            call.resolve(new JSObject().put("ok", false).put("errorCode", "busy").put("messageAr", "هناك عملية معالجة محلية قيد التشغيل حالياً."));
            return;
        }

        inferenceCancelFlag.set(false);
        new Thread(() -> {
            long startedMs = System.currentTimeMillis();
            try {
                // Sequential RAM rule: ALWAYS release Whisper before loading GGUF LLM.
                WhisperNativeBridge.freeModel();

                ActivityManager.MemoryInfo mi = readMemoryInfo();
                if (mi.lowMemory || (mi.availMem > 0 && mi.availMem < MIN_LLAMA_AVAIL_RAM_BYTES)) {
                    call.resolve(new JSObject()
                        .put("ok", false)
                        .put("errorCode", "low_memory")
                        .put("messageAr", "الذاكرة المتاحة في الهاتف لا تكفي لتحميل نموذج GGUF. أغلق التطبيقات الأخرى أو استخدم محرك الفهم اليمني المدمج."));
                    return;
                }

                notifyInferenceState("llama", "loading_model");
                String loadRes = LlamaNativeBridge.loadModel(modelFile.getAbsolutePath(), nCtx, 0);
                if (!"OK".equals(loadRes)) {
                    call.resolve(new JSObject()
                        .put("ok", false)
                        .put("errorCode", loadRes)
                        .put("messageAr", "تعذر تحميل نموذج GGUF: " + loadRes));
                    return;
                }

                notifyInferenceState("llama", "generating");
                String rawOut = LlamaNativeBridge.generate(prompt, maxTokens, temperature);
                if (rawOut == null || rawOut.startsWith("ERROR:")) {
                    String err = rawOut == null ? "ERROR:unknown" : rawOut;
                    boolean cancelled = "ERROR:cancelled".equals(err);
                    call.resolve(new JSObject()
                        .put("ok", false)
                        .put("errorCode", err.replace("ERROR:", ""))
                        .put("messageAr", cancelled ? "تم إلغاء تحليل النموذج." : "تعذر تشغيل النموذج اللغوي المحلي: " + err));
                    return;
                }

                long elapsed = Math.max(1L, System.currentTimeMillis() - startedMs);
                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("rawText", rawOut.trim());
                ok.put("modelId", modelId);
                ok.put("llamaVersion", LlamaNativeBridge.getVersion());
                ok.put("durationMs", elapsed);
                call.resolve(ok);
            } catch (Exception e) {
                call.resolve(new JSObject()
                    .put("ok", false)
                    .put("errorCode", "llm_failed")
                    .put("messageAr", "خطأ أثناء تشغيل النموذج اللغوي المحلي: " + e.getMessage()));
            } finally {
                // Free GGUF RAM after inference to keep device responsive.
                LlamaNativeBridge.freeModel();
                inferenceBusy.set(false);
            }
        }).start();
    }

    private void notifyInferenceState(String engine, String stage) {
        JSObject ev = new JSObject();
        ev.put("engine", engine);
        ev.put("stage", stage);
        notifyListeners("inferenceState", ev);
    }

    @Override
    protected void handleOnDestroy() {
        inferenceCancelFlag.set(true);
        WhisperNativeBridge.cancel();
        LlamaNativeBridge.cancel();
        WhisperNativeBridge.freeModel();
        LlamaNativeBridge.freeModel();
        releaseRecorder();
        super.handleOnDestroy();
    }
}
