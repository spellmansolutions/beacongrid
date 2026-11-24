import SwiftUI
import UIKit

/// "Field Ledger" theme (docs/design/ledger-theme.md): printed-form clarity, ruled lines, square
/// corners, monospace labels, one orange accent. Every colour resolves per light/dark appearance.
enum Ledger {
  // MARK: colour tokens (light, dark)

  static let groundUI = dynamic(0xF7F6F1, 0x141617)
  static let surfaceUI = dynamic(0xFFFFFF, 0x1D2023)
  static let surface2UI = dynamic(0xEDEBE3, 0x25292D)
  static let inkUI = dynamic(0x17191B, 0xECEAE3)
  static let mutedUI = dynamic(0x4B5157, 0xA9AEB4)
  static let ruleUI = dynamic(0xD6D3C8, 0x3A3E42)
  static let accentUI = dynamic(0xB3410E, 0xF08A4B)
  static let onAccentUI = dynamic(0xFFFFFF, 0x141617)
  static let ondeviceUI = dynamic(0x1F6B3A, 0x6FCF97)
  static let cloudUI = dynamic(0x1E4E8C, 0x8AB4F8)
  static let dangerUI = dynamic(0xA3261B, 0xFF8A80)
  static let onStrongUI = dynamic(0xFFFFFF, 0x141617)
  static let highlightUI = dynamic(0xF3E3C9, 0x4A3720)

  static let ground = Color(uiColor: groundUI)
  static let surface = Color(uiColor: surfaceUI)
  static let surface2 = Color(uiColor: surface2UI)
  static let ink = Color(uiColor: inkUI)
  static let muted = Color(uiColor: mutedUI)
  static let rule = Color(uiColor: ruleUI)
  static let accent = Color(uiColor: accentUI)
  static let onAccent = Color(uiColor: onAccentUI)
  static let ondevice = Color(uiColor: ondeviceUI)
  static let cloud = Color(uiColor: cloudUI)
  static let danger = Color(uiColor: dangerUI)
  static let onStrong = Color(uiColor: onStrongUI)
  static let highlight = Color(uiColor: highlightUI)

  // MARK: type (system SF; monospaced design for labels, ids, times). Text styles keep Dynamic Type.

  /// Mono caps label, 12 pt at the default size.
  static let label = Font.system(.caption, design: .monospaced).weight(.semibold)
  static let mono = Font.system(.caption, design: .monospaced)
  static let monoBody = Font.system(.callout, design: .monospaced)
  /// Headings are bold, not large (20 pt).
  static let heading = Font.title3.weight(.bold)

  // MARK: metrics
  static let pad: CGFloat = 16
  static let hair: CGFloat = 1
  static let headerRule: CGFloat = 2
  static let minTap: CGFloat = 48

  private static func dynamic(_ light: UInt32, _ dark: UInt32) -> UIColor {
    UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) }
  }

  /// System bars: ledger ground/surface, ink hairline, accent for the selected tab.
  static func applyBarAppearance() {
    let nav = UINavigationBarAppearance()
    nav.configureWithOpaqueBackground()
    nav.backgroundColor = groundUI
    nav.shadowColor = inkUI
    nav.titleTextAttributes = [.foregroundColor: inkUI]
    nav.largeTitleTextAttributes = [.foregroundColor: inkUI]
    UINavigationBar.appearance().standardAppearance = nav
    UINavigationBar.appearance().scrollEdgeAppearance = nav
    UINavigationBar.appearance().compactAppearance = nav

    let tab = UITabBarAppearance()
    tab.configureWithOpaqueBackground()
    tab.backgroundColor = surfaceUI
    tab.shadowColor = inkUI
    for item in [tab.stackedLayoutAppearance, tab.inlineLayoutAppearance, tab.compactInlineLayoutAppearance] {
      item.normal.iconColor = mutedUI
      item.normal.titleTextAttributes = [.foregroundColor: mutedUI]
      item.selected.iconColor = accentUI
      item.selected.titleTextAttributes = [.foregroundColor: accentUI, .font: UIFont.systemFont(ofSize: 10, weight: .bold)]
      item.normal.badgeBackgroundColor = accentUI
      item.normal.badgeTextAttributes = [.foregroundColor: onAccentUI]
    }
    UITabBar.appearance().standardAppearance = tab
    UITabBar.appearance().scrollEdgeAppearance = tab
  }
}

extension UIColor {
  convenience init(hex: UInt32) {
    self.init(
      red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255,
      alpha: 1)
  }
}

// MARK: - screen scaffold

/// Ledger screen: a fixed header (bold caps title, optional mono id and status strip, 2 pt ink
/// rule) over a scrolling column on the ground colour.
struct LedgerScreen<Strip: View, Content: View>: View {
  let title: String
  var trailing: String?
  @ViewBuilder var strip: Strip
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) { content }
        .padding(.horizontal, Ledger.pad)
        .padding(.vertical, Ledger.pad)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .scrollDismissesKeyboard(.interactively)
    .background(Ledger.ground)
    .foregroundStyle(Ledger.ink)
    .safeAreaInset(edge: .top, spacing: 0) {
      LedgerHeader(title: title, trailing: trailing) { strip }
    }
    .toolbar(.hidden, for: .navigationBar)
  }
}

extension LedgerScreen where Strip == EmptyView {
  init(title: String, trailing: String? = nil, @ViewBuilder content: () -> Content) {
    self.init(title: title, trailing: trailing, strip: { EmptyView() }, content: content)
  }
}

struct LedgerHeader<Strip: View>: View {
  let title: String
  var trailing: String?
  @ViewBuilder var strip: Strip

  private var titleText: some View {
    Text(title.uppercased())
      .font(Ledger.heading)
      .foregroundStyle(Ledger.ink)
      .accessibilityLabel(title)
      .accessibilityAddTraits(.isHeader)
  }

  private func trailingText(_ t: String) -> some View {
    Text(t).font(Ledger.mono).foregroundStyle(Ledger.muted).lineLimit(1)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      // The NEED HELP button sits on every screen's title row; the id moves under it when tight.
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .center) {
          titleText
          Spacer(minLength: 8)
          if let trailing { trailingText(trailing) }
          NeedHelpButton()
        }
        VStack(alignment: .leading, spacing: 4) {
          HStack(alignment: .center) {
            titleText
            Spacer(minLength: 8)
            NeedHelpButton()
          }
          if let trailing { trailingText(trailing) }
        }
      }
      strip
    }
    .padding(.horizontal, Ledger.pad)
    .padding(.top, 8)
    .padding(.bottom, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Ledger.ground)
    .overlay(alignment: .bottom) { Rectangle().fill(Ledger.ink).frame(height: Ledger.headerRule) }
  }
}

// MARK: - status strip

/// One cell of a joined status strip. Filled cells (`danger`, `ondevice`) need attention or are ready.
struct StatusCell: Identifiable {
  enum Fill { case none, danger, ondevice }
  let id: String
  let text: String
  var fill: Fill = .none
}

/// Adjacent mono cells in one 1 pt ink box, separated by 1 pt ink rules. Wraps to a column at large type sizes.
struct StatusStrip: View {
  let cells: [StatusCell]

  var body: some View {
    ViewThatFits(in: .horizontal) {
      row(vertical: false)
      row(vertical: true)
    }
  }

  @ViewBuilder private func row(vertical: Bool) -> some View {
    let layout = vertical ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
    layout {
      ForEach(Array(cells.enumerated()), id: \.element.id) { i, c in
        if i > 0 {
          Rectangle().fill(Ledger.ink)
            .frame(width: vertical ? nil : Ledger.hair, height: vertical ? Ledger.hair : nil)
            .frame(maxWidth: vertical ? .infinity : nil, maxHeight: vertical ? nil : .infinity)
        }
        Text(c.text)
          .font(Ledger.label)
          .lineLimit(1)
          .fixedSize()
          .padding(.horizontal, 8).padding(.vertical, 5)
          .frame(maxWidth: vertical ? .infinity : nil, maxHeight: .infinity, alignment: .leading)
          .foregroundStyle(c.fill == .none ? Ledger.ink : Ledger.onStrong)
          .background(c.fill == .danger ? Ledger.danger : c.fill == .ondevice ? Ledger.ondevice : Ledger.surface)
      }
    }
    .fixedSize(horizontal: !vertical, vertical: true)
    .border(Ledger.ink, width: Ledger.hair)
  }
}

// MARK: - labels and badges

/// Mono caps label in `muted`, used for section and field labels.
struct LedgerLabel: View {
  let text: String
  var color: Color = Ledger.muted
  init(_ text: String, color: Color = Ledger.muted) {
    self.text = text
    self.color = color
  }
  var body: some View {
    Text(text.uppercased()).font(Ledger.label).foregroundStyle(color).accessibilityLabel(text)
  }
}

/// Outlined mono caps badge in the badge colour; filled only for something wrong.
struct LedgerBadge: View {
  let text: String
  var color: Color = Ledger.ink
  var filled = false
  var systemImage: String?

  var body: some View {
    HStack(spacing: 4) {
      if let systemImage { Image(systemName: systemImage).imageScale(.small).accessibilityHidden(true) }
      Text(text.uppercased())
    }
    .font(Ledger.label)
    .padding(.horizontal, 6).padding(.vertical, 3)
    .foregroundStyle(filled ? Ledger.onStrong : color)
    .background(filled ? color : Color.clear)
    .border(color, width: Ledger.hair)
  }
}

// MARK: - cards

/// `surface` card with a 1 pt ink border, a mono caps header row and an optional equal-width
/// action row joined to its bottom edge. Empty slots are dropped.
struct LedgerCard<Header: View, Content: View, Actions: View>: View {
  @ViewBuilder var header: Header
  @ViewBuilder var content: Content
  @ViewBuilder var actions: Actions

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Group(subviews: header) { subs in
        if !subs.isEmpty {
          HStack(alignment: .firstTextBaseline, spacing: 8) { subs }
            .font(Ledger.label)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .bottom) { LedgerRule(color: Ledger.ink) }
        }
      }
      Group(subviews: content) { subs in
        if !subs.isEmpty {
          VStack(alignment: .leading, spacing: 0) { subs }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      LedgerActionRow { actions }
    }
    .background(Ledger.surface)
    .border(Ledger.ink, width: Ledger.hair)
  }
}

extension LedgerCard where Actions == EmptyView {
  init(@ViewBuilder header: () -> Header, @ViewBuilder content: () -> Content) {
    self.init(header: header, content: content, actions: { EmptyView() })
  }
}

/// Padded block inside a card.
struct CardBody<Content: View>: View {
  var spacing: CGFloat = 8
  @ViewBuilder var content: Content
  var body: some View {
    VStack(alignment: .leading, spacing: spacing) { content }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// Hairline between rows (`rule`), or a strong 1 pt `ink` rule.
struct LedgerRule: View {
  var color: Color = Ledger.rule
  var body: some View { Rectangle().fill(color).frame(height: Ledger.hair).frame(maxWidth: .infinity) }
}

/// Equal-width buttons joined by 1 pt ink rules, under a 1 pt ink rule. Falls back to a column
/// when the labels do not fit on one line (large Dynamic Type).
struct LedgerActionRow<Actions: View>: View {
  @ViewBuilder var actions: Actions

  var body: some View {
    Group(subviews: actions) { subs in
      if !subs.isEmpty {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 0) {
            ForEach(subs) { s in
              if s.id != subs.first?.id { Rectangle().fill(Ledger.ink).frame(width: Ledger.hair) }
              s.frame(maxWidth: .infinity)
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          VStack(spacing: 0) {
            ForEach(subs) { s in
              if s.id != subs.first?.id { LedgerRule(color: Ledger.ink) }
              s.frame(maxWidth: .infinity)
            }
          }
        }
        .overlay(alignment: .top) { LedgerRule(color: Ledger.ink) }
      }
    }
  }
}

/// A key/value row: mono caps key in `muted`, value in `ink`.
struct LedgerField<Value: View>: View {
  let key: String
  /// Read-only rows read as one VoiceOver element; rows holding a control keep it separate.
  var combine = true
  @ViewBuilder var value: Value
  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(alignment: .firstTextBaseline, spacing: 12) {
        LedgerLabel(key)
        Spacer(minLength: 8)
        value.multilineTextAlignment(.trailing)
      }
      VStack(alignment: .leading, spacing: 2) {
        LedgerLabel(key)
        value
      }
    }
    .padding(.horizontal, 12).padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: combine ? .combine : .contain)
  }
}

extension LedgerField where Value == Text {
  init(_ key: String, value: some StringProtocol) {
    self.key = key
    self.value = Text(String(value))
  }
}

// MARK: - buttons

/// Standalone buttons. Primary: `accent` fill, `on-accent` text. Secondary: `surface`, `ink` text.
/// Danger: `surface` with `danger` text. All with a 1 pt ink border, square, at least 48 pt tall.
struct LedgerButtonStyle: ButtonStyle {
  enum Kind { case primary, secondary, danger }
  var kind: Kind = .secondary
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(kind == .primary ? .body.weight(.bold) : .body.weight(.medium))
      .multilineTextAlignment(.center)
      .padding(.horizontal, 16).padding(.vertical, 10)
      .frame(maxWidth: .infinity, minHeight: Ledger.minTap)
      .foregroundStyle(foreground)
      .background(background)
      .border(Ledger.ink, width: Ledger.hair)
      .opacity(configuration.isPressed ? 0.75 : 1)
      .contentShape(Rectangle())
  }

  private var foreground: Color {
    guard enabled else { return Ledger.muted }
    switch kind {
    case .primary: return Ledger.onAccent
    case .secondary: return Ledger.ink
    case .danger: return Ledger.danger
    }
  }

  private var background: Color {
    guard enabled else { return Ledger.surface2 }
    return kind == .primary ? Ledger.accent : Ledger.surface
  }
}

/// A button cell in a card's action row: `strong` is an ink fill (the card's main action).
struct LedgerCellButtonStyle: ButtonStyle {
  var strong = false
  var danger = false
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(strong ? .body.weight(.semibold) : .body)
      .multilineTextAlignment(.center)
      .padding(.horizontal, 10).padding(.vertical, 8)
      .frame(maxWidth: .infinity, minHeight: Ledger.minTap)
      .foregroundStyle(!enabled ? Ledger.muted : strong ? Ledger.surface : danger ? Ledger.danger : Ledger.ink)
      .background(!enabled ? Ledger.surface2 : strong ? Ledger.ink : Ledger.surface)
      .opacity(configuration.isPressed ? 0.75 : 1)
      .contentShape(Rectangle())
  }
}

extension ButtonStyle where Self == LedgerButtonStyle {
  static var ledgerPrimary: LedgerButtonStyle { LedgerButtonStyle(kind: .primary) }
  static var ledgerSecondary: LedgerButtonStyle { LedgerButtonStyle(kind: .secondary) }
  static var ledgerDanger: LedgerButtonStyle { LedgerButtonStyle(kind: .danger) }
}

extension ButtonStyle where Self == LedgerCellButtonStyle {
  static var ledgerCell: LedgerCellButtonStyle { LedgerCellButtonStyle() }
  static var ledgerCellStrong: LedgerCellButtonStyle { LedgerCellButtonStyle(strong: true) }
  static var ledgerCellDanger: LedgerCellButtonStyle { LedgerCellButtonStyle(danger: true) }
}

// MARK: - inputs

extension View {
  /// Ledger input: `surface` field with a 1 pt ink border, square.
  func ledgerInput() -> some View {
    self
      .padding(.horizontal, 12).padding(.vertical, 10)
      .frame(minHeight: Ledger.minTap)
      .background(Ledger.surface)
      .border(Ledger.ink, width: Ledger.hair)
      .foregroundStyle(Ledger.ink)
  }

  /// Small secondary text in `muted` (footnote size).
  func ledgerNote() -> some View {
    self.font(.footnote).foregroundStyle(Ledger.muted).fixedSize(horizontal: false, vertical: true)
  }
}

/// Highlights redaction marks like [name] or [phone] in a note (`highlight` ground, `ink` text).
func redactionMarked(_ text: String) -> AttributedString {
  var out = AttributedString(text)
  let ns = text as NSString
  guard let re = try? NSRegularExpression(pattern: #"\[[a-z_ ]+\]"#) else { return out }
  for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)).reversed() {
    guard let r = Range(m.range, in: text), let ar = Range(r, in: out) else { continue }
    out[ar].backgroundColor = Ledger.highlight
    out[ar].foregroundColor = Ledger.ink
  }
  return out
}
