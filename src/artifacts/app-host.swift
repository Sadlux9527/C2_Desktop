// 成品装成的 App 的外壳（阶段 6）：一个窗口里放 WKWebView，显示 Resources/index.html（成品某一版生成的页面）。
// C2 装 App 时把这份源码编译一次（按内容哈希缓存），复制进 <名字>.app/Contents/MacOS/C2Artifact，ad-hoc 签名。
//   页面经 c2app:// 自定义协议载入（有正常的 origin，localStorage 之类能用）
//   c2.storage / c2.download 经 webkit.messageHandlers.c2app（收发 JSON 文字），见 frame-runtime.js 的 app 模式
//   数据在 ~/Library/Application Support/C2Artifacts/<成品 id>/data.json，不在 .app 里：换版本重装、删 App 都不动它
//   外部链接、window.open 交给默认浏览器；<input type=file>、alert/confirm/prompt 用系统面板
// 另外两种跑法（给安装脚本和测试用）：
//   C2Artifact --make-iconset <目录.iconset> <标题> <#rrggbb>   画图标的各个尺寸，之后 iconutil 打成 .icns
//   环境变量 C2APP_SELFTEST=<输出.json>                          载入后读写一次数据，把结果写进文件就退出
import Cocoa
import WebKit

struct AppInfo: Codable { var id: String; var title: String; var version: Int; var bundleId: String }

let DATA_MAX = 5 * 1024 * 1024

extension NSColor {
  convenience init?(hex: String) {
    var s = hex.trimmingCharacters(in: .whitespaces)
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
    self.init(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
  }
}

// ---------- 图标 ----------
func makeIconset(dir: String, title: String, hex: String) -> Int32 {
  try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
  let color = NSColor(hex: hex) ?? NSColor.systemBlue
  let light = color.blended(withFraction: 0.22, of: .white) ?? color
  let dark = color.blended(withFraction: 0.18, of: .black) ?? color
  let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
  let glyph = t.isEmpty ? "C" : String(t[t.startIndex]).uppercased()
  let sizes: [(String, Int)] = [("16x16", 16), ("16x16@2x", 32), ("32x32", 32), ("32x32@2x", 64), ("128x128", 128),
                                ("128x128@2x", 256), ("256x256", 256), ("256x256@2x", 512), ("512x512", 512), ("512x512@2x", 1024)]
  for (name, px) in sizes {
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4,
                                     hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return 1 }
    rep.size = NSSize(width: px, height: px)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let s = CGFloat(px)
    let inset = s * 100 / 1024 // macOS 图标网格：1024 里留 100 边
    let rect = NSRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset)
    let path = NSBezierPath(roundedRect: rect, xRadius: rect.width * 0.225, yRadius: rect.width * 0.225)
    NSGradient(starting: light, ending: dark)?.draw(in: path, angle: -90)
    let font = NSFont.systemFont(ofSize: rect.height * 0.52, weight: .semibold)
    let str = NSAttributedString(string: glyph, attributes: [.font: font, .foregroundColor: NSColor.white])
    let sz = str.size()
    str.draw(at: NSPoint(x: rect.midX - sz.width / 2, y: rect.midY - sz.height / 2 - rect.height * 0.01))
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]) else { return 1 }
    do { try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("icon_\(name).png")) } catch { return 1 }
  }
  return 0
}

// ---------- App ----------
@MainActor
final class Host: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, WKURLSchemeHandler {
  let info: AppInfo
  let res: URL
  let dataDir: URL
  var dataURL: URL { dataDir.appendingPathComponent("data.json") }
  var window: NSWindow!
  var web: WKWebView!
  let selftest = ProcessInfo.processInfo.environment["C2APP_SELFTEST"]
  var selftestDone = false

  init(info: AppInfo, res: URL) {
    self.info = info
    self.res = res
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    dataDir = base.appendingPathComponent("C2Artifacts").appendingPathComponent(info.id)
    super.init()
  }

  func applicationDidFinishLaunching(_ n: Notification) {
    buildMenu()
    let cfg = WKWebViewConfiguration()
    cfg.setURLSchemeHandler(self, forURLScheme: "c2app")
    cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "c2app")
    web = WKWebView(frame: .zero, configuration: cfg)
    web.navigationDelegate = self
    web.uiDelegate = self
    if #available(macOS 13.3, *) { web.isInspectable = true }
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 720),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = info.title
    window.contentView = web
    window.minSize = NSSize(width: 360, height: 260)
    window.center()
    window.setFrameAutosaveName("C2ArtifactMain") // 有存过的位置就用存过的
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    web.load(URLRequest(url: URL(string: "c2app://app/index.html")!))
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

  // ---- 菜单 ----
  func buildMenu() {
    let main = NSMenu()
    func add(_ m: NSMenu, _ t: String, _ sel: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) {
      let i = NSMenuItem(title: t, action: sel, keyEquivalent: key)
      i.keyEquivalentModifierMask = mods
      i.target = target
      m.addItem(i)
    }
    let appM = NSMenu(title: info.title)
    add(appM, "关于 \(info.title)", #selector(NSApplication.orderFrontStandardAboutPanel(_:)))
    appM.addItem(.separator())
    add(appM, "隐藏 \(info.title)", #selector(NSApplication.hide(_:)), "h")
    add(appM, "隐藏其他", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
    add(appM, "全部显示", #selector(NSApplication.unhideAllApplications(_:)))
    appM.addItem(.separator())
    add(appM, "退出 \(info.title)", #selector(NSApplication.terminate(_:)), "q")
    let editM = NSMenu(title: "编辑")
    add(editM, "撤销", Selector(("undo:")), "z")
    add(editM, "重做", Selector(("redo:")), "z", [.command, .shift])
    editM.addItem(.separator())
    add(editM, "剪切", #selector(NSText.cut(_:)), "x")
    add(editM, "拷贝", #selector(NSText.copy(_:)), "c")
    add(editM, "粘贴", #selector(NSText.paste(_:)), "v")
    add(editM, "全选", #selector(NSText.selectAll(_:)), "a")
    let viewM = NSMenu(title: "显示")
    add(viewM, "重新载入", #selector(reloadPage(_:)), "r", target: self)
    add(viewM, "打开数据所在文件夹", #selector(revealData(_:)), target: self)
    let winM = NSMenu(title: "窗口")
    add(winM, "最小化", #selector(NSWindow.performMiniaturize(_:)), "m")
    add(winM, "关闭", #selector(NSWindow.performClose(_:)), "w")
    for m in [appM, editM, viewM, winM] {
      let top = NSMenuItem(title: m.title, action: nil, keyEquivalent: "")
      top.submenu = m
      main.addItem(top)
    }
    NSApp.mainMenu = main
    NSApp.windowsMenu = winM
  }
  @objc func reloadPage(_ s: Any?) { web.reload() }
  @objc func revealData(_ s: Any?) {
    try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
    NSWorkspace.shared.activateFileViewerSelecting([FileManager.default.fileExists(atPath: dataURL.path) ? dataURL : dataDir])
  }

  // ---- c2app:// ----
  func webView(_ w: WKWebView, start task: WKURLSchemeTask) {
    guard let url = task.request.url else { return }
    let p = url.path
    guard p == "/" || p == "/index.html" || p.isEmpty, let data = try? Data(contentsOf: res.appendingPathComponent("index.html")) else {
      task.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
      return
    }
    let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                            headerFields: ["Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"])!
    task.didReceive(r)
    task.didReceive(data)
    task.didFinish()
  }
  func webView(_ w: WKWebView, stop task: WKURLSchemeTask) {}

  // ---- 数据 ----
  func readData() -> [String: Any] {
    guard let d = try? Data(contentsOf: dataURL), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [:] }
    return o
  }
  func writeData(_ o: [String: Any]) throws {
    let d = try JSONSerialization.data(withJSONObject: o, options: [.fragmentsAllowed])
    if d.count > DATA_MAX {
      throw NSError(domain: "C2Artifact", code: 1, userInfo: [NSLocalizedDescriptionKey: String(format: "成品数据超过 5 MB（%.1f MB），没存", Double(d.count) / 1048576)])
    }
    try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
    try d.write(to: dataURL, options: .atomic)
  }

  func json(_ o: [String: Any]) -> String {
    guard let d = try? JSONSerialization.data(withJSONObject: o, options: [.fragmentsAllowed]) else { return "{\"error\":\"回复转不成 JSON\"}" }
    return String(decoding: d, as: UTF8.self)
  }

  func userContentController(_ uc: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    guard let s = message.body as? String, let m = (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any],
          let type = m["type"] as? String else {
      replyHandler(json(["error": "消息格式不对"]), nil)
      return
    }
    switch type {
    case "storage.get":
      guard let key = m["key"] as? String else { replyHandler(json(["error": "缺 key"]), nil); return }
      replyHandler(json(["value": readData()[key] ?? NSNull()]), nil)
    case "storage.set":
      guard let key = m["key"] as? String else { replyHandler(json(["error": "缺 key"]), nil); return }
      var o = readData()
      if let v = m["value"], !(v is NSNull) { o[key] = v } else { o.removeValue(forKey: key) }
      do { try writeData(o); replyHandler(json(["value": NSNull()]), nil) }
      catch { replyHandler(json(["error": error.localizedDescription]), nil) }
    case "download":
      let name = (m["name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "download"
      var bytes: Data
      if let t = m["text"] as? String { bytes = Data(t.utf8) }
      else if let b = m["b64"] as? String, let d = Data(base64Encoded: b) { bytes = d }
      else { replyHandler(json(["error": "没有要存的内容"]), nil); return }
      let panel = NSSavePanel()
      panel.nameFieldStringValue = name
      panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
      panel.beginSheetModal(for: window) { r in
        guard r == .OK, let url = panel.url else { replyHandler(self.json(["value": ["cancelled": true]]), nil); return }
        do { try bytes.write(to: url, options: .atomic); replyHandler(self.json(["value": ["path": url.path]]), nil) }
        catch { replyHandler(self.json(["error": error.localizedDescription]), nil) }
        bytes = Data()
      }
    default:
      replyHandler(json(["error": "不认识的消息：\(type)"]), nil)
    }
  }

  // ---- 跳转：自己的页面留在窗口里，外部链接交给默认浏览器 ----
  static let external: Set<String> = ["http", "https", "mailto", "tel"]
  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
    guard let url = a.request.url else { decisionHandler(.cancel); return }
    let scheme = url.scheme?.lowercased() ?? ""
    if scheme == "c2app" || scheme == "about" || scheme == "blob" || scheme == "data" { decisionHandler(.allow); return }
    let main = a.targetFrame?.isMainFrame ?? true
    if main || a.navigationType == .linkActivated {
      if Host.external.contains(scheme) { NSWorkspace.shared.open(url) }
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow) // 页面里嵌的 iframe
  }

  func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
    if let u = a.request.url, Host.external.contains(u.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(u) }
    return nil
  }

  func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = p.allowsMultipleSelection
    panel.canChooseDirectories = p.allowsDirectories
    panel.canChooseFiles = true
    panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
  }

  func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage msg: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) {
    let a = NSAlert()
    a.messageText = msg
    a.addButton(withTitle: "好")
    a.beginSheetModal(for: window) { _ in completionHandler() }
  }
  func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage msg: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
    let a = NSAlert()
    a.messageText = msg
    a.addButton(withTitle: "好")
    a.addButton(withTitle: "取消")
    a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn) }
  }
  func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (String?) -> Void) {
    let a = NSAlert()
    a.messageText = prompt
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
    field.stringValue = defaultText ?? ""
    a.accessoryView = field
    a.addButton(withTitle: "好")
    a.addButton(withTitle: "取消")
    a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn ? field.stringValue : nil) }
  }

  // ---- 自测（安装脚本和测试用）----
  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    guard let out = selftest, !selftestDone else { return }
    selftestDone = true
    let js = """
    for (let i = 0; i < 40 && !window.c2; i++) await new Promise(r => setTimeout(r, 50));
    await new Promise(r => setTimeout(r, 600));
    const r = { app: !!(window.c2 && window.c2.app), standalone: !!(window.c2 && window.c2.standalone), title: document.title, origin: location.origin };
    r.before = await c2.storage.get('selftest');
    const n = ((r.before && r.before.n) || 0) + 1;
    await c2.storage.set('selftest', { n, at: Date.now() });
    r.after = await c2.storage.get('selftest');
    r.sheet = window.c2sheet ? { rows: c2sheet.model().rows.length, base: c2sheet.model().base, dirty: c2sheet.dirty(), cols: c2sheet.model().cols } : null;
    try { r.big = await c2.storage.set('selftest.big', 'x'.repeat(6 * 1024 * 1024)).then(() => 'saved', e => 'rejected: ' + e.message); } catch (e) { r.big = 'threw ' + e; }
    return JSON.stringify(r);
    """
    web.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { res in
      var o: [String: Any] = ["bundleId": Bundle.main.bundleIdentifier ?? "", "bundlePath": Bundle.main.bundlePath,
                              "dataPath": self.dataURL.path, "id": self.info.id, "version": self.info.version, "title": self.info.title]
      switch res {
      case .success(let v): o["page"] = (v as? String) ?? ""
      case .failure(let e): o["error"] = e.localizedDescription
      }
      if let d = try? JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted]) { try? d.write(to: URL(fileURLWithPath: out)) }
      NSApp.terminate(nil)
    }
  }
}

// ---------- 入口 ----------
let argv = CommandLine.arguments
if argv.count >= 5 && argv[1] == "--make-iconset" {
  exit(makeIconset(dir: argv[2], title: argv[3], hex: argv[4]))
}
guard let res = Bundle.main.resourceURL,
      let raw = try? Data(contentsOf: res.appendingPathComponent("app.json")),
      let info = try? JSONDecoder().decode(AppInfo.self, from: raw) else {
  FileHandle.standardError.write(Data("C2Artifact：缺 Resources/app.json，这个 App 不完整，请在 C2 里重新安装\n".utf8))
  exit(1)
}
let app = NSApplication.shared
let host = MainActor.assumeIsolated { Host(info: info, res: res) }
app.delegate = host
app.setActivationPolicy(.regular)
app.run()
