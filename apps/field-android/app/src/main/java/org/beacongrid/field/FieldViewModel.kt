@file:OptIn(com.google.firebase.ai.type.PublicPreviewAPI::class)

package org.beacongrid.field

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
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
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.beacongrid.mesh.AiOutput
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
import org.beacongrid.mesh.PeerInfo
import org.beacongrid.mesh.deliveryState
import org.beacongrid.mesh.projectIncident
import org.beacongrid.mesh.ulid
import org.beacongrid.mesh.EventSigner

sealed interface AiState {
  data object Working : AiState
  data class Waiting(val reason: String) : AiState
  data class Failed(val message: String) : AiState
}

data class LogLine(val at: Instant, val text: String)

/** A report the responder tapped Save on, not yet sealed into the journal. [jpeg] is already downscaled. */
data class Draft(val note: String, val personRelated: Boolean, val jpeg: ByteArray?, val lat: Double, val lon: Double)

/** The pre-send check between Save and the journal. */
sealed interface PreSendState {
  val draft: Draft
  data class Checking(override val draft: Draft, val onDevice: Boolean) : PreSendState
  data class Review(override val draft: Draft, val result: FieldChecks.PreSendResult) : PreSendState
}

/** A task brief, shown on this phone only: never journaled or sent. */
sealed interface BriefState {
  data object Working : BriefState
  data class Ready(val brief: FieldChecks.TaskBrief, val reports: List<FieldChecks.BriefReport>, val onDevice: Boolean) : BriefState
  data class Unavailable(val message: String) : BriefState
}

data class UiState(
  val deviceId: String = "",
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
) {
  /** RadioSim's simulated uplink when connected to it; the real network otherwise. */
  val uplink: Boolean get() = if (radio == RadioSimTransport.Status.OPEN) simUplink && networkUp else networkUp
  val myReports: List<FieldObservation> get() = view.observations.values.filter { it.authorDeviceId == deviceId }.sortedByDescending { it.occurredAt }
  val myTasks: List<FieldTask> get() = view.tasks.values.filter { it.assigneeDeviceId == null || it.assigneeDeviceId == deviceId }.sortedByDescending { it.createdAt }
  fun delivery(o: FieldObservation): DeliveryState = deliveryState(o.createdEventId, acks[o.createdEventId] ?: emptyList(), view)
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

  private val _state = MutableStateFlow(UiState(deviceId = deviceId, incidentId = incidentId))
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
      watchNetwork()
      connectRadio()
      say("Journal opened: ${_state.value.myReports.size} reports on this phone")
      say(model.label)
      while (true) {
        delay(10_000)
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
      onEnv = { on, run ->
        if (run != null && run != incidentId) viewModelScope.launch { switchIncident(run) }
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
        }
        refresh()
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
   * [at] pins the simulated location (scripted takes); otherwise a random spot near the incident centre.
   * [scripted] (debug runs, nobody can tap): applies a redaction if personal details were found, else sends as is.
   */
  fun saveReport(note: String, personRelated: Boolean, photo: ByteArray?, at: Pair<Double, Double>? = null, scripted: Boolean = false) {
    if (_state.value.preSend != null) return
    checkJob = viewModelScope.launch {
      ready.await()
      val jpeg = photo?.let { withContext(Dispatchers.Default) { downscale(it) } }
      // Demo location near the simulated incident centre; flagged as simulated everywhere.
      val draft = Draft(
        note.trim().take(280), personRelated, jpeg,
        at?.first ?: (37.7749 + Random.nextDouble(-0.004, 0.004)), at?.second ?: (-122.4194 + Random.nextDouble(-0.004, 0.004)),
      )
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

  private suspend fun check(draft: Draft, local: Boolean): FieldChecks.PreSendResult {
    if (!local || draft.note.isBlank() && draft.jpeg == null) return FieldChecks.rulesOnlyPreSend(draft.note)
    return try {
      val nearby = FieldChecks.nearbyReports(
        _state.value.view.observations.values, GeoPoint((draft.lat * 1e7).toLong(), (draft.lon * 1e7).toLong()), Instant.now(),
      )
      val bitmap = draft.jpeg?.let { withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(it, 0, it.size) } }
      FieldAI.preSend(bitmap, draft.note, nearby)
    } catch (e: kotlinx.coroutines.CancellationException) {
      throw e
    } catch (e: Exception) {
      say("On-device check failed (${e.message}); rules only")
      FieldChecks.rulesOnlyPreSend(draft.note)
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
      "edit" -> { say("Back to the report to edit"); _state.update { it.copy(formRestore = d) } }
      "retake" -> { say("Photo dropped: attach another"); _state.update { it.copy(formRestore = d.copy(jpeg = null)) } }
      else -> { say("Report not sent"); _state.update { it.copy(formRestore = d) } }
    }
  }

  fun formRestored() = _state.update { it.copy(formRestore = null) }

  /** Journal first, then try to tag. A saved report is never lost to a model or network failure. */
  private suspend fun seal(d: Draft) {
    ready.await()
    val observationId = "obs-" + ulid().takeLast(10).lowercase()
    withContext(Dispatchers.IO) {
      val evidence = d.jpeg?.let { listOf(node.addBlob("image/jpeg", it).hash) } ?: emptyList()
      node.append(
        "observation.created",
        mapOf(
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
    refresh()
    structure(observationId)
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
      val r = FieldAI.taskBrief(task.description, input, s.uplink, s.model == FieldAI.ModelState.AVAILABLE)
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
      val r = FieldAI.tag(bitmap, obs.humanStatement, obs.privacyClass == "person_related", s.uplink, s.model == FieldAI.ModelState.AVAILABLE)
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
    _state.update { it.copy(incidentId = run, ai = emptyMap()) }
    makeNode(_state.value.model)
    refresh()
    connectRadio()
    say("Joined demo run $run")
  }

  fun reset() = viewModelScope.launch {
    transport?.close()
    withContext(Dispatchers.IO) {
      FileStore.wipe(journalDir)
      store = FileStore(journalDir)
    }
    _state.update { it.copy(ai = emptyMap()) }
    makeNode(_state.value.model)
    refresh()
    connectRadio()
    say("Journal reset")
  }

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
