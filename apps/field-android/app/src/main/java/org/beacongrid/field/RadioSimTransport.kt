package org.beacongrid.field

import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.beacongrid.mesh.Json
import org.beacongrid.mesh.MeshNode
import org.beacongrid.mesh.WireMessage
import org.beacongrid.mesh.toJsonString

/**
 * RadioSim transport: a WebSocket to tools/radiosim, which decides who is in range and relays
 * frames only between linked devices. Same protocol as the TypeScript and Swift clients.
 * OkHttp delivers messages one at a time on its reader thread, so frames reach the node in order.
 */
class RadioSimTransport(
  private val node: MeshNode,
  private val url: String,
  private val label: String,
  private val onStatus: (Status) -> Unit,
  /**
   * Simulated uplink on/off, the demo run every device should be in (null before one), and this
   * device's position in RadioSim in metres (x east, y south; null from an older RadioSim).
   * Resent whenever the device is moved in RadioSim.
   */
  private val onEnv: (Boolean, String?, Pair<Double, Double>?) -> Unit,
) {
  enum class Status { CONNECTING, OPEN, CLOSED }

  private val client = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build()
  private val scheduler = Executors.newSingleThreadScheduledExecutor()
  @Volatile private var socket: WebSocket? = null
  @Volatile private var closed = false

  fun start() = open()

  fun close() {
    closed = true
    socket?.close(1000, "bye")
    socket = null
    node.disconnectAll()
  }

  private fun open() {
    if (closed) return
    onStatus(Status.CONNECTING)
    val http = url.replaceFirst("ws://", "http://").replaceFirst("wss://", "https://").trimEnd('/')
    val target = "$http/mesh".toHttpUrl().newBuilder()
      .addQueryParameter("deviceId", node.deviceId)
      .addQueryParameter("role", node.role)
      .addQueryParameter("caps", node.caps)
      .addQueryParameter("label", label)
      .addQueryParameter("platform", "android")
      .addQueryParameter("internet", "0")
      .build()
    socket = client.newWebSocket(Request.Builder().url(target).build(), Listener())
  }

  private inner class Listener : WebSocketListener() {
    override fun onOpen(webSocket: WebSocket, response: Response) = onStatus(Status.OPEN)

    override fun onMessage(webSocket: WebSocket, text: String) {
      val m = runCatching { Json.parse(text) }.getOrNull() ?: return
      when (m["type"]?.string) {
        "peer_up" -> {
          val peer = m["peerId"]?.string ?: return
          node.connectPeer(peer) { msg ->
            webSocket.send(Json.obj("type" to Json.of("frame"), "to" to Json.of(peer), "data" to msg.toJson()).toJsonString())
          }
        }
        "peer_down" -> m["peerId"]?.string?.let { node.disconnectPeer(it) }
        "frame" -> {
          val from = m["from"]?.string ?: return
          val msg = WireMessage.fromJson(m["data"] ?: return) ?: return
          node.receive(from, msg)
        }
        "env" -> {
          val pos = m["position"]
          val x = pos?.get("x")?.number
          val y = pos?.get("y")?.number
          onEnv(m["internet"]?.bool == true, m["incidentId"]?.string, if (x != null && y != null) x to y else null)
        }
      }
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = dropped(webSocket)
    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = dropped(webSocket)

    private fun dropped(webSocket: WebSocket) {
      if (socket !== webSocket && socket != null) return
      node.disconnectAll()
      onStatus(Status.CLOSED)
      if (!closed) scheduler.schedule({ open() }, 2, TimeUnit.SECONDS)
    }
  }
}
