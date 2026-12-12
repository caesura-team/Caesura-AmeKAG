# CPack's libarchive can create AppleDouble sidecars for every staged file
# with com.apple.provenance. Package the same tree with macOS metadata off.
# Do this before CPack hashes the archive. Never edit or filter the inputs.
if(NOT CMAKE_HOST_APPLE OR NOT CPACK_GENERATOR STREQUAL "TGZ")
    return()
endif()

set(stage "${CPACK_TEMPORARY_DIRECTORY}")
cmake_path(GET stage FILENAME root_name)
if(NOT CPACK_INCLUDE_TOPLEVEL_DIRECTORY OR CPACK_ARCHIVE_COMPONENT_INSTALL
   OR NOT IS_DIRECTORY "${stage}" OR IS_SYMLINK "${stage}"
   OR NOT root_name STREQUAL CPACK_PACKAGE_FILE_NAME
   OR NOT stage STREQUAL "${CPACK_TOPLEVEL_DIRECTORY}/${root_name}"
   OR NOT CPACK_PACKAGE_FILES STREQUAL "${stage}.tar.gz")
    message(FATAL_ERROR "Unexpected macOS TGZ staging layout")
endif()

execute_process(
    COMMAND /usr/bin/tar --no-mac-metadata --no-fflags --no-xattrs --no-acls
            -czf "${stage}.portable.tar.gz" -- "${root_name}"
    WORKING_DIRECTORY "${CPACK_TOPLEVEL_DIRECTORY}"
    COMMAND_ERROR_IS_FATAL ANY)
file(RENAME "${stage}.portable.tar.gz" "${CPACK_PACKAGE_FILES}")
