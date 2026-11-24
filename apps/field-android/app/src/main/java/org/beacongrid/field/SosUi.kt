package org.beacongrid.field

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.beacongrid.field.ui.Ledger
import org.beacongrid.field.ui.LedgerAction
import org.beacongrid.field.ui.LedgerActionRow
import org.beacongrid.field.ui.LedgerRule
import org.beacongrid.field.ui.MonoLabel
import org.beacongrid.field.ui.MonoText
import org.beacongrid.field.ui.ledgerFieldColors
import org.beacongrid.mesh.SOS_REASONS
import org.beacongrid.mesh.SosView
import org.beacongrid.mesh.distanceAndDirection
import org.beacongrid.mesh.simLocation

private const val HOLD_MS = 2000

/**
 * The "NEED HELP" button in the header, on every tab. Press and hold for 2 seconds to raise (the
 * fill shows progress); a plain tap only explains. TalkBack users get a click action and a custom
 * action that open a confirm dialog instead of the hold.
 */
@Composable
fun NeedHelpButton(onRaise: () -> Unit, modifier: Modifier = Modifier) {
  val l = Ledger.colors
  val progress = remember { Animatable(0f) }
  val scope = rememberCoroutineScope()
  val haptic = LocalHapticFeedback.current
  val raise by rememberUpdatedState(onRaise)
  var hint by remember { mutableStateOf(false) }
  var holding by remember { mutableStateOf(false) }
  var confirm by remember { mutableStateOf(false) }
  LaunchedEffect(hint) { if (hint) { delay(3000); hint = false } }
  Column(modifier, horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
    Box(
      Modifier
        .heightIn(min = 48.dp)
        .widthIn(min = 112.dp)
        .border(2.dp, l.ink, RectangleShape)
        .background(l.danger)
        // The fill grows left to right while held; the label stays readable on both grounds.
        .drawBehind { if (progress.value > 0f) drawRect(l.ink, size = Size(size.width * progress.value, size.height)) }
        .semantics {
          role = Role.Button
          contentDescription = "Need help"
          stateDescription = "Hold for 2 seconds to call for help, or double-tap to confirm"
          onClick(label = "Call for help") { confirm = true; true }
          customActions = listOf(CustomAccessibilityAction("Call for help") { confirm = true; true })
        }
        .pointerInput(Unit) {
          detectTapGestures(onPress = {
            hint = false
            holding = true
            val job = scope.launch {
              progress.snapTo(0f)
              progress.animateTo(1f, tween(HOLD_MS, easing = LinearEasing))
              haptic.performHapticFeedback(HapticFeedbackType.LongPress)
              raise()
            }
            tryAwaitRelease()
            holding = false
            if (job.isActive) {
              job.cancel()
              hint = true
              scope.launch { progress.animateTo(0f, tween(150)) }
            } else {
              progress.snapTo(0f)
            }
          })
        }
        .padding(horizontal = 12.dp, vertical = 8.dp),
      contentAlignment = Alignment.Center,
    ) {
      Text(
        if (holding) "KEEP HOLDING" else "NEED HELP",
        color = l.onStrong,
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
      )
    }
    if (hint) {
      Text(
        "Hold for 2 seconds to call for help",
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        style = MaterialTheme.typography.bodySmall, color = l.ink,
      )
    }
  }
  if (confirm) {
    ConfirmDialog(
      title = "Call for help?",
      text = "Everyone on the mesh gets an alert with your position (simulated) and battery, even if location sharing is off.",
      confirmLabel = "Call for help",
      onConfirm = { confirm = false; onRaise() },
      onDismiss = { confirm = false },
    )
  }
}

@Composable
private fun ConfirmDialog(title: String, text: String, confirmLabel: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
  val l = Ledger.colors
  AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(title, Modifier.semantics { heading() }) },
    text = { Text(text, style = MaterialTheme.typography.bodyLarge) },
    confirmButton = {
      TextButton(onClick = onConfirm, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(confirmLabel, color = l.danger, fontWeight = FontWeight.Bold)
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss, modifier = Modifier.heightIn(min = 48.dp)) { Text("Cancel", color = l.ink) }
    },
    containerColor = l.surface, titleContentColor = l.ink, textContentColor = l.ink,
  )
}

/** An outlined button on a `danger` strip: `on-strong` text and border, 48 dp tall. */
@Composable
private fun StripButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
  val l = Ledger.colors
  Box(
    modifier
      .heightIn(min = 48.dp)
      .border(1.dp, l.onStrong, RectangleShape)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 12.dp, vertical = 8.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(text, color = l.onStrong, style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold))
  }
}

private fun minutesAgo(at: String, now: Instant): String {
  val m = runCatching { Duration.between(Instant.parse(at), now).toMinutes() }.getOrDefault(0L).coerceAtLeast(0)
  return if (m == 0L) "just now" else "$m min ago"
}

private fun reasonsText(reasons: List<String>) = reasons.joinToString(", ")

/** Every SOS strip, mine first; shown above every tab. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun SosStrips(vm: FieldViewModel, s: UiState, now: Instant) {
  s.mySos?.let { MySosStrip(vm, s, it) }
  s.othersSos.take(3).forEach { OtherSosStrip(vm, s, it, now) }
}

/** This phone's active call for help: delivery, who has seen it, details, and "I'm OK now". */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun MySosStrip(vm: FieldViewModel, s: UiState, sos: SosView) {
  val l = Ledger.colors
  var confirmOk by remember { mutableStateOf(false) }
  var showComments by rememberSaveable(sos.sosId) { mutableStateOf(false) }
  Column(Modifier.fillMaxWidth()) {
    Column(
      Modifier
        .fillMaxWidth()
        .background(l.danger)
        .semantics { liveRegion = LiveRegionMode.Polite }
        .padding(horizontal = 16.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Text(
        "HELP REQUESTED", Modifier.semantics { heading() }, color = l.onStrong,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
      )
      MonoText(
        "${s.sosDelivery(sos)} · ${if (sos.location != null) "position sent" else "no position"}" +
          (sos.battery?.let { " · battery $it%" } ?: ""),
        color = l.onStrong, bold = true,
      )
      Text(
        if (sos.acks.isEmpty()) "Not seen by anyone yet"
        else sos.acks.joinToString("; ") { "Seen by ${it.by} (${it.deviceId})" },
        color = l.onStrong, style = MaterialTheme.typography.bodyMedium,
      )
      FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (s.sosDetailsFor != sos.sosId) StripButton("Add details", onClick = { vm.openSosDetails(sos.sosId) })
        StripButton("I'm OK now", onClick = { confirmOk = true })
        CommentsButton(s, sos.sosId, showComments) { showComments = !showComments }
      }
    }
    if (s.sosDetailsFor == sos.sosId) SosDetailsCard(vm, sos)
    if (showComments) SosComments(vm, s, sos.sosId)
    LedgerRule()
  }
  if (confirmOk) {
    ConfirmDialog(
      title = "Cancel your call for help?",
      text = "Everyone on the mesh is told you are OK now.",
      confirmLabel = "I'm OK now",
      onConfirm = { confirmOk = false; vm.resolveMySos() },
      onDismiss = { confirmOk = false },
    )
  }
}

/** Optional details after raising: reasons and a short note, sent to everyone as a chat message. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun SosDetailsCard(vm: FieldViewModel, sos: SosView) {
  val l = Ledger.colors
  var reasons by rememberSaveable(sos.sosId) { mutableStateOf(listOf<String>()) }
  var note by rememberSaveable(sos.sosId) { mutableStateOf("") }
  Column(Modifier.fillMaxWidth().background(l.surface)) {
    LedgerRule()
    Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      MonoText("Your call for help is sent. Add details (optional)", Modifier.semantics { heading() }, color = l.ink, bold = true)
      FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        SOS_REASONS.forEach { r ->
          val on = r in reasons
          LedgerFilterChip(on, { reasons = if (on) reasons - r else reasons + r }, r)
        }
      }
      OutlinedTextField(
        note, { note = it.take(140) }, Modifier.fillMaxWidth(),
        label = { Text("Short note, e.g. leg hurt, on the 2nd floor") },
        supportingText = { Text("${note.length} / 140", style = MonoLabel) },
        colors = ledgerFieldColors(),
      )
      Text("Sent to everyone as a message that names your SOS.", style = MaterialTheme.typography.bodySmall, color = l.muted)
    }
    LedgerRule()
    LedgerActionRow(
      listOf(
        LedgerAction("Send update", primary = true, enabled = reasons.isNotEmpty() || note.isNotBlank()) {
          vm.sendSosDetails(sos.sosId, SOS_REASONS.filter { it in reasons }, note)
        },
        LedgerAction("Not now") { vm.dismissSosDetails() },
      ),
    )
  }
}

/** Another device's active call for help: who, where from here, why, when; and two responses. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun OtherSosStrip(vm: FieldViewModel, s: UiState, sos: SosView, now: Instant) {
  val l = Ledger.colors
  var confirmReached by remember { mutableStateOf(false) }
  var showComments by rememberSaveable(sos.sosId) { mutableStateOf(false) }
  val here = s.simPosition?.let { simLocation(it.first, it.second) }
  val loc = sos.location
  val where = if (here != null && loc != null) distanceAndDirection(here, loc) else "position unknown"
  val line = listOfNotNull(
    "SOS · ${s.label(sos.deviceId)} needs help",
    where,
    sos.reasons.takeIf { it.isNotEmpty() }?.let(::reasonsText),
    minutesAgo(sos.at, now),
  ).joinToString(" · ")
  val mine = sos.acks.firstOrNull { it.deviceId == s.deviceId }
  Column(
    Modifier
      .fillMaxWidth()
      .background(l.danger)
      .semantics { liveRegion = LiveRegionMode.Assertive }
      .padding(horizontal = 16.dp, vertical = 10.dp),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Text(line, Modifier.semantics { heading() }, color = l.onStrong, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold))
    if (sos.note.isNotBlank()) Text("“${sos.note}”", color = l.onStrong, style = MaterialTheme.typography.bodyMedium)
    val others = sos.acks.filter { it.deviceId != s.deviceId }
    if (others.isNotEmpty() || sos.battery != null) {
      MonoText(
        listOfNotNull(
          sos.battery?.let { "Battery $it%" },
          others.takeIf { it.isNotEmpty() }?.joinToString(", ", prefix = "On the way: ") { it.by },
        ).joinToString(" · "),
        color = l.onStrong, caps = false,
      )
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      if (mine == null) StripButton("I'm on my way", onClick = { vm.acknowledgeSos(sos) })
      else Text("You said you're on your way", Modifier.heightIn(min = 48.dp).padding(vertical = 12.dp), color = l.onStrong, style = MaterialTheme.typography.bodyMedium)
      StripButton("Help reached them", onClick = { confirmReached = true })
      CommentsButton(s, sos.sosId, showComments) { showComments = !showComments }
    }
  }
  if (showComments) SosComments(vm, s, sos.sosId)
  LedgerRule()
  if (confirmReached) {
    ConfirmDialog(
      title = "Help reached them?",
      text = "This clears the alert for ${s.label(sos.deviceId)} on every device, under your name.",
      confirmLabel = "Help reached them",
      onConfirm = { confirmReached = false; vm.resolveOtherSos(sos) },
      onDismiss = { confirmReached = false },
    )
  }
}

/** "Comments (n)" on an SOS strip: opens the thread under the strip. */
@Composable
private fun CommentsButton(s: UiState, sosId: String, open: Boolean, onClick: () -> Unit) {
  val n = s.comments("sos", sosId).size
  StripButton(if (open) "Hide comments" else "Comments ($n)", onClick = onClick)
}

/** The SOS thread under its strip; capped in height so the tab below stays reachable. */
@Composable
private fun SosComments(vm: FieldViewModel, s: UiState, sosId: String) {
  val l = Ledger.colors
  Column(Modifier.fillMaxWidth().background(l.surface)) {
    LedgerRule()
    Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 10.dp)) {
      CommentThread(vm, s, "sos", sosId, alwaysOpen = true)
    }
  }
}
