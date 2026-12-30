cmake_minimum_required(VERSION 3.22.1)
project(baqalaty_llama LANGUAGES C CXX)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Pinned official release of ggml-org/llama.cpp:
# Tag: v1.2.0 | Commit: 7b923e60af99239b876f33c192b736623ab573cf (2026-12-16)
set(LLAMA_PINNED_TAG "v1.2.0")
set(LLAMA_PINNED_COMMIT "7b923e60af99239b876f33c192b736623ab573cf")

set(LLAMA_LOCAL_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/llama.cpp")
if(EXISTS "${LLAMA_LOCAL_DIR}/CMakeLists.txt")
    message(STATUS "baqalaty_llama: using local llama.cpp at ${LLAMA_LOCAL_DIR}")
    set(LLAMA_SRC_DIR "${LLAMA_LOCAL_DIR}")
else()
    include(FetchContent)
    message(STATUS "baqalaty_llama: fetching pinned llama.cpp ${LLAMA_PINNED_TAG} (${LLAMA_PINNED_COMMIT})")
    FetchContent_Declare(
        llama_cpp
        GIT_REPOSITORY https://github.com/ggml-org/llama.cpp.git
        GIT_TAG ${LLAMA_PINNED_COMMIT}
        GIT_PROGRESS TRUE
    )
    FetchContent_GetProperties(llama_cpp)
    if(NOT llama_cpp_POPULATED)
        FetchContent_Populate(llama_cpp)
    endif()
    set(LLAMA_SRC_DIR "${llama_cpp_SOURCE_DIR}")
endif()

# Portable CPU-only build; avoid raising minimum ARM ISA so older ARM64 devices stay safe.
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON OFF CACHE BOOL "" FORCE)
set(LLAMA_CURL OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_CUDA OFF CACHE BOOL "" FORCE)
set(GGML_METAL OFF CACHE BOOL "" FORCE)
set(GGML_VULKAN OFF CACHE BOOL "" FORCE)
set(GGML_CPU_KLEIDIAI OFF CACHE BOOL "" FORCE)
set(GGML_BACKEND_DL OFF CACHE BOOL "" FORCE)

# Isolated build dir so bundled ggml 1.3.0 NEVER collides with whisper.cpp's ggml 1.0.0.
add_subdirectory("${LLAMA_SRC_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/llama-build" EXCLUDE_FROM_ALL)

find_library(LOG_LIB log)
find_library(ANDROID_LIB android)

add_library(baqalaty_llama SHARED
    llama_jni.cpp
)

target_include_directories(baqalaty_llama PRIVATE
    "${LLAMA_SRC_DIR}/include"
    "${LLAMA_SRC_DIR}/ggml/include"
)

target_compile_definitions(baqalaty_llama PRIVATE
    LLAMA_PINNED_VERSION="${LLAMA_PINNED_TAG}"
    LLAMA_PINNED_COMMIT="${LLAMA_PINNED_COMMIT}"
)

target_compile_options(baqalaty_llama PRIVATE
    -fvisibility=hidden
    -fvisibility-inlines-hidden
    -ffunction-sections
    -fdata-sections
)

# Exclude all static library symbols from the exported dynamic symbol table.
target_link_options(baqalaty_llama PRIVATE
    -Wl,--gc-sections
    -Wl,--exclude-libs,ALL
)

target_link_libraries(baqalaty_llama PRIVATE
    llama
    ${LOG_LIB}
    ${ANDROID_LIB}
)
