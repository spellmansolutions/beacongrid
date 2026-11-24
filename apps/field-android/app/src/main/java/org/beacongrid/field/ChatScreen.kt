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
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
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
import org.beacongrid.mesh.BroadcastView
import org.beacongrid.mesh.MessageView

/**
 * Team chat and broadcasts (apps/command-web/src/ui/ChatPanel.tsx is the reference). Messages and
 * broadcasts are journal events, so they travel the mesh like reports: store-and-forward, signed,
 * relayed hop by hop. "To" addresses a message; it does not hide it.
 */

private val HM = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault())

private fun hm(iso: String): String = runCatching { HM.format(Instant.parse(iso)) }.getOrDefault("--:--")

/** Shown above every tab while an urgent broadcast is active; tap opens the chat. */
@Composable
fun UrgentBroadcastStrip(urgent: List<BroadcastView>, onOpen: () -> Unit) {
  if (urgent.isEmpty()) return
  val l = Ledger.colors
  Column(
    Modifier
      .fillMaxWidth()
      .background(l.danger)
      .clickable(role = Role.Button, onClickLabel = "Open the team chat", onClick = onOpen)
      .semantics { liveRegion = LiveRegionMode.Assertive }
      .padding(horizontal = 16.dp, vertical = 8.dp),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    urgent.take(2).forEach { b ->
      Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        MonoText("Urgent broadcast · ${b.issuedBy} · ${hm(b.at)}", color = l.onStrong, bold = true)
        Text(b.text, color = l.onStrong, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold))
      }
    }
  }
}

/** A pinned broadcast: a Ledger card whose header is filled `danger` when urgent. */
@Composable
private fun BroadcastCard(b: BroadcastView) {
  val l = Ledger.colors
  val urgent = b.priority == "urgent"
  Column(Modifier.fillMaxWidth().background(l.surface).border(1.dp, l.ink, RectangleShape)) {
    // Stacked, not side by side: a long issuer name must never squeeze the title.
    Column(
      Modifier.fillMaxWidth().background(if (urgent) l.danger else l.surface).padding(horizontal = 12.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
      MonoText("Broadcast · ${b.priority}", Modifier.semantics { heading() }, color = if (urgent) l.onStrong else l.ink, bold = true)
      MonoText("${b.issuedBy} · ${hm(b.at)} · until ${hm(b.expiresAt)}", color = if (urgent) l.onStrong else l.muted)
    }
    LedgerRule()
    Text(b.text, Modifier.padding(12.dp), style = MaterialTheme.typography.bodyLarge)
  }
}

@Composable
fun ChatTab(vm: FieldViewModel, s: UiState, broadcasts: List<BroadcastView>) {
  val l = Ledger.colors
  var replyTo by remember { mutableStateOf<MessageView?>(null) }
  val messages = s.chatMessages
  Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
    broadcasts.forEach { BroadcastCard(it) }
    CatchUpSection(vm, s)
    if (messages.isEmpty()) {
      Text("No messages yet. Messages travel the mesh like reports, so they reach phones with no network.", color = l.muted)
    } else {
      LedgerCard(header = "Messages", headerEnd = "${messages.size}", headerIsHeading = true, contentPadding = PaddingValues(0.dp)) {
        Column {
          messages.forEachIndexed { i, m ->
            if (i > 0) LedgerRule(l.rule)
            MessageRow(vm, s, m, onReply = { replyTo = it })
          }
        }
      }
    }
    Composer(vm, s, replyTo, clearReply = { replyTo = null })
  }
}

@Composable
private fun MessageRow(vm: FieldViewModel, s: UiState, m: MessageView, onReply: (MessageView) -> Unit) {
  val l = Ledger.colors
  val mine = m.authorDeviceId == s.deviceId
  val sender = when {
    mine -> "This phone"
    m.authorDeviceId in s.view.deviceNames -> s.label(m.authorDeviceId)
    m.authorLabel.isNotBlank() -> "${m.authorLabel} (${m.authorDeviceId})"
    else -> m.authorDeviceId
  }
  val reply = m.replyTo?.let { s.view.messages[it] }
  var image by remember(m.evidenceHashes) { mutableStateOf<Bitmap?>(null) }
  val hash = m.evidenceHashes.firstOrNull()
  LaunchedEffect(hash, s.blobs) { if (hash != null && hash in s.blobs) image = vm.photo(hash) }
  Column(
    Modifier.fillMaxWidth().background(if (mine) l.surface2 else l.surface).padding(horizontal = 12.dp, vertical = 10.dp),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      MonoText("${hm(m.at)} · $sender → ${m.to?.let { s.label(it) } ?: "everyone"}", color = l.ink)
      if (m.privacyClass == "person_related") LedgerBadge("Person · off cloud", l.ink)
    }
    reply?.let { Text("↳ ${it.text.take(80)}", style = MaterialTheme.typography.bodySmall, color = l.muted) }
    if (m.text.isNotBlank()) Text(m.text, style = MaterialTheme.typography.bodyLarge)
    if (hash != null) {
      val img = image
      if (img != null) Image(img.asImageBitmap(), "Photo sent with the message", Modifier.fillMaxWidth().heightIn(max = 160.dp), contentScale = ContentScale.Crop)
      else Text("Photo still crossing the mesh", style = MaterialTheme.typography.bodySmall, color = l.muted)
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
      MonoText(s.messageDelivery(m), Modifier.weight(1f))
      Text(
        "Reply",
        Modifier
          .heightIn(min = 48.dp)
          .clickable(role = Role.Button, onClick = { onReply(m) })
          .padding(horizontal = 12.dp, vertical = 14.dp),
        color = l.ink,
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
      )
    }
  }
}

@Composable
private fun CatchUpSection(vm: FieldViewModel, s: UiState) {
  val l = Ledger.colors
  val unread = s.unreadMessages
  val working = s.catchUp == CatchUpState.Working
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      LedgerButton(
        if (working) "Summarising…" else "What did I miss${if (unread > 0) " ($unread new)" else ""}",
        onClick = { vm.catchUp() }, enabled = !working, modifier = Modifier.weight(1f),
      )
      LedgerButton("Mark all read", onClick = { vm.markChatRead() }, enabled = unread > 0)
    }
    val live = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
    when (val c = s.catchUp) {
      null, CatchUpState.Working -> {}
      is CatchUpState.Unavailable -> Text(c.message, live, style = MaterialTheme.typography.bodyMedium)
      is CatchUpState.Ready -> LedgerCard(live, header = "Catch-up · ${c.items.size} items", headerIsHeading = true, contentPadding = PaddingValues(0.dp)) {
        Column {
          Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            LedgerBadge(if (c.onDevice) "On this phone · Gemini Nano" else "Cloud · ${FieldAI.CLOUD_MODEL}", if (c.onDevice) l.ondevice else l.cloud)
          }
          c.catchUp.points.forEachIndexed { i, p ->
            val cited = c.items.getOrNull(p.item - 1)
            Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text("${i + 1}. ${p.text}", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
              cited?.let { src -> Text("(${src.kind} from ${src.from}, ${src.minutesAgo} min ago)", style = MaterialTheme.typography.bodySmall, color = l.muted) }
            }
            LedgerRule(l.rule)
          }
          if (c.catchUp.needsReply.isNotBlank()) {
            Text(
              "Waiting on an answer: ${c.catchUp.needsReply}",
              Modifier.fillMaxWidth().background(l.highlight).padding(horizontal = 12.dp, vertical = 10.dp),
              color = l.ink, style = MaterialTheme.typography.bodyMedium,
            )
          }
          Text(
            "Shown on this phone only. AI suggests; you decide.",
            Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            style = MaterialTheme.typography.bodySmall, color = l.muted,
          )
        }
      }
    }
  }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun Composer(vm: FieldViewModel, s: UiState, replyTo: MessageView?, clearReply: () -> Unit) {
  val context = LocalContext.current
  val l = Ledger.colors
  var text by rememberSaveable { mutableStateOf("") }
  var to by rememberSaveable { mutableStateOf<String?>(null) }
  var person by rememberSaveable { mutableStateOf(false) }
  var photo by remember { mutableStateOf<ByteArray?>(null) }
  var replyId by rememberSaveable { mutableStateOf<String?>(null) }
  val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
    photo = uri?.let { context.contentResolver.openInputStream(it)?.use { st -> st.readBytes() } }
  }
  // Reply: address the sender (or everyone, when replying to this phone's own message).
  LaunchedEffect(replyTo) {
    if (replyTo != null) { replyId = replyTo.messageId; to = replyTo.authorDeviceId.takeIf { it != s.deviceId } }
  }
  // Edit from the review: put the message back in the composer.
  LaunchedEffect(s.chatRestore) {
    s.chatRestore?.let { d -> text = d.text; to = d.to; person = d.personRelated; photo = d.jpeg; replyId = d.replyTo; vm.chatRestored() }
  }
  val devices = (s.knownDevices + listOfNotNull(to)).distinct()
  LedgerCard(header = "New message", headerIsHeading = true) {
    val quoted = replyId?.let { s.view.messages[it] } ?: replyTo
    if (replyId != null && quoted != null) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text("Replying to ${s.label(quoted.authorDeviceId)}: ${quoted.text.take(80)}", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = l.muted)
        Text(
          "Cancel reply",
          Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { replyId = null; clearReply() }.padding(horizontal = 8.dp, vertical = 14.dp),
          style = MaterialTheme.typography.labelLarge, color = l.ink,
        )
      }
    }
    MonoText("To")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      LedgerFilterChip(to == null, { to = null }, "Everyone on the incident")
      devices.forEach { d -> LedgerFilterChip(to == d, { to = d }, s.label(d)) }
    }
    OutlinedTextField(
      text, { text = it.take(500) }, Modifier.fillMaxWidth().heightIn(min = 96.dp),
      label = { Text("Message") },
      placeholder = { Text("e.g. Chainsaw team on its way to the north road") },
      supportingText = { Text("${text.length} / 500", style = MonoLabel) },
      colors = ledgerFieldColors(),
    )
    LedgerButton(
      if (photo == null) "Attach a photo" else "Photo attached (tap to change)",
      onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
    )
    if (photo != null) Text("Remove photo", Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { photo = null }.padding(vertical = 14.dp), color = l.ink, style = MaterialTheme.typography.labelLarge)
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
      Text("About a person: stays on the mesh, never the cloud", Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
      Switch(person, { person = it })
    }
    when (val c = s.chatCheck) {
      is ChatCheckState.Checking -> LedgerCard(
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        header = "Checking on this phone…",
        actions = listOf(LedgerAction("Skip check and send") { vm.skipChatCheck() }),
      ) {
        Text(
          if (c.onDevice) "Gemini Nano is looking for personal details and photo problems. Nothing is sent for this check."
          else "Looking for phone numbers, emails and names (rules only: no on-device model).",
          style = MaterialTheme.typography.bodyMedium,
        )
      }
      is ChatCheckState.Review -> ChatReviewCard(c) { vm.resolveChatReview(it) }
      null -> {
        LedgerButton(
          "Check and send",
          onClick = {
            vm.postMessage(text, to, photo, person, replyId)
            text = ""; photo = null; person = false; replyId = null; clearReply()
          },
          modifier = Modifier.fillMaxWidth(),
          primary = true,
          enabled = text.isNotBlank() || photo != null,
        )
      }
    }
    Text(
      "Addressed, not private: every device that relays a message can read it.",
      style = MaterialTheme.typography.bodySmall, color = l.muted,
    )
    Text(
      if (person) "Not checked before sending: personal details are expected. Never sent to a cloud model or the cloud."
      else if (s.model == FieldAI.ModelState.AVAILABLE) "Before sending, Gemini Nano checks the message on this phone for personal details and photo problems."
      else "Before sending, the message is checked on this phone for phone numbers, emails and names (rules only: no on-device model).",
      style = MaterialTheme.typography.bodySmall, color = l.muted,
    )
  }
}

@Composable
private fun ChatReviewCard(r: ChatCheckState.Review, onAction: (String) -> Unit) {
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
