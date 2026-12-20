cmake_minimum_required(VERSION 3.25)
project(CaesuraGameProject LANGUAGES NONE)

# Configure against an explicit, trusted SDK checkout. No package manager,
# account, provisioning profile or signing key is discovered by this project.
if(NOT CMAKE_HOST_APPLE OR NOT CMAKE_GENERATOR STREQUAL "Xcode")
    message(FATAL_ERROR "Generate this iOS project on a Mac with -G Xcode")
endif()
foreach(input CAESURA_ENGINE_SOURCE SDL3_DIR OPENSSL_ROOT_DIR)
    if(NOT IS_ABSOLUTE "${${input}}" OR NOT IS_DIRECTORY "${${input}}")
        message(FATAL_ERROR "Provide an absolute local ${input} directory")
    endif()
endforeach()
if(NOT EXISTS "${CAESURA_ENGINE_SOURCE}/cmake/CaesuraApplePlayer.cmake" OR
   NOT EXISTS "${SDL3_DIR}/SDL3Config.cmake" OR NOT EXISTS "${OPENSSL_ROOT_DIR}/include/openssl/ssl.h")
    message(FATAL_ERROR "The selected iOS SDK or one of its dependencies is incomplete")
endif()
set(CAESURA_IOS_MINIMUM "14.0" CACHE STRING "Minimum iOS supported by this Xcode SDK and the dependencies")
if(NOT CAESURA_IOS_MINIMUM MATCHES "^[0-9]+[.][0-9]+$")
    message(FATAL_ERROR "Invalid iOS minimum")
endif()
file(SHA256 "${CMAKE_CURRENT_LIST_DIR}/CaesuraMobile.json" project_sha256)
include(ExternalProject)
ExternalProject_Add(CaesuraGame
    SOURCE_DIR "${CAESURA_ENGINE_SOURCE}"
    BINARY_DIR "${CMAKE_CURRENT_BINARY_DIR}/player"
    DOWNLOAD_COMMAND "" UPDATE_COMMAND "" INSTALL_COMMAND ""
    CMAKE_GENERATOR Xcode
    CMAKE_ARGS
        "-DCMAKE_SYSTEM_NAME=iOS" "-DCMAKE_OSX_SYSROOT=iphoneos" "-DCMAKE_OSX_ARCHITECTURES=arm64"
        "-DCMAKE_OSX_DEPLOYMENT_TARGET=${CAESURA_IOS_MINIMUM}"
        "-DCAESURA_APPLE_GAME_PROJECT=${CMAKE_CURRENT_LIST_DIR}"
        "-DCAESURA_APPLE_GAME_SHA256=${project_sha256}"
        "-DSDL3_DIR=${SDL3_DIR}" "-DOPENSSL_ROOT_DIR=${OPENSSL_ROOT_DIR}"
        "-DCAESURA_LIVE2D=OFF" "-DCAESURA_ENABLE_FFMPEG=OFF" "-DCAESURA_HAS_STEAM=OFF"
        "-DCMAKE_XCODE_ATTRIBUTE_CODE_SIGNING_ALLOWED=NO"
        "-DCMAKE_XCODE_ATTRIBUTE_CODE_SIGNING_REQUIRED=NO"
    BUILD_COMMAND "${CMAKE_COMMAND}" --build <BINARY_DIR> --config Release --target CaesuraAmeKAG
                  -- CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO)
