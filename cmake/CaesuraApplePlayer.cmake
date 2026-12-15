# An explicitly selected author project supplies only bytes and JSON. Never
# include a CMake script from the project or merge it with the demo manifest.
function(_caesura_authored_apple_player target root)
    if(NOT CMAKE_SYSTEM_NAME STREQUAL "iOS" OR NOT IS_ABSOLUTE "${root}" OR
       IS_SYMLINK "${root}" OR NOT IS_DIRECTORY "${root}" OR
       IS_SYMLINK "${root}/CaesuraMobile.json")
        message(FATAL_ERROR "Invalid authored iOS project root")
    endif()
    set(manifest "${root}/CaesuraMobile.json")
    file(SHA256 "${manifest}" actual)
    if(NOT actual STREQUAL CAESURA_APPLE_GAME_SHA256)
        message(FATAL_ERROR "The selected iOS project manifest changed")
    endif()
    file(READ "${manifest}" package)
    foreach(field schema platform applicationId gameId version buildNumber)
        string(JSON ${field} GET "${package}" "${field}")
    endforeach()
    string(REPLACE "-" "" id "${gameId}")
    string(LENGTH "${id}" id_size)
    if(NOT schema STREQUAL "1" OR NOT platform STREQUAL "ios" OR NOT id_size EQUAL 32 OR
       NOT id MATCHES "^[0-9a-f]+$" OR NOT applicationId STREQUAL "com.caesura.game.g${id}" OR
       NOT version MATCHES "^[0-9A-Za-z][0-9A-Za-z._+-]*$" OR NOT buildNumber MATCHES "^[1-9][0-9]*$")
        message(FATAL_ERROR "Invalid authored iOS project identity")
    endif()
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${manifest}")
    string(JSON count LENGTH "${package}" files)
    if(count LESS 1 OR count GREATER 51000)
        message(FATAL_ERROR "Invalid authored iOS project inventory")
    endif()
    math(EXPR last "${count} - 1")
    set(resources)
    foreach(index RANGE 0 ${last})
        string(JSON relative MEMBER "${package}" files ${index})
        if(relative MATCHES "(^|/)[.][.]?(/|$)|[;:$#\\\\]" OR IS_ABSOLUTE "${relative}")
            message(FATAL_ERROR "Invalid iOS resource path")
        endif()
        set(item "${root}/${relative}")
        file(REAL_PATH "${item}" physical)
        if(NOT physical STREQUAL item OR IS_DIRECTORY "${item}")
            message(FATAL_ERROR "Redirected iOS resource")
        endif()
        string(JSON digest GET "${package}" files "${relative}")
        file(SHA256 "${item}" actual)
        if(NOT digest STREQUAL actual)
            message(FATAL_ERROR "An authored iOS resource changed: ${relative}")
        endif()
        set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${item}")
        if(relative MATCHES "^Resources/(CaesuraGame/|CaesuraPlayer[.]json$)")
            get_filename_component(folder "${relative}" DIRECTORY)
            set_source_files_properties("${item}" PROPERTIES MACOSX_PACKAGE_LOCATION "${folder}")
            target_sources(${target} PRIVATE "${item}")
        endif()
        list(APPEND resources "${relative}")
    endforeach()
    foreach(required "Info.plist" "Resources/CaesuraPlayer.json" "Resources/CaesuraGame/caesura.game.json"
                     "Resources/CaesuraGame/scripts/config.lua" "Resources/CaesuraGame/scripts/kag/init.lua"
                     "Assets.xcassets/AppIcon.appiconset/Contents.json")
        if(NOT required IN_LIST resources)
            message(FATAL_ERROR "Incomplete authored iOS player: ${required}")
        endif()
    endforeach()
    set(icons "${root}/Assets.xcassets")
    set_source_files_properties("${icons}" PROPERTIES MACOSX_PACKAGE_LOCATION Resources
                                XCODE_EXPLICIT_FILE_TYPE folder.assetcatalog)
    target_sources(${target} PRIVATE "${icons}")
    set_target_properties(${target} PROPERTIES
        MACOSX_BUNDLE TRUE MACOSX_BUNDLE_GUI_IDENTIFIER "${applicationId}"
        MACOSX_BUNDLE_BUNDLE_NAME "${target}" MACOSX_BUNDLE_BUNDLE_VERSION "${buildNumber}"
        MACOSX_BUNDLE_INFO_PLIST "${root}/Info.plist"
        XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER "${applicationId}"
        XCODE_ATTRIBUTE_ASSETCATALOG_COMPILER_APPICON_NAME AppIcon
        XCODE_ATTRIBUTE_TARGETED_DEVICE_FAMILY "1,2"
        XCODE_ATTRIBUTE_CODE_SIGNING_ALLOWED NO XCODE_ATTRIBUTE_CODE_SIGNING_REQUIRED NO
        XCODE_GENERATE_SCHEME TRUE)
    target_compile_definitions(${target} PRIVATE CAESURA_APPLE_PLAYER_ID="${applicationId}"
                                                CAESURA_APPLE_AUTHORED_GAME=1)
endfunction()

# Keep the desktop CLI and install layout independent of the local .app target.
function(caesura_apple_player target)
    if(CAESURA_APPLE_GAME_PROJECT)
        _caesura_authored_apple_player("${target}" "${CAESURA_APPLE_GAME_PROJECT}")
        return()
    endif()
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
    # A checkout may contain private or generated files. Only package the
    # checked-in manifest, including when building from a source archive.
    set(manifest "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/ApplePlayerResources.txt")
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${manifest}")
    file(STRINGS "${manifest}" player_files ENCODING UTF-8)
    foreach(file IN LISTS player_files)
        if(IS_SYMLINK "${CMAKE_SOURCE_DIR}/${file}")
            message(FATAL_ERROR "Unexpected symlink in Apple player resources: ${file}")
        endif()
        get_filename_component(folder "${file}" DIRECTORY)
        set_source_files_properties("${file}" PROPERTIES MACOSX_PACKAGE_LOCATION "Resources/CaesuraContent/${folder}")
        target_sources(${target} PRIVATE "${file}")
    endforeach()
endfunction()
