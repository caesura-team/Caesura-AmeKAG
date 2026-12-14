// Invoked only by macos_app_smoke.py on the previously inspected, private app.
// Launch Services owns the application. Keep its returned instance rather than
// searching for other processes, and never interpret helper exit as app exit.
import AppKit
import CoreGraphics
import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func waitUntil(_ deadline: TimeInterval, _ done: () -> Bool) -> Bool {
    // NSRunningApplication updates its properties at main run-loop boundaries.
    while !done() {
        if ProcessInfo.processInfo.systemUptime >= deadline { return false }
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
    }
    return true
}

func visibleWindow(_ pid: pid_t) -> [String: Int]? {
    // Only record the launched process's window number and geometry. Neither
    // window names nor screen contents are required or captured.
    guard let windows = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
    ) as? [[String: Any]] else { return nil }
    for item in windows {
        guard let owner = item[kCGWindowOwnerPID as String] as? NSNumber, owner.int32Value == pid,
              let layer = item[kCGWindowLayer as String] as? NSNumber, layer.intValue == 0,
              let id = item[kCGWindowNumber as String] as? NSNumber,
              let rect = item[kCGWindowBounds as String] as? [String: NSNumber],
              let width = rect["Width"]?.intValue, width >= 320,
              let height = rect["Height"]?.intValue, height >= 180 else { continue }
        return ["window_id": id.intValue, "width": width, "height": height]
    }
    return nil
}

guard CommandLine.arguments.count == 2 else { fail("Expected an explicit application path") }
let bundle = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
let engine = bundle.appendingPathComponent("Contents/MacOS/CaesuraAmeKAG")
let identifier = "com.caesura.amekag"
let env = ProcessInfo.processInfo.environment
guard let home = env["HOME"], home == env["CFFIXED_USER_HOME"], let temp = env["TMPDIR"],
      let support = NSSearchPathForDirectoriesInDomains(.applicationSupportDirectory, .userDomainMask, true).first,
      support == home + "/Library/Application Support" else { fail("Private Foundation profile not available") }
guard bundle.pathExtension == "app", Bundle(url: bundle)?.bundleIdentifier == identifier,
      Bundle(url: bundle)?.executableURL?.resolvingSymlinksInPath().path == engine.path else {
    fail("Unexpected application identity")
}

let options = NSWorkspace.OpenConfiguration()
options.createsNewApplicationInstance = true
options.allowsRunningApplicationSubstitution = false
options.addsToRecentItems = false
options.promptsUserIfNeeded = false
options.activates = false
options.environment = ["HOME": home, "CFFIXED_USER_HOME": home, "TMPDIR": temp,
                       "CAESURA_MACOS_LAUNCH_LOG": "1",
                       "TEMP": temp, "TMP": temp, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
options.arguments = ["--frames", "120", "--audio-output", "software", "--fixed-step-ms", "16"]
let previous = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
var instance: NSRunningApplication?
var failure: String?
let start = ProcessInfo.processInfo.systemUptime
NSWorkspace.shared.openApplication(at: bundle, configuration: options) { app, error in
    DispatchQueue.main.async {
        if let app = app { instance = app }
        else { failure = error?.localizedDescription ?? "Launch Services did not return an application" }
    }
}
guard waitUntil(start + 60, { instance != nil || failure != nil }),
      let launched = instance else { fail(failure ?? "Launch Services timed out") }
let pid = launched.processIdentifier
guard pid > 0, !previous.contains(launched), launched.bundleIdentifier == identifier,
      launched.bundleURL?.resolvingSymlinksInPath().path == bundle.path,
      launched.executableURL?.resolvingSymlinksInPath().path == engine.path else {
    fail("Launch Services did not start the requested new instance")
}
var window: [String: Int]?
let terminated = waitUntil(start + 150) {
    if launched.isTerminated { return true }
    if window == nil { window = visibleWindow(pid) }
    return false
}
if !terminated {
    launched.terminate()
    if !waitUntil(ProcessInfo.processInfo.systemUptime + 5, { launched.isTerminated }) {
        launched.forceTerminate()
        _ = waitUntil(ProcessInfo.processInfo.systemUptime + 5, { launched.isTerminated })
    }
    fail("Application timeout, terminated=\(launched.isTerminated)")
}
guard let geometry = window else { fail("No visible window for the requested instance") }
var result: [String: Any] = ["bundle": bundle.path, "executable": engine.path, "identifier": identifier,
                             "pid": pid, "terminated": launched.isTerminated]
for (key, value) in geometry { result[key] = value }
let bytes = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
print("CAESURA_LAUNCH_SERVICES " + String(decoding: bytes, as: UTF8.self))
