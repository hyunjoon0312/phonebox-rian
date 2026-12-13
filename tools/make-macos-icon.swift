// From the repository root: swift tools/make-macos-icon.swift [output.icns]
// Use the same opaque, full-bleed artwork as iOS. macOS needs an inset rounded tile.
import AppKit
import ImageIO
import UniformTypeIdentifiers

let source = URL(fileURLWithPath: "ios/PhoneBox/PhoneBox/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png")
let data = CGImageSourceCreateWithURL(source as CFURL, nil)!
let master = CGImageSourceCreateImageAtIndex(data, 0, nil)!
precondition(master.width == 1024 && master.height == 1024)

func render(pixels: Int) -> CGImage {
    let ctx = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.interpolationQuality = .high
    ctx.scaleBy(x: CGFloat(pixels) / 1024, y: CGFloat(pixels) / 1024)
    let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
    ctx.addPath(CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil))
    ctx.clip()
    ctx.draw(master, in: tile)
    return ctx.makeImage()!
}

func writePNG(_ image: CGImage, to path: String) {
    let destination = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { fatalError("could not write \(path)") }
}

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "packaging/macos/PhoneBox.icns"
let iconset = NSTemporaryDirectory() + "PhoneBox-\(ProcessInfo.processInfo.processIdentifier).iconset"
try FileManager.default.createDirectory(atPath: iconset, withIntermediateDirectories: true)
for (name, pixels) in [("icon_16x16", 16), ("icon_16x16@2x", 32), ("icon_32x32", 32), ("icon_32x32@2x", 64),
                       ("icon_128x128", 128), ("icon_128x128@2x", 256), ("icon_256x256", 256), ("icon_256x256@2x", 512),
                       ("icon_512x512", 512), ("icon_512x512@2x", 1024)] {
    writePNG(render(pixels: pixels), to: "\(iconset)/\(name).png")
}
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
tool.arguments = ["-c", "icns", iconset, "-o", out]
try tool.run()
tool.waitUntilExit()
try? FileManager.default.removeItem(atPath: iconset)
guard tool.terminationStatus == 0 else { fatalError("iconutil failed") }
print("wrote \(out)")
