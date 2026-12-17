import AppKit
import ConsoleCore
import SwiftUI

func renderWorkContextPreview(path: String, size: CGSize, client: ConsoleClient) -> Bool {
    let view = WorkContextView(client: client, hasChanges: .constant(false), isSaving: .constant(false), preview: true)
        .frame(width: size.width, height: size.height)
    let hostingView = NSHostingView(rootView: view)
    hostingView.frame = NSRect(origin: .zero, size: size)
    hostingView.layoutSubtreeIfNeeded()
    guard let bitmap = hostingView.bitmapImageRepForCachingDisplay(in: hostingView.bounds) else { return false }
    hostingView.cacheDisplay(in: hostingView.bounds, to: bitmap)
    guard let data = bitmap.representation(using: .png, properties: [:]) else { return false }
    do {
        try data.write(to: URL(fileURLWithPath: path))
        return true
    } catch { return false }
}
