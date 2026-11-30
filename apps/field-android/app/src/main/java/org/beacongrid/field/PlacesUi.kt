package org.beacongrid.field

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.time.Instant
import org.beacongrid.field.ui.Ledger
import org.beacongrid.field.ui.LedgerAction
import org.beacongrid.field.ui.LedgerBadge
import org.beacongrid.field.ui.LedgerButton
import org.beacongrid.field.ui.LedgerCard
import org.beacongrid.field.ui.LedgerRule
import org.beacongrid.field.ui.MonoLabel
import org.beacongrid.field.ui.MonoText
import org.beacongrid.field.ui.ledgerFieldColors
import org.beacongrid.mesh.DISTANCE_STEPS_M
import org.beacongrid.mesh.MAX_PLACE_TEXT
import org.beacongrid.mesh.MAX_PLACE_TITLE
import org.beacongrid.mesh.PLACE_KINDS
import org.beacongrid.mesh.PLACE_PRIORITIES
import org.beacongrid.mesh.PlaceHit
import org.beacongrid.mesh.distanceAndDirection

/**
 * Place notes ("Places near you"), apps/command-web/src/ui/PlacesPanel.tsx is the reference:
 * hazards, closed areas, water points and meeting points pinned by anyone, filtered and sorted by
 * filterPlaces from this phone's RadioSim position.
 */

internal fun placeKindLabel(k: String) = k.replace('_', ' ')

private fun distanceLabel(d: Int?) = when {
  d == null -> "Any distance"
  d >= 1000 -> "${d / 1000} km"
  else -> "$d m"
}

/** Toggle one value in a multi-select filter; empty means all. */
private fun <T> Set<T>.toggle(v: T) = if (v in this) this - v else this + v

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun PlacesSection(vm: FieldViewModel, s: UiState, now: Instant) {
  val l = Ledger.colors
  val f = s.placeFilter
  var pinning by rememberSaveable { mutableStateOf(false) }
  val hits = s.places
  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    LedgerRule(thickness = 2.dp)
    Text("Places near you", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
    Text(
      if (s.here == null) "Waiting for a position from RadioSim: showing notes at any distance."
      else "Notes pinned by the team: hazards, closed areas, supplies, meeting points.",
      style = MaterialTheme.typography.bodySmall, color = l.muted,
    )
    LedgerCard(header = "Filters", headerIsHeading = true) {
      MonoText("Priority (none picked = all)")
      FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        PLACE_PRIORITIES.forEach { p -> LedgerFilterChip(p in f.priorities, { vm.setPlaceFilter(f.copy(priorities = f.priorities.toggle(p))) }, p) }
      }
      MonoText("Kind (none picked = all)")
      FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        PLACE_KINDS.forEach { k -> LedgerFilterChip(k in f.kinds, { vm.setPlaceFilter(f.copy(kinds = f.kinds.toggle(k))) }, placeKindLabel(k)) }
      }
      MonoText("Distance")
      FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        DISTANCE_STEPS_M.forEach { d -> LedgerFilterChip(f.maxDistanceM == d, { vm.setPlaceFilter(f.copy(maxDistanceM = d)) }, distanceLabel(d)) }
      }
      Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp)
          .toggleable(value = f.includeRetired, role = Role.Switch, onValueChange = { vm.setPlaceFilter(f.copy(includeRetired = it)) }),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text("Show notes no longer valid", Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
        Switch(f.includeRetired, onCheckedChange = null)
      }
    }
    if (hits.isEmpty()) {
      Text("No place notes match these filters.", color = l.muted)
    } else {
      hits.forEach { PlaceCard(vm, s, it, now) }
    }
    if (pinning) {
      PinPlaceForm(vm, s, onDone = { pinning = false })
    } else {
      LedgerButton("Pin a note here", onClick = { pinning = true }, modifier = Modifier.fillMaxWidth())
    }
  }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun PlaceCard(vm: FieldViewModel, s: UiState, hit: PlaceHit, now: Instant) {
  val l = Ledger.colors
  val p = hit.place
  var confirming by rememberSaveable(p.placeId) { mutableStateOf(false) }
  val here = s.here
  val where = if (here != null) distanceAndDirection(here, p.location) else "position unknown"
  val retired = p.retired
  val actions = when {
    retired != null -> emptyList()
    confirming -> listOf(
      LedgerAction("Yes, no longer valid", primary = true) { vm.retirePlace(p); confirming = false },
      LedgerAction("Cancel") { confirming = false },
    )
    else -> listOf(LedgerAction("No longer valid") { confirming = true })
  }
  LedgerCard(
    header = "${p.priority} · ${placeKindLabel(p.kind)}",
    headerColor = if (p.priority == "urgent" && retired == null) l.danger else l.ink,
    headerEnd = where,
    headerIsHeading = true,
    actions = actions,
  ) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      // The priority is spelled out; colour only reinforces it.
      when (p.priority) {
        "urgent" -> LedgerBadge("⚠ Urgent", l.danger, filled = retired == null)
        "high" -> LedgerBadge("High", l.ink)
        else -> LedgerBadge("Normal", l.muted)
      }
      LedgerBadge(placeKindLabel(p.kind), l.ink)
      if (p.privacyClass == "person_related") LedgerBadge("Person · off cloud", l.ink)
      if (retired != null) LedgerBadge("No longer valid", l.muted)
    }
    Text(p.title, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
    if (p.text.isNotBlank()) Text(p.text, style = MaterialTheme.typography.bodyMedium)
    MonoText("$where · ${authorText(s, p.authorDeviceId)} · ${ageText(p.at, now)}", caps = false)
    if (retired != null) {
      Text(
        "Taken down by ${retired.by} ${ageText(retired.at, now)}${if (retired.note.isNotBlank()) ": ${retired.note}" else ""}",
        style = MaterialTheme.typography.bodySmall, color = l.muted,
      )
    }
    if (confirming) Text("This takes the note down for everyone, under your name.", style = MaterialTheme.typography.bodySmall)
    LedgerRule(l.rule)
    CommentThread(vm, s, "place", p.placeId)
  }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun PinPlaceForm(vm: FieldViewModel, s: UiState, onDone: () -> Unit) {
  val l = Ledger.colors
  var kind by rememberSaveable { mutableStateOf("hazard") }
  var priority by rememberSaveable { mutableStateOf("normal") }
  var title by rememberSaveable { mutableStateOf("") }
  var text by rememberSaveable { mutableStateOf("") }
  var person by rememberSaveable { mutableStateOf(false) }
  val located = s.simPosition != null
  LedgerCard(
    header = "Pin a note here",
    headerIsHeading = true,
    actions = listOf(
      LedgerAction("Pin note", primary = true, enabled = located && title.isNotBlank()) {
        vm.pinPlace(kind, priority, title, text, person)
        onDone()
      },
      LedgerAction("Cancel", onClick = onDone),
    ),
  ) {
    if (!located) {
      Text(
        "No position yet from RadioSim. A note is pinned where you stand, so it can be pinned once your position arrives.",
        style = MaterialTheme.typography.bodyMedium, color = l.ink,
      )
    }
    MonoText("Kind")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      PLACE_KINDS.forEach { k -> LedgerFilterChip(kind == k, { kind = k }, placeKindLabel(k)) }
    }
    MonoText("Priority")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      PLACE_PRIORITIES.forEach { p -> LedgerFilterChip(priority == p, { priority = p }, p) }
    }
    OutlinedTextField(
      title, { title = it.take(MAX_PLACE_TITLE) }, Modifier.fillMaxWidth(),
      label = { Text("Title (required), e.g. Gas smell by the school") },
      supportingText = { Text("${title.length} / $MAX_PLACE_TITLE", style = MonoLabel) },
      singleLine = true, colors = ledgerFieldColors(),
    )
    OutlinedTextField(
      text, { text = it.take(MAX_PLACE_TEXT) }, Modifier.fillMaxWidth().heightIn(min = 72.dp),
      label = { Text("Details (optional)") },
      supportingText = { Text("${text.length} / $MAX_PLACE_TEXT", style = MonoLabel) },
      colors = ledgerFieldColors(),
    )
    Row(verticalAlignment = Alignment.CenterVertically) {
      Checkbox(person, { person = it })
      Text("About a person (stays on the mesh)", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    }
    Text("Everyone on the mesh sees it, at your current position (simulated).", style = MaterialTheme.typography.bodySmall, color = l.muted)
  }
}
