#include <jni.h>
#include <android/log.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <mutex>
#include <string>
#include <unistd.h>
#include <vector>

#include "llama.h"

#define TAG "BaqalatyLlamaJNI"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

#ifndef LLAMA_PINNED_VERSION
#define LLAMA_PINNED_VERSION "v1.2.0"
#endif

#ifndef LLAMA_PINNED_COMMIT
#define LLAMA_PINNED_COMMIT "7b923e60af99239b876f33c192b736623ab573cf"
#endif

namespace {

constexpr int DEFAULT_N_CTX = 2048;
constexpr int DEFAULT_N_BATCH = 256;
constexpr int MAX_NEW_TOKENS_CAP = 1024;

std::mutex g_mutex;
bool g_backend_initialized = false;
llama_model * g_model = nullptr;
llama_context * g_ctx = nullptr;
std::string g_loaded_model_path;
std::atomic<bool> g_cancel_requested{false};

bool llama_abort_cb(void * /*user_data*/) {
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

void free_all_locked() {
    if (g_ctx != nullptr) {
        llama_free(g_ctx);
        g_ctx = nullptr;
    }
    if (g_model != nullptr) {
        llama_model_free(g_model);
        g_model = nullptr;
    }
    g_loaded_model_path.clear();
    LOGI("Released llama_context and llama_model from memory.");
}

} // namespace

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_baqalatypro_pos_LlamaNativeBridge_nativeIsLinked(JNIEnv * /*env*/, jclass /*clazz*/) {
    return JNI_TRUE;
}

JNIEXPORT jstring JNICALL
Java_com_baqalatypro_pos_LlamaNativeBridge_nativeGetVersion(JNIEnv *env, jclass /*clazz*/) {
    std::string info = std::string(LLAMA_PINNED_VERSION) + " (" + std::string(LLAMA_PINNED_COMMIT).substr(0, 7) + ")";
    return env->NewStringUTF(info.c_str());
}

JNIEXPORT jstring JNICALL
Java_com_baqalatypro_pos_LlamaNativeBridge_nativeSystemInfo(JNIEnv *env, jclass /*clazz*/) {
    const char * info = llama_print_system_info();
    return env->NewStringUTF(info != nullptr ? info : "");
}

JNIEXPORT jstring JNICALL
Java_com_baqalatypro_pos_LlamaNativeBridge_nativeLoadModel(
    JNIEnv *env,
    jclass /*clazz*/,
    jstring jmodel_path,
    jint jn_ctx,
    jint jn_threads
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
    if (g_model != nullptr && g_ctx != nullptr && g_loaded_model_path == model_path) {
        LOGI("GGUF model already loaded: %s", model_path.c_str());
        return env->NewStringUTF("OK");
    }

    free_all_locked();
    g_cancel_requested.store(false, std::memory_order_relaxed);

    if (!g_backend_initialized) {
        llama_backend_init();
        g_backend_initialized = true;
    }

    llama_model_params mparams = llama_model_default_params();
    mparams.n_gpu_layers = 0; // CPU-only safe baseline

    LOGI("Loading GGUF model from: %s", model_path.c_str());
    llama_model * model = llama_model_load_from_file(model_path.c_str(), mparams);
    if (model == nullptr) {
        LOGE("llama_model_load_from_file returned null for %s", model_path.c_str());
        return env->NewStringUTF("ERROR:load_failed");
    }

    int target_ctx = (jn_ctx > 256) ? std::min(static_cast<int>(jn_ctx), 4096) : DEFAULT_N_CTX;
    int threads = resolve_safe_threads(static_cast<int>(jn_threads));

    llama_context_params cparams = llama_context_default_params();
    cparams.n_ctx = static_cast<uint32_t>(target_ctx);
    cparams.n_batch = DEFAULT_N_BATCH;
    cparams.n_ubatch = DEFAULT_N_BATCH;
    cparams.n_threads = threads;
    cparams.n_threads_batch = threads;

    llama_context * ctx = llama_init_from_model(model, cparams);
    if (ctx == nullptr) {
        LOGE("llama_init_from_model failed (likely low RAM)");
        llama_model_free(model);
        return env->NewStringUTF("ERROR:context_oom");
    }

    llama_set_abort_callback(ctx, llama_abort_cb, nullptr);

    g_model = model;
    g_ctx = ctx;
    g_loaded_model_path = model_path;
    LOGI("GGUF model loaded successfully (ctx=%d, threads=%d).", target_ctx, threads);
    return env->NewStringUTF("OK");
}

JNIEXPORT jstring JNICALL
Java_com_baqalatypro_pos_LlamaNativeBridge_nativeGenerate(
    JNIEnv *env,
    jclass /*clazz*/,
    jstring jprompt,
    jint jmax_tokens,
    jfloat jtemperature
) {
    if (jprompt == nullptr) {
        return env->NewStringUTF("ERROR:empty_prompt");
    }
    const char * raw_prompt = env->GetStringUTFChars(jprompt, nullptr);
    if (raw_prompt == nullptr) {
        return env->NewStringUTF("ERROR:jni_string_failed");
    }
    std::string prompt(raw_prompt);
    env->ReleaseStringUTFChars(jprompt, raw_prompt);

    if (prompt.empty()) {
        return env->NewStringUTF("ERROR:empty_prompt");
    }

    std::lock_guard<std::mutex> lock(g_mutex);
    if (g_model == nullptr || g_ctx == nullptr) {
        return env->NewStringUTF("ERROR:model_not_loaded");
    }

    g_cancel_requested.store(false, std::memory_order_relaxed);
    llama_memory_t mem = llama_get_memory(g_ctx);
    if (mem != nullptr) {
        llama_memory_clear(mem, true);
    }

    const llama_vocab * vocab = llama_model_get_vocab(g_model);
    if (vocab == nullptr) {
        return env->NewStringUTF("ERROR:vocab_missing");
    }

    // First pass to compute exact token count.
    int32_t n_prompt = -llama_tokenize(
        vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()), nullptr, 0, true, true
    );
    if (n_prompt <= 0) {
        return env->NewStringUTF("ERROR:tokenize_failed");
    }

    std::vector<llama_token> prompt_tokens(static_cast<size_t>(n_prompt));
    if (llama_tokenize(
            vocab,
            prompt.c_str(),
            static_cast<int32_t>(prompt.size()),
            prompt_tokens.data(),
            static_cast<int32_t>(prompt_tokens.size()),
            true,
            true
        ) < 0) {
        return env->NewStringUTF("ERROR:tokenize_failed");
    }

    // Cap prompt so generation always has headroom inside context window.
    int32_t ctx_size = DEFAULT_N_CTX;
    int max_tokens = (jmax_tokens > 0) ? std::min(static_cast<int>(jmax_tokens), MAX_NEW_TOKENS_CAP) : 512;
    if (n_prompt >= ctx_size - 64) {
        return env->NewStringUTF("ERROR:prompt_too_long");
    }

    // Process prompt in safe chunks respecting n_batch.
    for (int32_t offset = 0; offset < n_prompt; offset += DEFAULT_N_BATCH) {
        if (g_cancel_requested.load(std::memory_order_relaxed)) {
            return env->NewStringUTF("ERROR:cancelled");
        }
        int32_t chunk_len = std::min(static_cast<int32_t>(DEFAULT_N_BATCH), n_prompt - offset);
        llama_batch batch = llama_batch_get_one(prompt_tokens.data() + offset, chunk_len);
        if (llama_decode(g_ctx, batch) != 0) {
            if (g_cancel_requested.load(std::memory_order_relaxed)) {
                return env->NewStringUTF("ERROR:cancelled");
            }
            LOGE("llama_decode failed during prompt eval at offset=%d", offset);
            return env->NewStringUTF("ERROR:decode_failed");
        }
    }

    llama_sampler_chain_params sparams = llama_sampler_chain_default_params();
    llama_sampler * smpl = llama_sampler_chain_init(sparams);
    if (jtemperature <= 0.01f) {
        llama_sampler_chain_add(smpl, llama_sampler_init_greedy());
    } else {
        llama_sampler_chain_add(smpl, llama_sampler_init_top_p(0.9f, 1));
        llama_sampler_chain_add(smpl, llama_sampler_init_temp(jtemperature));
        llama_sampler_chain_add(smpl, llama_sampler_init_dist(42));
    }

    std::string output;
    char piece_buf[256];

    for (int step = 0; step < max_tokens; ++step) {
        if (g_cancel_requested.load(std::memory_order_relaxed)) {
            llama_sampler_free(smpl);
            return env->NewStringUTF("ERROR:cancelled");
        }

        llama_token next_tok = llama_sampler_sample(smpl, g_ctx, -1);
        if (llama_vocab_is_eog(vocab, next_tok)) {
            break;
        }

        int32_t piece_len = llama_token_to_piece(vocab, next_tok, piece_buf, sizeof(piece_buf), 0, false);
        if (piece_len > 0) {
            output.append(piece_buf, static_cast<size_t>(piece_len));
        }

        // Early stop if model emits a Qwen/ChatML closing marker cleanly.
        if (output.find("<|im_end|>") != std::string::npos) {
            output.erase(output.find("<|im_end|>"));
            break;
        }

        llama_batch next_batch = llama_batch_get_one(&next_tok, 1);
        if (llama_decode(g_ctx, next_batch) != 0) {
            if (g_cancel_requested.load(std::memory_order_relaxed)) {
                llama_sampler_free(smpl);
                return env->NewStringUTF("ERROR:cancelled");
            }
            LOGE("llama_decode failed during generation step=%d", step);
            break;
        }
    }

    llama_sampler_free(smpl);
    return env->NewStringUTF(output.c_str());
}

JNIEXPORT void JNICALL
Java_com_baqalatypro_pos_LlamaNativeBridge_nativeCancel(JNIEnv * /*env*/, jclass /*clazz*/) {
    g_cancel_requested.store(true, std::memory_order_relaxed);
    LOGI("Llama cancel requested.");
}

JNIEXPORT void JNICALL
Java_com_baqalatypro_pos_LlamaNativeBridge_nativeFreeModel(JNIEnv * /*env*/, jclass /*clazz*/) {
    std::lock_guard<std::mutex> lock(g_mutex);
    free_all_locked();
}

} // extern "C"
