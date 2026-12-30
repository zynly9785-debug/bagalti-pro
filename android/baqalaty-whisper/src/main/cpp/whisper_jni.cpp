#include <jni.h>
#include <android/log.h>

#include <atomic>
#include <algorithm>
#include <cstdint>
#include <mutex>
#include <string>
#include <unistd.h>

#include "whisper.h"

#define TAG "BaqalatyWhisperJNI"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

#ifndef WHISPER_PINNED_VERSION
#define WHISPER_PINNED_VERSION "v1.9.6"
#endif

#ifndef WHISPER_PINNED_COMMIT
#define WHISPER_PINNED_COMMIT "96ec4d9823e9d0211944172da35f9f29134af990"
#endif

namespace {

std::mutex g_mutex;
whisper_context * g_ctx = nullptr;
std::string g_loaded_model_path;
std::atomic<bool> g_cancel_requested{false};

bool whisper_abort_cb(void * /*user_data*/) {
    return g_cancel_requested.load(std::memory_order_relaxed);
}

int resolve_safe_threads(int requested) {
    if (requested > 0) {
        return std::max(1, std::min(requested, 6));
    }
    long cpus = sysconf(_SC_NPROCESSORS_ONLN);
    int n = (cpus > 2) ? static_cast<int>(cpus - 2) : 2;
    return std::max(2, std::min(4, n));
}

void free_context_locked() {
    if (g_ctx != nullptr) {
        whisper_free(g_ctx);
        g_ctx = nullptr;
        g_loaded_model_path.clear();
        LOGI("Released whisper_context from memory.");
    }
}

} // namespace

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_baqalatypro_pos_WhisperNativeBridge_nativeIsLinked(JNIEnv * /*env*/, jclass /*clazz*/) {
    return JNI_TRUE;
}

JNIEXPORT jstring JNICALL
Java_com_baqalatypro_pos_WhisperNativeBridge_nativeGetVersion(JNIEnv *env, jclass /*clazz*/) {
    std::string info = std::string(WHISPER_PINNED_VERSION) + " (" + std::string(WHISPER_PINNED_COMMIT).substr(0, 7) + ")";
    return env->NewStringUTF(info.c_str());
}

JNIEXPORT jstring JNICALL
Java_com_baqalatypro_pos_WhisperNativeBridge_nativeLoadModel(
    JNIEnv *env,
    jclass /*clazz*/,
    jstring jmodel_path
) {
    if (jmodel_path == nullptr) {
        return env->NewStringUTF("ERROR:model_path_null");
    }
    const char * raw_path = env->GetStringUTFChars(jmodel_path, nullptr);
    if (raw_path == nullptr) {
        return env->NewStringUTF("ERROR:jni_string_failed");
    }
    std::string model_path(raw_path);
    env->ReleaseStringUTFChars(jmodel_path, raw_path);

    std::lock_guard<std::mutex> lock(g_mutex);
    if (g_ctx != nullptr && g_loaded_model_path == model_path) {
        LOGI("Whisper model already loaded: %s", model_path.c_str());
        return env->NewStringUTF("OK");
    }

    free_context_locked();
    g_cancel_requested.store(false, std::memory_order_relaxed);

    whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu = false;
    cparams.flash_attn = false;

    LOGI("Loading Whisper model from: %s", model_path.c_str());
    whisper_context * ctx = whisper_init_from_file_with_params(model_path.c_str(), cparams);
    if (ctx == nullptr) {
        LOGE("whisper_init_from_file_with_params returned null for %s", model_path.c_str());
        return env->NewStringUTF("ERROR:load_failed");
    }

    g_ctx = ctx;
    g_loaded_model_path = model_path;
    LOGI("Whisper model loaded successfully.");
    return env->NewStringUTF("OK");
}

JNIEXPORT jstring JNICALL
Java_com_baqalatypro_pos_WhisperNativeBridge_nativeTranscribePcm(
    JNIEnv *env,
    jclass /*clazz*/,
    jfloatArray jsamples,
    jstring jlanguage,
    jint jthreads
) {
    if (jsamples == nullptr) {
        return env->NewStringUTF("ERROR:empty_audio");
    }
    jsize n_samples = env->GetArrayLength(jsamples);
    if (n_samples <= 0) {
        return env->NewStringUTF("ERROR:empty_audio");
    }

    std::string language = "ar";
    if (jlanguage != nullptr) {
        const char * raw_lang = env->GetStringUTFChars(jlanguage, nullptr);
        if (raw_lang != nullptr) {
            if (raw_lang[0] != '\0') {
                language = raw_lang;
            }
            env->ReleaseStringUTFChars(jlanguage, raw_lang);
        }
    }

    std::lock_guard<std::mutex> lock(g_mutex);
    if (g_ctx == nullptr) {
        return env->NewStringUTF("ERROR:model_not_loaded");
    }

    g_cancel_requested.store(false, std::memory_order_relaxed);

    jfloat * samples = env->GetFloatArrayElements(jsamples, nullptr);
    if (samples == nullptr) {
        return env->NewStringUTF("ERROR:audio_memory_failed");
    }

    whisper_full_params wparams = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    wparams.print_realtime = false;
    wparams.print_progress = false;
    wparams.print_timestamps = false;
    wparams.print_special = false;
    wparams.translate = false;
    wparams.no_context = true;
    wparams.single_segment = false;
    wparams.language = language.c_str();
    wparams.n_threads = resolve_safe_threads(static_cast<int>(jthreads));
    wparams.abort_callback = whisper_abort_cb;
    wparams.abort_callback_user_data = nullptr;

    LOGI("Running whisper_full on %d samples (16kHz mono), lang=%s, threads=%d",
         static_cast<int>(n_samples), language.c_str(), wparams.n_threads);

    int rc = whisper_full(g_ctx, wparams, samples, static_cast<int>(n_samples));
    env->ReleaseFloatArrayElements(jsamples, samples, JNI_ABORT);

    if (g_cancel_requested.load(std::memory_order_relaxed)) {
        return env->NewStringUTF("ERROR:cancelled");
    }
    if (rc != 0) {
        LOGE("whisper_full failed with rc=%d", rc);
        return env->NewStringUTF("ERROR:inference_failed");
    }

    int n_segments = whisper_full_n_segments(g_ctx);
    std::string transcript;
    for (int i = 0; i < n_segments; ++i) {
        const char * seg = whisper_full_get_segment_text(g_ctx, i);
        if (seg != nullptr && seg[0] != '\0') {
            if (!transcript.empty() && transcript.back() != ' ' && seg[0] != ' ') {
                transcript.push_back(' ');
            }
            transcript += seg;
        }
    }

    return env->NewStringUTF(transcript.c_str());
}

JNIEXPORT void JNICALL
Java_com_baqalatypro_pos_WhisperNativeBridge_nativeCancel(JNIEnv * /*env*/, jclass /*clazz*/) {
    g_cancel_requested.store(true, std::memory_order_relaxed);
    LOGI("Whisper cancel requested.");
}

JNIEXPORT void JNICALL
Java_com_baqalatypro_pos_WhisperNativeBridge_nativeFreeModel(JNIEnv * /*env*/, jclass /*clazz*/) {
    std::lock_guard<std::mutex> lock(g_mutex);
    free_context_locked();
}

} // extern "C"
