package org.beacongrid.field

import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import org.beacongrid.field.ui.Ledger
import org.beacongrid.field.ui.LedgerAction
import org.beacongrid.field.ui.LedgerBadge
import org.beacongrid.field.ui.LedgerButton
import org.beacongrid.field.ui.LedgerCard
import org.beacongrid.field.ui.LedgerRule
import org.beacongrid.field.ui.MonoLabel
import org.beacongrid.field.ui.MonoText
import org.beacongrid.field.ui.highlightPlaceholders
import org.beacongrid.field.ui.ledgerFieldColors
import org.beacongrid.mesh.CommentView
import org.beacongrid.mesh.MAX_COMMENT
import org.beacongrid.mesh.commentKey

/**
 * The comment thread on a report, task, place note or call for help
 * (apps/command-web/src/ui/CommentThread.tsx is the reference). Anyone can add to it; comments
 * travel the mesh like reports and go through the same pre-send check as chat messages.
 */

private val HM = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault())

private fun hm(iso: String): String = runCatching { HM.format(Instant.parse(iso)) }.getOrDefault("--:--")

/** "just now", "12 min ago", "3 h ago", "2 d ago". */
internal fun ageText(at: String, now: Instant = Instant.now()): String {
  val m = runCatching { Duration.between(Instant.parse(at), now).toMinutes() }.getOrDefault(0L).coerceAtLeast(0)
  return when {
    m < 1 -> "just now"
    m < 60 -> "$m min ago"
    m < 24 * 60 -> "${m / 60} h ago"
    else -> "${m / (24 * 60)} d ago"
  }
}

/** Who wrote something: "This phone", the device's own name, the label it carried, or its id. */
internal fun authorText(s: UiState, deviceId: String, label: String = ""): String = when {
  deviceId == s.deviceId -> "This phone"
  deviceId in s.view.deviceNames -> s.label(deviceId)
  label.isNotBlank() -> "$label ($deviceId)"
  else -> deviceId
}

/**
 * A collapsible thread: "Comments (n)" opens the list and a composer. [alwaysOpen] skips the
 * toggle (used where the thread is already behind its own button, as on an SOS strip).
 */
@Composable
fun CommentThread(vm: FieldViewModel, s: UiState, targetType: String, targetId: String, alwaysOpen: Boolean = false) {
  val l = Ledger.colors
  val key = commentKey(targetType, targetId)
  val comments = s.comments(targetType, targetId)
  var open by rememberSaveable(key) { mutableStateOf(alwaysOpen) }
  // A review or an Edit for this thread opens it.
  val mine = s.commentCheck?.draft?.key == key || s.commentRestore?.key == key
  LaunchedEffect(mine) { if (mine) open = true }
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    if (!alwaysOpen) {
      Row(
        Modifier
          .fillMaxWidth()
          .heightIn(min = 48.dp)
          .clickable(role = Role.Button, onClickLabel = if (open) "Hide comments" else "Show comments") { open = !open }
          .semantics { stateDescription = if (open) "Shown" else "Hidden" },
        verticalAlignment = Alignment.CenterVertically,
      ) {
        MonoText("Comments (${comments.size})", Modifier.weight(1f), color = l.ink, bold = true)
        Text(if (open) "Hide ▴" else "Show ▾", color = l.ink, style = MaterialTheme.typography.labelLarge)
      }
    } else {
      MonoText("Comments (${comments.size})", Modifier.semantics { heading() }, color = l.ink, bold = true)
    }
    if (open) {
      if (comments.isEmpty()) {
        Text("No comments yet.", style = MaterialTheme.typography.bodySmall, color = l.muted)
      } else {
        Column(Modifier.fillMaxWidth().border(1.dp, l.ink, RectangleShape)) {
          comments.forEachIndexed { i, c ->
            if (i > 0) LedgerRule(l.rule)
            CommentRow(vm, s, c)
          }
        }
      }
      CommentComposer(vm, s, targetType, targetId)
    }
  }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun CommentRow(vm: FieldViewModel, s: UiState, c: CommentView) {
  val l = Ledger.colors
  val mine = c.authorDeviceId == s.deviceId
  var image by remember(c.evidenceHashes) { mutableStateOf<Bitmap?>(null) }
  val hash = c.evidenceHashes.firstOrNull()
  LaunchedEffect(hash, s.blobs) { if (hash != null && hash in s.blobs) image = vm.photo(hash) }
  Column(
    Modifier.fillMaxWidth().background(if (mine) l.surface2 else l.surface).padding(horizontal = 10.dp, vertical = 8.dp),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      MonoText("${hm(c.at)} · ${authorText(s, c.authorDeviceId, c.authorLabel)}", color = l.ink, caps = false)
      if (c.privacyClass == "person_related") LedgerBadge("Person · off cloud", l.ink)
    }
    if (c.text.isNotBlank()) Text(c.text, style = MaterialTheme.typography.bodyMedium)
    if (hash != null) {
      val img = image
      if (img != null) Image(img.asImageBitmap(), "Photo attached to the comment", Modifier.fillMaxWidth().heightIn(max = 160.dp), contentScale = ContentScale.Crop)
      else Text("Photo still crossing the mesh", style = MaterialTheme.typography.bodySmall, color = l.muted)
    }
  }
}

@Composable
private fun CommentComposer(vm: FieldViewModel, s: UiState, targetType: String, targetId: String) {
  val context = LocalContext.current
  val l = Ledger.colors
  val key = commentKey(targetType, targetId)
  var text by rememberSaveable(key) { mutableStateOf("") }
  var person by rememberSaveable(key) { mutableStateOf(false) }
  var photo by remember(key) { mutableStateOf<ByteArray?>(null) }
  val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
    photo = uri?.let { context.contentResolver.openInputStream(it)?.use { st -> st.readBytes() } }
  }
  LaunchedEffect(s.commentRestore) {
    val d = s.commentRestore
    if (d != null && d.key == key) { text = d.text; person = d.personRelated; photo = d.jpeg; vm.commentRestored() }
  }
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    OutlinedTextField(
      text, { text = it.take(MAX_COMMENT) }, Modifier.fillMaxWidth().heightIn(min = 72.dp),
      label = { Text("Add a comment") },
      supportingText = { Text("${text.length} / $MAX_COMMENT", style = MonoLabel) },
      colors = ledgerFieldColors(),
    )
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
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
      Text("About a person: stays off the cloud", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
      Switch(person, { person = it })
    }
    val check = s.commentCheck
    when {
      check != null && check.draft.key == key -> when (check) {
        is CommentCheckState.Checking -> LedgerCard(
          Modifier.semantics { liveRegion = LiveRegionMode.Polite },
          header = "Checking on this phone…",
          actions = listOf(LedgerAction("Skip check and send") { vm.skipCommentCheck() }),
        ) {
          Text(
            if (check.onDevice) "Gemini Nano is looking for personal details and photo problems. Nothing is sent for this check."
            else "Looking for phone numbers, emails and names (rules only: no on-device model).",
            style = MaterialTheme.typography.bodyMedium,
          )
        }
        is CommentCheckState.Review -> CommentReviewCard(check) { vm.resolveCommentReview(it) }
      }
      else -> {
        LedgerButton(
          "Check and send",
          onClick = {
            vm.addComment(targetType, targetId, text, photo, person)
            text = ""; photo = null; person = false
          },
          modifier = Modifier.fillMaxWidth(),
          primary = true,
          // One comment check at a time, across every thread.
          enabled = check == null && (text.isNotBlank() || photo != null),
        )
        if (check != null) Text("Another comment is being checked: finish that first.", style = MaterialTheme.typography.bodySmall, color = l.muted)
      }
    }
    Text(
      if (person) "Not checked before sending: personal details are expected. Never sent to a cloud model."
      else "Checked on this phone before sending. Every device that relays a comment can read it.",
      style = MaterialTheme.typography.bodySmall, color = l.muted,
    )
  }
}

@Composable
private fun CommentReviewCard(r: CommentCheckState.Review, onAction: (String) -> Unit) {
  val l = Ledger.colors
  val res = r.result
  LedgerCard(
    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    header = "Before you send",
    headerEnd = if (res.checkedBy == "model") "On this phone" else "Rules only",
    headerIsHeading = true,
    actions = buildList {
      if (res.personal != null) add(LedgerAction("Send redacted", primary = true) { onAction("redacted") })
      add(LedgerAction("Send as written") { onAction("as_is") })
      add(LedgerAction("Edit") { onAction("edit") })
    },
  ) {
    res.personal?.let { p ->
      Text("Personal details: ${p.kinds.joinToString { kindLabel(it) }}", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
      MonoText("Suggested:")
      Text(highlightPlaceholders(p.redacted, l.highlight), style = MaterialTheme.typography.bodyMedium)
    }
    if (res.photoProblem != "none") Text("The photo may be unusable: ${photoLabel(res.photoProblem)}", style = MaterialTheme.typography.bodyMedium)
    Text("AI suggests; you decide. Nothing is sent until you choose.", style = MaterialTheme.typography.bodySmall, color = l.muted)
  }
}
