package com.baqalatypro.pos;

import android.util.Log;

/**
 * Runtime-verified JNI bridge to libbaqalaty_whisper.so (ggml-org/whisper.cpp v1.9.6).
 * Reports linked = true ONLY after the native shared library actually loads and
 * responds to nativeIsLinked() — never fakes capability status.
 */
final class WhisperNativeBridge {
    private static final String TAG = "WhisperNativeBridge";
    private static final boolean LOADED;
    private static final String LOAD_ERROR;

    static {
        boolean ok = false;
        String err = null;
        try {
            System.loadLibrary("baqalaty_whisper");
            ok = nativeIsLinked();
            Log.i(TAG, "libbaqalaty_whisper.so loaded successfully: " + (ok ? nativeGetVersion() : "check_failed"));
        } catch (UnsatisfiedLinkError | SecurityException | Exception t) {
            err = t.getMessage();
            Log.w(TAG, "libbaqalaty_whisper.so unavailable: " + err);
        }
        LOADED = ok;
        LOAD_ERROR = err;
    }

    private WhisperNativeBridge() {}

    static boolean isLinked() {
        return LOADED;
    }

    static String getLoadError() {
        return LOAD_ERROR;
    }

    static String getVersion() {
        if (!LOADED) return "unlinked";
        try {
            return nativeGetVersion();
        } catch (Throwable t) {
            return "error";
        }
    }

    static String loadModel(String absolutePath) {
        if (!LOADED) return "ERROR:native_runtime_missing";
        return nativeLoadModel(absolutePath);
    }

    static String transcribePcm(float[] mono16kSamples, String language, int nThreads) {
        if (!LOADED) return "ERROR:native_runtime_missing";
        return nativeTranscribePcm(mono16kSamples, language, nThreads);
    }

    static void cancel() {
        if (!LOADED) return;
        try {
            nativeCancel();
        } catch (Throwable ignored) {}
    }

    static void freeModel() {
        if (!LOADED) return;
        try {
            nativeFreeModel();
        } catch (Throwable ignored) {}
    }

    private static native boolean nativeIsLinked();
    private static native String nativeGetVersion();
    private static native String nativeLoadModel(String modelPath);
    private static native String nativeTranscribePcm(float[] samples, String language, int nThreads);
    private static native void nativeCancel();
    private static native void nativeFreeModel();
}
