# Keep the desktop CLI and install layout independent of the local .app target.
function(caesura_apple_player target)
    set(CAESURA_APPLE_BUNDLE_ID "com.caesura.amekag" CACHE STRING "Identifier for the local Apple player")
    if(NOT CAESURA_APPLE_BUNDLE_ID MATCHES "^[a-zA-Z0-9-]+(\\.[a-zA-Z0-9-]+)+$")
        message(FATAL_ERROR "CAESURA_APPLE_BUNDLE_ID must be a reverse DNS identifier")
    endif()

    set_target_properties(${target} PROPERTIES
        MACOSX_BUNDLE TRUE
        MACOSX_BUNDLE_GUI_IDENTIFIER "${CAESURA_APPLE_BUNDLE_ID}"
        MACOSX_BUNDLE_BUNDLE_NAME "${target}"
        MACOSX_BUNDLE_SHORT_VERSION_STRING "${PROJECT_VERSION}"
        MACOSX_BUNDLE_BUNDLE_VERSION "1"
        XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER "${CAESURA_APPLE_BUNDLE_ID}"
        XCODE_GENERATE_SCHEME TRUE)
    target_compile_definitions(${target} PRIVATE CAESURA_APPLE_PLAYER_ID="${CAESURA_APPLE_BUNDLE_ID}")
    if(CMAKE_SYSTEM_NAME STREQUAL "iOS")
        set_target_properties(${target} PROPERTIES
            MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/iOS-Info.plist.in"
            XCODE_ATTRIBUTE_TARGETED_DEVICE_FAMILY "1,2"
            XCODE_ATTRIBUTE_CODE_SIGN_STYLE Automatic)
        # A development team is opt-in. Keep unsigned compile probes usable on CI.
        if(NOT CMAKE_XCODE_ATTRIBUTE_DEVELOPMENT_TEAM)
            set_target_properties(${target} PROPERTIES
                XCODE_ATTRIBUTE_CODE_SIGNING_ALLOWED NO
                XCODE_ATTRIBUTE_CODE_SIGNING_REQUIRED NO)
        endif()
    endif()

    # Xcode resolves the effective platform at build time. Declaring resources
    # lets it copy into the real product, track edits and sign the finished app.
    file(GLOB_RECURSE player_files CONFIGURE_DEPENDS RELATIVE "${CMAKE_SOURCE_DIR}"
        "assets/*.png" "assets/*.jpg" "assets/*.wav" "assets/*.ogg" "assets/*.otf"
        "assets/*.ttf" "assets/*.txt" "assets/*.lua" "assets/*.ks" "assets/*.json"
        "demo/*.ks" "demo/*.lua" "demo/*.json"
        "scripts/*.lua" "scripts/*.ks")
    foreach(file IN LISTS player_files)
        if(file MATCHES "(^|/)(\\.|saves/|settings/|logs/|cache/|__pycache__/)")
            continue()
        endif()
        if(file MATCHES "[.]project[.]json$")
            continue()
        endif()
        if(IS_SYMLINK "${CMAKE_SOURCE_DIR}/${file}")
            message(FATAL_ERROR "Unexpected symlink in Apple player resources: ${file}")
        endif()
        get_filename_component(folder "${file}" DIRECTORY)
        set_source_files_properties("${file}" PROPERTIES MACOSX_PACKAGE_LOCATION "Resources/CaesuraContent/${folder}")
        target_sources(${target} PRIVATE "${file}")
    endforeach()
endfunction()
