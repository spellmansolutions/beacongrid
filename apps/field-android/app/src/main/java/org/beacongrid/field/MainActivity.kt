package org.beacongrid.field

import android.graphics.Bitmap
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.io.File
import java.time.Instant
import kotlinx.coroutines.delay
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import org.beacongrid.field.ui.Ledger
import org.beacongrid.field.ui.LedgerAction
import org.beacongrid.field.ui.LedgerActionRow
import org.beacongrid.field.ui.LedgerBadge
import org.beacongrid.field.ui.LedgerButton
import org.beacongrid.field.ui.LedgerCard
import org.beacongrid.field.ui.LedgerRule
import org.beacongrid.field.ui.LedgerStrip
import org.beacongrid.field.ui.LedgerTheme
import org.beacongrid.field.ui.MonoText
import org.beacongrid.field.ui.StripCell
import org.beacongrid.field.ui.highlightPlaceholders
import org.beacongrid.field.ui.ledgerFieldColors
import org.beacongrid.mesh.AiOutput
import org.beacongrid.mesh.DeliveryState
import org.beacongrid.mesh.FieldObservation
import org.beacongrid.mesh.FieldTask
import org.beacongrid.mesh.TASK_OUTCOMES
import org.beacongrid.mesh.MAX_DEVICE_NAME
import org.beacongrid.mesh.Taxonomy
import org.beacongrid.mesh.cleanDeviceName
import org.beacongrid.field.ui.MonoLabel

class MainActivity : ComponentActivity() {
  private val vm: FieldViewModel by viewModels()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    if (BuildConfig.DEBUG) scriptedRun()
    setContent {
      LedgerTheme { FieldScreen(vm) }
    }
  }

  /**
   * Debug-only hooks for scripted emulator runs (nobody can tap from a script):
   *   adb shell am start -n org.beacongrid.field/.MainActivity --es autoreport "note" \
   *     [--es autoreport_photo files/x.jpg] [--es autoreport_lat 37.77 --es autoreport_lon -122.41] [--ez autoreport_person true] [--ez autoack true] [--es radiosim ws://...]
   *   adb shell am start -n org.beacongrid.field/.MainActivity --es automessage "'text'"   (one chat message to everyone, once the live run is known)
   *   adb shell am start -n org.beacongrid.field/.MainActivity --es devicename "'Sam · team B'"   (save and publish this phone's name)
   *   adb shell am start -n org.beacongrid.field/.MainActivity --ez share true   (turn location sharing on; false turns it off)
   *   adb shell am start -n org.beacongrid.field/.MainActivity --es sos "injured,trapped"   (raise an SOS once the run and position are known; "" = no reasons)
   */
  private fun scriptedRun() {
    val x = intent ?: return
    x.getStringExtra("radiosim")?.let { vm.connectRadio(it) }
    if (x.getBooleanExtra("autoack", false)) vm.autoAcknowledge = true
    x.getStringExtra("devicename")?.let { vm.setDeviceName(it) }
    if (x.hasExtra("share")) vm.setSharing(x.getBooleanExtra("share", false))
    x.getStringExtra("sos")?.let { r -> vm.scriptedSos(r.split(',').map { it.trim().lowercase() }.filter { it.isNotEmpty() }) }
    // The pre-send check runs as usual; with nobody to tap, a redaction is applied if one is offered.
    x.getStringExtra("automessage")?.takeIf { it.isNotBlank() }?.let { vm.scriptedMessage(it) }
    val note = x.getStringExtra("autoreport") ?: return
    val photo = x.getStringExtra("autoreport_photo")?.let { File(filesDir.parentFile, it).takeIf(File::exists)?.readBytes() }
    val lat = x.getStringExtra("autoreport_lat")?.toDoubleOrNull()
    val lon = x.getStringExtra("autoreport_lon")?.toDoubleOrNull()
    val at = if (lat != null && lon != null) lat to lon else null
    // The pre-send check runs as usual; with nobody to tap, a redaction is applied if one is offered.
    window.decorView.postDelayed({ vm.saveReport(note, x.getBooleanExtra("autoreport_person", false), photo, at, scripted = true) }, 2500)
  }
}

private val TIME = DateTimeFormatter.ofPattern("HH:mm:ss").withZone(ZoneId.systemDefault())
private val HHMM = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault())

@Composable
fun FieldScreen(vm: FieldViewModel) {
  val s by vm.state.collectAsStateWithLifecycle()
  var tab by rememberSaveable { mutableStateOf(0) }
  val openTasks = s.myTasks.count { it.status == "open" }
  val urgentPlaces = s.urgentPlacesNear
  val unread = s.unreadMessages
  val l = Ledger.colors
  // Broadcasts expire on the clock, not on an event: re-check every 30 s.
  val now by produceState(Instant.now()) { while (true) { delay(30_000); value = Instant.now() } }
  val broadcasts = s.activeBroadcasts(now)
  val tabs = listOf(
    TabSpec("Report"),
    TabSpec("Journal"),
    tasksTab(openTasks, urgentPlaces),
    if (unread > 0) TabSpec("Chat $unread", "Chat, $unread unread") else TabSpec("Chat"),
    TabSpec("Status"),
  )
  Scaffold(
    containerColor = l.ground,
    contentColor = l.ink,
    topBar = { LedgerHeader(listOf("New report", "My reports", "Tasks", "Team chat", "Status")[tab], s, onRaiseSos = { vm.raiseSos() }) },
    bottomBar = { LedgerTabBar(tab, tabs) { tab = it } },
  ) { pad ->
    Column(Modifier.padding(pad).fillMaxSize()) {
      // Calls for help first, on every tab.
      SosStrips(vm, s, now)
      UrgentBroadcastStrip(broadcasts.filter { it.priority == "urgent" }, onOpen = { tab = CHAT_TAB })
      when (tab) {
        0 -> CaptureTab(vm, s)
        1 -> JournalTab(vm, s)
        2 -> TasksTab(vm, s, now)
        CHAT_TAB -> ChatTab(vm, s, broadcasts)
        else -> StatusTab(vm, s)
      }
    }
  }
}

/** Header: bold caps title on the left, device id on the right, the status strip, then a 2 dp ink rule. */
@Composable
private fun LedgerHeader(title: String, s: UiState, onRaiseSos: () -> Unit) {
  val l = Ledger.colors
  Column(Modifier.fillMaxWidth().background(l.ground).windowInsetsPadding(WindowInsets.statusBars)) {
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(title.uppercase(), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = l.ink)
          if (s.deviceId.isNotBlank()) {
            val name = s.view.deviceNames[s.deviceId]?.name
            MonoText(
              if (name != null) "$name · ${s.deviceId}" else s.deviceId, caps = false,
              modifier = Modifier.semantics { contentDescription = if (name != null) "$name, device ${s.deviceId}" else "Device ${s.deviceId}" },
            )
          }
        }
        // On every tab; hidden while this phone's own SOS is active (its strip takes over).
        if (s.mySos == null) NeedHelpButton(onRaise = onRaiseSos)
      }
      StatusStrip(s)
      // Shown on every tab while this phone's position goes to the team.
      if (s.sharing) {
        LedgerStrip(
          listOf(StripCell("Sharing location", Ledger.colors.accent)),
          Modifier.semantics(mergeDescendants = true) { contentDescription = "Sharing your location with the team" },
        )
      }
    }
    LedgerRule(thickness = 2.dp)
  }
}

@Composable
private fun StatusStrip(s: UiState) {
  val l = Ledger.colors
  val desc = "${s.peers.size} peers in range, uplink ${if (s.uplink) "on" else "off"}, ${s.model.label}"
  val radioOn = s.radio == RadioSimTransport.Status.OPEN
  LedgerStrip(
    listOf(
      if (radioOn) StripCell("Mesh ${s.peers.size}") else StripCell("No radio", l.danger),
      if (s.uplink) StripCell("Uplink on") else StripCell("Uplink cut", l.danger),
      if (s.model == FieldAI.ModelState.AVAILABLE) StripCell("Nano", l.ondevice) else StripCell("No model"),
    ),
    Modifier.semantics(mergeDescendants = true) { contentDescription = desc },
  )
}

private const val CHAT_TAB = 3

/** A bottom tab: its label, and a fuller spoken description when the label carries a count. */
private data class TabSpec(val label: String, val description: String? = null)

/** "Tasks 2 ⚠1": open tasks, then urgent place notes within 500 m (the symbol, not a colour, marks them). */
private fun tasksTab(open: Int, urgentPlaces: Int): TabSpec {
  if (open == 0 && urgentPlaces == 0) return TabSpec("Tasks")
  val label = listOfNotNull("Tasks", open.takeIf { it > 0 }?.toString(), urgentPlaces.takeIf { it > 0 }?.let { "⚠$it" }).joinToString(" ")
  val desc = listOfNotNull(
    "Tasks",
    open.takeIf { it > 0 }?.let { "$it open" },
    urgentPlaces.takeIf { it > 0 }?.let { "$it urgent place note${if (it > 1) "s" else ""} nearby" },
  ).joinToString(", ")
  return TabSpec(label, desc)
}

/** Bottom tabs as in the mockup: text tabs on `surface` under a 2 dp ink rule; the active one bold with a 3 dp accent bar on top. */
@Composable
private fun LedgerTabBar(tab: Int, tabs: List<TabSpec>, onSelect: (Int) -> Unit) {
  val l = Ledger.colors
  Column(Modifier.fillMaxWidth().background(l.surface)) {
    LedgerRule(thickness = 2.dp)
    Row(Modifier.fillMaxWidth().navigationBarsPadding().selectableGroup()) {
      tabs.forEachIndexed { i, spec ->
        val label = spec.label
        val selected = tab == i
        Box(
          Modifier
            .weight(1f)
            .heightIn(min = 56.dp)
            .drawBehind { if (selected) drawRect(l.accent, size = Size(size.width, 3.dp.toPx())) }
            .selectable(selected = selected, role = Role.Tab, onClick = { onSelect(i) })
            .then(if (spec.description != null) Modifier.semantics { contentDescription = spec.description } else Modifier),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            label,
            color = if (selected) l.ink else l.muted,
            style = MaterialTheme.typography.bodyLarge.copy(fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal),
          )
        }
      }
    }
  }
}

@Composable
private fun RouteChip(route: String, model: String) {
  val l = Ledger.colors
  val onDevice = route == "ON_DEVICE"
  LedgerBadge(if (onDevice) "On this phone · $model" else "Cloud · $model", if (onDevice) l.ondevice else l.cloud)
}

@Composable
private fun DeliveryText(d: DeliveryState) {
  val l = Ledger.colors
  val color = when (d) {
    DeliveryState.CLOUD_ACCEPTED -> l.ondevice
    DeliveryState.PEER_RECEIVED -> l.ink
    DeliveryState.LOCAL_ONLY -> l.muted
  }
  LedgerBadge(d.label, color)
}

@Composable
private fun SafetyNote() = Text(
  "Prototype for decision support only. AI suggests; you confirm. AI never dispatches. All incident data is simulated.",
  style = MaterialTheme.typography.bodySmall, color = Ledger.colors.muted,
)

@Composable
private fun CaptureTab(vm: FieldViewModel, s: UiState) {
  val context = LocalContext.current
  val l = Ledger.colors
  var note by rememberSaveable { mutableStateOf("") }
  var person by rememberSaveable { mutableStateOf(false) }
  var photo by remember { mutableStateOf<ByteArray?>(null) }
  val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
    photo = uri?.let { context.contentResolver.openInputStream(it)?.use { st -> st.readBytes() } }
  }
  // Edit / Retake / Cancel from the pre-send review: put the report back in the form.
  LaunchedEffect(s.formRestore) {
    s.formRestore?.let { d -> note = d.note; person = d.personRelated; photo = d.jpeg; vm.formRestored() }
  }
  val pre = s.preSend
  if (pre != null) {
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
      when (pre) {
        is PreSendState.Checking -> CheckingCard(pre, onSkip = { vm.skipCheck() })
        is PreSendState.Review -> ReviewCard(pre, onAction = { vm.resolveReview(it) })
      }
      SafetyNote()
    }
    return
  }
  Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
    OutlinedTextField(
      note, { note = it }, Modifier.fillMaxWidth().heightIn(min = 120.dp), label = { Text("What do you see?") }, colors = ledgerFieldColors(),
    )
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
      Text("About a person (stays on the mesh)", Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
      Switch(person, { person = it })
    }
    LedgerButton(
      if (photo == null) "Attach a photo" else "Photo attached",
      onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
    )
    Text(
      if (person) "Person-related reports are tagged only by this phone's model and never sent to a cloud model."
      else "Saved to this phone first. With no model and no uplink, the photo is tagged by the first device on the mesh that has one.",
      style = MaterialTheme.typography.bodySmall, color = l.muted,
    )
    Text(
      if (s.model == FieldAI.ModelState.AVAILABLE) "Before saving, Gemini Nano checks the report on this phone for personal details, photo problems and repeats. Nothing leaves the phone for this check."
      else "Before saving, the report is checked on this phone for phone numbers, emails and names (rules only: no on-device model).",
      style = MaterialTheme.typography.bodySmall, color = l.muted,
    )
    LedgerButton(
      "Save report",
      onClick = { vm.saveReport(note, person, photo); note = ""; person = false; photo = null },
      modifier = Modifier.fillMaxWidth(),
      primary = true,
      enabled = note.isNotBlank() || photo != null,
    )
    s.myReports.firstOrNull()?.let {
      MonoText("Latest report")
      ReportCard(vm, s, it)
    }
    SafetyNote()
  }
}

@Composable
private fun CheckingCard(c: PreSendState.Checking, onSkip: () -> Unit) {
  LedgerCard(
    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    header = "Checking on this phone…",
    headerIsHeading = true,
    actions = listOf(LedgerAction("Skip check and save", onClick = onSkip)),
  ) {
    Text(
      if (c.onDevice) "Gemini Nano is looking for personal details, photo problems and repeats of nearby reports. Nothing is sent for this check."
      else "Looking for phone numbers, emails and names (rules only: no on-device model).",
      style = MaterialTheme.typography.bodyMedium,
    )
  }
}

internal fun kindLabel(k: String) = when (k) { "home_address" -> "home address"; "health" -> "health details"; else -> k }

internal fun photoLabel(p: String) = when (p) {
  "too_dark" -> "The photo looks too dark to use."
  "blurry" -> "The photo looks blurry."
  "person_identifiable" -> "A face may be recognisable in the photo."
  else -> p.replace('_', ' ')
}

@Composable
private fun ReviewCard(r: PreSendState.Review, onAction: (String) -> Unit) {
  val l = Ledger.colors
  val res = r.result
  val hasPhoto = r.draft.jpeg != null
  var n = 0
  Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(14.dp)) {
    Text("Before you send", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      if (res.checkedBy == "model") LedgerBadge("Checked on this phone (Gemini Nano)", l.ondevice)
      else LedgerBadge("Checked by rules only (no on-device model)", l.ink)
      Text("AI suggests; you decide. Nothing is saved until you choose.", style = MaterialTheme.typography.bodySmall, color = l.muted)
    }
    res.personal?.let { p ->
      n++
      LedgerCard(
        header = "$n · Personal details: ${p.kinds.joinToString { kindLabel(it) }}",
        headerIsHeading = true,
        actions = listOf(
          LedgerAction("Send redacted", primary = true) { onAction("redacted") },
          LedgerAction("Mark as about a person") { onAction("person") },
          LedgerAction("Edit") { onAction("edit") },
        ),
      ) {
        MonoText("Redacted note:")
        Text(highlightPlaceholders(p.redacted, l.highlight), style = MaterialTheme.typography.bodyMedium)
      }
    }
    if (res.photoProblem != "none") {
      n++
      LedgerCard(
        header = "$n · Photo",
        headerIsHeading = true,
        actions = listOf(
          LedgerAction("Retake", primary = true) { onAction("retake") },
          LedgerAction("Send anyway") { onAction("as_is") },
        ),
      ) {
        Text("Photo: ${photoLabel(res.photoProblem)}", style = MaterialTheme.typography.bodyMedium)
      }
    }
    res.sameAs?.let { s ->
      n++
      LedgerCard(
        header = "$n · May repeat nearby report ${s.n}",
        headerIsHeading = true,
        actions = buildList {
          if (hasPhoto) add(LedgerAction("Send note only", primary = true) { onAction("no_photo") })
          add(LedgerAction("Send anyway") { onAction("as_is") })
          add(LedgerAction("Cancel") { onAction("cancel") })
        },
      ) {
        MonoText("${s.metres} m away, ${s.minutesAgo} min ago")
        Text("“${s.note.take(100)}”", style = MaterialTheme.typography.bodyMedium)
        if (hasPhoto) Text("Sending the note only spares the mesh a photo it may already carry.", style = MaterialTheme.typography.bodySmall, color = l.muted)
      }
    }
  }
}

@Composable
private fun TaskBriefView(b: BriefState) {
  val l = Ledger.colors
  val live = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
  when (b) {
    BriefState.Working -> LedgerCard(live, header = "Brief") { Text("Preparing a brief…", style = MaterialTheme.typography.bodyMedium) }
    is BriefState.Unavailable -> LedgerCard(live, header = "Brief") { Text(b.message, style = MaterialTheme.typography.bodyMedium) }
    is BriefState.Ready -> LedgerCard(
      live,
      header = "Brief · ${if (b.onDevice) "On this phone" else "Cloud"}",
      headerColor = if (b.onDevice) l.ondevice else l.cloud,
      headerIsHeading = true,
      contentPadding = PaddingValues(0.dp),
    ) {
      Column(verticalArrangement = Arrangement.spacedBy(0.dp)) {
        b.brief.points.forEachIndexed { i, p ->
          val src = b.reports.firstOrNull { it.n == p.report }
          Column(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("${i + 1}. ${p.text}", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
            src?.let {
              val where = it.metres?.let { m -> "$m m from the task's first report, " } ?: ""
              MonoText("From report ${it.n} ($where${it.minutesAgo} min ago)")
              Text("“${it.note.take(100)}”", style = MaterialTheme.typography.bodySmall, color = l.muted)
            }
          }
          LedgerRule(l.rule)
        }
        if (b.brief.caution.isNotBlank()) {
          Text(
            "Caution: ${b.brief.caution}",
            Modifier.fillMaxWidth().background(l.highlight).padding(horizontal = 12.dp, vertical = 10.dp),
            color = l.ink, style = MaterialTheme.typography.bodyMedium,
          )
        }
        Text(
          "AI suggests; you decide. Shown on this phone only, never sent.",
          Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
          style = MaterialTheme.typography.bodySmall, color = l.muted,
        )
      }
    }
  }
}

@Composable
private fun JournalTab(vm: FieldViewModel, s: UiState) {
  if (s.myReports.isEmpty()) {
    Text("No reports yet. Reports are saved here first, even with no signal.", Modifier.padding(16.dp))
    return
  }
  LazyColumn(
    contentPadding = PaddingValues(16.dp),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    items(s.myReports, key = { it.observationId }) { ReportCard(vm, s, it) }
  }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun ReportCard(vm: FieldViewModel, s: UiState, o: FieldObservation) {
  val l = Ledger.colors
  var image by remember(o.evidenceHashes) { mutableStateOf<Bitmap?>(null) }
  var editing by remember(o.observationId) { mutableStateOf<AiOutput?>(null) }
  LaunchedEffect(o.evidenceHashes, s.blobs) { o.evidenceHashes.firstOrNull()?.let { image = vm.photo(it) } }
  val sug = o.suggestions.firstOrNull { it.purpose == "capture_tags" }
  val edit = editing
  val actions = when {
    o.confirmed != null || edit != null -> emptyList()
    sug != null -> listOf(
      LedgerAction("Accept", primary = true) { vm.confirm(o, sug.output, "accepted") },
      LedgerAction("Edit, then confirm") { editing = sug.output },
    )
    else -> listOf(
      LedgerAction("Tag it myself") { editing = AiOutput("general_observation", emptyList(), "unknown", o.humanStatement.take(120), false, false) },
      LedgerAction("Try AI again") { vm.structure(o.observationId) },
    )
  }
  LedgerCard(
    header = if (o.kind == "photo") "Photo report" else "Field note",
    actions = actions,
  ) {
    val confirmed = o.confirmed
    when {
      confirmed != null -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        LedgerBadge("✓ Confirmed", l.ondevice)
        Text(Taxonomy.label(confirmed.category), style = MaterialTheme.typography.titleMedium)
      }
      sug != null -> Text(Taxonomy.label(sug.output.category) + " (suggested)", style = MaterialTheme.typography.titleMedium)
    }
    image?.let { Image(it.asImageBitmap(), "Attached photo", Modifier.fillMaxWidth().heightIn(max = 180.dp), contentScale = ContentScale.Crop) }
    if (o.humanStatement.isNotBlank()) Text(o.humanStatement, style = MaterialTheme.typography.bodyMedium)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      DeliveryText(s.delivery(o))
      if (o.privacyClass == "person_related") LedgerBadge("🔒 person", l.ink)
    }
    when (val a = s.ai[o.observationId]) {
      is AiState.Working -> MonoText("Tagging…")
      is AiState.Waiting -> Text(
        a.reason, Modifier.fillMaxWidth().background(l.highlight).padding(horizontal = 8.dp, vertical = 6.dp),
        color = l.ink, style = MaterialTheme.typography.bodySmall,
      )
      is AiState.Failed -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        LedgerBadge("AI failed", l.danger, filled = true)
        Text(a.message, color = l.danger, style = MaterialTheme.typography.bodySmall)
      }
      null -> {}
    }
    if (sug != null && o.confirmed == null) {
      RouteChip(sug.route, sug.model)
      if (sug.inferredByDeviceId != s.deviceId) MonoText("Tagged by ${s.label(sug.inferredByDeviceId)} over the mesh", caps = false)
      Text("Access ${sug.output.accessState} · ${sug.output.tags.joinToString { Taxonomy.label(it) }}", style = MaterialTheme.typography.bodySmall)
      if (sug.output.summary.isNotBlank()) Text(sug.output.summary, style = MaterialTheme.typography.bodySmall, color = l.muted)
    }
    if (o.confirmed == null && edit != null) {
      EditOutput(edit, onChange = { editing = it }, onSave = { vm.confirm(o, it, "edited"); editing = null }, onCancel = { editing = null })
    }
    o.taskId?.let { id -> MonoText("Report-back on task: ${s.view.tasks[id]?.description?.take(60) ?: id}", caps = false) }
    if (o.followUpIds.isNotEmpty()) {
      MonoText("Followed up by ${o.followUpIds.size} report-back${if (o.followUpIds.size > 1) "s" else ""}", caps = false)
    }
    LedgerRule(l.rule)
    CommentThread(vm, s, "observation", o.observationId)
  }
}

@Composable
internal fun LedgerFilterChip(selected: Boolean, onClick: () -> Unit, label: String) {
  val l = Ledger.colors
  FilterChip(
    selected, onClick, { Text(label, style = MaterialTheme.typography.bodySmall) },
    modifier = Modifier.heightIn(min = 48.dp),
    colors = FilterChipDefaults.filterChipColors(
      containerColor = l.surface, labelColor = l.ink,
      selectedContainerColor = l.ink, selectedLabelColor = l.surface, selectedLeadingIconColor = l.surface,
    ),
    border = FilterChipDefaults.filterChipBorder(true, selected, borderColor = l.ink, selectedBorderColor = l.ink, borderWidth = 1.dp, selectedBorderWidth = 1.dp),
  )
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun EditOutput(o: AiOutput, onChange: (AiOutput) -> Unit, onSave: (AiOutput) -> Unit, onCancel: () -> Unit) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    MonoText("Category")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Taxonomy.categories.forEach { c -> LedgerFilterChip(o.category == c, { onChange(o.copy(category = c)) }, Taxonomy.label(c)) }
    }
    MonoText("Access")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Taxonomy.accessStates.forEach { a -> LedgerFilterChip(o.accessState == a, { onChange(o.copy(accessState = a)) }, a) }
    }
    MonoText("Tags (up to ${Taxonomy.MAX_TAGS})")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Taxonomy.tags.forEach { t ->
        val on = t in o.tags
        LedgerFilterChip(on, {
          onChange(o.copy(tags = if (on) o.tags - t else if (o.tags.size < Taxonomy.MAX_TAGS) o.tags + t else o.tags))
        }, Taxonomy.label(t))
      }
    }
    OutlinedTextField(o.summary, { onChange(o.copy(summary = it.take(Taxonomy.MAX_SUMMARY))) }, Modifier.fillMaxWidth(), label = { Text("Summary") }, colors = ledgerFieldColors())
    Column(Modifier.padding(top = 4.dp)) {
      LedgerRule()
      LedgerActionRow(listOf(LedgerAction("Confirm", primary = true) { onSave(o) }, LedgerAction("Cancel", onClick = onCancel)))
      LedgerRule()
    }
  }
}

@Composable
private fun TasksTab(vm: FieldViewModel, s: UiState, now: Instant) {
  val l = Ledger.colors
  // The task whose report-back form is open.
  var reporting by rememberSaveable { mutableStateOf<String?>(null) }
  // Edit / Retake / Cancel from a report-back's review: reopen that task's form.
  LaunchedEffect(s.reportBackRestore) { s.reportBackRestore?.reportBack?.let { reporting = it.taskId } }
  val pre = s.preSend?.takeIf { it.draft.reportBack != null }
  LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
    if (pre != null) {
      item(key = "presend") {
        when (pre) {
          is PreSendState.Checking -> CheckingCard(pre, onSkip = { vm.skipCheck() })
          is PreSendState.Review -> ReviewCard(pre, onAction = { vm.resolveReview(it) })
        }
      }
    }
    if (s.myTasks.isEmpty()) {
      item(key = "empty") { Text("No tasks. Tasks arrive over the mesh only after a named commander approves them.") }
    }
    items(s.myTasks, key = { it.taskId }) { t ->
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val active = t.status == "acknowledged" || t.status == "in_progress"
        val actions = buildList {
          if (t.status == "open") add(LedgerAction("Acknowledge", primary = true) { vm.setTask(t, "acknowledged") })
          if (active && reporting != t.taskId) add(LedgerAction("Report back", primary = true, enabled = s.preSend == null) { reporting = t.taskId })
          add(LedgerAction("Brief me", enabled = s.briefs[t.taskId] != BriefState.Working) { vm.briefTask(t) })
        }
        LedgerCard(header = "Task · ${t.status.replace('_', ' ')}", actions = actions) {
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            LedgerBadge(t.kind.replace('_', ' '), l.ink)
          }
          Text(t.description, style = MaterialTheme.typography.titleMedium)
          Text("Approved by ${t.approvedBy} · ${t.status.replace('_', ' ')}", style = MaterialTheme.typography.bodySmall, color = l.muted)
          t.outcome?.let { o ->
            Text(
              "Report-back: ${o.outcome.replace('_', ' ')}${if (o.note.isNotBlank()) " · ${o.note}" else ""}",
              style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
            )
            MonoText("${s.label(o.byDeviceId)} · ${runCatching { HHMM.format(Instant.parse(o.at)) }.getOrDefault(o.at)}", caps = false)
          }
          if (reporting == t.taskId && active) {
            LedgerRule(l.rule)
            ReportBackForm(vm, s, t, onClose = { reporting = null })
          }
          LedgerRule(l.rule)
          CommentThread(vm, s, "task", t.taskId)
        }
        s.briefs[t.taskId]?.let { TaskBriefView(it) }
      }
    }
    item(key = "places") { PlacesSection(vm, s, now) }
  }
}

/** "unreachable" also marks the task unable; the label says so. */
private fun outcomeLabel(o: String) = if (o == "unreachable") "unreachable (unable)" else o.replace('_', ' ')

/**
 * Report back on a task: what you found (outcome), a note and an optional photo. Sends a
 * follow-up report through the pre-send check, then the task's outcome.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun ReportBackForm(vm: FieldViewModel, s: UiState, task: FieldTask, onClose: () -> Unit) {
  val context = LocalContext.current
  val l = Ledger.colors
  var outcome by rememberSaveable(task.taskId) { mutableStateOf<String?>(null) }
  var note by rememberSaveable(task.taskId) { mutableStateOf("") }
  var person by rememberSaveable(task.taskId) { mutableStateOf(false) }
  var photo by remember(task.taskId) { mutableStateOf<ByteArray?>(null) }
  val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
    photo = uri?.let { context.contentResolver.openInputStream(it)?.use { st -> st.readBytes() } }
  }
  LaunchedEffect(s.reportBackRestore) {
    val d = s.reportBackRestore
    val rb = d?.reportBack
    if (d != null && rb != null && rb.taskId == task.taskId) {
      outcome = rb.outcome
      // Keep an edit the review made (a redaction), without the prefix.
      note = d.note.removePrefix(ReportBack.prefix(rb.outcome)).trim()
      person = d.personRelated
      photo = d.jpeg
      vm.reportBackRestored()
    }
  }
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    MonoText("Report back", Modifier.semantics { heading() }, color = l.ink, bold = true)
    MonoText("What did you find?")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      TASK_OUTCOMES.forEach { o -> LedgerFilterChip(outcome == o, { outcome = o }, outcomeLabel(o)) }
    }
    OutlinedTextField(
      note, { note = it.take(280) }, Modifier.fillMaxWidth().heightIn(min = 72.dp),
      label = { Text("Note, e.g. moved the tree, one lane open") },
      supportingText = { Text("${note.length} / 280", style = MonoLabel) },
      colors = ledgerFieldColors(),
    )
    Row(verticalAlignment = Alignment.CenterVertically) {
      Checkbox(person, { person = it })
      Text("About a person (stays on the mesh)", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
      LedgerButton(
        if (photo == null) "Attach a photo" else "Photo attached",
        onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
      )
      if (photo != null) {
        Text(
          "Remove photo",
          Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { photo = null }.padding(horizontal = 8.dp, vertical = 14.dp),
          color = l.ink, style = MaterialTheme.typography.labelLarge,
        )
      }
    }
    Text(
      "Files a follow-up report from where you are (checked on this phone first), then marks the task " +
        if (outcome == "unreachable") "unable." else "done.",
      style = MaterialTheme.typography.bodySmall, color = l.muted,
    )
    Column {
      LedgerRule()
      LedgerActionRow(
        listOf(
          LedgerAction("Check and send", primary = true, enabled = outcome != null && s.preSend == null) {
            outcome?.let { vm.reportBack(task, it, note, photo, person) }
            onClose()
          },
          LedgerAction("Cancel", onClick = onClose),
        ),
      )
      LedgerRule()
    }
  }
}

/** A ruled label/value line on the Status screen. */
@Composable
private fun LedgerField(label: String, value: String, mono: Boolean = false) {
  Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
    MonoText(label)
    Text(value, style = if (mono) MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace) else MaterialTheme.typography.bodyLarge)
  }
}

@Composable
private fun StatusTab(vm: FieldViewModel, s: UiState) {
  val l = Ledger.colors
  var url by rememberSaveable { mutableStateOf(vm.radioSimUrl) }
  var confirmReset by remember { mutableStateOf(false) }
  var name by rememberSaveable { mutableStateOf(s.deviceName) }
  val radioOn = s.radio == RadioSimTransport.Status.OPEN
  Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
    LedgerCard(header = "This phone", headerIsHeading = true) {
      Text("Device ${s.label(s.deviceId)}", style = MaterialTheme.typography.titleMedium)
      LedgerRule(l.rule)
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        MonoText("Your name")
        OutlinedTextField(
          name, { name = it.take(MAX_DEVICE_NAME) }, Modifier.fillMaxWidth(),
          label = { Text("Name shown to the team, e.g. Sam · team B") },
          supportingText = { Text("${name.length} / $MAX_DEVICE_NAME", style = MonoLabel) },
          singleLine = true, colors = ledgerFieldColors(),
        )
        LedgerButton("Save", onClick = { vm.setDeviceName(name); name = cleanDeviceName(name) })
      }
      LedgerRule(l.rule)
      LedgerField("Incident", s.incidentId, mono = true)
      LedgerRule(l.rule)
      Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (s.keyProtection == "none") {
          LedgerBadge("Unsigned", l.danger, filled = true)
          Text("Reports are not signed (no device key)")
        } else {
          LedgerBadge("Signed", l.ondevice)
          Text("Reports signed with a device key (${s.keyProtection})")
        }
      }
      LedgerRule(l.rule)
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (s.model == FieldAI.ModelState.AVAILABLE) LedgerBadge("On-device", l.ondevice)
        Text(s.model.label)
        if (s.model == FieldAI.ModelState.DOWNLOADABLE) {
          LedgerButton("Download Gemini Nano", onClick = { vm.downloadModel() }, primary = true, enabled = s.downloadProgress == null)
        }
      }
      LedgerRule(l.rule)
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("Uplink: ${if (s.uplink) "online" else "offline"}")
        if (!s.uplink) LedgerBadge("Uplink cut", l.danger, filled = true)
      }
    }
    TeamCard(vm, s)
    LedgerCard(header = "Mesh (simulated radio): ${if (radioOn) "on" else "off"}", headerColor = if (radioOn) l.ink else l.danger, headerIsHeading = true) {
      if (s.peers.isEmpty()) Text("No peers in range", color = l.muted)
      s.peers.forEach { p ->
        Text("• ${s.label(p.deviceId)} · ${if (p.caps == "none") "no model" else p.caps + " model"}")
      }
      OutlinedTextField(url, { url = it }, Modifier.fillMaxWidth(), label = { Text("RadioSim URL") }, singleLine = true, colors = ledgerFieldColors())
      LedgerButton("Reconnect radio", onClick = { vm.connectRadio(url.trim()) })
      Text("RadioSim decides which devices are in range. The sync and the apps are real.", style = MaterialTheme.typography.bodySmall, color = l.muted)
    }
    LedgerCard(header = "Activity", headerIsHeading = true, contentPadding = PaddingValues(0.dp)) {
      Column {
        s.log.take(30).forEachIndexed { i, line ->
          if (i > 0) LedgerRule(l.rule)
          Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MonoText(TIME.format(line.at), Modifier.padding(top = 2.dp))
            Text(line.text, style = MaterialTheme.typography.bodySmall)
          }
        }
      }
    }
    if (confirmReset) {
      LedgerCard(
        header = "Reset demo journal",
        headerColor = l.danger,
        actions = listOf(
          LedgerAction("Delete", primary = true) { vm.reset(); confirmReset = false },
          LedgerAction("Cancel") { confirmReset = false },
        ),
      ) { Text("Delete every report on this phone?") }
    } else {
      LedgerButton("Reset demo journal", onClick = { confirmReset = true })
    }
  }
}

/** Location sharing (opt-in) and the latest roll call. */
@Composable
private fun TeamCard(vm: FieldViewModel, s: UiState) {
  val l = Ledger.colors
  LedgerCard(header = "Team", headerIsHeading = true) {
    Row(
      Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(value = s.sharing, role = Role.Switch, onValueChange = { vm.setSharing(it) }),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text("Share my location with the team", Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
      Switch(s.sharing, onCheckedChange = null)
    }
    Text(
      "Your position goes to the team over the mesh, never to the cloud. Every device that relays it can read it.",
      style = MaterialTheme.typography.bodySmall, color = l.muted,
    )
    if (s.sharing) {
      val pos = s.simPosition
      Text(
        if (pos == null) "Waiting for a position from RadioSim"
        else "Position (simulated): ${kotlin.math.abs(pos.first).toInt()} m ${if (pos.first >= 0) "east" else "west"}, " +
          "${kotlin.math.abs(pos.second).toInt()} m ${if (pos.second >= 0) "south" else "north"} of the staging post",
        style = MaterialTheme.typography.bodySmall,
      )
    }
    LedgerRule(l.rule)
    val rc = s.latestRollCall
    if (rc == null) {
      Text("No roll call yet", color = l.muted)
    } else {
      val time = runCatching { HHMM.format(Instant.parse(rc.at)) }.getOrDefault(rc.at)
      val answered = s.answered(rc)
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("Roll call by ${rc.issuedBy} at $time: ${if (answered) "answered" else "not answered yet"}", Modifier.weight(1f))
        if (answered) LedgerBadge("Answered", l.ondevice) else LedgerBadge("Pending", l.danger)
      }
    }
  }
}
