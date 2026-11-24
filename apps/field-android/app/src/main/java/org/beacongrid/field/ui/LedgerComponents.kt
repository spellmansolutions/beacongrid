package org.beacongrid.field.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.TextFieldColors
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** A horizontal rule: `ink` by default (strong rules), `rule` for hairlines between rows. */
@Composable
fun LedgerRule(color: Color = Ledger.colors.ink, thickness: Dp = 1.dp) =
  Box(Modifier.fillMaxWidth().height(thickness).background(color))

@Composable
private fun VRule(color: Color = Ledger.colors.ink) = Box(Modifier.width(1.dp).fillMaxHeight().background(color))

/** Mono caps label (12 sp). The words carry the meaning; colour only reinforces it. */
@Composable
fun MonoText(text: String, modifier: Modifier = Modifier, color: Color = Ledger.colors.muted, bold: Boolean = false, caps: Boolean = true) =
  Text(if (caps) text.uppercase() else text, modifier, color = color, style = MonoLabel.copy(fontWeight = if (bold) FontWeight.Bold else MonoLabel.fontWeight))

/** Outlined mono caps chip; [filled] only for something wrong (spec: AUTHOR KEY CONFLICT). */
@Composable
fun LedgerBadge(text: String, color: Color, filled: Boolean = false, modifier: Modifier = Modifier) {
  val l = Ledger.colors
  Text(
    text.uppercase(),
    modifier
      .border(1.dp, color, RectangleShape)
      .background(if (filled) color else Color.Transparent)
      .padding(horizontal = 6.dp, vertical = 2.dp),
    color = if (filled) l.onStrong else color,
    style = MonoLabel.copy(fontWeight = FontWeight.SemiBold),
  )
}

/** One cell of the status strip; [fill] marks a cell that needs attention (text turns `on-strong`). */
data class StripCell(val text: String, val fill: Color? = null)

@Composable
fun LedgerStrip(cells: List<StripCell>, modifier: Modifier = Modifier) {
  val l = Ledger.colors
  Row(modifier.border(1.dp, l.ink, RectangleShape).height(IntrinsicSize.Min)) {
    cells.forEachIndexed { i, c ->
      if (i > 0) VRule()
      Text(
        c.text.uppercase(),
        Modifier.background(c.fill ?: Color.Transparent).padding(horizontal = 8.dp, vertical = 4.dp),
        color = if (c.fill != null) l.onStrong else l.ink,
        style = MonoLabel,
      )
    }
  }
}

/** An equal-width cell in a card's bottom action row. [primary] is filled `ink` as in the mockups. */
data class LedgerAction(
  val label: String,
  val primary: Boolean = false,
  val enabled: Boolean = true,
  val onClick: () -> Unit,
)

@Composable
fun LedgerActionRow(actions: List<LedgerAction>, modifier: Modifier = Modifier) {
  val l = Ledger.colors
  Row(modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
    actions.forEachIndexed { i, a ->
      if (i > 0) VRule()
      val bg = when {
        !a.enabled -> l.surface2
        a.primary -> l.ink
        else -> l.surface
      }
      val fg = when {
        !a.enabled -> l.muted
        a.primary -> l.surface
        else -> l.ink
      }
      Box(
        Modifier
          .weight(1f)
          .fillMaxHeight()
          .heightIn(min = 48.dp)
          .background(bg)
          .clickable(enabled = a.enabled, role = Role.Button, onClick = a.onClick)
          .padding(horizontal = 8.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          a.label, color = fg, textAlign = TextAlign.Center,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = if (a.primary) FontWeight.SemiBold else FontWeight.Normal),
        )
      }
    }
  }
}

/**
 * Card: `surface`, 1 dp `ink` border, an optional mono caps header row ([header] left, [headerEnd]
 * right) over a 1 dp `ink` rule, and an optional action row joined to the bottom edge.
 */
@Composable
fun LedgerCard(
  modifier: Modifier = Modifier,
  header: String? = null,
  headerColor: Color = Ledger.colors.ink,
  headerEnd: String? = null,
  headerIsHeading: Boolean = false,
  actions: List<LedgerAction> = emptyList(),
  contentPadding: PaddingValues = PaddingValues(12.dp),
  content: @Composable ColumnScope.() -> Unit,
) {
  val l = Ledger.colors
  Column(modifier.fillMaxWidth().background(l.surface).border(1.dp, l.ink, RectangleShape)) {
    if (header != null) {
      Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        MonoText(header, Modifier.weight(1f).then(if (headerIsHeading) Modifier.semantics { heading() } else Modifier), color = headerColor, bold = true)
        headerEnd?.let { MonoText(it) }
      }
      LedgerRule()
    }
    Column(Modifier.fillMaxWidth().padding(contentPadding), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    if (actions.isNotEmpty()) {
      LedgerRule()
      LedgerActionRow(actions)
    }
  }
}

/** Free-standing button, 48 dp tall: primary = `accent` fill, secondary = `surface`; both 1 dp `ink` border. */
@Composable
fun LedgerButton(
  text: String,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  primary: Boolean = false,
  enabled: Boolean = true,
) {
  val l = Ledger.colors
  Button(
    onClick = onClick,
    modifier = modifier.heightIn(min = 48.dp),
    enabled = enabled,
    shape = RoundedCornerShape(0.dp),
    border = BorderStroke(1.dp, if (enabled) l.ink else l.muted),
    colors = ButtonDefaults.buttonColors(
      containerColor = if (primary) l.accent else l.surface,
      contentColor = if (primary) l.onAccent else l.ink,
      disabledContainerColor = l.surface2,
      disabledContentColor = l.muted,
    ),
    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
  ) {
    Text(text, style = MaterialTheme.typography.labelLarge.copy(fontWeight = if (primary) FontWeight.Bold else FontWeight.Normal))
  }
}

/** Text field colours: `surface` ground, 1 dp `ink` outline (2 dp `cloud` when focused, the spec's focus colour). */
@Composable
fun ledgerFieldColors(): TextFieldColors {
  val l = Ledger.colors
  return OutlinedTextFieldDefaults.colors(
    focusedContainerColor = l.surface, unfocusedContainerColor = l.surface, disabledContainerColor = l.surface2,
    focusedBorderColor = l.cloud, unfocusedBorderColor = l.ink,
    focusedLabelColor = l.cloud, unfocusedLabelColor = l.muted, cursorColor = l.ink,
    focusedTextColor = l.ink, unfocusedTextColor = l.ink,
  )
}

/** Marks `[name]`, `[phone]`… placeholders with the `highlight` ground (text stays `ink`; the brackets carry the meaning). */
fun highlightPlaceholders(text: String, highlight: Color): AnnotatedString = buildAnnotatedString {
  var last = 0
  Regex("""\[[^\]\n]{1,30}]""").findAll(text).forEach { m ->
    append(text.substring(last, m.range.first))
    pushStyle(SpanStyle(background = highlight))
    append(m.value)
    pop()
    last = m.range.last + 1
  }
  append(text.substring(last))
}
