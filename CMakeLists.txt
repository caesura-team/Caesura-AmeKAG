cmake_minimum_required(VERSION 3.25)
project(CaesuraAmeKAG VERSION 1.4.0 LANGUAGES C CXX)
include(cmake/CaesuraMsvcDependencies.cmake)
include(cmake/CaesuraDistributionPaths.cmake)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(CAESURA_REQUIRE_TEST_PREREQUISITES "Fail configure when validation prerequisites are missing" OFF)
option(CAESURA_RENDER_TEST_FAULTS "Enable bounded per-instance shader input faults for render contract probes" OFF)

# Force modern CMake policies (FreeType sets 3.0...3.5 which can cause issues)
cmake_policy(SET CMP0053 NEW)  # Variable expansion in strings
cmake_policy(SET CMP0054 NEW)  # if() argument handling
cmake_policy(SET CMP0057 NEW)  # if() IN_LIST operator
cmake_policy(SET CMP0063 NEW)  # Honor visibility properties
cmake_policy(SET CMP0077 NEW)  # option() honors normal variables
# -- FreeType 2 (font rendering, spec [2.4]) ---------------------------------
# Disable optional deps: bzip2, PNG, HarfBuzz, Brotli
set(FT_DISABLE_BZIP2 ON CACHE BOOL "" FORCE)
set(FT_DISABLE_PNG ON CACHE BOOL "" FORCE)
set(FT_DISABLE_HARFBUZZ ON CACHE BOOL "" FORCE)
set(FT_DISABLE_BROTLI ON CACHE BOOL "" FORCE)
add_subdirectory(${CMAKE_SOURCE_DIR}/external/freetype ${CMAKE_BINARY_DIR}/freetype)

# -- zstd (CARC decompression, spec [9.4]) -----------------------------------
# Static lib only, no programs/tests
set(ZSTD_BUILD_PROGRAMS OFF CACHE BOOL "" FORCE)
set(ZSTD_BUILD_SHARED OFF CACHE BOOL "" FORCE)
set(ZSTD_BUILD_STATIC ON CACHE BOOL "" FORCE)
set(ZSTD_BUILD_TESTS OFF CACHE BOOL "" FORCE)
add_subdirectory(${CMAKE_SOURCE_DIR}/external/zstd/build/cmake ${CMAKE_BINARY_DIR}/zstd)

# Dependencies
# A clean Windows checkout has the SDL headers and package metadata, but
# not the DLL/import library. Don't shadow an installed SDK with those files.
if(WIN32 AND NOT SDL3_DIR AND NOT DEFINED CMAKE_TOOLCHAIN_FILE)
    set(_sdl_root "${CMAKE_SOURCE_DIR}/external/SDL3/SDL3-3.2.0")
    if(CMAKE_SIZEOF_VOID_P EQUAL 4)
        set(_sdl_arch x86)
    elseif(CMAKE_VS_PLATFORM_NAME STREQUAL "ARM64" OR CMAKE_CXX_COMPILER_ARCHITECTURE_ID STREQUAL "ARM64")
        set(_sdl_arch arm64)
    else()
        set(_sdl_arch x64)
    endif()
    if(EXISTS "${_sdl_root}/cmake/SDL3Config.cmake" AND EXISTS "${_sdl_root}/include/SDL3/SDL.h"
       AND EXISTS "${_sdl_root}/lib/${_sdl_arch}/SDL3.lib" AND EXISTS "${_sdl_root}/lib/${_sdl_arch}/SDL3.dll")
        set(_caesura_sdl_hint "${_sdl_root}/cmake")
    endif()
    unset(_sdl_arch)
    unset(_sdl_root)
endif()
find_package(SDL3 CONFIG REQUIRED HINTS ${_caesura_sdl_hint})
unset(_caesura_sdl_hint)

# Normalize the SDL3 target name: package managers (vcpkg) may expose
# SDL3::SDL3, SDL3::SDL3-shared, SDL3::SDL3-static, or a bare SDL3 target.
# Never synthesize a usable link target from an incomplete headers-only kit.
if(NOT TARGET SDL3::SDL3)
    if(TARGET SDL3::SDL3-shared)
        add_library(SDL3::SDL3 ALIAS SDL3::SDL3-shared)
    elseif(TARGET SDL3::SDL3-static)
        add_library(SDL3::SDL3 ALIAS SDL3::SDL3-static)
    elseif(TARGET SDL3)
        add_library(SDL3::SDL3 ALIAS SDL3)
    else()
        message(FATAL_ERROR "SDL3 at ${SDL3_DIR} has no linkable target for this architecture. "
                "Select a complete SDK with -DSDL3_DIR=<SDK>/cmake or configure using the vcpkg toolchain.")
    endif()
endif()

# -- FFmpeg (hardware-accelerated video decoding, ON by default) -----------
option(CAESURA_ENABLE_FFMPEG "Enable FFmpeg video decoding" ON)
if(CAESURA_ENABLE_FFMPEG)
    # Method 1: bundled in external/ffmpeg (Windows prebuilt)
    if(EXISTS "${CMAKE_SOURCE_DIR}/external/ffmpeg/include")
        set(FFMPEG_INCLUDE_DIRS "${CMAKE_SOURCE_DIR}/external/ffmpeg/include")
        set(FFMPEG_LIBRARY_DIR "${CMAKE_SOURCE_DIR}/external/ffmpeg/lib")
        set(FFMPEG_BIN_DIR "${CMAKE_SOURCE_DIR}/external/ffmpeg/bin")
        find_library(FFMPEG_avcodec_LIBRARY  avcodec  PATHS ${FFMPEG_LIBRARY_DIR} NO_DEFAULT_PATH)
        find_library(FFMPEG_avformat_LIBRARY avformat PATHS ${FFMPEG_LIBRARY_DIR} NO_DEFAULT_PATH)
        find_library(FFMPEG_swscale_LIBRARY  swscale  PATHS ${FFMPEG_LIBRARY_DIR} NO_DEFAULT_PATH)
        find_library(FFMPEG_avutil_LIBRARY   avutil   PATHS ${FFMPEG_LIBRARY_DIR} NO_DEFAULT_PATH)
        find_library(FFMPEG_swresample_LIBRARY swresample PATHS ${FFMPEG_LIBRARY_DIR} NO_DEFAULT_PATH)
        if(FFMPEG_avcodec_LIBRARY AND FFMPEG_avformat_LIBRARY AND FFMPEG_swscale_LIBRARY AND FFMPEG_avutil_LIBRARY AND FFMPEG_swresample_LIBRARY)
            set(FFMPEG_FOUND TRUE)
            set(FFMPEG_LIBRARIES ${FFMPEG_avcodec_LIBRARY} ${FFMPEG_avformat_LIBRARY} ${FFMPEG_swscale_LIBRARY} ${FFMPEG_avutil_LIBRARY} ${FFMPEG_swresample_LIBRARY})
            message(STATUS "FFmpeg: bundled (external/ffmpeg)")
        endif()
    endif()

    # Method 2: vcpkg
    if(NOT FFMPEG_FOUND AND DEFINED VCPKG_INSTALLED_DIR)
        find_path(FFMPEG_INCLUDE_DIRS libavcodec/avcodec.h PATHS ${VCPKG_INSTALLED_DIR}/include)
        find_library(FFMPEG_avcodec_LIBRARY  avcodec  PATHS ${VCPKG_INSTALLED_DIR}/lib)
        find_library(FFMPEG_avformat_LIBRARY avformat PATHS ${VCPKG_INSTALLED_DIR}/lib)
        find_library(FFMPEG_swscale_LIBRARY  swscale  PATHS ${VCPKG_INSTALLED_DIR}/lib)
        find_library(FFMPEG_avutil_LIBRARY   avutil   PATHS ${VCPKG_INSTALLED_DIR}/lib)
        find_library(FFMPEG_swresample_LIBRARY swresample PATHS ${VCPKG_INSTALLED_DIR}/lib)
        if(FFMPEG_avcodec_LIBRARY AND FFMPEG_avformat_LIBRARY AND FFMPEG_swscale_LIBRARY AND FFMPEG_avutil_LIBRARY AND FFMPEG_swresample_LIBRARY)
            set(FFMPEG_FOUND TRUE)
            set(FFMPEG_LIBRARIES ${FFMPEG_avcodec_LIBRARY} ${FFMPEG_avformat_LIBRARY} ${FFMPEG_swscale_LIBRARY} ${FFMPEG_avutil_LIBRARY} ${FFMPEG_swresample_LIBRARY})
            message(STATUS "FFmpeg: vcpkg")
        endif()
    endif()

    # Method 3: pkg-config (Linux/macOS)
    if(NOT FFMPEG_FOUND)
        find_package(PkgConfig QUIET)
        if(PkgConfig_FOUND)
            pkg_check_modules(FFMPEG QUIET libavcodec libavformat libswscale libavutil libswresample)
        endif()
    endif()

    if(FFMPEG_FOUND)
        set(CAESURA_FFMPEG_FOUND TRUE)
        set(CAESURA_FFMPEG_INCLUDE_DIRS ${FFMPEG_INCLUDE_DIRS})
        set(CAESURA_FFMPEG_LIBRARIES ${FFMPEG_LIBRARIES})
        message(STATUS "FFmpeg video decoding: ENABLED")
    else()
        message(STATUS "FFmpeg not found -- pl_mpeg fallback only")
        message(STATUS "  To enable: place FFmpeg dev build in external/ffmpeg/")
        message(STATUS "  Download: https://github.com/BtbN/FFmpeg-Builds/releases")
    endif()
endif()

# SoLoud backend config -- disable SDL2 (we use SDL3), enable WINMM+WASAPI on Windows
set(SOLOUD_BACKEND_SDL2 OFF CACHE BOOL "" FORCE)
if(WIN32)
    set(SOLOUD_BACKEND_WINMM ON CACHE BOOL "" FORCE)
    set(SOLOUD_BACKEND_WASAPI ON CACHE BOOL "" FORCE)
elseif(UNIX AND NOT APPLE AND NOT ANDROID)
    # Linux: without a real backend SoLoud's AUTO picks nothing and init
    # fails with error 7 (silent break -- CI only caught it via audio tests
    # tolerating init failure, and headless WSL needed a null device).
    set(SOLOUD_BACKEND_ALSA ON CACHE BOOL "" FORCE)
elseif(ANDROID)
    # Track M: OpenSLES is the Android backend — NDK has no ALSA/WASAPI,
    # and AUTO picks nothing (same silent-init-failure pattern as Linux).
    set(SOLOUD_BACKEND_OPENSLES ON CACHE BOOL "" FORCE)
elseif(APPLE)
    # CoreAudio serves BOTH iOS and macOS desktop — AUTO picks nothing and
    # audio init fails with error 7 (same silent break pattern as Linux/ALSA).
    # macOS desktop was deliberately backend-less until Sprint6-L2 because
    # CoreAudio init on headless CI runners broke the http smoke; the engine
    # now degrades LOUDLY to NullAudio when the real backend fails to init
    # (Engine audio fallback), so real Macs get sound while headless CI still
    # boots. First evidence a backend-less mac package cannot boot at all:
    # CI run 33194926388, macOS · Package verify probe (SoLoud init failed: 7).
    set(SOLOUD_BACKEND_COREAUDIO ON CACHE BOOL "" FORCE)
endif()

add_subdirectory(${CMAKE_SOURCE_DIR}/external/bgfx/bx   ${CMAKE_BINARY_DIR}/bx)
add_subdirectory(${CMAKE_SOURCE_DIR}/external/bgfx/bimg ${CMAKE_BINARY_DIR}/bimg)
# bimg uses SSE4.1 intrinsics ( _mm_blendv_ps ) — enable on x86 Linux
if(UNIX AND NOT APPLE AND CMAKE_SYSTEM_PROCESSOR MATCHES "x86_64|amd64|AMD64")
  target_compile_options(bimg PRIVATE -msse4.1)
endif()
add_subdirectory(${CMAKE_SOURCE_DIR}/external/bgfx/bgfx ${CMAKE_BINARY_DIR}/bgfx_lib)

add_subdirectory(${CMAKE_SOURCE_DIR}/external/soloud/contrib ${CMAKE_BINARY_DIR}/soloud)
add_subdirectory(${CMAKE_SOURCE_DIR}/external/lua ${CMAKE_BINARY_DIR}/lua)

# Keep static link dependencies in the build graph, but do not inherit
# their standalone SDK installs. Object archives can contain build paths.
# Windows shared builds need the DLL beside the executable, without the
# import library. Leave POSIX shared libraries and Apple frameworks alone.
function(caesura_runtime_dependency target subdirectory)
    get_target_property(kind "${target}" TYPE)
    if(WIN32 AND kind STREQUAL "SHARED_LIBRARY")
        install(TARGETS "${target}" RUNTIME DESTINATION . COMPONENT CaesuraRuntimeDependencies)
    elseif(NOT kind STREQUAL "STATIC_LIBRARY")
        return()
    endif()
    set_property(DIRECTORY "${CMAKE_BINARY_DIR}/${subdirectory}" PROPERTY EXCLUDE_FROM_ALL TRUE)
endfunction()
caesura_runtime_dependency(freetype freetype)
caesura_runtime_dependency(libzstd_static zstd)
caesura_runtime_dependency(soloud soloud)

# -- ed25519 (public-domain Ed25519 implementation) -------------------------
set(ED25519_SOURCES
    external/ed25519/fe.c
    external/ed25519/ge.c
    external/ed25519/keypair.c
    external/ed25519/sc.c
    external/ed25519/sha512.c
    external/ed25519/sign.c
    external/ed25519/verify.c
    external/ed25519/seed.c
    external/ed25519/add_scalar.c
)
add_library(ed25519 STATIC ${ED25519_SOURCES})
target_include_directories(ed25519 PUBLIC external/ed25519)
target_compile_definitions(ed25519 PRIVATE _CRT_SECURE_NO_WARNINGS)
# LPeg is pure-Lua (scripts/lpeg.lua) — no C build needed

# -- Engine modules ----------------------------------------------------------
# CAESURA_DEBUG follows the existing single-config default. For multi-config
# generators, Debug is enabled per configuration below; explicitly setting the
# option ON continues to force debug logging in every configuration.
if(CMAKE_BUILD_TYPE MATCHES "Debug")
    option(CAESURA_DEBUG "Enable debug logging and assertions" ON)
else()
    option(CAESURA_DEBUG "Enable debug logging and assertions" OFF)
endif()
option(CAESURA_HAS_STEAM "Enable Steamworks integration" OFF)

include(cmake/CaesuraModules.cmake)

# CMAKE_BUILD_TYPE is empty for Visual Studio and other multi-config
# generators. Add the default Debug definition at generation time without
# leaking it into Release-family configurations.
if(CMAKE_CONFIGURATION_TYPES AND NOT CAESURA_DEBUG)
    target_compile_definitions(CaesuraBuildOptions INTERFACE
        $<$<CONFIG:Debug>:CAESURA_DEBUG=1>
    )
endif()

# The distributable remains one executable; production sources live in the
# module libraries above and are compiled exactly once.
if(ANDROID)
    # Track M A2/R1: Android ships a JNI shared library that SDLActivity
    # loads, not a desktop executable. MODULE yields libCaesuraAmeKAG.so;
    # the final name the activity loads is set by gradle meta-data
    # (android.app.lib_name) when the A2 host module lands.
    add_library(${PROJECT_NAME} MODULE src/main.cpp)
    if(ANDROID_ABI STREQUAL "arm64-v8a" OR ANDROID_ABI STREQUAL "x86_64")
        # The pinned r27 NDK still defaults to 4 KiB PT_LOAD alignment.
        target_link_options(${PROJECT_NAME} PRIVATE
            "-Wl,-z,max-page-size=16384" "-Wl,-z,common-page-size=16384")
    endif()
else()
    add_executable(${PROJECT_NAME} src/main.cpp)
endif()
target_link_libraries(${PROJECT_NAME} PRIVATE Caesura::Engine Caesura::Rpc)
if(WIN32)
    # Preserve the host public-key path from the native wide command line.
    target_link_libraries(${PROJECT_NAME} PRIVATE shell32)
endif()

if(APPLE)
    include(cmake/CaesuraApplePlayer.cmake)
    if(CMAKE_SYSTEM_NAME STREQUAL "iOS")
        caesura_apple_player(${PROJECT_NAME})
    elseif(CMAKE_SYSTEM_NAME STREQUAL "Darwin")
        add_executable(CaesuraPlayer MACOSX_BUNDLE src/main.cpp)
        target_include_directories(CaesuraPlayer PRIVATE "${CMAKE_BINARY_DIR}/generated")
        target_link_libraries(CaesuraPlayer PRIVATE Caesura::Engine Caesura::Rpc)
        caesura_apple_player(CaesuraPlayer)
    endif()
endif()

# -- FFmpeg (apply if found above) -----------------------------------------
if(CAESURA_FFMPEG_FOUND)
    # VideoPlayer.h changes layout under this flag, so consumers must inherit
    # the same definition as the render module.
    target_compile_definitions(CaesuraRender PUBLIC CAESURA_VIDEO_FFMPEG)
    target_include_directories(CaesuraRender PRIVATE ${CAESURA_FFMPEG_INCLUDE_DIRS})
    target_link_libraries(CaesuraRender PRIVATE ${CAESURA_FFMPEG_LIBRARIES})
    # Copy FFmpeg DLLs to output at configure time (avoids MSBuild Unicode path issues)
    if(WIN32)
        # Copy only the DLLs the engine links (avcodec/avformat/avutil/
        # swscale/swresample); avfilter/avdevice and the CLI tools are unused.
        set(CAESURA_FFMPEG_DLLS
            avcodec-62.dll avformat-62.dll avutil-60.dll
            swscale-9.dll swresample-6.dll)
        foreach(CFG Debug Release RelWithDebInfo MinSizeRel)
            foreach(DLL ${CAESURA_FFMPEG_DLLS})
                if(EXISTS "${FFMPEG_BIN_DIR}/${DLL}")
                    file(COPY "${FFMPEG_BIN_DIR}/${DLL}" DESTINATION ${CMAKE_BINARY_DIR}/${CFG})
                endif()
            endforeach()
        endforeach()
    endif()
endif()

# Copy SDL3 DLL to output directory for runtime. Only meaningful when the
# target resolves to a real library file (bundled SDL3); package-manager
# SDL3 (vcpkg) already installs the DLL alongside the build outputs.
if(TARGET SDL3::SDL3 AND NOT CMAKE_SYSTEM_NAME STREQUAL "iOS")
    get_target_property(_sdl3_type SDL3::SDL3 TYPE)
    if(_sdl3_type MATCHES "SHARED_LIBRARY|STATIC_LIBRARY|MODULE_LIBRARY")
        add_custom_command(TARGET ${PROJECT_NAME} POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "$<TARGET_FILE:SDL3::SDL3>"
                "$<TARGET_FILE_DIR:${PROJECT_NAME}>/$<TARGET_FILE_NAME:SDL3::SDL3>"
            COMMENT "Copying SDL3 runtime to output"
            VERBATIM
        )
    endif()
endif()



if(MSVC)
    set_target_properties(${PROJECT_NAME} PROPERTIES LINK_FLAGS "/SUBSYSTEM:CONSOLE")
endif()


# Copy scripts to each config output directory
# Android assets are selected and staged by the packaging driver. Desktop
# output copies must not consume ignored web builds or local projects.
if(NOT ANDROID AND NOT CMAKE_SYSTEM_NAME STREQUAL "iOS")
    # An edit to a script or a Web chunk does not cause a C++ relink.
    # Refresh these inputs for targeted builds as well as the full test build.
    add_custom_target(CaesuraDesktopScripts
        COMMAND ${CMAKE_COMMAND} -E copy_directory
        "${CMAKE_SOURCE_DIR}/scripts"
        "$<TARGET_FILE_DIR:${PROJECT_NAME}>/scripts"
        COMMENT "Copying scripts to output directory..."
        VERBATIM
    )
    add_dependencies(${PROJECT_NAME} CaesuraDesktopScripts)

    # Copy demo assets to output directory (separated from engine source)
    add_custom_command(TARGET ${PROJECT_NAME} POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_directory
        "${CMAKE_SOURCE_DIR}/demo"
        "$<TARGET_FILE_DIR:${PROJECT_NAME}>/demo"
        COMMENT "Copying demo to output directory..."
        VERBATIM
    )

    # Copy engine assets (fonts, etc.) to output directory
    add_custom_command(TARGET ${PROJECT_NAME} POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_directory
        "${CMAKE_SOURCE_DIR}/assets"
        "$<TARGET_FILE_DIR:${PROJECT_NAME}>/assets"
        COMMENT "Copying assets to output directory..."
        VERBATIM
    )

    # A detached Release executable has no embedded checkout path. Give it
    # its own templates and the same offline Web inputs as the Studio host.
    cmake_path(IS_PREFIX CMAKE_SOURCE_DIR "${CMAKE_BINARY_DIR}" NORMALIZE _in_checkout)
    if(NOT _in_checkout AND EXISTS "${CMAKE_SOURCE_DIR}/tools/project_templates/manifest.json")
        add_custom_target(CaesuraEditorTemplates
            COMMAND ${CMAKE_COMMAND} -E copy_directory
            "${CMAKE_SOURCE_DIR}/tools/project_templates"
            "$<TARGET_FILE_DIR:${PROJECT_NAME}>/tools/editor_templates"
            COMMENT "Staging desktop project templates"
            VERBATIM
        )
        add_dependencies(${PROJECT_NAME} CaesuraEditorTemplates)
    endif()
    # The native Lua binary may be built before the Web player. Watch only
    # these two markers so the next build selects the correct staging target
    # when the player is first built or gains a verified capability profile.
    file(GLOB _desktop_web_markers CONFIGURE_DEPENDS LIST_DIRECTORIES false
        RELATIVE "${CMAKE_SOURCE_DIR}/web/dist"
        "${CMAKE_SOURCE_DIR}/web/dist/index.html"
        "${CMAKE_SOURCE_DIR}/web/dist/capabilities-build.json")
    if("index.html" IN_LIST _desktop_web_markers)
        if(_in_checkout OR NOT "capabilities-build.json" IN_LIST _desktop_web_markers)
            # This target also runs when native objects are already current.
            if(CMAKE_VERSION VERSION_LESS 3.26)
                set(_web_copy copy_directory)
            else()
                set(_web_copy copy_directory_if_different)
            endif()
            add_custom_command(TARGET CaesuraDesktopScripts POST_BUILD
                COMMAND ${CMAKE_COMMAND} -E ${_web_copy}
                "${CMAKE_SOURCE_DIR}/web/dist"
                "$<TARGET_FILE_DIR:${PROJECT_NAME}>/web/dist"
                COMMENT "Copying web player to output directory..."
                VERBATIM)
        else()
            find_program(CAESURA_NODE_PROGRAM NAMES node nodejs REQUIRED)
            add_custom_target(CaesuraEditorWeb
                COMMAND "${CAESURA_NODE_PROGRAM}" "${CMAKE_SOURCE_DIR}/cmake/StageEditorWeb.mjs"
                        "$<TARGET_FILE_DIR:${PROJECT_NAME}>"
                COMMENT "Verifying and staging the offline Web player"
                VERBATIM)
            add_dependencies(CaesuraEditorWeb CaesuraDesktopScripts)
            add_dependencies(${PROJECT_NAME} CaesuraEditorWeb)
        endif()
    endif()
    # Seed previously absent projects. Never overwrite a working copy
    # that was edited in the output directory.
    add_custom_command(TARGET ${PROJECT_NAME} POST_BUILD
        COMMAND ${CMAKE_COMMAND}
        "-DSOURCE=${CMAKE_SOURCE_DIR}/projects"
        "-DDESTINATION=$<TARGET_FILE_DIR:${PROJECT_NAME}>/projects"
        -P "${CMAKE_SOURCE_DIR}/cmake/SeedDesktopProjects.cmake"
        VERBATIM
    )

endif()

# -- Steam (optional)
if(CAESURA_HAS_STEAM)
    # PUBLIC on purpose: SteamBackend.h changes SteamBackend's class layout
    # under this flag, so every consumer compiling that header (CaesuraEntry,
    # CaesuraTests via Caesura::Engine) must inherit the same definition --
    # same rationale as CAESURA_VIDEO_FFMPEG being PUBLIC on CaesuraRender.
    target_compile_definitions(CaesuraSteam PUBLIC CAESURA_HAS_STEAM)
    target_include_directories(CaesuraSteam PRIVATE ${STEAM_INCLUDE_DIR})
    target_link_libraries(CaesuraSteam PRIVATE ${STEAM_LIBRARY})
    # Copy the Steamworks runtime DLL next to the exe at configure time,
    # mirroring the FFmpeg DLL handling above; without it SteamAPI_Init fails
    # to load steam_api64.dll at runtime. The SDK ships it beside the import
    # library in redistributable_bin/<arch>/, so derive it from STEAM_LIBRARY.
    if(WIN32)
        get_filename_component(STEAM_SDK_BIN_DIR "${STEAM_LIBRARY}" DIRECTORY)
        foreach(CFG Debug Release RelWithDebInfo MinSizeRel)
            if(EXISTS "${STEAM_SDK_BIN_DIR}/steam_api64.dll")
                file(COPY "${STEAM_SDK_BIN_DIR}/steam_api64.dll" DESTINATION ${CMAKE_BINARY_DIR}/${CFG})
            endif()
        endforeach()
    endif()
endif()

# -- Live2D Cubism animation (optional, proprietary SDK) ---------------------
option(CAESURA_LIVE2D "Enable Live2D Cubism animation (requires manual SDK download)" OFF)
set(CAESURA_CAPABILITY_LIVE2D 0)

if(CAESURA_LIVE2D)
    # Prefer an explicit -DCUBISM_SDK_ROOT; otherwise probe the repo-local
    # thirdparty/ location (user-installed SDK, gitignored), then the root.
    if(NOT CUBISM_SDK_ROOT)
        if(EXISTS "${CMAKE_SOURCE_DIR}/thirdparty/CubismSdkForNative-5-r.5/Core/include/Live2DCubismCore.h")
            set(CUBISM_SDK_ROOT "${CMAKE_SOURCE_DIR}/thirdparty/CubismSdkForNative-5-r.5" CACHE PATH "Path to Live2D Cubism SDK root" FORCE)
        else()
            set(CUBISM_SDK_ROOT "${CMAKE_SOURCE_DIR}/CubismSdkForNative-5-r.5" CACHE PATH "Path to Live2D Cubism SDK root")
        endif()
    endif()

    if(NOT EXISTS "${CUBISM_SDK_ROOT}/Core/include/Live2DCubismCore.h")
        message(WARNING "Cubism SDK not found at ${CUBISM_SDK_ROOT}. Download from live2d.com")
    else()
        file(TO_CMAKE_PATH "${CUBISM_SDK_ROOT}" CUBISM_SDK_ROOT)
        set(CUBISM_CORE_DIR "${CUBISM_SDK_ROOT}/Core")
        set(CUBISM_FRAMEWORK_DIR "${CUBISM_SDK_ROOT}/Framework")
        set(CAESURA_CUBISM_ARCH "${CMAKE_SYSTEM_PROCESSOR}" CACHE STRING
            "Cubism Core architecture directory (for example x86_64 or arm64)")
        set(CUBISM_ENGINE_RENDER_PATH_SRCS)
        set(CUBISM_PLATFORM_DEFINITION)
        set(CUBISM_PLATFORM_LIBRARIES)

        # --- Cubism Core (prebuilt) ---
        if(WIN32)
            if(NOT MSVC)
                message(FATAL_ERROR "Live2D Cubism Core on Windows requires MSVC")
            endif()
            include(cmake/CaesuraCubismRuntime.cmake)
            set(CUBISM_FRAMEWORK_RENDERER D3D11)
            list(APPEND CUBISM_PLATFORM_LIBRARIES d3d11 d3dcompiler)
            list(APPEND CUBISM_ENGINE_RENDER_PATH_SRCS
                src/live2d/Live2D/D3D11NativeRenderPath.h
                src/live2d/Live2D/D3D11NativeRenderPath.cpp
            )
        elseif(CMAKE_SYSTEM_NAME STREQUAL "Darwin")
            enable_language(OBJCXX)
            add_library(Live2DCubismCore STATIC IMPORTED)
            set_target_properties(Live2DCubismCore PROPERTIES
                IMPORTED_LOCATION "${CUBISM_CORE_DIR}/lib/macos/${CAESURA_CUBISM_ARCH}/libLive2DCubismCore.a"
                INTERFACE_INCLUDE_DIRECTORIES "${CUBISM_CORE_DIR}/include"
            )
            set(CUBISM_FRAMEWORK_RENDERER Metal)
            foreach(framework IN ITEMS Foundation Metal MetalKit)
                find_library(CUBISM_${framework}_FRAMEWORK ${framework} REQUIRED)
                list(APPEND CUBISM_PLATFORM_LIBRARIES "${CUBISM_${framework}_FRAMEWORK}")
            endforeach()
            list(APPEND CUBISM_ENGINE_RENDER_PATH_SRCS
                src/live2d/Live2D/MetalNativeRenderPath.h
                src/live2d/Live2D/MetalNativeRenderPath.cpp
            )
            set_source_files_properties(
                src/live2d/Live2D/MetalNativeRenderPath.cpp
                PROPERTIES LANGUAGE OBJCXX COMPILE_OPTIONS "-fobjc-arc"
            )
            set_target_properties(CaesuraLive2D PROPERTIES
                OBJCXX_STANDARD 20 OBJCXX_STANDARD_REQUIRED YES OBJCXX_EXTENSIONS NO)
        elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux")
            add_library(Live2DCubismCore STATIC IMPORTED)
            set_target_properties(Live2DCubismCore PROPERTIES
                IMPORTED_LOCATION "${CUBISM_CORE_DIR}/lib/linux/${CAESURA_CUBISM_ARCH}/libLive2DCubismCore.a"
                INTERFACE_INCLUDE_DIRECTORIES "${CUBISM_CORE_DIR}/include"
            )
            set(CUBISM_FRAMEWORK_RENDERER OpenGL)
            set(CUBISM_PLATFORM_DEFINITION CSM_TARGET_LINUX_GL)
            list(APPEND CUBISM_ENGINE_RENDER_PATH_SRCS
                src/live2d/Live2D/OpenGLReadbackRenderPath.h
                src/live2d/Live2D/OpenGLReadbackRenderPath.cpp
            )
        else()
            message(FATAL_ERROR "Live2D is not configured for ${CMAKE_SYSTEM_NAME}")
        endif()

        if(CUBISM_FRAMEWORK_RENDERER STREQUAL "OpenGL")
            find_package(OpenGL REQUIRED COMPONENTS OpenGL GLX EGL)
            set(GLEW_USE_STATIC_LIBS TRUE)
            find_package(GLEW REQUIRED)
            list(APPEND CUBISM_PLATFORM_LIBRARIES GLEW::GLEW OpenGL::GL OpenGL::GLX OpenGL::EGL)
        endif()

        # --- Cubism Framework + one platform renderer ---
        file(GLOB_RECURSE CUBISM_FRAMEWORK_SRCS
            "${CUBISM_FRAMEWORK_DIR}/src/CubismCdiJson.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/CubismDefaultParameterId.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/CubismFramework.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/CubismModelSettingJson.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Effect/*.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Id/*.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Math/*.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Model/*.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Motion/*.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Physics/*.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Rendering/csmBlendMode.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Rendering/CubismRenderer.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Rendering/${CUBISM_FRAMEWORK_RENDERER}/*.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Type/*.cpp"
            "${CUBISM_FRAMEWORK_DIR}/src/Utils/*.cpp"
        )

        add_library(CubismFramework STATIC ${CUBISM_FRAMEWORK_SRCS})
        if(CUBISM_FRAMEWORK_RENDERER STREQUAL "Metal")
            set(CUBISM_METAL_RENDERING "${CUBISM_FRAMEWORK_DIR}/src/Rendering/Metal")
            file(GLOB cubism_metal_sources "${CUBISM_METAL_RENDERING}/*.mm")
            target_sources(CubismFramework PRIVATE ${cubism_metal_sources})
            target_compile_options(CubismFramework PRIVATE
                $<$<COMPILE_LANGUAGE:OBJCXX>:-fno-objc-arc>)
            set_target_properties(CubismFramework PROPERTIES
                OBJCXX_STANDARD 20 OBJCXX_STANDARD_REQUIRED YES OBJCXX_EXTENSIONS NO)
        endif()
        if(WIN32)
            caesura_add_windows_cubism_core(
                Live2DCubismCore "${CUBISM_CORE_DIR}" CubismFramework)
        endif()
        target_include_directories(CubismFramework PUBLIC
            "${CUBISM_FRAMEWORK_DIR}/src"
            "${CUBISM_CORE_DIR}/include"
        )
        target_include_directories(CubismFramework PRIVATE
            "${CUBISM_FRAMEWORK_DIR}/src/Rendering/${CUBISM_FRAMEWORK_RENDERER}"
        )
        target_link_libraries(CubismFramework PRIVATE
            Live2DCubismCore
            ${CUBISM_PLATFORM_LIBRARIES}
        )
        if(CUBISM_PLATFORM_DEFINITION)
            target_compile_definitions(CubismFramework PUBLIC
                ${CUBISM_PLATFORM_DEFINITION}
            )
        endif()
        if(MSVC)
            target_compile_definitions(CubismFramework PRIVATE
                _CRT_SECURE_NO_WARNINGS
            )
        endif()

        # --- Engine Live2D backend ---
        target_sources(CaesuraLive2D PRIVATE
            src/live2d/Live2D/Live2DBackend.h
            src/live2d/Live2D/Live2DBackend.cpp
            src/live2d/Live2D/ILive2DRenderPath.h
            ${CUBISM_ENGINE_RENDER_PATH_SRCS}
        )
        target_link_libraries(CaesuraLive2D PRIVATE
            CubismFramework
            Live2DCubismCore
            ${CUBISM_PLATFORM_LIBRARIES}
        )
        target_include_directories(CaesuraLive2D PRIVATE
            "${CUBISM_CORE_DIR}/include"
            "${CUBISM_FRAMEWORK_DIR}/src"
        )
        target_compile_definitions(CaesuraLive2D PRIVATE CAESURA_LIVE2D)
        target_compile_definitions(CaesuraEntry PRIVATE CAESURA_LIVE2D)
        set(CAESURA_CAPABILITY_LIVE2D 1)
        message(STATUS "Live2D: ${CUBISM_FRAMEWORK_RENDERER} renderer for ${CMAKE_SYSTEM_NAME}/${CAESURA_CUBISM_ARCH}")

        if(CUBISM_FRAMEWORK_RENDERER STREQUAL "Metal")
            include(cmake/CaesuraCubismMetalShaders.cmake)
            caesura_build_cubism_metallibs(${PROJECT_NAME} "${CUBISM_METAL_RENDERING}/Shaders")
        else()
            # The SDK opens these files directly under FrameworkShaders/.
            set(cubism_shader_dir "${CUBISM_FRAMEWORK_DIR}/src/Rendering/${CUBISM_FRAMEWORK_RENDERER}/Shaders")
            if(CUBISM_FRAMEWORK_RENDERER STREQUAL "OpenGL")
                set(cubism_shader_contract "${CMAKE_CURRENT_SOURCE_DIR}/scripts/cubism_opengl_shaders.txt")
                set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${cubism_shader_contract}")
                file(STRINGS "${cubism_shader_contract}" cubism_shader_names)
                set(cubism_shader_dir "${cubism_shader_dir}/Standard")
            else()
                set(cubism_shader_names CubismEffect.fx CubismBlendMode.fx)
            endif()
            set(CUBISM_SHADER_FILES)
            foreach(shader IN LISTS cubism_shader_names)
                set(shader_path "${cubism_shader_dir}/${shader}")
                if(NOT EXISTS "${shader_path}")
                    message(FATAL_ERROR "Cubism SDK is missing shader: ${shader_path}")
                endif()
                list(APPEND CUBISM_SHADER_FILES "${shader_path}")
            endforeach()
            add_custom_command(TARGET ${PROJECT_NAME} POST_BUILD
                COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:${PROJECT_NAME}>/FrameworkShaders"
                    "${CMAKE_SOURCE_DIR}/FrameworkShaders"
                COMMAND ${CMAKE_COMMAND} -E copy_if_different
                    ${CUBISM_SHADER_FILES} "$<TARGET_FILE_DIR:${PROJECT_NAME}>/FrameworkShaders"
                COMMAND ${CMAKE_COMMAND} -E copy_if_different
                    ${CUBISM_SHADER_FILES} "${CMAKE_SOURCE_DIR}/FrameworkShaders"
                VERBATIM)
        endif()
    endif()
endif()
# Bind capability queries to the actual configured target. In particular,
# requested Live2D ON without an SDK is not an effective compiled feature.
set(CAESURA_CAPABILITY_FFMPEG 0)
if(CAESURA_FFMPEG_FOUND)
    set(CAESURA_CAPABILITY_FFMPEG 1)
endif()
set(CAESURA_CAPABILITY_STEAM 0)
if(CAESURA_HAS_STEAM)
    set(CAESURA_CAPABILITY_STEAM 1)
endif()
foreach(_capability FFMPEG LIVE2D STEAM)
    set(CAESURA_CAPABILITY_${_capability}_JSON false)
    if(CAESURA_CAPABILITY_${_capability})
        set(CAESURA_CAPABILITY_${_capability}_JSON true)
    endif()
endforeach()
string(TOLOWER "${CMAKE_SYSTEM_NAME}" CAESURA_CAPABILITY_PLATFORM)
if(CAESURA_CAPABILITY_PLATFORM STREQUAL "darwin")
    set(CAESURA_CAPABILITY_PLATFORM "macos")
endif()
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
    "${CMAKE_SOURCE_DIR}/config/runtime-capabilities.json")
file(READ "${CMAKE_SOURCE_DIR}/config/runtime-capabilities.json" _capability_catalog)
string(REPLACE "\r\n" "\n" _capability_catalog "${_capability_catalog}")
string(SHA256 CAESURA_CAPABILITY_CATALOG_SHA256 "${_capability_catalog}")
set(capability_build_header "${CMAKE_BINARY_DIR}/generated/CaesuraCapabilityBuild.h")
configure_file(cmake/CaesuraCapabilityBuild.h.in "${capability_build_header}" @ONLY)
# Keep capability reports in sync with reconfiguration even when the compiler's
# localized include trace cannot be consumed by the build tool.
set_property(SOURCE src/main.cpp src/script/bindings/EngineBinding.cpp
    APPEND PROPERTY OBJECT_DEPENDS "${capability_build_header}")
target_include_directories(${PROJECT_NAME} PRIVATE "${CMAKE_BINARY_DIR}/generated")
target_include_directories(CaesuraScript PRIVATE "${CMAKE_BINARY_DIR}/generated")

message(STATUS "Caesura (AmeKAG) configured successfully.")



# -- CPack Release packaging ------------------------------------------------
# APPLE (macOS/iOS) build the executable as a MACOSX_BUNDLE, so CPack
# needs a BUNDLE destination (the iOS probe red point at the install step).
install(TARGETS ${PROJECT_NAME}
    RUNTIME DESTINATION .
    LIBRARY DESTINATION .
    BUNDLE DESTINATION .
)
install(DIRECTORY scripts/ DESTINATION scripts
    PATTERN "__pycache__" EXCLUDE
    PATTERN "*.pyc" EXCLUDE
    PATTERN "*.pyo" EXCLUDE)
install(DIRECTORY demo/ DESTINATION demo)
install(DIRECTORY assets/ DESTINATION assets)
install(FILES projects/.gitkeep DESTINATION projects)
install(DIRECTORY shaders/ DESTINATION shaders OPTIONAL
    PATTERN "compiled" EXCLUDE)
if(CAESURA_CAPABILITY_LIVE2D)
    if(CUBISM_FRAMEWORK_RENDERER STREQUAL "Metal")
        install(FILES ${CUBISM_METALLIB_FILES} DESTINATION FrameworkMetallibs)
    else()
        install(FILES ${CUBISM_SHADER_FILES} DESTINATION FrameworkShaders)
    endif()
    install(FILES "${CUBISM_FRAMEWORK_DIR}/LICENSE.md"
                  "${CUBISM_FRAMEWORK_DIR}/NOTICE.md"
            DESTINATION licenses/Live2D)
endif()
# Project Manager templates are part of the release contract: the stranger
# path is "unzip -> caesura.py create" and the editor Project Manager, both of
# which resolve tools/project_templates/ next to the executable
# (docs/guides/release-process.md §5). Ship ONLY project_templates/ here --
# the tools/ directory also contains carc_pack sources/build junk.
install(DIRECTORY tools/project_templates/ DESTINATION tools/project_templates)
install(DIRECTORY android/app/src/main/java/org/libsdl/app/
    DESTINATION android/app/src/main/java/org/libsdl/app FILES_MATCHING PATTERN "*.java")
# "Unzip -> caesura.py build" must not require a system Lua: caesura_build.py's
# find_lua() probes <package>/external/lua/lua.exe then .../lua before falling
# back to PATH. Install the lua_cli TARGET (built at build/lua/<cfg>/lua[.exe])
# rather than external/lua/lua.exe -- that path is a gitignored, hand-built
# leftover which does NOT exist in a fresh clone, so a file-based install would
# break CI packaging. TARGETS also lands the right name per platform (lua.exe /
# lua), matching both find_lua() probe names.
# BUNDLE DESTINATION: iOS forces executable targets to MACOSX_BUNDLE, and an
# install(TARGETS <exe>) without it is a CONFIGURE error there (same red point
# the engine target hit above; the audit probe caught lua_cli on 33169661969).
install(TARGETS lua_cli RUNTIME DESTINATION external/lua BUNDLE DESTINATION external/lua)
# The editor frontend is part of the release contract: getting-started.md tells a
# stranger to unzip and run "CaesuraAmeKAG.exe --editor". Ship dist/ ONLY, never
# web-editor/ wholesale (node_modules/ and release/ are build junk). Not OPTIONAL
# on purpose: dist/index.html is a TRACKED file, so a fresh clone always has it,
# and if it ever disappears the package must fail loudly rather than quietly ship
# an engine whose editor answers 404. The trailing slash matters -- without it
# CMake produces web-editor/dist/dist/.
install(DIRECTORY web-editor/dist/ DESTINATION web-editor/dist)
# editor/ (React/Monaco IDE, Studio Phase 1) is the opposite case: editor/dist
# is gitignored, so a fresh clone never has it and install() must not fail the
# package build on machines that only build the engine. OPTIONAL skips it
# silently -- the loud "it should have been there" sentinel lives in
# scripts/verify_release_package.sh (editor/dist/index.html + assets/*.js), and
# the release/ci packaging jobs run `npm run build` in editor/ before cpack.
install(DIRECTORY editor/dist/ DESTINATION editor/dist OPTIONAL)
install(FILES README.md CHANGELOG.md LICENSE DESTINATION . OPTIONAL)
install(FILES docs/guides/engine-mcp.md DESTINATION docs/guides)
install(FILES external/freetype/LICENSE.TXT external/freetype/docs/FTL.TXT DESTINATION licenses/FreeType)
install(FILES external/soloud/LICENSE DESTINATION licenses/SoLoud)
install(FILES external/zstd/LICENSE DESTINATION licenses/zstd)
if(WIN32 AND CAESURA_FFMPEG_FOUND AND FFMPEG_BIN_DIR)
    install(FILES "${CMAKE_SOURCE_DIR}/external/ffmpeg/LICENSE.txt" DESTINATION licenses/FFmpeg OPTIONAL)
endif()

set(CPACK_PACKAGE_NAME "CaesuraAmeKAG")
set(CPACK_PACKAGE_VERSION ${PROJECT_VERSION})
set(CPACK_PACKAGE_VENDOR "AiliasDesu")
set(CPACK_PACKAGE_DESCRIPTION_SUMMARY "Cross-Platform Visual Novel Engine — SDL3 + bgfx + SoLoud + Lua 5.4")
# Sprint6-L1: every non-Windows platform ships a TGZ -- tar preserves the
# executable bit, which a ZIP extracted with unzip loses (t29: this also
# covers the future macOS lane with zero further CMake churn).
if(WIN32)
    set(CPACK_GENERATOR "ZIP")
else()
    set(CPACK_GENERATOR "TGZ")
endif()
set(CPACK_ARCHIVE_COMPONENT_INSTALL OFF)

# Deterministic, human-readable artifact name (version + platform): e.g.
# CaesuraAmeKAG-1.0.0-win64.zip. Keeps the CI artifact copy-paste stable.
set(CPACK_PACKAGE_FILE_NAME
    "CaesuraAmeKAG-${PROJECT_VERSION}-${CMAKE_SYSTEM_NAME}-${CMAKE_SYSTEM_PROCESSOR}")
set(CPACK_SYSTEM_NAME "${CMAKE_SYSTEM_NAME}-${CMAKE_SYSTEM_PROCESSOR}")

# Emit a SHA256 sidecar next to the ZIP (e.g. ..-win64.zip.sha256).
set(CPACK_PACKAGE_CHECKSUM "SHA256")

# Resolve-and-embed the license file for package metadata/diagnostics.
if(EXISTS "${CMAKE_SOURCE_DIR}/LICENSE")
    set(CPACK_RESOURCE_FILE_LICENSE "${CMAKE_SOURCE_DIR}/LICENSE")
endif()

# Bundle the SDL3 runtime DLL or native SONAME as real, self-contained bytes.
# Imported TARGET_FILE and SONAME paths can both be versioned symlink chains.
include(cmake/CaesuraRuntimeInstall.cmake)
if(WIN32 AND TARGET SDL3::SDL3)
    caesura_install_shared_runtime(SDL3::SDL3)
endif()
# Sprint6-L1: the Linux artifact must carry its own SDL3 -- CI builds SDL3
# from source into /usr/local, and a stranger's distro has no libSDL3
# package to fall back on (Ubuntu 24.04 ships none). Install the SONAME
# file: that is the exact name the loader requests. Copy its resolved payload,
# rather than installing an isolated symlink to an absent versioned file,
# and the engine finds it beside the executable through $ORIGIN below.
if(UNIX AND NOT APPLE AND TARGET SDL3::SDL3)
    caesura_install_shared_runtime(SDL3::SDL3)
    set_target_properties(${PROJECT_NAME} PROPERTIES INSTALL_RPATH "$ORIGIN")
endif()
# Sprint6-L2: macOS mirrors the Linux self-carry rule. CI builds SDL3 from
# source (its dylib id is @rpath/libSDL3.<v>.dylib), the package ships the
# SONAME dylib beside the executable, and @loader_path plays the role of
# $ORIGIN. brew's SDL3 is NOT a supported package source: its absolute
# install_name (/opt/homebrew/...) would pin the binary to the build machine.
# iOS packaging is a separate lane (bundle layout), hence the explicit
# CMAKE_SYSTEM_NAME guard (repo convention; version-independent, unlike the
# CMake>=3.14 builtin IOS variable).
if(APPLE AND NOT CMAKE_SYSTEM_NAME STREQUAL "iOS" AND TARGET SDL3::SDL3)
    caesura_install_shared_runtime(SDL3::SDL3)
    set_target_properties(${PROJECT_NAME} PROPERTIES INSTALL_RPATH "@loader_path")
endif()
# Without the Steam runtime DLL beside the executable the process cannot even
# START ("error while loading shared libraries: steam_api64.dll") -- exactly what
# a stranger hits after unzipping a Steam-enabled build. The configure-time copy
# above only populates build/<cfg>/, not the package. OPTIONAL because the SDK
# path is user-supplied.
if(CAESURA_HAS_STEAM AND WIN32 AND STEAM_LIBRARY)
    get_filename_component(CAESURA_STEAM_BIN_DIR "${STEAM_LIBRARY}" DIRECTORY)
    install(FILES "${CAESURA_STEAM_BIN_DIR}/steam_api64.dll" DESTINATION . OPTIONAL)
endif()
if(CAESURA_FFMPEG_FOUND AND WIN32)
    install(FILES
        ${FFMPEG_BIN_DIR}/avcodec-62.dll
        ${FFMPEG_BIN_DIR}/avformat-62.dll
        ${FFMPEG_BIN_DIR}/avutil-60.dll
        ${FFMPEG_BIN_DIR}/swscale-9.dll
        ${FFMPEG_BIN_DIR}/swresample-6.dll
        DESTINATION . OPTIONAL)
endif()

if(WIN32 AND MSVC)
    # Ninja uses the toolset from vcvars even when CMake cannot discover the
    # matching Visual Studio installation itself.
    if(NOT MSVC_REDIST_DIR AND IS_DIRECTORY "$ENV{VCToolsRedistDir}")
        cmake_path(CONVERT "$ENV{VCToolsRedistDir}" TO_CMAKE_PATH_LIST MSVC_REDIST_DIR NORMALIZE)
    endif()
    set(CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS_SKIP TRUE)
    include(InstallRequiredSystemLibraries)
    if(CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS)
        install(PROGRAMS ${CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS} DESTINATION .
                CONFIGURATIONS Release RelWithDebInfo MinSizeRel)
        install(PROGRAMS ${CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS} DESTINATION external/lua
                CONFIGURATIONS Release RelWithDebInfo MinSizeRel)
    endif()
endif()

include(cmake/CaesuraPackageRequirements.cmake)
# Finalize every desktop Mac install after Engine and SDL.
include(cmake/CaesuraMacOSInstall.cmake)
caesura_install_macos_runtime(${PROJECT_NAME})
if(CMAKE_HOST_APPLE AND CMAKE_SYSTEM_NAME STREQUAL "Darwin")
    # Only DragNDrop transforms its own finalized stage into the Finder app.
    # cmake --install, TGZ, the Studio host tools and iOS keep their layouts.
    # Dependency install components (headers, pkgconfig) would otherwise put
    # the actual DragNDrop payload in a nested ALL_IN_ONE directory. The app
    # builder and the disk image must operate on the same root.
    set(CPACK_MONOLITHIC_INSTALL ON)
    set(CPACK_DMG_VOLUME_NAME "Caesura")
    set(CPACK_DMG_DS_STORE "${CMAKE_CURRENT_SOURCE_DIR}/cmake/macos/CaesuraFinder.dsstore")
    set(CPACK_DMG_DISABLE_APPLICATIONS_SYMLINK OFF)
    set(CPACK_DMG_SLA_USE_RESOURCE_FILE_LICENSE OFF)
    configure_file(cmake/CaesuraMacOSFinder.cmake.in
                   "${CMAKE_BINARY_DIR}/CaesuraMacOSFinder.cmake" @ONLY)
    list(APPEND CPACK_PRE_BUILD_SCRIPTS "${CMAKE_BINARY_DIR}/CaesuraMacOSFinder.cmake")
    list(APPEND CPACK_POST_BUILD_SCRIPTS "${CMAKE_CURRENT_SOURCE_DIR}/cmake/CaesuraMacOSArchive.cmake")
endif()
include(CPack)

# -- Tools ----------------------------------------------------------------
add_subdirectory(tools/carc_pack)

# -- Unit Tests
enable_testing()
add_subdirectory(tests)
