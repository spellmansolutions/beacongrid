package org.beacongrid.field.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * "Field Ledger" (docs/design/ledger-theme.md): printed-form clarity, ruled lines, square corners,
 * monospace labels, one orange accent. Light and dark follow the system setting; no dynamic colour.
 */
@Immutable
data class LedgerColors(
  val ground: Color,
  val surface: Color,
  val surface2: Color,
  val ink: Color,
  val muted: Color,
  val rule: Color,
  val accent: Color,
  val onAccent: Color,
  val ondevice: Color,
  val cloud: Color,
  val danger: Color,
  val onStrong: Color,
  val highlight: Color,
  val isDark: Boolean,
)

val LedgerLight = LedgerColors(
  ground = Color(0xFFF7F6F1),
  surface = Color(0xFFFFFFFF),
  surface2 = Color(0xFFEDEBE3),
  ink = Color(0xFF17191B),
  muted = Color(0xFF4B5157),
  rule = Color(0xFFD6D3C8),
  accent = Color(0xFFB3410E),
  onAccent = Color(0xFFFFFFFF),
  ondevice = Color(0xFF1F6B3A),
  cloud = Color(0xFF1E4E8C),
  danger = Color(0xFFA3261B),
  onStrong = Color(0xFFFFFFFF),
  highlight = Color(0xFFF3E3C9),
  isDark = false,
)

val LedgerDark = LedgerColors(
  ground = Color(0xFF141617),
  surface = Color(0xFF1D2023),
  surface2 = Color(0xFF25292D),
  ink = Color(0xFFECEAE3),
  muted = Color(0xFFA9AEB4),
  rule = Color(0xFF3A3E42),
  accent = Color(0xFFF08A4B),
  onAccent = Color(0xFF141617),
  ondevice = Color(0xFF6FCF97),
  cloud = Color(0xFF8AB4F8),
  danger = Color(0xFFFF8A80),
  onStrong = Color(0xFF141617),
  highlight = Color(0xFF4A3720),
  isDark = true,
)

val LocalLedger = staticCompositionLocalOf { LedgerLight }

/** Shorthand: `Ledger.colors.ink`. */
object Ledger {
  val colors: LedgerColors
    @Composable get() = LocalLedger.current
}

/** Material 3 roles mapped from the ledger tokens, so stock components (text fields, chips, switches) fit. */
fun LedgerColors.toColorScheme(): ColorScheme {
  val base = if (isDark) darkColorScheme() else lightColorScheme()
  return base.copy(
    primary = accent, onPrimary = onAccent,
    primaryContainer = highlight, onPrimaryContainer = ink,
    inversePrimary = accent,
    secondary = ink, onSecondary = surface,
    secondaryContainer = surface2, onSecondaryContainer = ink,
    tertiary = ondevice, onTertiary = onStrong,
    tertiaryContainer = surface2, onTertiaryContainer = ink,
    background = ground, onBackground = ink,
    surface = surface, onSurface = ink,
    surfaceVariant = surface2, onSurfaceVariant = muted,
    surfaceTint = Color.Transparent,
    inverseSurface = ink, inverseOnSurface = ground,
    error = danger, onError = onStrong,
    errorContainer = surface, onErrorContainer = danger,
    outline = ink, outlineVariant = rule,
    scrim = Color.Black,
    surfaceBright = surface, surfaceDim = surface2,
    surfaceContainerLowest = surface, surfaceContainerLow = surface,
    surfaceContainer = surface, surfaceContainerHigh = surface, surfaceContainerHighest = surface2,
  )
}

private val Square = RoundedCornerShape(0.dp)
val LedgerShapes = Shapes(extraSmall = Square, small = Square, medium = Square, large = Square, extraLarge = Square)

/** Monospace label: 12 sp, used with UPPER CASE text, `muted` by default at the call site. */
val MonoLabel = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 16.sp, letterSpacing = 0.4.sp, fontWeight = FontWeight.Medium)

/** Body 16 sp; headings bold, not large (20-22 sp); secondary notes 14 sp; labels mono 12 sp. */
val LedgerTypography: Typography = Typography().let { t ->
  t.copy(
    headlineSmall = t.headlineSmall.copy(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold),
    titleLarge = t.titleLarge.copy(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.5.sp),
    titleMedium = t.titleMedium.copy(fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp),
    titleSmall = t.titleSmall.copy(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.sp),
    bodyLarge = t.bodyLarge.copy(fontSize = 16.sp, lineHeight = 24.sp, letterSpacing = 0.sp),
    bodyMedium = t.bodyMedium.copy(fontSize = 16.sp, lineHeight = 22.sp, letterSpacing = 0.sp),
    bodySmall = t.bodySmall.copy(fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.sp),
    labelLarge = t.labelLarge.copy(fontSize = 16.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp),
    labelMedium = MonoLabel,
    labelSmall = MonoLabel,
  )
}

@Composable
fun LedgerTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
  val colors = if (dark) LedgerDark else LedgerLight
  CompositionLocalProvider(LocalLedger provides colors) {
    MaterialTheme(colorScheme = colors.toColorScheme(), typography = LedgerTypography, shapes = LedgerShapes, content = content)
  }
}
