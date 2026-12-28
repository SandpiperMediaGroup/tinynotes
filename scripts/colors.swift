// Four colors in the corner of the screen, for CI to record on macOS (see check-clips.py). Quits by itself.
import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let screen = NSScreen.screens[0].frame
let size = NSSize(width: 700, height: 500)
let window = NSWindow(contentRect: NSRect(x: 0, y: screen.height - size.height, width: size.width, height: size.height), styleMask: .borderless, backing: .buffered, defer: false)
window.level = .screenSaver
let view = NSView(frame: NSRect(origin: .zero, size: size))
// Not the same in any direction, so a flipped or moved picture shows.
for (color, x, y) in [(NSColor.red, 0, 1), (.green, 1, 1), (.blue, 0, 0), (.white, 1, 0)] {
    let part = NSView(frame: NSRect(x: CGFloat(x) * 350, y: CGFloat(y) * 250, width: 350, height: 250))
    part.wantsLayer = true
    part.layer?.backgroundColor = color.cgColor
    view.addSubview(part)
}
window.contentView = view
window.orderFrontRegardless()
DispatchQueue.main.asyncAfter(deadline: .now() + 600) { exit(0) }
app.run()
