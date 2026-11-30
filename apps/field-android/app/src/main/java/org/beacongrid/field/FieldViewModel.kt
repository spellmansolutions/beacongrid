@file:OptIn(com.google.firebase.ai.type.PublicPreviewAPI::class)

package org.beacongrid.field

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.os.BatteryManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.google.firebase.ai.ondevice.DownloadStatus
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlin.random.Random
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.beacongrid.mesh.AiOutput
import org.beacongrid.mesh.BroadcastView
import org.beacongrid.mesh.ChatAi
import org.beacongrid.mesh.DeliveryState
import org.beacongrid.mesh.FieldChecks
import org.beacongrid.mesh.FieldObservation
import org.beacongrid.mesh.FieldTask
import org.beacongrid.mesh.FileStore
import org.beacongrid.mesh.GeoPoint
import org.beacongrid.mesh.IncidentView
import org.beacongrid.mesh.Json
import org.beacongrid.mesh.MeshEvent
import org.beacongrid.mesh.MeshNode
import org.beacongrid.mesh.MessageView
import org.beacongrid.mesh.PeerInfo
import org.beacongrid.mesh.MAX_DEVICE_NAME
import org.beacongrid.mesh.cleanDeviceName
import org.beacongrid.mesh.deliveryState
import org.beacongrid.mesh.deviceLabel
import org.beacongrid.mesh.projectIncident
import org.beacongrid.mesh.isoTimestamp
import org.beacongrid.mesh.ulid
import org.beacongrid.mesh.EventSigner
import org.beacongrid.mesh.EventEnvelope
import org.beacongrid.mesh.RollCallView
import org.beacongrid.mesh.Team
import org.beacongrid.mesh.simDistance
import org.beacongrid.mesh.simLocation
import org.beacongrid.mesh.toJson
import org.beacongrid.mesh.SOS_REASONS
import org.beacongrid.mesh.SosView
import org.beacongrid.mesh.CommentView
import org.beacongrid.mesh.MAX_COMMENT
import org.beacongrid.mesh.MAX_PLACE_TEXT
import org.beacongrid.mesh.MAX_PLACE_TITLE
import org.beacongrid.mesh.MessageLocation
import org.beacongrid.mesh.PLACE_KINDS
import org.beacongrid.mesh.PLACE_PRIORITIES
import org.beacongrid.mesh.PlaceFilter
import org.beacongrid.mesh.PlaceHit
import org.beacongrid.mesh.PlaceView
import org.beacongrid.mesh.TASK_OUTCOMES
import org.beacongrid.mesh.commentKey
import org.beacongrid.mesh.filterPlaces

sealed interface AiState {
  data object Working : AiState
  data class Waiting(val reason: String) : AiState
  data class Failed(val message: String) : AiState
}

data class LogLine(val at: Instant, val text: String)

/** A report the responder tapped Save on, not yet sealed into the journal. [jpeg] is already downscaled. */
data class Draft(val note: String, val personRelated: Boolean, val jpeg: ByteArray?, val lat: Double, val lon: Double, val reportBack: ReportBack? = null)

/**
 * A task's report-back riding on a report: once the report is sealed, task.status follows with
 * the outcome. [followsUp] is the task's first cited report, if any; [note] is what the responder typed.
 */
data class ReportBack(val taskId: String, val outcome: String, val note: String, val followsUp: String?, val citedIds: List<String>) {
  /** The report's statement: "Report-back (cleared): Moved the tree". */
  val statement: String get() = "${prefix(outcome)}$note".trim()

  companion object {
    fun prefix(outcome: String) = "Report-back ($outcome): "
    /** "unreachable" means the task could not be done; every other outcome is done. */
    fun status(outcome: String) = if (outcome == "unreachable") "unable" else "done"
  }
}

/** A comment the responder tapped Check and send on, not yet sealed. */
data class CommentDraft(val targetType: String, val targetId: String, val text: String, val personRelated: Boolean, val jpeg: ByteArray?) {
  val key: String get() = commentKey(targetType, targetId)
}

/** The pre-send check on a comment (the same check as chat messages). */
sealed interface CommentCheckState {
  val draft: CommentDraft
  data class Checking(override val draft: CommentDraft, val onDevice: Boolean) : CommentCheckState
  data class Review(override val draft: CommentDraft, val result: FieldChecks.PreSendResult) : CommentCheckState
}

/** The pre-send check between Save and the journal. */
sealed interface PreSendState {
  val draft: Draft
  data class Checking(override val draft: Draft, val onDevice: Boolean) : PreSendState
  data class Review(override val draft: Draft, val result: FieldChecks.PreSendResult) : PreSendState
}

/** A chat message the responder tapped Check and send on, not yet sealed. [to] null = everyone. */
data class ChatDraft(
  val text: String,
  val to: String?,
  val personRelated: Boolean,
  val jpeg: ByteArray?,
  val replyTo: String?,
  val lat: Double,
  val lon: Double,
)

/** The pre-send check on a chat message (the same check as reports, with no nearby reports). */
sealed interface ChatCheckState {
  val draft: ChatDraft
  data class Checking(override val draft: ChatDraft, val onDevice: Boolean) : ChatCheckState
  data class Review(override val draft: ChatDraft, val result: FieldChecks.PreSendResult) : ChatCheckState
}

/** "What did I miss": shown on this phone only, never journaled or sent. */
sealed interface CatchUpState {
  data object Working : CatchUpState
  data class Ready(val catchUp: ChatAi.CatchUp, val items: List<ChatAi.CatchUpItem>, val onDevice: Boolean, val latencyMs: Long) : CatchUpState
  data class Unavailable(val message: String) : CatchUpState
}

/** A task brief, shown on this phone only: never journaled or sent. */
sealed interface BriefState {
  data object Working : BriefState
  data class Ready(val brief: FieldChecks.TaskBrief, val reports: List<FieldChecks.BriefReport>, val onDevice: Boolean) : BriefState
  data class Unavailable(val message: String) : BriefState
}

data class UiState(
  val deviceId: String = "",
  /** The name this phone gave itself (saved on the phone; published as device.named). Empty = none. */
  val deviceName: String = "",
  val incidentId: String = "",
  /** Where this device's event-signing key lives ("StrongBox", "TEE"), or "none" if unsigned. */
  val keyProtection: String = "none",
  val radio: RadioSimTransport.Status = RadioSimTransport.Status.CLOSED,
  val peers: List<PeerInfo> = emptyList(),
  val simUplink: Boolean = false,
  val networkUp: Boolean = true,
  val model: FieldAI.ModelState = FieldAI.ModelState.UNAVAILABLE,
  val downloadProgress: Float? = null,
  val view: IncidentView = IncidentView(),
  val acks: Map<String, List<String>> = emptyMap(),
  val blobs: Set<String> = emptySet(),
  val ai: Map<String, AiState> = emptyMap(),
  val log: List<LogLine> = emptyList(),
  val preSend: PreSendState? = null,
  /** Set when a review sends the responder back to the form (Edit, Retake); the form refills from it. */
  val formRestore: Draft? = null,
  val briefs: Map<String, BriefState> = emptyMap(),
  val chatCheck: ChatCheckState? = null,
  /** Set when a chat review sends the responder back to the composer (Edit). */
  val chatRestore: ChatDraft? = null,
  /** "Read up to" for this incident's chat (ISO time; empty = nothing read yet). Kept on this phone only. */
  val chatReadAt: String = "",
  val catchUp: CatchUpState? = null,
  /** "Share my location with the team" (Status screen; off by default, saved on the phone). */
  val sharing: Boolean = false,
  /** This device's position in RadioSim (metres, x east, y south); null until RadioSim sends one. */
  val simPosition: Pair<Double, Double>? = null,
  /** The SOS whose optional details (reasons, note) the caller is being offered; null = none. */
  val sosDetailsFor: String? = null,
  /** Set when a report-back's review sends the responder back to its form (Edit, Retake, Cancel). */
  val reportBackRestore: Draft? = null,
  val commentCheck: CommentCheckState? = null,
  /** Set when a comment's review sends the responder back to its thread (Edit). */
  val commentRestore: CommentDraft? = null,
  /** The Places filters (saved on the phone); [PlaceFilter.from] is always null here. Default: any distance (matches iOS). */
  val placeFilter: PlaceFilter = PlaceFilter(),
) {
  /** This phone's position as a (simulated) location, once RadioSim has sent one. */
  val here: MessageLocation? get() = simPosition?.let { simLocation(it.first, it.second) }
  /** Place notes through the saved filters, from this phone's position. */
  val places: List<PlaceHit> get() = filterPlaces(view.places.values, placeFilter.copy(from = here))
  /** Active urgent notes within 500 m; 0 while the position is unknown (matches iOS). */
  val urgentPlacesNear: Int get() {
    val from = here ?: return 0
    return filterPlaces(view.places.values, PlaceFilter(priorities = setOf("urgent"), maxDistanceM = 500, from = from)).size
  }
  fun comments(targetType: String, targetId: String): List<CommentView> = view.comments[commentKey(targetType, targetId)] ?: emptyList()

  /** This phone's own call for help, while it is active. */
  val mySos: SosView? get() = view.sos.values.filter { it.deviceId == deviceId && it.resolved == null }.maxByOrNull { it.at }
  /** Other devices' active calls for help, newest first. */
  val othersSos: List<SosView> get() = view.sos.values.filter { it.deviceId != deviceId && it.resolved == null }.sortedByDescending { it.at }
  /** Where this phone's SOS has got to: from peer acks and cloud acceptance of the sos.raised event. */
  fun sosDelivery(sos: SosView): String {
    val n = acks[sos.eventId]?.size ?: 0
    return when {
      sos.eventId in view.cloudAccepted -> "In the cloud"
      n > 0 -> "Held by $n peer${if (n > 1) "s" else ""}"
      else -> "This phone only"
    }
  }

  /** The most recent roll call in this journal, if any. */
  val latestRollCall: RollCallView? get() = view.rollCalls.values.maxWithOrNull(compareBy({ it.at }, { it.eventId }))
  fun answered(rc: RollCallView): Boolean = deviceId in rc.answers
  /** RadioSim's simulated uplink when connected to it; the real network otherwise. */
  val uplink: Boolean get() = if (radio == RadioSimTransport.Status.OPEN) simUplink && networkUp else networkUp
  val myReports: List<FieldObservation> get() = view.observations.values.filter { it.authorDeviceId == deviceId }.sortedByDescending { it.occurredAt }
  val myTasks: List<FieldTask> get() = view.tasks.values.filter { it.assigneeDeviceId == null || it.assigneeDeviceId == deviceId }.sortedByDescending { it.createdAt }
  /** "Sam · team B (android-38c6)" when that device named itself, else the id alone. */
  fun label(id: String): String = deviceLabel(view, id)
  fun delivery(o: FieldObservation): DeliveryState = deliveryState(o.createdEventId, acks[o.createdEventId] ?: emptyList(), view)

  /** The last 60 messages, oldest first. */
  val chatMessages: List<MessageView> get() = view.messages.values.sortedWith(compareBy({ it.at }, { it.eventId })).takeLast(60)
  val unreadMessages: Int get() = view.messages.values.count { it.authorDeviceId != deviceId && it.at > chatReadAt }
  fun activeBroadcasts(now: Instant = Instant.now()): List<BroadcastView> = view.broadcasts.values
    .filter { b -> runCatching { Instant.parse(b.expiresAt).isAfter(now) }.getOrDefault(false) }
    .sortedByDescending { it.at }
  /** Devices a message can be addressed to: everyone this phone has heard from or can see. */
  val knownDevices: List<String> get() = (
    peers.map { it.deviceId } + view.observations.values.map { it.authorDeviceId } + view.messages.values.map { it.authorDeviceId } +
      view.broadcasts.values.map { it.authorDeviceId } + view.tasks.values.mapNotNull { it.assigneeDeviceId }
    ).filter { it != deviceId && it.isNotBlank() && !it.startsWith("seed-") }.distinct().sorted()
  fun messageDelivery(m: MessageView): String {
    val n = acks[m.eventId]?.size ?: 0
    return when {
      m.eventId in view.cloudAccepted -> "In the cloud"
      m.authorDeviceId != deviceId -> "Received over the mesh"
      n > 0 -> "Held by $n peer${if (n > 1) "s" else ""}"
      else -> "This phone only"
    }
  }
}

/**
 * The field device: journal, mesh node, RadioSim radio and read model. Capture never waits for
 * a model or a network: a report is journaled first, then tagged, then shared.
 */
class FieldViewModel(app: Application) : AndroidViewModel(app) {
  companion object {
    /** Used until RadioSim announces the demo run Command started. */
    const val DEFAULT_INCIDENT = "demo-quake-001"
  }

  private val prefs = app.getSharedPreferences("beacongrid", Context.MODE_PRIVATE)
  val deviceId: String = prefs.getString("deviceId", null) ?: ("android-" + UUID.randomUUID().toString().take(4)).also {
    prefs.edit().putString("deviceId", it).apply()
  }
  private var incidentId: String = prefs.getString("incidentId", null) ?: DEFAULT_INCIDENT
  /** One journal per incident: a new demo run starts empty, earlier runs stay on the phone. */
  private val journalDir: File get() = File(getApplication<Application>().filesDir, "journal/$incidentId")
  private lateinit var store: FileStore
  private lateinit var node: MeshNode
  private var signer: EventSigner? = null
  private var transport: RadioSimTransport? = null
  /** Completed once the journal and mesh node exist; nothing touches them before. */
  private val ready = CompletableDeferred<Unit>()
  var radioSimUrl: String = prefs.getString("radioSimUrl", null) ?: BuildConfig.RADIOSIM_URL
    private set

  private fun chatReadKey() = "chatReadAt.$incidentId"

  private fun loadPlaceFilter(): PlaceFilter {
    fun set(key: String, allowed: List<String>) =
      (prefs.getString(key, null) ?: "").split(',').filter { it in allowed }.toSet()
    val d = prefs.getInt("places.maxDistanceM", 0)
    return PlaceFilter(
      priorities = set("places.priorities", PLACE_PRIORITIES),
      kinds = set("places.kinds", PLACE_KINDS),
      maxDistanceM = d.takeIf { it > 0 },
      includeRetired = prefs.getBoolean("places.includeRetired", false),
    )
  }
  /** The name typed on the Status screen, cleaned; re-published into each new incident journal. */
  private var deviceName: String = cleanDeviceName(prefs.getString("deviceName", null))
  /** Location sharing (opt-in): check-ins carry this phone's position while on. */
  private var sharing: Boolean = prefs.getBoolean("shareLocation", false)
  private val _state = MutableStateFlow(UiState(deviceId = deviceId, deviceName = deviceName, incidentId = incidentId, chatReadAt = prefs.getString("chatReadAt.$incidentId", null) ?: "", sharing = sharing, placeFilter = loadPlaceFilter()))
  /** Guards the check-in bookkeeping below, so a timer, a move and a roll call never double up. */
  private val teamLock = Mutex()
  /** This journal's last check-in with a location from this phone (time, RadioSim position); null = none yet. */
  private var lastCheckinAt: Instant? = null
  private var lastCheckinPos: Pair<Double, Double>? = null
  /** Roll calls being answered in this journal (the journal itself says which were answered). */
  private val answering = HashSet<String>()
  /** Completed once RadioSim has said which demo run is live and this phone has joined it. */
  private val runKnown = CompletableDeferred<Unit>()
  val state: StateFlow<UiState> = _state.asStateFlow()

  /** Scripted runs (debug only): acknowledge tasks for this device as they arrive. */
  var autoAcknowledge = false

  init {
    viewModelScope.launch {
      withContext(Dispatchers.IO) {
        store = FileStore(journalDir)
        signer = DeviceKey.signer(getApplication())
      }
      _state.update { it.copy(keyProtection = if (signer != null) DeviceKey.protection else "none") }
      val model = FieldAI.modelState()
      _state.update { it.copy(model = model) }
      makeNode(model)
      ready.complete(Unit)
      refresh()
      publishName()
      watchNetwork()
      connectRadio()
      say("Journal opened: ${_state.value.myReports.size} reports on this phone")
      say(model.label)
      while (true) {
        delay(10_000)
        maybeCheckIn()
        val now = FieldAI.modelState()
        if (now != _state.value.model) {
          _state.update { it.copy(model = now) }
          say(now.label)
          makeNode(now)
          connectRadio()
          retryUntagged()
        }
      }
    }
  }

  private fun capsFor(m: FieldAI.ModelState) = if (m == FieldAI.ModelState.AVAILABLE) "image+text" else "none"

  private fun makeNode(model: FieldAI.ModelState) {
    node = MeshNode(deviceId, incidentId, "responder", capsFor(model), store, signer = signer)
    node.on { e -> viewModelScope.launch { handle(e) } }
  }

  fun connectRadio(url: String = radioSimUrl) {
    radioSimUrl = url
    prefs.edit().putString("radioSimUrl", url).apply()
    // Before the journal and node are open (a launch intent on a cold start), init connects
    // with the URL just saved.
    if (!ready.isCompleted) return
    transport?.close()
    transport = RadioSimTransport(
      node, url, "Android field ($deviceId)",
      onStatus = { s ->
        val before = _state.value.radio
        _state.update { it.copy(radio = s, peers = if (s == RadioSimTransport.Status.OPEN) it.peers else emptyList()) }
        if (s != before && s != RadioSimTransport.Status.CONNECTING) say(if (s == RadioSimTransport.Status.OPEN) "Mesh radio on (RadioSim)" else "Mesh radio off")
      },
      onEnv = { on, run, pos ->
        // In order: join the announced run first, so a check-in for the new position lands in its journal.
        if (run != null || pos != null) viewModelScope.launch {
          if (run != null) {
            if (run != incidentId) switchIncident(run)
            runKnown.complete(Unit)
          }
          if (pos != null) {
            _state.update { it.copy(simPosition = pos) }
            maybeCheckIn()
          }
        }
        if (on != _state.value.simUplink) say(if (on) "Uplink restored (RadioSim)" else "Uplink cut (RadioSim)")
        _state.update { it.copy(simUplink = on) }
        if (on) viewModelScope.launch { retryUntagged() }
      },
    ).also { it.start() }
  }

  private fun watchNetwork() {
    val cm = getApplication<Application>().getSystemService(ConnectivityManager::class.java)
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        _state.update { it.copy(networkUp = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) }
      }
      override fun onLost(network: Network) = _state.update { it.copy(networkUp = false) }
    }
    runCatching { cm.registerDefaultNetworkCallback(callback) }
  }

  private suspend fun handle(e: MeshEvent) {
    when (e) {
      is MeshEvent.Event -> {
        val from = e.from
        if (from != null) {
          say("Received ${e.event.eventType} from $from")
          val p = e.event.payload
          if (e.event.eventType == "ai.suggestion" && p["inferredForDeviceId"]?.string == deviceId) {
            say("${e.event.authorDeviceId} tagged your photo over the mesh (${p["route"]?.string})")
          }
          if (e.event.eventType == "task.created") say("New task approved by ${p["approvedBy"]?.string}")
          if (e.event.eventType == "message.posted") say("Message from ${e.event.authorDeviceId}")
          if (e.event.eventType == "device.named") say("${e.event.authorDeviceId} is now named \"${cleanDeviceName(p["name"]?.string)}\"")
          if (e.event.eventType == "sos.raised") say("SOS from ${e.event.authorDeviceId}: needs help")
          if (e.event.eventType == "broadcast.issued") say("${if (p["priority"]?.string == "urgent") "Urgent broadcast" else "Broadcast"} from ${p["issuedBy"]?.string}")
        }
        refresh()
        if (from != null && e.event.eventType == "rollcall.requested" && e.event.authorDeviceId != deviceId) answerRollCall(e.event)
        if (from != null && e.event.eventType == "sos.raised" && e.event.authorDeviceId != deviceId) alertSos(e.event)
      }
      is MeshEvent.Blob, is MeshEvent.Ack -> refresh()
      is MeshEvent.Peers -> _state.update { it.copy(peers = e.peers.filter { p -> p.compatible }) }
      is MeshEvent.Rejected -> say("Rejected data from ${e.from}: ${e.reason}")
    }
  }

  private suspend fun refresh() {
    val (events, acks, blobs) = withContext(Dispatchers.IO) {
      val ev = store.allEvents()
      Triple(ev, ev.associate { it.eventId to store.getAcks(it.eventId) }, store.listBlobs().map { it.hash }.toSet())
    }
    _state.update { it.copy(view = projectIncident(events), acks = acks, blobs = blobs) }
    if (autoAcknowledge) _state.value.myTasks.filter { it.status == "open" }.forEach { setTask(it, "acknowledged") }
  }

  private fun say(text: String) = _state.update { it.copy(log = (listOf(LogLine(Instant.now(), text)) + it.log).take(100)) }

  // ---- capture ----------------------------------------------------------------

  // ---- pre-send check ------------------------------------------------------------

  private var checkJob: Job? = null

  /**
   * Save tapped: check the report on this phone before it is sealed into the journal. With
   * Gemini Nano, one on-device call (never the cloud); without it, the rules alone. Nothing
   * found: sealed as before. Otherwise the responder reviews the findings.
   * [at] pins the simulated location (scripted takes); otherwise the RadioSim position, else a random spot near the incident centre.
   * [scripted] (debug runs, nobody can tap): applies a redaction if personal details were found, else sends as is.
   */
  fun saveReport(note: String, personRelated: Boolean, photo: ByteArray?, at: Pair<Double, Double>? = null, scripted: Boolean = false, reportBack: ReportBack? = null) {
    if (_state.value.preSend != null) return
    checkJob = viewModelScope.launch {
      ready.await()
      val jpeg = photo?.let { withContext(Dispatchers.Default) { downscale(it) } }
      // Simulated location (RadioSim position, else near the incident centre); flagged as simulated everywhere.
      val (lat, lon) = at ?: here()
      val draft = Draft(reportBack?.statement ?: note.trim().take(280), personRelated, jpeg, lat, lon, reportBack)
      val local = _state.value.model == FieldAI.ModelState.AVAILABLE
      _state.update { it.copy(preSend = PreSendState.Checking(draft, local)) }
      var result = check(draft, local)
      // A report already marked as about a person stays on this phone: personal details are expected.
      if (draft.personRelated) result = result.copy(personal = null)
      val by = if (result.checkedBy == "model") "on this phone (Gemini Nano)" else "by rules only"
      if (result.clean) {
        say("Pre-send check $by: nothing found")
        _state.update { it.copy(preSend = null) }
        seal(draft)
        return@launch
      }
      say("Pre-send check $by: ${findings(result)}")
      if (scripted) {
        _state.update { it.copy(preSend = null) }
        val p = result.personal
        if (p != null) {
          say("Scripted run: sending the redacted note")
          seal(draft.copy(note = p.redacted))
        } else {
          say("Scripted run: sending as is")
          seal(draft)
        }
        return@launch
      }
      _state.update { it.copy(preSend = PreSendState.Review(draft, result)) }
    }
  }

  private suspend fun check(draft: Draft, local: Boolean): FieldChecks.PreSendResult =
    preSendCheck(draft.note, draft.jpeg, local) {
      // A report-back is meant to sit on top of the task's own reports: they are not repeats.
      val rb = draft.reportBack
      val obs = _state.value.view.observations.values.filter { o -> rb == null || (o.observationId !in rb.citedIds && o.taskId != rb.taskId) }
      FieldChecks.nearbyReports(obs, GeoPoint((draft.lat * 1e7).toLong(), (draft.lon * 1e7).toLong()), Instant.now())
    }

  /**
   * Report back on a task: a follow-up report (through the same pre-send check as any report),
   * then task.status with the outcome. "unreachable" marks the task unable; the rest mark it done.
   */
  fun reportBack(task: FieldTask, outcome: String, note: String, photo: ByteArray?, personRelated: Boolean = false) {
    if (outcome !in TASK_OUTCOMES) return
    val rb = ReportBack(task.taskId, outcome, note.trim().take(280), task.observationIds.firstOrNull(), task.observationIds)
    saveReport(rb.note, personRelated, photo, reportBack = rb)
  }

  fun reportBackRestored() = _state.update { it.copy(reportBackRestore = null) }

  /** The one pre-send check, for reports and chat: Gemini Nano on this phone when available, else the rules alone. */
  private suspend fun preSendCheck(note: String, jpeg: ByteArray?, local: Boolean, nearby: () -> List<FieldChecks.NearbyReport>): FieldChecks.PreSendResult {
    if (!local || note.isBlank() && jpeg == null) return FieldChecks.rulesOnlyPreSend(note)
    return try {
      val bitmap = jpeg?.let { withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(it, 0, it.size) } }
      FieldAI.preSend(bitmap, note, nearby())
    } catch (e: kotlinx.coroutines.CancellationException) {
      throw e
    } catch (e: Exception) {
      say("On-device check failed (${e.message}); rules only")
      FieldChecks.rulesOnlyPreSend(note)
    }
  }

  private fun findings(r: FieldChecks.PreSendResult): String = listOfNotNull(
    r.personal?.let { "personal details (${it.kinds.joinToString { k -> k.replace('_', ' ') }})" },
    r.photoProblem.takeIf { it != "none" }?.let { "photo ${it.replace('_', ' ')}" },
    r.sameAs?.let { "may repeat nearby report ${it.n} (${it.metres} m, ${it.minutesAgo} min ago)" },
  ).joinToString("; ")

  /** Skip the check and save as written. */
  fun skipCheck() {
    val p = _state.value.preSend ?: return
    checkJob?.cancel()
    _state.update { it.copy(preSend = null) }
    say("Pre-send check skipped")
    viewModelScope.launch { seal(p.draft) }
  }

  /** Resolve a review: [action] is one of redacted, person, as_is, no_photo, edit, retake, cancel. */
  fun resolveReview(action: String) {
    val p = _state.value.preSend as? PreSendState.Review ?: return
    val d = p.draft
    _state.update { it.copy(preSend = null) }
    when (action) {
      "redacted" -> { say("Sent the redacted note"); viewModelScope.launch { seal(d.copy(note = p.result.personal?.redacted ?: d.note)) } }
      "person" -> { say("Marked as about a person: stays on this phone"); viewModelScope.launch { seal(d.copy(personRelated = true)) } }
      "as_is" -> { say("Sent as is"); viewModelScope.launch { seal(d) } }
      "no_photo" -> { say("Sent the note only, without the photo"); viewModelScope.launch { seal(d.copy(jpeg = null)) } }
      "edit" -> { say("Back to the report to edit"); restore(d) }
      "retake" -> { say("Photo dropped: attach another"); restore(d.copy(jpeg = null)) }
      else -> { say("Report not sent"); restore(d) }
    }
  }

  /** Back to the form the draft came from: the report form, or the task's report-back form. */
  private fun restore(d: Draft) = _state.update { if (d.reportBack != null) it.copy(reportBackRestore = d) else it.copy(formRestore = d) }

  fun formRestored() = _state.update { it.copy(formRestore = null) }

  /** Journal first, then try to tag. A saved report is never lost to a model or network failure. */
  private suspend fun seal(d: Draft) {
    ready.await()
    val observationId = "obs-" + ulid().takeLast(10).lowercase()
    val rb = d.reportBack
    withContext(Dispatchers.IO) {
      val evidence = d.jpeg?.let { listOf(node.addBlob("image/jpeg", it).hash) } ?: emptyList()
      val links = if (rb == null) emptyMap() else listOfNotNull(
        rb.followsUp?.let { "followsUp" to Json.of(it) }, "taskId" to Json.of(rb.taskId),
      ).toMap()
      node.append(
        "observation.created",
        links + mapOf(
          "observationId" to Json.of(observationId),
          "kind" to Json.of(if (d.jpeg != null) "photo" else "note"),
          "humanStatement" to Json.of(d.note),
          "privacyClass" to Json.of(if (d.personRelated) "person_related" else "general"),
          "location" to Json.obj(
            "latE7" to Json.of((d.lat * 1e7).toLong()), "lonE7" to Json.of((d.lon * 1e7).toLong()),
            "accuracyM" to Json.of(12), "simulated" to Json.of(true),
          ),
          "evidenceHashes" to Json.strings(evidence),
        ),
      )
    }
    say(if (d.jpeg != null) "Photo report saved to the journal" else "Note saved to the journal")
    if (rb != null) {
      // The task's note is the report's own (possibly redacted) statement, without the prefix.
      val note = d.note.removePrefix(ReportBack.prefix(rb.outcome)).trim().take(280)
      val status = ReportBack.status(rb.outcome)
      withContext(Dispatchers.IO) {
        node.append(
          "task.status",
          mapOf(
            "taskId" to Json.of(rb.taskId), "status" to Json.of(status), "outcome" to Json.of(rb.outcome),
            "note" to Json.of(note), "reportObservationId" to Json.of(observationId),
          ),
        )
      }
      say("Reported back on the task: ${rb.outcome.replace('_', ' ')} (task marked $status)")
    }
    refresh()
    structure(observationId)
  }

  // ---- team chat ------------------------------------------------------------------

  private var chatJob: Job? = null

  /**
   * Check and send tapped. Runs the same pre-send check as a report (on this phone only, never
   * the cloud), with no nearby reports. A message marked as about a person skips the check:
   * personal details are expected, and it never goes to the cloud. [to] null = everyone.
   * [scripted] (debug runs): applies a redaction if one is offered, else sends as written.
   */
  fun postMessage(text: String, to: String?, photo: ByteArray?, personRelated: Boolean, replyTo: String?, scripted: Boolean = false) {
    if (_state.value.chatCheck != null) return
    chatJob = viewModelScope.launch {
      ready.await()
      val jpeg = photo?.let { withContext(Dispatchers.Default) { downscale(it) } }
      // Simulated location (RadioSim position, else near the incident centre); flagged as simulated everywhere.
      val (lat, lon) = here()
      val draft = ChatDraft(text.trim().take(500), to?.takeIf { it.isNotBlank() && it != "all" }, personRelated, jpeg, replyTo, lat, lon)
      if (draft.text.isEmpty() && draft.jpeg == null) return@launch
      if (draft.personRelated) {
        say("Message about a person: no check, stays off the cloud")
        sealMessage(draft)
        return@launch
      }
      val local = _state.value.model == FieldAI.ModelState.AVAILABLE
      _state.update { it.copy(chatCheck = ChatCheckState.Checking(draft, local)) }
      val result = preSendCheck(draft.text, draft.jpeg, local) { emptyList() }
      val by = if (result.checkedBy == "model") "on this phone (Gemini Nano)" else "by rules only"
      if (result.personal == null && result.photoProblem == "none") {
        say("Message check $by: nothing found")
        _state.update { it.copy(chatCheck = null) }
        sealMessage(draft)
        return@launch
      }
      say("Message check $by: ${findings(result)}")
      if (scripted) {
        _state.update { it.copy(chatCheck = null) }
        val p = result.personal
        say(if (p != null) "Scripted run: sending the redacted message" else "Scripted run: sending as written")
        sealMessage(if (p != null) draft.copy(text = p.redacted) else draft)
        return@launch
      }
      _state.update { it.copy(chatCheck = ChatCheckState.Review(draft, result)) }
    }
  }

  /** Skip the check and send as written. */
  fun skipChatCheck() {
    val c = _state.value.chatCheck ?: return
    chatJob?.cancel()
    _state.update { it.copy(chatCheck = null) }
    say("Message check skipped")
    viewModelScope.launch { sealMessage(c.draft) }
  }

  /** Resolve a chat review: [action] is redacted, as_is or edit. */
  fun resolveChatReview(action: String) {
    val r = _state.value.chatCheck as? ChatCheckState.Review ?: return
    val d = r.draft
    _state.update { it.copy(chatCheck = null) }
    when (action) {
      "redacted" -> { say("Sent the redacted message"); viewModelScope.launch { sealMessage(d.copy(text = r.result.personal?.redacted ?: d.text)) } }
      "as_is" -> { say("Message sent as written"); viewModelScope.launch { sealMessage(d) } }
      else -> { say("Back to the message to edit"); _state.update { it.copy(chatRestore = d) } }
    }
  }

  fun chatRestored() = _state.update { it.copy(chatRestore = null) }

  private suspend fun sealMessage(d: ChatDraft) {
    ready.await()
    withContext(Dispatchers.IO) {
      val evidence = d.jpeg?.let { listOf(node.addBlob("image/jpeg", it).hash) } ?: emptyList()
      val payload = linkedMapOf<String, Json>(
        "messageId" to Json.of("msg-" + ulid().takeLast(10).lowercase()),
        "to" to Json.of(d.to ?: "all"),
        "text" to Json.of(d.text),
        "privacyClass" to Json.of(if (d.personRelated) "person_related" else "general"),
        "evidenceHashes" to Json.strings(evidence),
        "location" to Json.obj(
          "latE7" to Json.of((d.lat * 1e7).toLong()), "lonE7" to Json.of((d.lon * 1e7).toLong()),
          "accuracyM" to Json.of(12), "simulated" to Json.of(true),
        ),
      )
      if (d.replyTo != null) payload["replyTo"] = Json.of(d.replyTo)
      if (deviceName.isNotEmpty()) payload["authorLabel"] = Json.of(deviceName.take(MAX_DEVICE_NAME))
      node.append("message.posted", payload)
    }
    say("Message to ${d.to ?: "everyone"} saved to the journal")
    refresh()
  }

  // ---- comments ----------------------------------------------------------------------

  private var commentJob: Job? = null

  /**
   * Comment on a report, task, place note or call for help. The same pre-send check as a chat
   * message; a comment marked as about a person skips it and stays off the cloud.
   */
  fun addComment(targetType: String, targetId: String, text: String, photo: ByteArray?, personRelated: Boolean) {
    if (_state.value.commentCheck != null) return
    commentJob = viewModelScope.launch {
      ready.await()
      val jpeg = photo?.let { withContext(Dispatchers.Default) { downscale(it) } }
      val draft = CommentDraft(targetType, targetId, text.trim().take(MAX_COMMENT), personRelated, jpeg)
      if (draft.text.isEmpty() && draft.jpeg == null) return@launch
      if (draft.personRelated) {
        say("Comment about a person: no check, stays off the cloud")
        sealComment(draft)
        return@launch
      }
      val local = _state.value.model == FieldAI.ModelState.AVAILABLE
      _state.update { it.copy(commentCheck = CommentCheckState.Checking(draft, local)) }
      val result = preSendCheck(draft.text, draft.jpeg, local) { emptyList() }
      val by = if (result.checkedBy == "model") "on this phone (Gemini Nano)" else "by rules only"
      if (result.personal == null && result.photoProblem == "none") {
        say("Comment check $by: nothing found")
        _state.update { it.copy(commentCheck = null) }
        sealComment(draft)
        return@launch
      }
      say("Comment check $by: ${findings(result)}")
      _state.update { it.copy(commentCheck = CommentCheckState.Review(draft, result)) }
    }
  }

  fun skipCommentCheck() {
    val c = _state.value.commentCheck ?: return
    commentJob?.cancel()
    _state.update { it.copy(commentCheck = null) }
    say("Comment check skipped")
    viewModelScope.launch { sealComment(c.draft) }
  }

  /** Resolve a comment review: [action] is redacted, as_is or edit. */
  fun resolveCommentReview(action: String) {
    val r = _state.value.commentCheck as? CommentCheckState.Review ?: return
    val d = r.draft
    _state.update { it.copy(commentCheck = null) }
    when (action) {
      "redacted" -> { say("Sent the redacted comment"); viewModelScope.launch { sealComment(d.copy(text = r.result.personal?.redacted ?: d.text)) } }
      "as_is" -> { say("Comment sent as written"); viewModelScope.launch { sealComment(d) } }
      else -> { say("Back to the comment to edit"); _state.update { it.copy(commentRestore = d) } }
    }
  }

  fun commentRestored() = _state.update { it.copy(commentRestore = null) }

  private suspend fun sealComment(d: CommentDraft) {
    ready.await()
    withContext(Dispatchers.IO) {
      val evidence = d.jpeg?.let { listOf(node.addBlob("image/jpeg", it).hash) } ?: emptyList()
      node.append(
        "comment.added",
        mapOf(
          "commentId" to Json.of("cm-" + ulid().takeLast(10).lowercase()),
          "target" to Json.obj("type" to Json.of(d.targetType), "id" to Json.of(d.targetId)),
          "text" to Json.of(d.text),
          "authorLabel" to Json.of(deviceName.take(MAX_DEVICE_NAME)),
          "privacyClass" to Json.of(if (d.personRelated) "person_related" else "general"),
          "evidenceHashes" to Json.strings(evidence),
        ),
      )
    }
    say("Comment saved to the journal")
    refresh()
  }

  // ---- place notes ---------------------------------------------------------------------

  /** Save the Places filters on this phone. */
  fun setPlaceFilter(f: PlaceFilter) {
    val clean = f.copy(from = null)
    prefs.edit()
      .putString("places.priorities", clean.priorities.joinToString(","))
      .putString("places.kinds", clean.kinds.joinToString(","))
      .putInt("places.maxDistanceM", clean.maxDistanceM ?: 0)
      .putBoolean("places.includeRetired", clean.includeRetired)
      .apply()
    _state.update { it.copy(placeFilter = clean) }
  }

  /** Pin a note where this phone stands (its RadioSim position). Does nothing without a position. */
  fun pinPlace(kind: String, priority: String, title: String, text: String, personRelated: Boolean = false) {
    val pos = _state.value.simPosition ?: return
    val t = title.trim().take(MAX_PLACE_TITLE)
    if (t.isEmpty() || kind !in PLACE_KINDS || priority !in PLACE_PRIORITIES) return
    viewModelScope.launch {
      ready.await()
      val payload = linkedMapOf(
        "placeId" to Json.of("pl-" + ulid().takeLast(10).lowercase()),
        "kind" to Json.of(kind),
        "priority" to Json.of(priority),
        "title" to Json.of(t),
        "text" to Json.of(text.trim().take(MAX_PLACE_TEXT)),
        "privacyClass" to Json.of(if (personRelated) "person_related" else "general"),
        "location" to simLocation(pos.first, pos.second).toJson(),
      )
      if (deviceName.isNotEmpty()) payload["by"] = Json.of(deviceName.take(60))
      withContext(Dispatchers.IO) { node.append("place.pinned", payload) }
      say("Place note pinned here: $t")
      refresh()
    }
  }

  /** "No longer valid": takes the note down for everyone, under this phone's name (it stays in the journal). */
  fun retirePlace(place: PlaceView) = viewModelScope.launch {
    ready.await()
    withContext(Dispatchers.IO) { node.append("place.retired", mapOf("placeId" to Json.of(place.placeId), "by" to Json.of(myName().take(60)))) }
    say("Place note marked no longer valid: ${place.title}")
    refresh()
  }

  // ---- device name -------------------------------------------------------------------

  /** Save the name shown to the team on this phone, and publish it once the journal is open. */
  fun setDeviceName(name: String) {
    val clean = cleanDeviceName(name)
    deviceName = clean
    prefs.edit().putString("deviceName", clean).apply()
    _state.update { it.copy(deviceName = clean) }
    viewModelScope.launch {
      ready.await()
      publishName()
    }
  }

  /** Append device.named only when the saved name differs from this journal's current name for this phone. */
  private suspend fun publishName() {
    val name = deviceName
    if (name == (_state.value.view.deviceNames[deviceId]?.name ?: "")) return
    withContext(Dispatchers.IO) { node.append("device.named", mapOf("name" to Json.of(name))) }
    say(if (name.isEmpty()) "Name cleared" else "Name \"$name\" shared with the team")
    refresh()
  }

  fun markChatRead() {
    val now = isoTimestamp(Instant.now())
    prefs.edit().putString(chatReadKey(), now).apply()
    _state.update { it.copy(chatReadAt = now) }
  }

  /** "What did I miss" since the last look (or the last hour). Shown only: never journaled or sent. */
  fun catchUp() {
    if (_state.value.catchUp == CatchUpState.Working) return
    viewModelScope.launch {
      val s = _state.value
      val since = s.chatReadAt.ifEmpty { isoTimestamp(Instant.now().minusSeconds(3600)) }
      val input = ChatAi.catchUpInput(s.view.messages.values, s.view.broadcasts.values, since, deviceId, Instant.now())
      if (input.items.isEmpty()) {
        _state.update { it.copy(catchUp = CatchUpState.Unavailable(
          if (input.personRelated > 0) "Only ${input.personRelated} person-related messages since your last look: read them yourself."
          else "Nothing new since your last look.",
        )) }
        return@launch
      }
      _state.update { it.copy(catchUp = CatchUpState.Working) }
      try {
        val r = FieldAI.catchUp(input, s.uplink, s.model == FieldAI.ModelState.AVAILABLE)
        val c = r.catchUp
        if (c == null) {
          _state.update { it.copy(catchUp = CatchUpState.Unavailable("The model gave no summary grounded in the messages; try again.")) }
          say("Catch-up: no usable answer")
        } else {
          _state.update { it.copy(catchUp = CatchUpState.Ready(c, input.items, r.onDevice, r.latencyMs)) }
          say("Chat catch-up over ${input.items.size} items ${if (r.onDevice) "on this phone" else "in the cloud"} in ${r.latencyMs} ms")
          markChatRead()
        }
      } catch (e: FieldAI.NoRoute) {
        _state.update { it.copy(catchUp = CatchUpState.Unavailable(e.message ?: "No AI route right now.")) }
        say("Catch-up: ${e.message}")
      } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
      } catch (e: Exception) {
        _state.update { it.copy(catchUp = CatchUpState.Unavailable("Catch-up failed: ${e.message}")) }
        say("Catch-up failed: ${e.message}")
      }
    }
  }

  /** Scripted runs (debug only): once RadioSim has said which run is live, post [text] to everyone. */
  fun scriptedMessage(text: String) = viewModelScope.launch {
    ready.await()
    if (withTimeoutOrNull(20_000) { runKnown.await() } == null) say("Scripted message: no run announced; posting to ${incidentId}")
    postMessage(text, null, null, personRelated = false, replyTo = null, scripted = true)
  }

  // ---- task briefing --------------------------------------------------------------

  /** A short brief from this phone's own journal. Shown only: never journaled or sent. */
  fun briefTask(task: FieldTask) = viewModelScope.launch {
    val s = _state.value
    val input = FieldChecks.taskBriefInput(task, s.view.observations, Instant.now())
    if (input.reports.isEmpty()) {
      setBrief(task.taskId, BriefState.Unavailable("No reports on this phone for this task yet."))
      return@launch
    }
    setBrief(task.taskId, BriefState.Working)
    try {
      val allowCloud = s.view.tasks[task.taskId]?.cloudRestricted == false
      val r = FieldAI.taskBrief(task.description, input, s.uplink && allowCloud, s.model == FieldAI.ModelState.AVAILABLE)
      val brief = r.brief
      if (brief == null) {
        setBrief(task.taskId, BriefState.Unavailable("The model gave no brief that cites a report. Read the reports yourself."))
        say("Task brief: no usable answer")
      } else {
        setBrief(task.taskId, BriefState.Ready(brief, input.reports, r.onDevice))
        say("Task brief ${if (r.onDevice) "on this phone" else "from the cloud"}: ${brief.points.size} points")
      }
    } catch (e: FieldAI.NoRoute) {
      setBrief(task.taskId, BriefState.Unavailable(e.message ?: "Needs an on-device model or the uplink."))
      say("Task brief: ${e.message}")
    } catch (e: Exception) {
      setBrief(task.taskId, BriefState.Unavailable("Brief failed: ${e.message}"))
      say("Task brief failed: ${e.message}")
    }
  }

  private fun setBrief(id: String, b: BriefState) = _state.update { it.copy(briefs = it.briefs + (id to b)) }

  fun structure(observationId: String) = viewModelScope.launch {
    val obs = _state.value.view.observations[observationId] ?: return@launch
    if (obs.confirmed != null || obs.suggestions.isNotEmpty()) return@launch
    if (obs.humanStatement.isBlank() && obs.evidenceHashes.isEmpty()) return@launch
    setAi(observationId, AiState.Working)
    try {
      val bitmap = obs.evidenceHashes.firstOrNull()?.let { h ->
        withContext(Dispatchers.IO) { store.getBlob(h)?.second }?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
      }
      val s = _state.value
      val meshOnly = s.view.observations[observationId]?.cloudRestricted != false
      val r = FieldAI.tag(bitmap, obs.humanStatement, obs.privacyClass == "person_related" || meshOnly, s.uplink, s.model == FieldAI.ModelState.AVAILABLE)
      val payload = mutableMapOf(
        "observationId" to Json.of(observationId), "purpose" to Json.of("capture_tags"), "route" to Json.of(r.route),
        "model" to Json.of(r.model), "promptVersion" to Json.of(FieldAI.PROMPT_VERSION), "latencyMs" to Json.of(r.latencyMs),
        "inferredForDeviceId" to Json.of(obs.authorDeviceId), "output" to r.output.toJson(),
      )
      if (r.repairs.isNotEmpty()) payload["repairs"] = Json.strings(r.repairs)
      withContext(Dispatchers.IO) { node.append("ai.suggestion", payload) }
      setAi(observationId, null)
      say("Tagged ${if (r.route == "ON_DEVICE") "on this phone" else "in the cloud"} in ${r.latencyMs} ms")
    } catch (e: FieldAI.NoRoute) {
      setAi(observationId, AiState.Waiting(e.message ?: "waiting"))
      say(e.message ?: "No AI route right now")
    } catch (e: Exception) {
      setAi(observationId, AiState.Failed(e.message ?: e.toString()))
      say("AI failed: ${e.message}")
    }
    refresh()
  }

  /** Reports that waited for an uplink or a model; a mesh peer may already have tagged them. */
  private fun retryUntagged() {
    for (o in _state.value.myReports) {
      if (o.confirmed == null && o.suggestions.isEmpty() && _state.value.ai[o.observationId] is AiState.Waiting) structure(o.observationId)
    }
  }

  private fun setAi(id: String, s: AiState?) = _state.update { it.copy(ai = if (s == null) it.ai - id else it.ai + (id to s)) }

  fun confirm(obs: FieldObservation, output: AiOutput, disposition: String) = viewModelScope.launch {
    withContext(Dispatchers.IO) {
      node.append(
        "observation.confirmed",
        mapOf(
          "observationId" to Json.of(obs.observationId), "disposition" to Json.of(disposition),
          "confirmed" to Json.obj(
            "category" to Json.of(output.category), "tags" to Json.strings(output.tags),
            "accessState" to Json.of(output.accessState), "summary" to Json.of(output.summary),
          ),
        ),
      )
    }
    say("Report confirmed ($disposition)")
    refresh()
  }

  fun setTask(task: FieldTask, status: String) = viewModelScope.launch {
    withContext(Dispatchers.IO) { node.append("task.status", mapOf("taskId" to Json.of(task.taskId), "status" to Json.of(status))) }
    say("Task marked ${status.replace('_', ' ')}")
    refresh()
  }

  fun downloadModel() = viewModelScope.launch {
    _state.update { it.copy(downloadProgress = 0f) }
    say("Downloading Gemini Nano (on-device model)")
    try {
      FieldAI.download().collect { st ->
        if (st is DownloadStatus.DownloadCompleted) say("Gemini Nano downloaded")
      }
    } catch (e: Exception) {
      say("Download failed: ${e.message}")
    } finally {
      _state.update { it.copy(downloadProgress = null, model = FieldAI.modelState()) }
    }
  }

  /** Command started a new demo run (announced by RadioSim): move to that incident's journal. */
  private suspend fun switchIncident(run: String) {
    if (run == incidentId || !Regex("^[a-z0-9-]{3,40}$").matches(run)) return
    transport?.close()
    incidentId = run
    prefs.edit().putString("incidentId", run).apply()
    withContext(Dispatchers.IO) { store = FileStore(journalDir) }
    _state.update { it.copy(incidentId = run, ai = emptyMap(), catchUp = null, chatReadAt = prefs.getString(chatReadKey(), null) ?: "") }
    makeNode(_state.value.model)
    // A new journal has no check-ins or roll-call answers from this phone yet.
    teamLock.withLock { clearCheckins() }
    refresh()
    // A new journal: carry this phone's name into it.
    publishName()
    connectRadio()
    say("Joined demo run $run")
    maybeCheckIn()
  }

  fun reset() = viewModelScope.launch {
    transport?.close()
    withContext(Dispatchers.IO) {
      FileStore.wipe(journalDir)
      store = FileStore(journalDir)
    }
    _state.update { it.copy(ai = emptyMap()) }
    makeNode(_state.value.model)
    teamLock.withLock { clearCheckins() }
    refresh()
    publishName()
    connectRadio()
    say("Journal reset")
    maybeCheckIn()
  }

  // ---- calls for help (SOS) --------------------------------------------------------------

  /** SOS ids this phone has already buzzed for; once each. */
  private val buzzed = HashSet<String>()
  private var raisingSos = false

  /**
   * Raise this phone's SOS now, with no questions asked: pressing the button is consent to send
   * this phone's RadioSim position (even with routine sharing off) and its battery. Reasons and a
   * note can follow as a message to everyone. [reasons] is only used by scripted runs.
   */
  fun raiseSos(reasons: List<String> = emptyList()) {
    if (raisingSos || _state.value.mySos != null) return
    raisingSos = true
    viewModelScope.launch {
      try {
        ready.await()
        val sosId = "sos-" + ulid().takeLast(10).lowercase()
        val pos = _state.value.simPosition
        val payload = linkedMapOf<String, Json>(
          "sosId" to Json.of(sosId),
          "reasons" to Json.strings(reasons.filter { it in SOS_REASONS }.distinct()),
        )
        if (pos != null) payload["location"] = simLocation(pos.first, pos.second).toJson()
        battery()?.let { payload["battery"] = Json.of(it) }
        withContext(Dispatchers.IO) { node.append("sos.raised", payload) }
        say(if (pos != null) "SOS raised: your position went with it" else "SOS raised (no position yet from RadioSim)")
        refresh()
        _state.update { it.copy(sosDetailsFor = sosId) }
      } finally {
        raisingSos = false
      }
    }
  }

  /** Extra details for this phone's SOS go to everyone as a chat message that names the SOS. No pre-send check: it is an emergency. */
  fun sendSosDetails(sosId: String, reasons: List<String>, note: String) {
    _state.update { it.copy(sosDetailsFor = null) }
    val r = reasons.filter { it in SOS_REASONS }
    val n = note.trim().take(140)
    if (r.isEmpty() && n.isEmpty()) return
    viewModelScope.launch {
      ready.await()
      val (lat, lon) = here()
      val text = "SOS update ($sosId): " + listOfNotNull(r.takeIf { it.isNotEmpty() }?.joinToString(", "), n.takeIf { it.isNotEmpty() }).joinToString(". ")
      sealMessage(ChatDraft(text, null, true, null, null, lat, lon))
      say("SOS details sent to everyone")
    }
  }

  fun openSosDetails(sosId: String) = _state.update { it.copy(sosDetailsFor = sosId) }

  fun dismissSosDetails() = _state.update { it.copy(sosDetailsFor = null) }

  /** "I'm OK now": the caller resolves their own SOS. */
  fun resolveMySos() {
    val sos = _state.value.mySos ?: return
    viewModelScope.launch {
      ready.await()
      withContext(Dispatchers.IO) { node.append("sos.resolved", mapOf("sosId" to Json.of(sos.sosId))) }
      _state.update { it.copy(sosDetailsFor = null) }
      say("SOS cancelled: you said you are OK")
      refresh()
    }
  }

  /** The name this phone acts under: its saved name, or its id when unnamed. */
  private fun myName() = deviceName.ifEmpty { deviceId }

  /** "I'm on my way": a named acknowledgement, once per device. */
  fun acknowledgeSos(sos: SosView) {
    if (sos.acks.any { it.deviceId == deviceId }) return
    viewModelScope.launch {
      ready.await()
      withContext(Dispatchers.IO) { node.append("sos.acknowledged", mapOf("sosId" to Json.of(sos.sosId), "by" to Json.of(myName().take(60)))) }
      say("Told ${sos.deviceId} you are on your way")
      refresh()
    }
  }

  /** "Help reached them": anyone may resolve another device's SOS by naming themselves. */
  fun resolveOtherSos(sos: SosView) = viewModelScope.launch {
    ready.await()
    withContext(Dispatchers.IO) { node.append("sos.resolved", mapOf("sosId" to Json.of(sos.sosId), "by" to Json.of(myName().take(60)))) }
    say("SOS from ${sos.deviceId} marked resolved: help reached them")
    refresh()
  }

  /** A peer's SOS arrived: vibrate once (short pattern) while it is still active. */
  private fun alertSos(e: EventEnvelope) {
    val id = e.payload["sosId"]?.string ?: return
    val active = _state.value.view.sos[id]?.resolved == null
    if (!active || !buzzed.add(id)) return
    runCatching {
      val ctx = getApplication<Application>()
      val vibrator = if (android.os.Build.VERSION.SDK_INT >= 31) {
        ctx.getSystemService(android.os.VibratorManager::class.java)?.defaultVibrator
      } else {
        @Suppress("DEPRECATION") ctx.getSystemService(android.os.Vibrator::class.java)
      }
      vibrator?.vibrate(android.os.VibrationEffect.createWaveform(longArrayOf(0, 250, 120, 250), -1))
    }
  }

  /** Scripted runs (debug only): raise an SOS once the live run and this phone's position are known. */
  fun scriptedSos(reasons: List<String>) = viewModelScope.launch {
    ready.await()
    if (withTimeoutOrNull(20_000) { runKnown.await() } == null) say("Scripted SOS: no run announced; raising in $incidentId")
    if (withTimeoutOrNull(20_000) { state.first { it.simPosition != null } } == null) say("Scripted SOS: no position from RadioSim; raising without one")
    raiseSos(reasons)
  }

  // ---- location sharing, check-ins and roll calls --------------------------------------

  /**
   * The Status-screen switch. On: check in now (reason start) once a position is known, then every
   * [Team.CHECKIN_INTERVAL_MS] and on moving [Team.CHECKIN_MOVE_M]. Off: one check-in without a location.
   */
  fun setSharing(on: Boolean) {
    if (on == sharing) return
    sharing = on
    prefs.edit().putBoolean("shareLocation", on).apply()
    _state.update { it.copy(sharing = on) }
    viewModelScope.launch {
      ready.await()
      if (on) {
        teamLock.withLock { lastCheckinAt = null; lastCheckinPos = null }
        say(if (_state.value.simPosition == null) "Location sharing on: waiting for a position from RadioSim" else "Location sharing on")
        maybeCheckIn()
      } else {
        teamLock.withLock { checkIn("sharing_off", null, null) }
        say("Location sharing off: told the team")
      }
    }
  }

  private fun clearCheckins() {
    lastCheckinAt = null
    lastCheckinPos = null
    answering.clear()
  }

  /** While sharing: check in at start, after the interval, or after moving far enough. */
  private suspend fun maybeCheckIn() {
    if (!ready.isCompleted) return
    teamLock.withLock {
      if (!sharing) return
      val pos = _state.value.simPosition ?: return
      val last = lastCheckinAt
      val lastPos = lastCheckinPos
      val reason = when {
        last == null || lastPos == null -> "start"
        simDistance(pos, lastPos) >= Team.CHECKIN_MOVE_M -> "moved"
        Instant.now().toEpochMilli() - last.toEpochMilli() >= Team.CHECKIN_INTERVAL_MS -> "interval"
        else -> return
      }
      checkIn(reason, pos, null)
      say("Checked in with the team (${if (reason == "start") "sharing on" else reason})")
    }
  }

  /** Auto-answer a peer's roll call once per journal; the answer carries a location only while sharing. */
  private suspend fun answerRollCall(e: EventEnvelope) {
    val id = e.payload["rollCallId"]?.string?.takeIf { it.isNotEmpty() } ?: return
    val by = e.payload["issuedBy"]?.string?.takeIf { it.isNotEmpty() }?.take(60) ?: return
    teamLock.withLock {
      if (e.incidentId != incidentId || id in answering) return
      if (_state.value.view.rollCalls[id]?.answers?.containsKey(deviceId) == true) return
      answering += id
      checkIn("rollcall", if (sharing) _state.value.simPosition else null, id)
    }
    say("Answered roll call from $by")
  }

  /** Append one device.checkin. Call with [teamLock] held. [pos] null = no location (sharing off). */
  private suspend fun checkIn(reason: String, pos: Pair<Double, Double>?, rollCallId: String?) {
    val payload = linkedMapOf<String, Json>("reason" to Json.of(reason))
    if (pos != null) payload["location"] = simLocation(pos.first, pos.second).toJson()
    battery()?.let { payload["battery"] = Json.of(it) }
    if (rollCallId != null) payload["rollCallId"] = Json.of(rollCallId)
    withContext(Dispatchers.IO) { node.append("device.checkin", payload) }
    if (pos != null) {
      lastCheckinAt = Instant.now()
      lastCheckinPos = pos
    }
    refresh()
  }

  /** Battery percentage, or null when the phone cannot say. */
  private fun battery(): Int? = runCatching {
    getApplication<Application>().getSystemService(BatteryManager::class.java)?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
  }.getOrNull()?.takeIf { it in 1..100 }

  /** Where this phone is (lat, lon): its RadioSim position when known, else a random spot near the incident centre. */
  private fun here(): Pair<Double, Double> = _state.value.simPosition?.let { (x, y) ->
    simLocation(x, y).let { it.latE7 / 1e7 to it.lonE7 / 1e7 }
  } ?: ((Team.SIM_CENTRE_LAT + Random.nextDouble(-0.004, 0.004)) to (Team.SIM_CENTRE_LON + Random.nextDouble(-0.004, 0.004)))

  suspend fun photo(hash: String): Bitmap? = withContext(Dispatchers.IO) {
    store.getBlob(hash)?.second?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
  }

  /** Field photos are downscaled before they enter the journal: smaller mesh frames, same evidence. */
  private fun downscale(bytes: ByteArray, maxSide: Int = 1280): ByteArray {
    val src = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return bytes
    val scale = minOf(1f, maxSide.toFloat() / maxOf(src.width, src.height))
    val bmp = if (scale < 1f) Bitmap.createScaledBitmap(src, (src.width * scale).toInt(), (src.height * scale).toInt(), true) else src
    return ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray()
  }

  override fun onCleared() {
    transport?.close()
  }
}
