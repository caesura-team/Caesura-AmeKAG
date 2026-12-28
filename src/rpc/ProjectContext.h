#pragma once
// ProjectContext.h -- single source of truth for filesystem roots in the
// editor layer (Validation-Release task book §7 "ProjectContext / Path
// resolver 收口").
//
// Rule: business code must not write "fs::current_path() / ..." to guess
// engine roots. Everything resolves through ProjectContext:
//
//   ProjectContext
//   ├── sourceRoot   (injected exe anchor > Debug-only checkout > CWD walk)
//   ├── projectRoot  (sourceRoot/projects)
//   ├── templatesRoot (sourceRoot/tools/project_templates)
//   ├── assetRoot    (sourceRoot/assets)
//   ├── buildRoot    (directory the editor executable lives in)
//   ├── outputRoot   (buildRoot/dist -- where packaging writes)
//   └── platform     (windows|linux|macos|other)
//
// Design: header-only value type; constructed once from the engine's
// environment. Kept inside src/rpc (editor-internal, not api/) so editor
// RPC may evolve freely without touching the public interface surface.

#include <filesystem>
#include <string>

namespace fs = std::filesystem;

namespace Caesura {

class ProjectContext {
public:
    // Build the context from the executable environment.
    //   exeDir: optional executable-directory anchor injected by the
    //   composition root (src/main.cpp -> EditorServer::setSourceAnchor),
    //   mirroring the webRoot SDL_GetBasePath anchoring. When non-empty it is
    //   probed first. Only Debug binaries have a checkout fallback.
    //   An empty anchor skips the executable probe.
    static ProjectContext fromEnvironment(const fs::path& exeDir = {}) {
        ProjectContext c;
        c.m_sourceRoot = discoverSourceRoot(exeDir);
        c.m_buildRoot = fs::current_path();  // exe's working directory
        c.m_platform = detectPlatform();
        return c;
    }

    fs::path sourceRoot() const { return m_sourceRoot; }
    fs::path projectRoot() const { return m_sourceRoot / "projects"; }
    fs::path templatesRoot() const { return templateDirectory(m_sourceRoot); }
    fs::path assetRoot() const { return m_sourceRoot / "assets"; }
    fs::path buildRoot() const { return m_buildRoot; }
    fs::path outputRoot() const { return m_buildRoot / "dist"; }
    const std::string& platform() const { return m_platform; }

    // Resolve a story path that is repo-relative (e.g. "demo/example_game/story.Ksn"
    // or "tests/projects/first_vn/story.ks") against the source root.
    fs::path resolveStory(const std::string& relative) const {
        return m_sourceRoot / fs::path(relative);
    }

private:
    // tools/project_templates marks an installed kit during game startup.
    // A detached build supplies the editor catalog separately, so launching
    // its engine in another game's working directory still loads that game.
    static fs::path templateDirectory(const fs::path& root) {
        const auto standard = root / "tools" / "project_templates";
        const auto development = root / "tools" / "editor_templates";
        std::error_code ec;
        if (!fs::exists(standard, ec) && !ec && fs::is_regular_file(development / "manifest.json", ec))
            return development;
        return standard;
    }

    // A candidate root is either a source checkout (tools/project_templates +
    // src) or a release package layout (tools/project_templates + scripts +
    // demo, NO src/ -- source never ships). Both map to the SAME sourceRoot so
    // Project Manager templates resolve identically in-tree and in a package.
    static bool looksLikeEngineRoot(const fs::path& p) {
        std::error_code ec;
        if (!fs::is_directory(templateDirectory(p), ec)) return false;
        if (fs::exists(p / "src", ec)) return true;                          // checkout
        return fs::exists(p / "scripts", ec) && fs::exists(p / "demo", ec);  // package
    }

    static fs::path discoverSourceRoot(const fs::path& exeDir) {
        // 1. Composition-root anchor (EXECUTABLE's own directory, injected by
        //    src/main.cpp -> EditorServer::setSourceAnchor, mirroring the
        //    webRoot SDL_GetBasePath anchoring). Three levels up covers the
        //    macOS .app/Contents/MacOS/ bundle layout that BUNDLE DESTINATION
        //    . already produces. This wins even in a developer build.
        if (!exeDir.empty()) {
            fs::path probe = exeDir;
            // Four probes = the executable's own directory plus three ascents:
            // a release package keeps the exe at the root (hit on the first
            // probe), while .app/Contents/MacOS needs all three.
            for (int i = 0; i < 4 && !probe.empty(); ++i) {
                if (looksLikeEngineRoot(probe)) return probe;
                fs::path parent = probe.parent_path();
                if (parent == probe) break;
                probe = parent;
            }
        }
        // 2. Out-of-tree development builds, including WSL and CI.
#ifdef CAESURA_DEV_SOURCE_DIR
        {
            const fs::path fromMacro(CAESURA_DEV_SOURCE_DIR);
            if (looksLikeEngineRoot(fromMacro)) return fromMacro;
        }
#endif
        // 3. Legacy: walk up from the CWD (both layouts).
        fs::path probe = fs::current_path();
        while (!probe.empty()) {
            if (looksLikeEngineRoot(probe)) return probe;
            fs::path parent = probe.parent_path();
            if (parent == probe) break;
            probe = parent;
        }
        return fs::current_path();
    }

    static std::string detectPlatform() {
#if defined(_WIN32)
        return "windows";
#elif defined(__APPLE__)
        return "macos";
#elif defined(__linux__)
        return "linux";
#else
        return "other";
#endif
    }

    fs::path m_sourceRoot;
    fs::path m_buildRoot;
    std::string m_platform;
};

} // namespace Caesura
