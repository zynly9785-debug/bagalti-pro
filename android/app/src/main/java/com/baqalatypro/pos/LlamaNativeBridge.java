package com.baqalatypro.pos;

import android.util.Log;

/**
 * Runtime-verified JNI bridge to libbaqalaty_llama.so (ggml-org/llama.cpp v1.2.0).
 * Reports linked = true ONLY after the native shared library actually loads and
 * responds to nativeIsLinked() — never fakes capability status.
 */
final class LlamaNativeBridge {
    private static final String TAG = "LlamaNativeBridge";
    private static final boolean LOADED;
    private static final String LOAD_ERROR;

    static {
        boolean ok = false;
        String err = null;
        try {
            System.loadLibrary("baqalaty_llama");
            ok = nativeIsLinked();
            Log.i(TAG, "libbaqalaty_llama.so loaded successfully: " + (ok ? nativeGetVersion() : "check_failed"));
        } catch (UnsatisfiedLinkError | SecurityException | Exception t) {
            err = t.getMessage();
            Log.w(TAG, "libbaqalaty_llama.so unavailable: " + err);
        }
        LOADED = ok;
        LOAD_ERROR = err;
    }

    private LlamaNativeBridge() {}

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

    static String loadModel(String absolutePath, int nCtx, int nThreads) {
        if (!LOADED) return "ERROR:native_runtime_missing";
        return nativeLoadModel(absolutePath, nCtx, nThreads);
    }

    static String generate(String prompt, int maxTokens, float temperature) {
        if (!LOADED) return "ERROR:native_runtime_missing";
        return nativeGenerate(prompt, maxTokens, temperature);
    }

    static String getSystemInfo() {
        if (!LOADED) return "";
        try {
            return nativeSystemInfo();
        } catch (Throwable t) {
            return "";
        }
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
    private static native String nativeSystemInfo();
    private static native String nativeLoadModel(String modelPath, int nCtx, int nThreads);
    private static native String nativeGenerate(String prompt, int maxTokens, float temperature);
    private static native void nativeCancel();
    private static native void nativeFreeModel();
}
