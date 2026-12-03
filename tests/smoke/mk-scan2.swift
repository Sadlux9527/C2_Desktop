// scan2.pdf：两页都是图片。第 1 页是 text.png，第 2 页的字画在已知位置，用来核对行框
import AppKit
let W = 1190, H = 1684
let bm = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
bm.setFillColor(NSColor.white.cgColor); bm.fill(CGRect(x: 0, y: 0, width: W, height: H))
let font = NSFont(name: "PingFang SC", size: 56)!
for (s, x, top) in [("第二页右下角的字", 600.0, 1400.0), ("SECOND PAGE 42", 120.0, 800.0)] {
  let line = CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: NSColor.black]))
  let b = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
  bm.textPosition = CGPoint(x: x - b.minX, y: Double(H) - top - b.maxY); CTLineDraw(line, bm)
  print(s, [x / Double(W), top / Double(H), b.width / Double(W), b.height / Double(H)].map { ($0 * 1000).rounded() / 1000 })
}
let p1 = NSBitmapImageRep(data: try! Data(contentsOf: URL(fileURLWithPath: "text.png")))!.cgImage!
var box = CGRect(x: 0, y: 0, width: 595, height: 842)
let pdf = CGContext(URL(fileURLWithPath: "scan2.pdf") as CFURL, mediaBox: &box, nil)!
for i in [p1, bm.makeImage()!] { pdf.beginPDFPage(nil); pdf.draw(i, in: box); pdf.endPDFPage() }
pdf.closePDF()
