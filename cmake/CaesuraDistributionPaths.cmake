# Keep diagnostic file names useful in distributed binaries without embedding
# the build account. Apply before add_subdirectory so bx, bgfx, bimg and
# SoLoud get the same mappings as the engine. Leave Debug source paths intact.
set(_map_paths "$<AND:$<NOT:$<CONFIG:Debug>>,$<COMPILE_LANGUAGE:C,CXX,OBJC,OBJCXX>>")
if(CMAKE_CXX_COMPILER_ID STREQUAL "MSVC")
    # /pathmap alone is ignored by cl (D9007).
    add_compile_options(
        "$<${_map_paths}:/experimental:deterministic>"
        "$<${_map_paths}:/pathmap:${CMAKE_BINARY_DIR}=build>"
        "$<${_map_paths}:/pathmap:${CMAKE_SOURCE_DIR}=.>")
elseif(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    add_compile_options(
        "$<${_map_paths}:-ffile-prefix-map=${CMAKE_SOURCE_DIR}=.>"
        "$<${_map_paths}:-ffile-prefix-map=${CMAKE_BINARY_DIR}=build>")
endif()
unset(_map_paths)
