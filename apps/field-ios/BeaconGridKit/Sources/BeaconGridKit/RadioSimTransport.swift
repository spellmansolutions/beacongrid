import Foundation

/// RadioSim transport: a WebSocket to tools/radiosim, which decides who is in range and
/// relays frames only between linked devices. Same protocol as the TypeScript client.
public final class RadioSimTransport: @unchecked Sendable {
  public enum Status: Sendable, Equatable { case connecting, open, closed }

  private struct ServerMessage: Decodable {
    var type: String
    var peerId: String?
    var from: String?
    var data: WireMessage?
    var internet: Bool?
    var incidentId: String?
    /// Where RadioSim has placed this device, in metres (absent from older servers).
    var position: Position?
  }

  private struct Position: Decodable {
    var x: Double
    var y: Double
  }

  private struct Outgoing: Encodable {
    var type = "frame"
    var to: String
    var data: WireMessage
  }

  private let node: MeshNode
  private let url: URL
  private let label: String
  private let platform: String
  private let startOnline: Bool
  private let onStatus: @Sendable (Status) -> Void
  /// Simulated uplink on/off, and the demo run every device should be in (nil before one).
  private let onEnv: @Sendable (Bool, String?) -> Void
  /// This device's RadioSim position in metres; sent with every env message that carries one
  /// (RadioSim resends it whenever the device is moved).
  private let onPosition: @Sendable (SimPosition) -> Void
  private let lock = NSLock()
  private var task: URLSessionWebSocketTask?
  private var closed = false
  private var generation = 0
  private let session = URLSession(configuration: .default)

  public init(
    node: MeshNode,
    url: URL,
    label: String,
    platform: String = "ios",
    startOnline: Bool = false,
    onStatus: @escaping @Sendable (Status) -> Void = { _ in },
    onEnv: @escaping @Sendable (Bool, String?) -> Void = { _, _ in },
    onPosition: @escaping @Sendable (SimPosition) -> Void = { _ in }
  ) {
    self.node = node
    self.url = url
    self.label = label
    self.platform = platform
    self.startOnline = startOnline
    self.onStatus = onStatus
    self.onEnv = onEnv
    self.onPosition = onPosition
  }

  public func start() { Task { await self.open() } }

  public func close() {
    lock.withLock {
      closed = true
      task?.cancel(with: .goingAway, reason: nil)
      task = nil
    }
    Task { await node.disconnectAll() }
  }

  private func open() async {
    let gen: Int? = lock.withLock {
      if closed { return nil }
      generation += 1
      return generation
    }
    guard let gen else { return }
    onStatus(.connecting)
    var comps = URLComponents(url: url.appending(path: "mesh"), resolvingAgainstBaseURL: false)!
    comps.queryItems = [
      URLQueryItem(name: "deviceId", value: node.deviceId),
      URLQueryItem(name: "role", value: node.role.rawValue),
      URLQueryItem(name: "caps", value: node.caps.rawValue),
      URLQueryItem(name: "label", value: label),
      URLQueryItem(name: "platform", value: platform),
      URLQueryItem(name: "internet", value: startOnline ? "1" : "0"),
    ]
    let t = session.webSocketTask(with: comps.url!)
    lock.withLock { task = t }
    t.resume()
    await receiveLoop(t, gen: gen)
  }

  private func send(_ msg: WireMessage, to peerId: String, via t: URLSessionWebSocketTask) {
    guard let data = try? JSONEncoder().encode(Outgoing(to: peerId, data: msg)), let text = String(data: data, encoding: .utf8) else { return }
    t.send(.string(text)) { _ in }
  }

  private func receiveLoop(_ t: URLSessionWebSocketTask, gen: Int) async {
    var opened = false
    while true {
      let message: URLSessionWebSocketTask.Message
      do {
        message = try await t.receive()
      } catch {
        break
      }
      if !opened {
        opened = true
        onStatus(.open)
      }
      let data: Data
      switch message {
      case .string(let s): data = Data(s.utf8)
      case .data(let d): data = d
      @unknown default: continue
      }
      guard let m = try? JSONDecoder().decode(ServerMessage.self, from: data) else { continue }
      switch m.type {
      case "peer_up":
        if let peer = m.peerId {
          await node.connectPeer(peer, link: PeerLink { [weak self] msg in self?.send(msg, to: peer, via: t) })
        }
      case "peer_down":
        if let peer = m.peerId { await node.disconnectPeer(peer) }
      case "frame":
        if let from = m.from, let msg = m.data { await node.receive(from: from, msg) }
      case "env":
        onEnv(m.internet ?? false, m.incidentId)
        if let p = m.position, p.x.isFinite, p.y.isFinite { onPosition(SimPosition(x: p.x, y: p.y)) }
      default: break
      }
    }
    await node.disconnectAll()
    onStatus(.closed)
    let retry = lock.withLock { !closed && generation == gen }
    if retry {
      try? await Task.sleep(for: .seconds(2))
      await open()
    }
  }
}
