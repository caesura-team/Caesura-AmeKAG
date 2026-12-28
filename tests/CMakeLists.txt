cmake_minimum_required(VERSION 3.25)
# Only tests need a fixture anchor in all configurations. Keep the UTF-8
# literal so CJK checkout paths survive the Windows active code page.
add_compile_definitions(CAESURA_SOURCE_DIR=u8"${CMAKE_SOURCE_DIR}")
if(CAESURA_REQUIRE_TEST_PREREQUISITES)
    find_package(Python3 COMPONENTS Interpreter REQUIRED)
else()
    find_package(Python3 COMPONENTS Interpreter QUIET)
endif()
if(Python3_Interpreter_FOUND)
    add_test(NAME CaesuraLive2DNativeEvidence
        COMMAND ${Python3_EXECUTABLE} -B
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_verify_live2d_native_contract.py)
    set_tests_properties(CaesuraLive2DNativeEvidence PROPERTIES
        LABELS "qa;validation;live2d"
        TIMEOUT 60
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
endif()
add_library(doctest INTERFACE)
target_include_directories(doctest INTERFACE ${CMAKE_CURRENT_SOURCE_DIR}/cpp)

set(TEST_SOURCES
    cpp/test_live2d_d3d11_library_lifetime.cpp
    cpp/test_input_native_contract.cpp
    cpp/test_video_native_contract.cpp
    cpp/test_video_strict_contract.cpp
    cpp/test_asset_directory_contract.cpp
    cpp/test_blt_native_contract.cpp
    cpp/test_main.cpp
    cpp/test_core.cpp
    cpp/test_debug_manager_edge.cpp
    cpp/test_carc.cpp
    cpp/test_carc_boundaries.cpp
    cpp/test_carc_debug.cpp
    cpp/test_system.cpp
    cpp/test_source_encoding.cpp
    cpp/test_resource.cpp
    cpp/test_debug.cpp
    cpp/test_hotreload_integration.cpp
    cpp/test_demo_smoke.cpp
    cpp/test_demo_e2e.cpp
    cpp/test_input.cpp
    cpp/test_gesture_detector.cpp
    cpp/test_async.cpp
    cpp/test_async_cancellation.cpp
    cpp/test_null_jobsystem.cpp
    cpp/test_job_system.cpp
    cpp/test_job_shutdown.cpp
    cpp/test_image_decoder.cpp
    cpp/test_audio.cpp
    cpp/test_audio_restore.cpp
    cpp/test_audio_integration.cpp
    cpp/test_gpu_monitor.cpp
    cpp/test_rtt_pool.cpp
    cpp/test_text_cache.cpp
    cpp/test_text_renderer.cpp
    cpp/test_font_restore.cpp
    cpp/test_quad_batch.cpp
    cpp/test_ndc_math.cpp
    cpp/test_color_filter.cpp
    cpp/test_lua_manager.cpp
    cpp/test_lua_lifetime.cpp
    cpp/test_script_bindings.cpp
    cpp/test_backend_native_contract.cpp
    cpp/test_script_boundary.cpp
    cpp/test_game_state.cpp
    cpp/test_texture_budget_edge.cpp
    cpp/test_resource_handle.cpp
    cpp/test_error_ui.cpp
    cpp/test_entry.cpp
    cpp/test_entry_async.cpp
    cpp/test_entry_shutdown.cpp
    cpp/test_entry_session.cpp
    cpp/test_di.cpp
    cpp/test_minigame.cpp
    cpp/test_platform.cpp
    cpp/test_storage.cpp
    cpp/test_save_atomicity.cpp
    cpp/test_save_migration.cpp
    cpp/test_save_roundtrip.cpp
    cpp/test_save_binding.cpp
    cpp/test_restore_binding.cpp
    cpp/test_transient_restore.cpp
    cpp/test_golden_saves.cpp
    cpp/test_mobile_adapter.cpp
    cpp/test_render_device.cpp
    cpp/test_screenshot_lifecycle.cpp
    cpp/test_screenshot_queue.cpp
    cpp/test_screenshot_engine.cpp
    cpp/test_managed_coroutine_lifecycle.cpp
    cpp/test_render_pipeline.cpp
    cpp/test_render_integration.cpp
    cpp/test_render_postfx.cpp
    cpp/test_rpc.cpp
    cpp/test_project_capability_metadata.cpp
    cpp/test_runtime_backend_availability.cpp
    cpp/test_vfx_binding_capabilities.cpp
    cpp/test_stdio_rpc_output.cpp
    cpp/test_owner_rpc_queue.cpp
    cpp/test_cloud_save.cpp
    cpp/test_mini_collision.cpp
    cpp/test_ai.cpp
    cpp/test_ai_callbacks.cpp
    cpp/test_backend_registry.cpp
    cpp/test_mesh_renderer.cpp
    cpp/test_sma_skinner.cpp
    cpp/test_sma_native_contract.cpp
    cpp/test_audio_native_contract.cpp
    cpp/test_perf_bench.cpp
    cpp/test_layer_manager.cpp
    cpp/test_texture_manager.cpp
    cpp/test_kag_binding.cpp
    cpp/test_kag_integration.cpp
    cpp/test_kag_execution.cpp
    cpp/test_galgame_startup.cpp
    cpp/test_sandbox_quota.cpp
    cpp/test_particle_system.cpp
    cpp/test_engine_lifecycle.cpp
    cpp/test_soak_memory_observation.cpp
    cpp/test_soak_voice_admission.cpp
    cpp/test_mini_game.cpp
    cpp/test_steam.cpp
    cpp/test_live2d.cpp
    cpp/test_video.cpp
    cpp/test_archive.cpp
    cpp/test_delta_carc.cpp
    cpp/test_render_metal_contract.cpp
    cpp/test_mobile_stress_validation.cpp
)

add_executable(CaesuraTests ${TEST_SOURCES})

target_include_directories(CaesuraTests PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}
)

target_link_libraries(CaesuraTests PRIVATE
    doctest
    Caesura::Engine
    Caesura::Rpc
    lua
)
if(CAESURA_CAPABILITY_LIVE2D)
    target_compile_definitions(CaesuraTests PRIVATE CAESURA_LIVE2D)
endif()

enable_testing()

if(NOT WIN32 AND NOT CMAKE_CROSSCOMPILING)
    add_subdirectory(probes/crypto_allocation)
endif()

# file(GENERATE) cannot expand Xcode's EFFECTIVE_PLATFORM_NAME. Resolve it
# when the build phase runs. Never sync the test suite into the signed player.
set(_fixture_app_dir "$<TARGET_FILE_DIR:CaesuraAmeKAG>")
set(_fixture_ios "")
if(CMAKE_SYSTEM_NAME STREQUAL "iOS")
    set(_fixture_app_dir "${CMAKE_CURRENT_BINARY_DIR}/apple-fixtures/$<CONFIG>/desktop")
    if(CMAKE_GENERATOR STREQUAL "Xcode")
        set(_fixture_ios [=[
if(NOT "$ENV{EFFECTIVE_PLATFORM_NAME}" MATCHES "^-(iphoneos|iphonesimulator)$")
    message(FATAL_ERROR "iOS test fixture synchronization requires the Xcode platform suffix")
endif()
string(REPLACE [==[${EFFECTIVE_PLATFORM_NAME}]==] "$ENV{EFFECTIVE_PLATFORM_NAME}"
    CAESURA_FIXTURE_TEST_OUTPUT "${CAESURA_FIXTURE_TEST_OUTPUT}")
]=])
    endif()
endif()
file(GENERATE
    OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/sync_caesura_test_assets_$<CONFIG>.cmake"
    CONTENT "
set(CAESURA_FIXTURE_SOURCE_ROOT [[${CMAKE_SOURCE_DIR}]])
set(CAESURA_FIXTURE_BUILD_ROOT [[${CMAKE_BINARY_DIR}]])
set(CAESURA_FIXTURE_TEST_OUTPUT [[$<TARGET_FILE_DIR:CaesuraTests>]])
set(CAESURA_FIXTURE_APP_OUTPUT [[${_fixture_app_dir}]])
${_fixture_ios}
include([[${CMAKE_CURRENT_SOURCE_DIR}/SyncTestAssets.cmake]])
"
)

add_test(
    NAME CaesuraSyncTestAssets
    COMMAND ${CMAKE_COMMAND} -P "${CMAKE_CURRENT_BINARY_DIR}/sync_caesura_test_assets_$<CONFIG>.cmake"
)
set_tests_properties(CaesuraSyncTestAssets PROPERTIES
    FIXTURES_SETUP caesura-test-assets
    LABELS "setup;assets"
)

function(add_caesura_doctest name)
    set(options RUN_SERIAL)
    set(oneValueArgs RESOURCE_LOCK)
    set(multiValueArgs LABELS ARGS)
    cmake_parse_arguments(CAESURA_TEST "${options}" "${oneValueArgs}" "${multiValueArgs}" ${ARGN})

    add_test(NAME ${name} COMMAND $<TARGET_FILE:CaesuraTests> ${CAESURA_TEST_ARGS})
    set_tests_properties(${name} PROPERTIES
        WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraTests>"
        FIXTURES_REQUIRED caesura-test-assets
    )
    if(CAESURA_TEST_LABELS)
        set_tests_properties(${name} PROPERTIES LABELS "${CAESURA_TEST_LABELS}")
    endif()
    if(CAESURA_TEST_RUN_SERIAL)
        set_tests_properties(${name} PROPERTIES RUN_SERIAL TRUE)
    endif()
    if(CAESURA_TEST_RESOURCE_LOCK)
        set_tests_properties(${name} PROPERTIES RESOURCE_LOCK "${CAESURA_TEST_RESOURCE_LOCK}")
    endif()
endfunction()

add_caesura_doctest(CaesuraUnitTests
    LABELS full regression
    RUN_SERIAL
    RESOURCE_LOCK global-singletons
)
add_caesura_doctest(CaesuraEntryTests
    LABELS entry lifecycle
    RESOURCE_LOCK global-singletons
    ARGS --source-file=*test_entry.cpp,*test_entry_async.cpp,*test_entry_shutdown.cpp,*test_entry_session.cpp,*test_engine_lifecycle.cpp,*test_job_shutdown.cpp,*test_galgame_startup.cpp
)
add_caesura_doctest(CaesuraStorageTests
    LABELS storage filesystem
    RESOURCE_LOCK save-files
    ARGS --source-file=*test_storage.cpp,*test_save_atomicity.cpp,*test_system.cpp,*test_save_migration.cpp,*test_save_roundtrip.cpp,*test_save_binding.cpp,*test_golden_saves.cpp
)
add_caesura_doctest(CaesuraScriptTests
    LABELS script lua
    RESOURCE_LOCK global-singletons
    ARGS --source-file=*test_lua_manager.cpp,*test_lua_lifetime.cpp,*test_script_bindings.cpp,*test_script_boundary.cpp,*test_managed_coroutine_lifecycle.cpp,*test_save_binding.cpp,*test_restore_binding.cpp,*test_transient_restore.cpp,*test_kag_binding.cpp,*test_kag_integration.cpp,*test_kag_execution.cpp,*test_game_state.cpp
)
add_caesura_doctest(CaesuraRenderResourceTests
    LABELS render resource
    RESOURCE_LOCK global-singletons
    ARGS --source-file=*test_render_device.cpp,*test_screenshot_lifecycle.cpp,*test_screenshot_queue.cpp,*test_screenshot_engine.cpp,*test_render_pipeline.cpp,*test_render_integration.cpp,*test_font_restore.cpp,*test_texture_manager.cpp,*test_texture_budget_edge.cpp,*test_resource.cpp,*test_resource_handle.cpp,*test_async.cpp,*test_async_cancellation.cpp,*test_image_decoder.cpp,*test_gpu_monitor.cpp,*test_rtt_pool.cpp,*test_text_cache.cpp,*test_text_renderer.cpp,*test_quad_batch.cpp,*test_ndc_math.cpp,*test_color_filter.cpp,*test_layer_manager.cpp,*test_particle_system.cpp
)
add_caesura_doctest(CaesuraAudioTests
    LABELS audio
    RUN_SERIAL
    RESOURCE_LOCK audio-device
    ARGS --source-file=*test_audio.cpp,*test_audio_integration.cpp,*test_audio_restore.cpp
)

add_test(
    NAME CaesuraHeadlessCliSmoke
    COMMAND $<TARGET_FILE:CaesuraAmeKAG> --headless
)
set_tests_properties(CaesuraHeadlessCliSmoke PROPERTIES
    LABELS "entry;headless;cli"
    RUN_SERIAL TRUE
    RESOURCE_LOCK "global-singletons"
    FIXTURES_REQUIRED caesura-test-assets
    PASS_REGULAR_EXPRESSION "Backends ready: render=NullRender audio=NullAudio platform=NullPlatform"
    FAIL_REGULAR_EXPRESSION "Backends ready: render=bgfx audio=soloud platform=sdl3|\\[SDL3\\] Platform backend initialized|\\[BgfxRenderDevice\\] nwh=|\\[Audio\\] SoLoud initialized"
    TIMEOUT 15
    WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraAmeKAG>"
)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux" OR CMAKE_SYSTEM_NAME STREQUAL "Darwin")
    add_test(
        NAME CaesuraLuaPosix
        COMMAND $<TARGET_FILE:lua_cli> ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_lua_posix.lua
    )
    set_tests_properties(CaesuraLuaPosix PROPERTIES
        LABELS "script;lua;platform"
        TIMEOUT 15
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
endif()

if(Python3_EXECUTABLE)
    add_test(NAME CaesuraDistributionPaths
        COMMAND ${Python3_EXECUTABLE} -I -B ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_distribution_paths.py
            --engine "$<TARGET_FILE:CaesuraAmeKAG>" --config "$<CONFIG>")
    set_tests_properties(CaesuraDistributionPaths PROPERTIES
        LABELS "qa;package" TIMEOUT 60 WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    # Native host process contract; cross/device/Web work is explicitly separate.
    if(NOT CMAKE_CROSSCOMPILING AND NOT EMSCRIPTEN)
        add_test(
            NAME CaesuraCliAssetDirectory
            COMMAND "${Python3_EXECUTABLE}" -B
                    "${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_cli_asset_directory.py"
                    --test "${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_cli_asset_directory.lua"
                    --lua "$<TARGET_FILE:lua_cli>"
                    --scripts "${CMAKE_SOURCE_DIR}/scripts"
        )
        set_tests_properties(CaesuraCliAssetDirectory PROPERTIES
            LABELS "script;lua;filesystem;security"
            TIMEOUT 60
            RUN_SERIAL TRUE
            WORKING_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}"
        )
        # Capability-closure scanner regression (U36): the v4 one-hop slice must
        # include effect calls after nested local functions; blur/flash/chapter
        # were misgraded PARTIAL when the slice stopped at the nested function.
        add_test(
            NAME CaesuraCapabilityClosure
            COMMAND ${Python3_EXECUTABLE} -B
                    ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_capability_closure.py
        )
        set_tests_properties(CaesuraCapabilityClosure PROPERTIES
            LABELS "qa;docs;validation"
            TIMEOUT 120
            WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
        )
        add_executable(CaesuraCloudConflictRestartProbe probes/cloud_conflict_restart_probe.cpp)
        target_link_libraries(CaesuraCloudConflictRestartProbe PRIVATE
            Caesura::Storage Caesura::Archive Caesura::BuildOptions)
        # Normal full builds already produce CaesuraTests; same output directory supplies native DLLs.
        add_dependencies(CaesuraCloudConflictRestartProbe CaesuraTests)
        # Keep nested UUID/case/record/temp names below legacy Windows MAX_PATH
        # in this probe; the cold-process contract does not require long-path support.
        file(MAKE_DIRECTORY "${CMAKE_BINARY_DIR}/ccr")
        add_test(NAME CaesuraCloudConflictRestart
            COMMAND ${Python3_EXECUTABLE} -B
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_cloud_conflict_restart.py
                --source-root ${CMAKE_SOURCE_DIR}
                --probe $<TARGET_FILE:CaesuraCloudConflictRestartProbe>
                --attempt-root ${CMAKE_BINARY_DIR}/ccr)
        set_tests_properties(CaesuraCloudConflictRestart PROPERTIES
            LABELS "storage;filesystem;isolation;recovery"
            WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraCloudConflictRestartProbe>"
            FIXTURES_REQUIRED caesura-test-assets
            TIMEOUT 480
            RUN_SERIAL TRUE
            RESOURCE_LOCK save-files)
        add_executable(CaesuraCloudCoordinatorRestartProbe probes/cloud_coordinator_restart_probe.cpp)
        target_link_libraries(CaesuraCloudCoordinatorRestartProbe PRIVATE
            Caesura::Storage Caesura::Archive Caesura::Debug Caesura::BuildOptions)
        add_dependencies(CaesuraCloudCoordinatorRestartProbe CaesuraTests)
        add_test(NAME CaesuraCloudCoordinatorRestart
            COMMAND ${Python3_EXECUTABLE} -B
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_cloud_coordinator_restart.py
                --source-root ${CMAKE_SOURCE_DIR}
                --probe $<TARGET_FILE:CaesuraCloudCoordinatorRestartProbe>
                --attempt-root ${CMAKE_BINARY_DIR}/ccr)
        set_tests_properties(CaesuraCloudCoordinatorRestart PROPERTIES
            LABELS "storage;filesystem;isolation;recovery"
            WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraCloudCoordinatorRestartProbe>"
            FIXTURES_REQUIRED caesura-test-assets
            TIMEOUT 480
            RUN_SERIAL TRUE
            RESOURCE_LOCK save-files)
    endif()
    if(WIN32)
        add_executable(CaesuraPresentationColdProbe probes/presentation_cold_probe.cpp)
        target_link_libraries(CaesuraPresentationColdProbe PRIVATE Caesura::Engine)
        # The adjacent test binary supplies the same native runtime DLLs.
        add_dependencies(CaesuraPresentationColdProbe CaesuraTests)
        # Opt-in real D3D11 validation; never launched by the headless suite.
        add_executable(CaesuraScreenshotGpuProbe probes/screenshot_gpu_probe.cpp)
        target_link_libraries(CaesuraScreenshotGpuProbe PRIVATE Caesura::Engine)
        add_dependencies(CaesuraScreenshotGpuProbe CaesuraTests)

        # Opt-in real D3D11/Device workload; a headless CTest must not claim it ran.
        # Opt-in hidden-window real command corpus; never auto-run by CTest.
        add_executable(CaesuraCommandContractHost probes/command_contract_host.cpp)
        target_link_libraries(CaesuraCommandContractHost PRIVATE Caesura::Engine)
        # Opt-in SMA compute isolation on the same bgfx D3D11 device; no CTest.
        add_executable(CaesuraSmaComputeProbe probes/sma_compute_contract_probe.cpp)
        target_link_libraries(CaesuraSmaComputeProbe PRIVATE Caesura::Engine d3d11 dxgi)
        add_executable(CaesuraEngineSoakProbe probes/engine_soak_probe.cpp)
        target_link_libraries(CaesuraEngineSoakProbe PRIVATE Caesura::Engine psapi)
        add_dependencies(CaesuraEngineSoakProbe CaesuraTests)
        add_executable(CaesuraAudioDeviceClockProbe probes/audio_device_clock_probe.cpp)
        target_link_libraries(CaesuraAudioDeviceClockProbe PRIVATE Caesura::Engine)
        add_dependencies(CaesuraAudioDeviceClockProbe CaesuraTests)
        # Full U16 D3D11/OpenGL matrix is opt-in; the Python driver owns scope.
        add_executable(CaesuraRenderContractProbe probes/render_contract_probe.cpp)
        target_link_libraries(CaesuraRenderContractProbe PRIVATE Caesura::Engine bcrypt)
        add_dependencies(CaesuraRenderContractProbe CaesuraTests)
        add_test(
            NAME CaesuraColdPresentationRestore
            COMMAND ${Python3_EXECUTABLE}
                    ${CMAKE_CURRENT_SOURCE_DIR}/presentation_cold_restore.py
                    $<TARGET_FILE:CaesuraPresentationColdProbe>
        )
        set_tests_properties(CaesuraColdPresentationRestore PROPERTIES
            LABELS "storage;script;gpu;audio;isolation"
            TIMEOUT 300
            RUN_SERIAL TRUE
            RESOURCE_LOCK "global-singletons"
            FIXTURES_REQUIRED caesura-test-assets
            WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
        )
        add_executable(CarcMemoryProbe probes/carc_memory_probe.cpp)
        target_link_libraries(CarcMemoryProbe PRIVATE
            Caesura::Archive Caesura::Debug Caesura::BuildOptions psapi)
        add_test(
            NAME CaesuraCarcMemory
            COMMAND ${Python3_EXECUTABLE}
                    ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_carc_memory.py
                    --probe $<TARGET_FILE:CarcMemoryProbe>
        )
        set_tests_properties(CaesuraCarcMemory PROPERTIES
            LABELS "archive;allocation;isolation"
            TIMEOUT 90
            RUN_SERIAL TRUE
        )
    endif()
    add_test(
        NAME CaesuraFixtureSync
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_fixture_sync.py
    )
    set_tests_properties(CaesuraFixtureSync PROPERTIES
        LABELS "qa;assets"
        TIMEOUT 180
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraArchiveTrustCli
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_archive_trust_cli.py
                $<TARGET_FILE:CaesuraAmeKAG> $<TARGET_FILE:carc_pack>
    )
    set_tests_properties(CaesuraArchiveTrustCli PROPERTIES
        LABELS "archive;trust;cli"
        TIMEOUT 180
        RUN_SERIAL TRUE
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_executable(CaesuraCarcExtractFixture probes/carc_extract_fixture.cpp)
    target_link_libraries(CaesuraCarcExtractFixture PRIVATE Caesura::Archive Caesura::BuildOptions)
    add_test(
        NAME CaesuraCarcExtractCli
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_carc_extract_cli.py
                $<TARGET_FILE:carc_pack> $<TARGET_FILE:CaesuraCarcExtractFixture> $<TARGET_FILE:lua_cli>
    )
    set_tests_properties(CaesuraCarcExtractCli PROPERTIES LABELS "archive;security;cli" TIMEOUT 120)
    add_test(
        NAME CaesuraValidationEvidence
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_validation_evidence.py
    )
    add_test(
        NAME CaesuraValidationRunner
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_validation_runner.py
    )
    add_test(
        NAME CaesuraValidationProcess
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_validation_process.py
    )
    set_tests_properties(CaesuraValidationEvidence CaesuraValidationRunner CaesuraValidationProcess PROPERTIES
        LABELS "qa;validation"
        TIMEOUT 180
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraHeadlessRpcSmoke
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/headless_rpc_smoke.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraHeadlessRpcSmoke PROPERTIES
        LABELS "entry;headless;cli;rpc"
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        FIXTURES_REQUIRED caesura-test-assets
        PASS_REGULAR_EXPRESSION "ALL HEADLESS RPC TESTS PASSED"
        TIMEOUT 120
        WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraAmeKAG>"
    )
    add_test(
        NAME CaesuraEngineMcp
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                "CAESURA_PYTHON=${Python3_EXECUTABLE}"
                ${Python3_EXECUTABLE} -I -B -X utf8
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_engine_mcp.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraEngineMcp PROPERTIES LABELS "entry;cli;rpc;mcp" TIMEOUT 120)
    add_test(
        NAME CaesuraStudioWorkspace
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/studio_workspace_smoke.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraStudioWorkspace PROPERTIES LABELS "entry;cli;rpc;studio" TIMEOUT 120)
    if(CMAKE_CXX_COMPILER_ID STREQUAL "MSVC" AND CMAKE_GENERATOR MATCHES "^Ninja" AND NOT CMAKE_CROSSCOMPILING)
        add_test(NAME CaesuraMsvcHeaderDependencies
            COMMAND ${Python3_EXECUTABLE} -I -B -X utf8 ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_msvc_incremental.py
                    --cmake "${CMAKE_COMMAND}" --compiler "${CMAKE_CXX_COMPILER}"
                    --generator "${CMAKE_GENERATOR}" --ninja "${CMAKE_MAKE_PROGRAM}")
        set_tests_properties(CaesuraMsvcHeaderDependencies PROPERTIES LABELS "qa;build" TIMEOUT 120)
    endif()
    add_test(NAME CaesuraPlayerProfile
        COMMAND ${Python3_EXECUTABLE} -I -B -X utf8 ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_player_profile.py
                --engine $<TARGET_FILE:CaesuraAmeKAG>)
    set_tests_properties(CaesuraPlayerProfile PROPERTIES LABELS "entry;cli;storage;studio" TIMEOUT 240)
    add_test(
        NAME CaesuraHeadlessErrorSmoke
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/headless_error_smoke.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraHeadlessErrorSmoke PROPERTIES
        LABELS "entry;script;headless;rpc"
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        FIXTURES_REQUIRED caesura-test-assets
        PASS_REGULAR_EXPRESSION "ALL HEADLESS ERROR TESTS PASSED"
        TIMEOUT 180
        WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraAmeKAG>"
    )
    add_test(
        NAME CaesuraStdioBackpressure
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/stdio_backpressure_smoke.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraStdioBackpressure PROPERTIES
        LABELS "entry;headless;rpc"
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        FIXTURES_REQUIRED caesura-test-assets
        PASS_REGULAR_EXPRESSION "ALL STDIO BACKPRESSURE TESTS PASSED"
        TIMEOUT 120
        WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraAmeKAG>"
    )
    add_test(
        NAME CaesuraRpcTimeoutSmoke
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/headless_rpc_timeout_smoke.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraRpcTimeoutSmoke PROPERTIES
        LABELS "entry;headless;rpc;http"
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        FIXTURES_REQUIRED caesura-test-assets
        PASS_REGULAR_EXPRESSION "ALL RPC TIMEOUT TESTS PASSED"
        TIMEOUT 180
        WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraAmeKAG>"
    )
    add_test(
        NAME CaesuraManagedRpcSmoke
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/headless_managed_rpc_smoke.py
                $<TARGET_FILE:CaesuraAmeKAG>
                --include-http
    )
    set_tests_properties(CaesuraManagedRpcSmoke PROPERTIES
        LABELS "entry;script;headless;rpc;http"
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        FIXTURES_REQUIRED caesura-test-assets
        PASS_REGULAR_EXPRESSION "ALL MANAGED RPC TESTS PASSED"
        TIMEOUT 180
        WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraAmeKAG>"
    )
    add_test(
        NAME CaesuraColdSaveRestore
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/headless_save_restore.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraColdSaveRestore PROPERTIES
        LABELS "storage;script;headless;cli"
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        FIXTURES_REQUIRED caesura-test-assets
        PASS_REGULAR_EXPRESSION "ALL NATIVE COLD SAVE RESTORE TESTS PASSED"
        TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraHeadlessHttpSmoke
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/headless_http_smoke.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraHeadlessHttpSmoke PROPERTIES
        LABELS "entry;headless;cli;rpc;http"
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        FIXTURES_REQUIRED caesura-test-assets
        PASS_REGULAR_EXPRESSION "ALL HEADLESS HTTP SMOKE TESTS PASSED"
        TIMEOUT 90
        WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraAmeKAG>"
    )
    # Real-Ollama AI smoke: runs the REAL engine binary against a REAL local
    # Ollama server when one is reachable (sync + async AI.query); exits 77
    # (ctest SKIP) on machines without Ollama so CI stays green.
    add_test(
        NAME CaesuraHeadlessAiSmoke
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/headless_ai_smoke.py
                $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraHeadlessAiSmoke PROPERTIES
        LABELS "entry;headless;cli;rpc;ai"
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        FIXTURES_REQUIRED caesura-test-assets
        PASS_REGULAR_EXPRESSION "ALL HEADLESS AI SMOKE TESTS PASSED"
        SKIP_RETURN_CODE 77
        TIMEOUT 300
        WORKING_DIRECTORY "$<TARGET_FILE_DIR:CaesuraAmeKAG>"
    )
    add_test(
        NAME CaesuraRcAdversarialMutations
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_rc_adversarial_mutations.py
    )
    set_tests_properties(CaesuraRcAdversarialMutations PROPERTIES
        LABELS "qa;release;adversarial"
        TIMEOUT 60
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraPlatformMatrixAdversarial
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_platform_matrix_adversarial.py
    )
    set_tests_properties(CaesuraPlatformMatrixAdversarial PROPERTIES
        LABELS "qa;platform;adversarial"
        TIMEOUT 60
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    # Synthetic validation of the GPU probe receipt and image contracts.
    # Actual GPU cases run explicitly and are never implied by this test.
    add_test(
        NAME CaesuraRenderContractDriver
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_render_contracts_driver.py
    )
    set_tests_properties(CaesuraRenderContractDriver PROPERTIES
        LABELS "qa;render;adversarial"
        TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraRenderShaderGeneration
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_generate_render_shaders.py
    )
    set_tests_properties(CaesuraRenderShaderGeneration PROPERTIES
        LABELS "qa;render;shaders"
        TIMEOUT 60
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    # Validate this build/configuration's engine and Lua interpreter. Explicit
    # paths propagate through the real CLI, including package precompilation.
    # Missing products are failures; unconfigured manual runs retain discovery.
    add_test(
        NAME CaesuraBuildCli
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_ENGINE=$<TARGET_FILE:CaesuraAmeKAG>"
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_caesura_build_cli.py
    )
    set_tests_properties(CaesuraBuildCli PROPERTIES
        LABELS "qa;cli;build;package"
        TIMEOUT 1200
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraAudioOutputCli
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_audio_output_cli.py
                --engine $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraAudioOutputCli PROPERTIES
        LABELS "qa;cli;audio"
        TIMEOUT 360
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraFixedStepCli
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_fixed_step_cli.py
                --engine $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraFixedStepCli PROPERTIES
        LABELS "qa;cli;timing"
        TIMEOUT 360
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraResourceCwdCli
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_resource_cwd_cli.py
                --engine $<TARGET_FILE:CaesuraAmeKAG>
    )
    set_tests_properties(CaesuraResourceCwdCli PROPERTIES
        LABELS "qa;cli;paths"
        TIMEOUT 120
        RUN_SERIAL TRUE
        RESOURCE_LOCK "global-singletons"
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    if(WIN32 OR CMAKE_SYSTEM_NAME STREQUAL "Linux")
        add_test(
            NAME CaesuraPackagedStartupCli
            COMMAND ${Python3_EXECUTABLE}
                    ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_packaged_startup_cli.py
                    --engine $<TARGET_FILE:CaesuraAmeKAG>
        )
        set_tests_properties(CaesuraPackagedStartupCli PROPERTIES
            LABELS "qa;cli;paths;package"
            TIMEOUT 120
            RUN_SERIAL TRUE
            RESOURCE_LOCK "global-singletons"
            WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
        )
        add_test(NAME CaesuraStudioFocusedCheck
            COMMAND ${Python3_EXECUTABLE} "${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_check.py")
        set_tests_properties(CaesuraStudioFocusedCheck PROPERTIES
            LABELS "qa;cli;studio;package"
            TIMEOUT 120
            WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
        )
    endif()
    add_test(
        NAME CaesuraTargetCapabilities
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_ENGINE=$<TARGET_FILE:CaesuraAmeKAG>"
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                "CAESURA_EXPECT_FFMPEG=${CAESURA_CAPABILITY_FFMPEG}"
                "CAESURA_EXPECT_LIVE2D=${CAESURA_CAPABILITY_LIVE2D}"
                "CAESURA_EXPECT_STEAM=${CAESURA_CAPABILITY_STEAM}"
                ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_target_capabilities.py
    )
    set_tests_properties(CaesuraTargetCapabilities PROPERTIES
        LABELS "qa;cli;capabilities"
        TIMEOUT 240
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraStudioLocalization
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_localization.py
    )
    set_tests_properties(CaesuraStudioLocalization PROPERTIES
        LABELS "qa;cli;studio"
        TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraStudioAssets
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_assets.py
    )
    set_tests_properties(CaesuraStudioAssets PROPERTIES
        LABELS "qa;cli;studio"
        TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(
        NAME CaesuraStudioSamples
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_samples.py
    )
    set_tests_properties(CaesuraStudioSamples PROPERTIES
        LABELS "qa;cli;studio"
        TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    foreach(studio_script IN ITEMS text_transaction game_identity player_distribution mobile_project android_unsigned upgrade)
        add_test(NAME CaesuraStudio_${studio_script}
            COMMAND ${Python3_EXECUTABLE} -I -B -X utf8 ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_${studio_script}.py)
        set_tests_properties(CaesuraStudio_${studio_script} PROPERTIES
            LABELS "qa;cli;studio" TIMEOUT 300 WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    endforeach()
    add_test(NAME CaesuraStudioSemantics
        COMMAND ${CMAKE_COMMAND} -E env "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE} -I -B -X utf8 ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_semantics.py)
    set_tests_properties(CaesuraStudioSemantics PROPERTIES
        LABELS "qa;cli;studio" TIMEOUT 240 WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    add_test(NAME CaesuraStudioUiTheme
        COMMAND ${CMAKE_COMMAND} -E env "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE} -I -B -X utf8 ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_ui_theme.py)
    set_tests_properties(CaesuraStudioUiTheme PROPERTIES
        LABELS "qa;cli;studio" TIMEOUT 180 WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    add_test(NAME CaesuraStudioRouteExplorer
        COMMAND ${CMAKE_COMMAND} -E env "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE} -I -B -X utf8 ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_route_explorer.py)
    set_tests_properties(CaesuraStudioRouteExplorer PROPERTIES
        LABELS "qa;cli;studio" TIMEOUT 180 WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    add_test(NAME CaesuraStudioStress
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${Python3_EXECUTABLE} -I -B ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_stress.py
    )
    set_tests_properties(CaesuraStudioStress PROPERTIES
        LABELS "qa;cli;studio"
        TIMEOUT 180
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(NAME CaesuraStudioKsnImport
        COMMAND ${Python3_EXECUTABLE} -I -B -X utf8 "${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_ksn.py")
    set_tests_properties(CaesuraStudioKsnImport PROPERTIES
        LABELS "qa;cli;studio;package" TIMEOUT 120 WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    add_test(NAME CaesuraStudioProjectCreate
        COMMAND ${Python3_EXECUTABLE} -I -B -X utf8 "${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_project_create.py")
    set_tests_properties(CaesuraStudioProjectCreate PROPERTIES
        LABELS "qa;cli;studio;package"
        TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    add_test(NAME CaesuraStudioExportStage
        COMMAND ${Python3_EXECUTABLE} "${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_export_stage.py")
    set_tests_properties(CaesuraStudioExportStage PROPERTIES
        LABELS "qa;cli;studio;package"
        TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )

    if(TARGET CaesuraPlayer)
        add_test(NAME CaesuraApplePlayerBundle
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_SOURCE_DIR}/scripts/verify_apple_player.py"
                    --platform macos "$<TARGET_BUNDLE_DIR:CaesuraPlayer>")
        set_tests_properties(CaesuraApplePlayerBundle PROPERTIES LABELS "qa;package;apple")
    endif()

    # Filesystem/protocol contract tests are separate from final package
    # runtime acceptance. Host Lua and generator are explicitly this build's.
    foreach(_package_contract release_package_contract native_package_contract studio_packaging_driver
                              package_runtime web_package_contract package_build_metadata
                              package_validation_runner native_package_runtime
                              web_package_runtime package_containers appimage_build_contract ci_package_lane
                              package_runtime_install macos_runtime_install macos_openssl_metadata
                              macos_runtime_coordinator macos_finder_bundle macos_finder_layout macos_app_smoke
                              apple_player android_package_contract android_validation android_output_copy)
        add_test(
            NAME CaesuraPackage_${_package_contract}
            COMMAND ${CMAKE_COMMAND} -E env
                    "CAESURA_TEST_LUA=$<TARGET_FILE:lua_cli>"
                    "CAESURA_TEST_CMAKE_GENERATOR=${CMAKE_GENERATOR}"
                    "CAESURA_TEST_CMAKE_INSTANCE=${CMAKE_GENERATOR_INSTANCE}"
                    "CAESURA_TEST_CMAKE_MAKE_PROGRAM=${CMAKE_MAKE_PROGRAM}"
                    ${Python3_EXECUTABLE}
                    ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_${_package_contract}.py
        )
        set_tests_properties(CaesuraPackage_${_package_contract} PROPERTIES
            LABELS "qa;package;validation"
            TIMEOUT 240
            WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
        )
    endforeach()

    # The Android driver suite exercises many real owned Python subprocesses;
    # it does not run a compiler, Gradle or an Android device.
    set_tests_properties(CaesuraPackage_android_validation PROPERTIES TIMEOUT 600)

    # Hosted metadata, byte transfer and policy contracts do not themselves
    # authenticate a CI run; the dry-run controller performs that separately.
    foreach(_release_contract release_inputs package_bundle execution_bundle
                              release_artifact_download release_aggregate release_policy
                              ci_execution_lane ci_release_gate pages_artifact platform_evidence)
        add_test(NAME CaesuraRelease_${_release_contract}
            COMMAND ${Python3_EXECUTABLE}
                    ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_${_release_contract}.py)
        set_tests_properties(CaesuraRelease_${_release_contract} PROPERTIES
            LABELS "qa;release;validation"
            TIMEOUT 240
            WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    endforeach()

    add_test(NAME CaesuraBenchmark_compare_contract
        COMMAND ${Python3_EXECUTABLE} -B
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_compare_benchmarks.py)
    add_test(NAME CaesuraSoak_quiet_contract
        COMMAND ${Python3_EXECUTABLE} -B
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_engine_soak_contract.py)
    set_tests_properties(CaesuraSoak_quiet_contract PROPERTIES
        LABELS "qa;performance;validation" TIMEOUT 60
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    add_test(NAME CaesuraSoak_trace_contract
        COMMAND ${Python3_EXECUTABLE} -B
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_engine_soak_trace.py)
    set_tests_properties(CaesuraSoak_trace_contract PROPERTIES
        LABELS "qa;performance;validation" TIMEOUT 60
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    add_test(NAME CaesuraSoak_driver_contract
        COMMAND ${Python3_EXECUTABLE} -B
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_engine_soak_driver.py)
    set_tests_properties(CaesuraSoak_driver_contract PROPERTIES
        LABELS "qa;performance;validation" TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    add_test(NAME CaesuraBenchmark_compiled_sampler
        COMMAND ${Python3_EXECUTABLE} -B
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_cpu_benchmark_sampler.py
                --binary $<TARGET_FILE:CaesuraTests>)
    set_tests_properties(CaesuraBenchmark_compare_contract CaesuraBenchmark_compiled_sampler
        PROPERTIES LABELS "qa;performance;validation" TIMEOUT 240
                   WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")

    find_program(CAESURA_NODE_PROGRAM node)
    if(CAESURA_REQUIRE_TEST_PREREQUISITES AND NOT CAESURA_NODE_PROGRAM)
        message(FATAL_ERROR "Complete validation requires Node 22+ for package probe contracts")
    endif()
    if(CAESURA_NODE_PROGRAM)
        set_tests_properties(CaesuraPackage_studio_packaging_driver PROPERTIES
            ENVIRONMENT "CAESURA_TEST_NODE=${CAESURA_NODE_PROGRAM}")
        add_test(NAME CaesuraStudioPlayerUpdate
            COMMAND ${Python3_EXECUTABLE} -I -B -X utf8 ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_studio_player_update.py
                    --node "${CAESURA_NODE_PROGRAM}")
        set_tests_properties(CaesuraStudioPlayerUpdate PROPERTIES
            LABELS "qa;package;studio" TIMEOUT 240 WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
        add_test(NAME CaesuraPackage_web_probe
            COMMAND ${CAESURA_NODE_PROGRAM} --test
                    ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_web_package_probe.mjs)
        set_tests_properties(CaesuraPackage_web_probe PROPERTIES
            LABELS "qa;package;validation;web"
            TIMEOUT 240
            WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}")
    endif()

    # Web package gate (t144 design A): contract tests for
    # scripts/verify_web_package.sh against a synthetic dist/<game>/ tree.
    # SKIP_RETURN_CODE 77 when bash or node is missing from the host.
    add_test(
        NAME CaesuraVerifyWebPackage
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_verify_web_package.py
    )
    set_tests_properties(CaesuraVerifyWebPackage PROPERTIES
        LABELS "qa;web;package"
        SKIP_RETURN_CODE 77
        TIMEOUT 600
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    # Web package gate (t144 design C): browser resolution contract of
    # scripts/web_browser_smoke.mjs (--print-browser; no browser is launched).
    # SKIP_RETURN_CODE 77 when node is missing from the host.
    add_test(
        NAME CaesuraSmokeBrowserResolve
        COMMAND ${Python3_EXECUTABLE}
                ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_smoke_browser_resolve.py
    )
    set_tests_properties(CaesuraSmokeBrowserResolve PROPERTIES
        LABELS "qa;web;smoke"
        SKIP_RETURN_CODE 77
        TIMEOUT 120
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
endif()

# Golden Project regression gate (tests/projects/golden_vn): static ks_check
# contracts plus headless route / cross-scene flag assertions via
# scripts/verify_golden_vn.sh. Fixture and driver are fully tracked; the
# interpreter is this build's lua_cli target. A missing product is a failure.
if(WIN32)
    # System32/bash.exe starts WSL. It cannot open a native drive path
    # passed by CTest and may silently launch an unrelated distribution.
    find_package(Git QUIET)
    set(_bash_locations "$ENV{ProgramFiles}/Git/bin" "$ENV{LOCALAPPDATA}/Programs/Git/bin")
    if(Git_FOUND)
        get_filename_component(_git_bin "${GIT_EXECUTABLE}" DIRECTORY)
        list(PREPEND _bash_locations "${_git_bin}/../bin")
    endif()
    file(TO_CMAKE_PATH "$ENV{SystemRoot}" _windows)
    string(TOLOWER "${_windows}/system32/bash.exe" _wsl_launcher)
    string(TOLOWER "${CAESURA_BASH_PROGRAM}" _cached_bash)
    if(_cached_bash STREQUAL _wsl_launcher)
        unset(CAESURA_BASH_PROGRAM CACHE)
    endif()
    find_program(CAESURA_BASH_PROGRAM NAMES bash HINTS ${_bash_locations})
    string(TOLOWER "${CAESURA_BASH_PROGRAM}" _selected_bash)
    if(_selected_bash STREQUAL _wsl_launcher)
        set(CAESURA_BASH_PROGRAM CAESURA_BASH_PROGRAM-NOTFOUND)
    endif()
else()
    find_program(CAESURA_BASH_PROGRAM bash)
endif()
if(CAESURA_REQUIRE_TEST_PREREQUISITES AND NOT CAESURA_BASH_PROGRAM)
    message(FATAL_ERROR "Golden VN validation requires Bash. On Windows, set CAESURA_BASH_PROGRAM to Git for Windows bin/bash.exe.")
endif()
if(CAESURA_BASH_PROGRAM)
    add_test(
        NAME CaesuraGoldenVn
        COMMAND ${CMAKE_COMMAND} -E env
                "CAESURA_LUA=$<TARGET_FILE:lua_cli>"
                ${CAESURA_BASH_PROGRAM}
                ${CMAKE_SOURCE_DIR}/scripts/verify_golden_vn.sh
    )
    set_tests_properties(CaesuraGoldenVn PROPERTIES
        LABELS "qa;golden;lua;regression"
        RUN_SERIAL TRUE
        TIMEOUT 900
        WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    )
    if(Python3_Interpreter_FOUND)
        add_test(
            NAME CaesuraValidationOutputPaths
            COMMAND ${Python3_EXECUTABLE}
                    ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_validation_output_paths.py
                    --bash ${CAESURA_BASH_PROGRAM}
        )
        set_tests_properties(CaesuraValidationOutputPaths PROPERTIES
            LABELS "qa;validation;cli;golden"
            TIMEOUT 180
            WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
        )
    endif()

endif()

if(WIN32 AND MSVC AND CAESURA_LIVE2D AND TARGET Live2DCubismCore
        AND Python3_Interpreter_FOUND AND CMAKE_GENERATOR MATCHES "^Visual Studio ")
    add_test(NAME CaesuraCubismRuntimeLibrary
        COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/scripts/test_cubism_runtime_library.py
            --existing-build "${CMAKE_BINARY_DIR}" --configuration "$<CONFIG>"
            --cmake "${CMAKE_COMMAND}"
            --helper "${CMAKE_SOURCE_DIR}/cmake/CaesuraCubismRuntime.cmake"
            --core-dir "${CUBISM_CORE_DIR}"
            --work-root "${CMAKE_BINARY_DIR}/crt"
            --generator "${CMAKE_GENERATOR}"
            --generator-instance "${CMAKE_GENERATOR_INSTANCE}")
    set_tests_properties(CaesuraCubismRuntimeLibrary PROPERTIES
        LABELS "live2d;cmake;validation"
        RUN_SERIAL TRUE
        TIMEOUT 720
        PASS_REGULAR_EXPRESSION "ALL CUBISM CRT CONFIGURATION TESTS PASSED")
endif()

# Always refresh runtime fixtures when CaesuraTests is built, including when
# only Lua/demo/assets changed and the C++ executable does not relink.
add_custom_target(CaesuraTestAssets
    COMMAND ${CMAKE_COMMAND} -P "${CMAKE_CURRENT_BINARY_DIR}/sync_caesura_test_assets_$<CONFIG>.cmake"
    COMMENT "Synchronizing test runtime fixtures..."
    VERBATIM
)
add_dependencies(CaesuraTests CaesuraTestAssets)
# Both targets write application runtime fixtures. Finish the executable's
# post-build copies before the fixture target replaces those directories.
add_dependencies(CaesuraTestAssets CaesuraAmeKAG)

# CaesuraTests links production modules, including the SDL-backed platform
# implementation. Keep the runtime beside the fresh test binary instead of
# relying on a DLL left behind by another build directory.
if(TARGET SDL3::SDL3 AND NOT CMAKE_SYSTEM_NAME STREQUAL "iOS")
    get_target_property(_sdl3_tests_type SDL3::SDL3 TYPE)
    if(_sdl3_tests_type MATCHES "SHARED_LIBRARY|STATIC_LIBRARY|MODULE_LIBRARY")
        add_custom_command(TARGET CaesuraTests POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "$<TARGET_FILE:SDL3::SDL3>"
                "$<TARGET_FILE_DIR:CaesuraTests>/$<TARGET_FILE_NAME:SDL3::SDL3>"
            COMMENT "Copying SDL3 runtime to test output directory..."
            VERBATIM
        )
    endif()
endif()
# Copy FFmpeg DLLs to test output so VideoPlayer can load them
if(CAESURA_FFMPEG_FOUND AND WIN32)
add_custom_command(TARGET CaesuraTests POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_directory
        "${FFMPEG_BIN_DIR}"
        "$<TARGET_FILE_DIR:CaesuraTests>"
        COMMENT "Copying FFmpeg DLLs to test output directory..."
    )
endif()

# Copy the Steamworks runtime DLL to test output so CaesuraTests (which links
# caesura_steam) can start at all; mirrors the root steam_api64.dll handling
# and the SDL3-runtime-beside-tests rule above.
if(CAESURA_HAS_STEAM AND WIN32)
    get_filename_component(STEAM_SDK_BIN_DIR "${STEAM_LIBRARY}" DIRECTORY)
    add_custom_command(TARGET CaesuraTests POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "${STEAM_SDK_BIN_DIR}/steam_api64.dll"
        "$<TARGET_FILE_DIR:CaesuraTests>/steam_api64.dll"
        COMMENT "Copying Steamworks runtime to test output directory..."
    )
endif()
