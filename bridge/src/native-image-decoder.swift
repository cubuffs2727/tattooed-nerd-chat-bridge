import Foundation
import ImageIO
import CoreGraphics
import CryptoKit

func fail() -> Never { exit(1) }
let maximum = 2 * 1024 * 1024
var bytes = Data()
while bytes.count <= maximum {
    let chunk = FileHandle.standardInput.readData(ofLength: min(65536, maximum + 1 - bytes.count))
    if chunk.isEmpty { break }
    bytes.append(chunk)
}
guard bytes.count >= 4, bytes.count <= maximum,
      bytes[0] == 0xff, bytes[1] == 0xd8,
      bytes[bytes.count - 2] == 0xff, bytes[bytes.count - 1] == 0xd9,
      let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
      CGImageSourceGetCount(source) == 1,
      (CGImageSourceGetType(source) as String?) == "public.jpeg",
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString:Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int,
      let height = properties[kCGImagePropertyPixelHeight] as? Int,
      width > 0, height > 0, width <= 4096, height <= 4096, width * height <= 16_000_000,
      (properties[kCGImagePropertyOrientation] as? Int ?? 1) == 1,
      let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary),
      image.width == width, image.height == height,
      image.bitsPerComponent == 8,
      CGImageSourceGetStatus(source) == .statusComplete,
      CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
      let space = CGColorSpace(name: CGColorSpace.sRGB) else { fail() }
var rgba = Data(count: width * height * 4)
let okay = rgba.withUnsafeMutableBytes { memory -> Bool in
    guard let context = CGContext(data: memory.baseAddress, width: width, height: height,
        bitsPerComponent: 8, bytesPerRow: width * 4, space: space,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue) else { return false }
    context.interpolationQuality = .none
    context.setBlendMode(.copy)
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return true
}
guard okay else { fail() }
let result: [String:Any] = ["version":1,"format":"RGBA8-sRGB","width":width,"height":height,"orientation":1,
    "pixelSHA256":SHA256.hash(data: rgba).map { String(format:"%02x",$0) }.joined()]
guard let output = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) else { fail() }
FileHandle.standardOutput.write(output)
