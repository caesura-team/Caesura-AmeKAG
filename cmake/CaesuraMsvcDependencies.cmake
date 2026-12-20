# MSVC can emit a UTF-8 /showIncludes prefix even when the parent process
# reports an ANSI code page. Transcoding that prefix twice makes Ninja accept
# a successful compile with zero header dependencies. Match the compiler's
# actual bytes, including the trailing spaces. Leave other toolchains alone.
if(NOT CMAKE_CXX_COMPILER_ID STREQUAL "MSVC" OR NOT CMAKE_GENERATOR MATCHES "^Ninja")
    return()
endif()

function(caesura_detect_include_prefix)
    set(probe "${CMAKE_BINARY_DIR}/CMakeFiles/CaesuraShowIncludes")
    file(MAKE_DIRECTORY "${probe}")
    file(WRITE "${probe}/caesura_deps.h" "\n")
    file(WRITE "${probe}/probe.cpp" "#include \"caesura_deps.h\"\n")
    execute_process(COMMAND "${CMAKE_CXX_COMPILER}" /nologo /showIncludes /Zs probe.cpp
        WORKING_DIRECTORY "${probe}" OUTPUT_VARIABLE output ERROR_VARIABLE errors
        RESULT_VARIABLE result ENCODING NONE TIMEOUT 30)
    if(result EQUAL 0 AND output MATCHES "(^|\n)([^:\n]+:[^:\n]+:[ \t]+)[A-Za-z]:[/\\\\][^\n]*caesura_deps\\.h")
        set(prefix "${CMAKE_MATCH_2}")
        # Native ANSI consoles can return non-UTF-8 bytes. Passing those to
        # CMake as text can prevent rules.ninja from being written. Only
        # bypass CMake's decoder when the raw prefix is itself valid UTF-8.
        file(WRITE "${probe}/prefix.bin" "${prefix}")
        file(STRINGS "${probe}/prefix.bin" decoded ENCODING UTF-8)
        if(NOT decoded STREQUAL prefix)
            execute_process(COMMAND "${CMAKE_CXX_COMPILER}" /nologo /showIncludes /Zs probe.cpp
                WORKING_DIRECTORY "${probe}" OUTPUT_VARIABLE output ERROR_VARIABLE errors
                RESULT_VARIABLE result ENCODING AUTO TIMEOUT 30)
            if(NOT result EQUAL 0 OR NOT output MATCHES "(^|\n)([^:\n]+:[^:\n]+:[ \t]+)[A-Za-z]:[/\\\\][^\n]*caesura_deps\\.h")
                message(FATAL_ERROR "MSVC include prefix could not be decoded: ${errors}")
            endif()
            set(prefix "${CMAKE_MATCH_2}")
        endif()
        if(NOT prefix STREQUAL CMAKE_CL_SHOWINCLUDES_PREFIX)
            message(STATUS "Using the detected MSVC include prefix for Ninja dependency tracking")
            set(CMAKE_CL_SHOWINCLUDES_PREFIX "${prefix}" PARENT_SCOPE)
        endif()
    elseif(NOT CMAKE_CL_SHOWINCLUDES_PREFIX)
        message(FATAL_ERROR "MSVC dependency scan did not produce an include prefix: ${errors}")
    endif()
endfunction()

caesura_detect_include_prefix()
