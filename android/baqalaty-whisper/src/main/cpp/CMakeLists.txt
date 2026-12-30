cmake_minimum_required(VERSION 3.22.1)
project(baqalaty_whisper LANGUAGES C CXX)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Pinned official release of ggml-org/whisper.cpp:
# Tag: v1.9.6 | Commit: 96ec4d9823e9d0211944172da35f9f29134af990 (2026-11-23)
set(WHISPER_PINNED_TAG "v1.9.6")
set(WHISPER_PINNED_COMMIT "96ec4d9823e9d0211944172da35f9f29134af990")

set(WHISPER_LOCAL_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/whisper.cpp")
if(EXISTS "${WHISPER_LOCAL_DIR}/CMakeLists.txt")
    message(STATUS "baqalaty_whisper: using local whisper.cpp at ${WHISPER_LOCAL_DIR}")
    set(WHISPER_SRC_DIR "${WHISPER_LOCAL_DIR}")
else()
    include(FetchContent)
    message(STATUS "baqalaty_whisper: fetching pinned whisper.cpp ${WHISPER_PINNED_TAG} (${WHISPER_PINNED_COMMIT})")
    FetchContent_Declare(
        whisper_cpp
        GIT_REPOSITORY https://github.com/ggml-org/whisper.cpp.git
        GIT_TAG ${WHISPER_PINNED_COMMIT}
        GIT_PROGRESS TRUE
    )
    FetchContent_GetProperties(whisper_cpp)
    if(NOT whisper_cpp_POPULATED)
        FetchContent_Populate(whisper_cpp)
    endif()
    set(WHISPER_SRC_DIR "${whisper_cpp_SOURCE_DIR}")
endif()

# Disable unused targets and keep CPU baseline portable (avoid raising min ARM ISA).
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(WHISPER_CURL OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_CUDA OFF CACHE BOOL "" FORCE)
set(GGML_METAL OFF CACHE BOOL "" FORCE)
set(GGML_VULKAN OFF CACHE BOOL "" FORCE)
set(GGML_BACKEND_DL OFF CACHE BOOL "" FORCE)

# Keep all symbols hidden so bundled ggml 1.0.0 NEVER collides with llama.cpp's ggml 1.3.0.
add_subdirectory("${WHISPER_SRC_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/whisper-build" EXCLUDE_FROM_ALL)

find_library(LOG_LIB log)
find_library(ANDROID_LIB android)

add_library(baqalaty_whisper SHARED
    whisper_jni.cpp
)

target_include_directories(baqalaty_whisper PRIVATE
    "${WHISPER_SRC_DIR}/include"
    "${WHISPER_SRC_DIR}/ggml/include"
)

target_compile_definitions(baqalaty_whisper PRIVATE
    WHISPER_PINNED_VERSION="${WHISPER_PINNED_TAG}"
    WHISPER_PINNED_COMMIT="${WHISPER_PINNED_COMMIT}"
)

target_compile_options(baqalaty_whisper PRIVATE
    -fvisibility=hidden
    -fvisibility-inlines-hidden
    -ffunction-sections
    -fdata-sections
)

# Exclude all static library symbols from the exported dynamic symbol table.
target_link_options(baqalaty_whisper PRIVATE
    -Wl,--gc-sections
    -Wl,--exclude-libs,ALL
)

target_link_libraries(baqalaty_whisper PRIVATE
    whisper
    ${LOG_LIB}
    ${ANDROID_LIB}
)
