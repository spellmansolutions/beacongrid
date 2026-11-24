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
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Checklist
import androidx.compose.material.icons.filled.EditNote
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.SettingsInputAntenna
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.io.File
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import org.beacongrid.mesh.AiOutput
import org.beacongrid.mesh.DeliveryState
import org.beacongrid.mesh.FieldObservation
import org.beacongrid.mesh.Taxonomy

class MainActivity : ComponentActivity() {
  private val vm: FieldViewModel by viewModels()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    if (BuildConfig.DEBUG) scriptedRun()
    setContent {
      MaterialTheme(colorScheme = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()) { FieldScreen(vm) }
    }
  }

  /**
   * Debug-only hooks for scripted emulator runs (nobody can tap from a script):
   *   adb shell am start -n org.beacongrid.field/.MainActivity --es autoreport "note" \
   *     [--es autoreport_photo files/x.jpg] [--es autoreport_lat 37.77 --es autoreport_lon -122.41] [--ez autoreport_person true] [--ez autoack true] [--es radiosim ws://...]
   */
  private fun scriptedRun() {
    val x = intent ?: return
    x.getStringExtra("radiosim")?.let { vm.connectRadio(it) }
    if (x.getBooleanExtra("autoack", false)) vm.autoAcknowledge = true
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FieldScreen(vm: FieldViewModel) {
  val s by vm.state.collectAsStateWithLifecycle()
  var tab by rememberSaveable { mutableStateOf(0) }
  val openTasks = s.myTasks.count { it.status == "open" }
  Scaffold(
    topBar = {
      TopAppBar(
        title = { Text(listOf("New report", "My reports", "Tasks", "Status")[tab]) },
        actions = { StatusStrip(s) },
      )
    },
    bottomBar = {
      NavigationBar {
        NavigationBarItem(tab == 0, { tab = 0 }, { Icon(Icons.Filled.EditNote, null) }, label = { Text("Report") })
        NavigationBarItem(tab == 1, { tab = 1 }, { Icon(Icons.Filled.List, null) }, label = { Text("Journal") })
        NavigationBarItem(tab == 2, { tab = 2 }, {
          BadgedBox(badge = { if (openTasks > 0) Badge { Text("$openTasks") } }) { Icon(Icons.Filled.Checklist, null) }
        }, label = { Text("Tasks") })
        NavigationBarItem(tab == 3, { tab = 3 }, { Icon(Icons.Filled.SettingsInputAntenna, null) }, label = { Text("Status") })
      }
    },
  ) { pad ->
    Column(Modifier.padding(pad).fillMaxSize()) {
      when (tab) {
        0 -> CaptureTab(vm, s)
        1 -> JournalTab(vm, s)
        2 -> TasksTab(vm, s)
        else -> StatusTab(vm, s)
      }
    }
  }
}

@Composable
private fun StatusStrip(s: UiState) {
  val desc = "${s.peers.size} peers in range, uplink ${if (s.uplink) "on" else "off"}, ${s.model.label}"
  Row(Modifier.padding(end = 12.dp).semantics { contentDescription = desc }, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(if (s.radio == RadioSimTransport.Status.OPEN) "📡 ${s.peers.size}" else "📡 off", style = MaterialTheme.typography.labelLarge)
    Text(if (s.uplink) "☁ on" else "☁ off", style = MaterialTheme.typography.labelLarge)
    Text(if (s.model == FieldAI.ModelState.AVAILABLE) "Nano" else "no model", style = MaterialTheme.typography.labelLarge)
  }
}

@Composable
private fun RouteChip(route: String, model: String) {
  val onDevice = route == "ON_DEVICE"
  AssistChip(onClick = {}, label = { Text(if (onDevice) "On this phone · $model" else "Cloud · $model") })
}

@Composable
private fun DeliveryText(d: DeliveryState) {
  val color = when (d) {
    DeliveryState.CLOUD_ACCEPTED -> Color(0xFF0D6B3C)
    DeliveryState.PEER_RECEIVED -> Color(0xFF8A5A00)
    DeliveryState.LOCAL_ONLY -> MaterialTheme.colorScheme.onSurfaceVariant
  }
  Text(d.label, color = color, style = MaterialTheme.typography.labelMedium)
}

@Composable
private fun SafetyNote() = Text(
  "Prototype for decision support only. AI suggests; you confirm. AI never dispatches. All incident data is simulated.",
  style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
)

@Composable
private fun CaptureTab(vm: FieldViewModel, s: UiState) {
  val context = LocalContext.current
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
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      when (pre) {
        is PreSendState.Checking -> CheckingCard(pre, onSkip = { vm.skipCheck() })
        is PreSendState.Review -> ReviewCard(pre, onAction = { vm.resolveReview(it) })
      }
      SafetyNote()
    }
    return
  }
  Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
    OutlinedTextField(note, { note = it }, Modifier.fillMaxWidth().heightIn(min = 120.dp), label = { Text("What do you see?") })
    Row(verticalAlignment = Alignment.CenterVertically) {
      Text("About a person (stays on this phone)", Modifier.weight(1f))
      Switch(person, { person = it })
    }
    OutlinedButton(onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) {
      Text(if (photo == null) "Attach a photo" else "Photo attached")
    }
    Text(
      if (person) "Person-related reports are tagged only by this phone's model and never sent to a cloud model."
      else "Saved to this phone first. With no model and no uplink, the photo is tagged by the first device on the mesh that has one.",
      style = MaterialTheme.typography.bodySmall,
    )
    Text(
      if (s.model == FieldAI.ModelState.AVAILABLE) "Before saving, Gemini Nano checks the report on this phone for personal details, photo problems and repeats. Nothing leaves the phone for this check."
      else "Before saving, the report is checked on this phone for phone numbers, emails and names (rules only: no on-device model).",
      style = MaterialTheme.typography.bodySmall,
    )
    Button(
      onClick = { vm.saveReport(note, person, photo); note = ""; person = false; photo = null },
      enabled = note.isNotBlank() || photo != null,
    ) { Text("Save report") }
    s.myReports.firstOrNull()?.let { ReportCard(vm, s, it) }
    SafetyNote()
  }
}

@Composable
private fun CheckingCard(c: PreSendState.Checking, onSkip: () -> Unit) {
  Card(Modifier.fillMaxWidth()) {
    Column(Modifier.padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Text("Checking on this phone…", style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
      Text(
        if (c.onDevice) "Gemini Nano is looking for personal details, photo problems and repeats of nearby reports. Nothing is sent for this check."
        else "Looking for phone numbers, emails and names (rules only: no on-device model).",
        style = MaterialTheme.typography.bodyMedium,
      )
      OutlinedButton(onClick = onSkip) { Text("Skip check and save") }
    }
  }
}

private fun kindLabel(k: String) = when (k) { "home_address" -> "home address"; "health" -> "health details"; else -> k }

private fun photoLabel(p: String) = when (p) {
  "too_dark" -> "The photo looks too dark to use."
  "blurry" -> "The photo looks blurry."
  "person_identifiable" -> "A face may be recognisable in the photo."
  else -> p.replace('_', ' ')
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun ReviewCard(r: PreSendState.Review, onAction: (String) -> Unit) {
  val res = r.result
  val hasPhoto = r.draft.jpeg != null
  Card(Modifier.fillMaxWidth()) {
    Column(Modifier.padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(10.dp)) {
      Text("Before you send", style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
      Text(
        if (res.checkedBy == "model") "Checked on this phone (Gemini Nano)" else "Checked by rules only (no on-device model)",
        style = MaterialTheme.typography.labelLarge,
      )
      Text("AI suggests; you decide. Nothing is saved until you choose.", style = MaterialTheme.typography.bodySmall)
      res.personal?.let { p ->
        Text("Personal details: ${p.kinds.joinToString { kindLabel(it) }}", style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
        Text("Redacted note:", style = MaterialTheme.typography.labelLarge)
        Text(p.redacted, style = MaterialTheme.typography.bodyMedium)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Button(onClick = { onAction("redacted") }) { Text("Send redacted") }
          OutlinedButton(onClick = { onAction("person") }) { Text("Mark as about a person") }
          TextButton(onClick = { onAction("edit") }) { Text("Edit") }
        }
      }
      if (res.photoProblem != "none") {
        Text("Photo: ${photoLabel(res.photoProblem)}", style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Button(onClick = { onAction("retake") }) { Text("Retake") }
          OutlinedButton(onClick = { onAction("as_is") }) { Text("Send anyway") }
        }
      }
      res.sameAs?.let { n ->
        Text("May repeat nearby report ${n.n}", style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
        Text("“${n.note.take(100)}”", style = MaterialTheme.typography.bodyMedium)
        Text("${n.metres} m away, ${n.minutesAgo} min ago", style = MaterialTheme.typography.bodySmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          if (hasPhoto) Button(onClick = { onAction("no_photo") }) { Text("Send note only") }
          OutlinedButton(onClick = { onAction("as_is") }) { Text("Send anyway") }
          TextButton(onClick = { onAction("cancel") }) { Text("Cancel") }
        }
        if (hasPhoto) Text("Sending the note only spares the mesh a photo it may already carry.", style = MaterialTheme.typography.bodySmall)
      }
    }
  }
}

@Composable
private fun TaskBriefView(b: BriefState) {
  when (b) {
    BriefState.Working -> Text("Preparing a brief…", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    is BriefState.Unavailable -> Text(b.message, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    is BriefState.Ready -> Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Text("Brief · ${if (b.onDevice) "On this phone" else "Cloud"}", style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
      b.brief.points.forEachIndexed { i, p ->
        val src = b.reports.firstOrNull { it.n == p.report }
        Text("${i + 1}. ${p.text}", style = MaterialTheme.typography.bodyMedium)
        src?.let {
          val where = it.metres?.let { m -> "$m m from the task's first report, " } ?: ""
          Text("From report ${it.n} ($where${it.minutesAgo} min ago): “${it.note.take(100)}”", style = MaterialTheme.typography.bodySmall)
        }
      }
      if (b.brief.caution.isNotBlank()) Text("Caution: ${b.brief.caution}", style = MaterialTheme.typography.bodyMedium)
      Text("AI suggests; you decide. Shown on this phone only, never sent.", style = MaterialTheme.typography.bodySmall)
    }
  }
}

@Composable
private fun JournalTab(vm: FieldViewModel, s: UiState) {
  if (s.myReports.isEmpty()) {
    Text("No reports yet. Reports are saved here first, even with no signal.", Modifier.padding(16.dp))
    return
  }
  LazyColumn(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    items(s.myReports, key = { it.observationId }) { ReportCard(vm, s, it) }
  }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun ReportCard(vm: FieldViewModel, s: UiState, o: FieldObservation) {
  var image by remember(o.evidenceHashes) { mutableStateOf<Bitmap?>(null) }
  var editing by remember(o.observationId) { mutableStateOf<AiOutput?>(null) }
  LaunchedEffect(o.evidenceHashes, s.blobs) { o.evidenceHashes.firstOrNull()?.let { image = vm.photo(it) } }
  val sug = o.suggestions.firstOrNull { it.purpose == "capture_tags" }
  Card(Modifier.fillMaxWidth()) {
    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      val title = o.confirmed?.let { "✓ " + Taxonomy.label(it.category) }
        ?: sug?.let { Taxonomy.label(it.output.category) + " (suggested)" }
        ?: if (o.kind == "photo") "Photo report" else "Field note"
      Text(title, style = MaterialTheme.typography.titleMedium)
      image?.let { Image(it.asImageBitmap(), "Attached photo", Modifier.fillMaxWidth().heightIn(max = 180.dp), contentScale = ContentScale.Crop) }
      if (o.humanStatement.isNotBlank()) Text(o.humanStatement, style = MaterialTheme.typography.bodyMedium)
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        DeliveryText(s.delivery(o))
        if (o.privacyClass == "person_related") Text("🔒 person", style = MaterialTheme.typography.labelMedium)
      }
      when (val a = s.ai[o.observationId]) {
        is AiState.Working -> Text("Tagging…", style = MaterialTheme.typography.labelMedium)
        is AiState.Waiting -> Text(a.reason, color = Color(0xFF8A5A00), style = MaterialTheme.typography.labelMedium)
        is AiState.Failed -> Text("AI failed: ${a.message}", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelMedium)
        null -> {}
      }
      if (sug != null && o.confirmed == null) {
        RouteChip(sug.route, sug.model)
        if (sug.inferredByDeviceId != s.deviceId) Text("Tagged by ${sug.inferredByDeviceId} over the mesh", style = MaterialTheme.typography.labelMedium)
        Text("Access ${sug.output.accessState} · ${sug.output.tags.joinToString { Taxonomy.label(it) }}", style = MaterialTheme.typography.bodySmall)
        if (sug.output.summary.isNotBlank()) Text(sug.output.summary, style = MaterialTheme.typography.bodySmall)
      }
      val edit = editing
      if (o.confirmed == null && edit != null) {
        EditOutput(edit, onChange = { editing = it }, onSave = { vm.confirm(o, it, "edited"); editing = null }, onCancel = { editing = null })
      } else if (o.confirmed == null) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          if (sug != null) {
            Button(onClick = { vm.confirm(o, sug.output, "accepted") }) { Text("Accept") }
            OutlinedButton(onClick = { editing = sug.output }) { Text("Edit, then confirm") }
          } else {
            OutlinedButton(onClick = { editing = AiOutput("general_observation", emptyList(), "unknown", o.humanStatement.take(120), false, false) }) { Text("Tag it myself") }
            TextButton(onClick = { vm.structure(o.observationId) }) { Text("Try AI again") }
          }
        }
      }
    }
  }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun EditOutput(o: AiOutput, onChange: (AiOutput) -> Unit, onSave: (AiOutput) -> Unit, onCancel: () -> Unit) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text("Category", style = MaterialTheme.typography.labelLarge)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Taxonomy.categories.forEach { c -> FilterChip(o.category == c, { onChange(o.copy(category = c)) }, { Text(Taxonomy.label(c)) }) }
    }
    Text("Access", style = MaterialTheme.typography.labelLarge)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Taxonomy.accessStates.forEach { a -> FilterChip(o.accessState == a, { onChange(o.copy(accessState = a)) }, { Text(a) }) }
    }
    Text("Tags (up to ${Taxonomy.MAX_TAGS})", style = MaterialTheme.typography.labelLarge)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Taxonomy.tags.forEach { t ->
        val on = t in o.tags
        FilterChip(on, {
          onChange(o.copy(tags = if (on) o.tags - t else if (o.tags.size < Taxonomy.MAX_TAGS) o.tags + t else o.tags))
        }, { Text(Taxonomy.label(t)) })
      }
    }
    OutlinedTextField(o.summary, { onChange(o.copy(summary = it.take(Taxonomy.MAX_SUMMARY))) }, Modifier.fillMaxWidth(), label = { Text("Summary") })
    Row {
      Button(onClick = { onSave(o) }) { Text("Confirm") }
      Spacer(Modifier.width(8.dp))
      TextButton(onClick = onCancel) { Text("Cancel") }
    }
  }
}

@Composable
private fun TasksTab(vm: FieldViewModel, s: UiState) {
  if (s.myTasks.isEmpty()) {
    Text("No tasks. Tasks arrive over the mesh only after a named commander approves them.", Modifier.padding(16.dp))
    return
  }
  LazyColumn(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    items(s.myTasks, key = { it.taskId }) { t ->
      Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(t.description, style = MaterialTheme.typography.titleMedium)
          Text("Approved by ${t.approvedBy} · ${t.status.replace('_', ' ')}", style = MaterialTheme.typography.bodySmall)
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (t.status == "open") Button(onClick = { vm.setTask(t, "acknowledged") }) { Text("Acknowledge") }
            if (t.status == "acknowledged" || t.status == "in_progress") {
              Button(onClick = { vm.setTask(t, "done") }) { Text("Done") }
              OutlinedButton(onClick = { vm.setTask(t, "unable") }) { Text("Unable") }
            }
            OutlinedButton(onClick = { vm.briefTask(t) }, enabled = s.briefs[t.taskId] != BriefState.Working) { Text("Brief me") }
          }
          s.briefs[t.taskId]?.let { TaskBriefView(it) }
        }
      }
    }
  }
}

@Composable
private fun StatusTab(vm: FieldViewModel, s: UiState) {
  var url by rememberSaveable { mutableStateOf(vm.radioSimUrl) }
  var confirmReset by remember { mutableStateOf(false) }
  Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    Text("Device ${s.deviceId}", style = MaterialTheme.typography.titleMedium)
    Text("Incident ${s.incidentId}")
    Text(if (s.keyProtection == "none") "Reports are not signed (no device key)" else "Reports signed with a device key (${s.keyProtection})")
    Text(s.model.label)
    if (s.model == FieldAI.ModelState.DOWNLOADABLE) Button(onClick = { vm.downloadModel() }, enabled = s.downloadProgress == null) { Text("Download Gemini Nano") }
    Text("Uplink: ${if (s.uplink) "online" else "offline"}")
    Text("Mesh (simulated radio): ${if (s.radio == RadioSimTransport.Status.OPEN) "on" else "off"}", style = MaterialTheme.typography.titleSmall)
    s.peers.forEach { p -> Text("• ${p.deviceId} · ${if (p.caps == "none") "no model" else p.caps + " model"}") }
    OutlinedTextField(url, { url = it }, Modifier.fillMaxWidth(), label = { Text("RadioSim URL") }, singleLine = true)
    OutlinedButton(onClick = { vm.connectRadio(url.trim()) }) { Text("Reconnect radio") }
    Text("RadioSim decides which devices are in range. The sync and the apps are real.", style = MaterialTheme.typography.bodySmall)
    Text("Activity", style = MaterialTheme.typography.titleSmall)
    s.log.take(30).forEach { l -> Text("${TIME.format(l.at)}  ${l.text}", style = MaterialTheme.typography.bodySmall) }
    if (confirmReset) {
      Text("Delete every report on this phone?")
      Row { Button(onClick = { vm.reset(); confirmReset = false }) { Text("Delete") }; TextButton(onClick = { confirmReset = false }) { Text("Cancel") } }
    } else {
      OutlinedButton(onClick = { confirmReset = true }) { Text("Reset demo journal") }
    }
  }
}
