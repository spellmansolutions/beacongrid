import BeaconGridKit
import SwiftUI
import UIKit

/// Seconds the NEED HELP button must be held, so it is not pressed by accident.
private let holdSeconds = 2.0

/// The red NEED HELP button in every tab's header. Press and hold for 2 seconds to call for help
/// (a fill shows the progress); a tap only explains. VoiceOver gets an action that asks to confirm.
/// While this phone's SOS is active it opens the details sheet instead (never a second SOS).
struct NeedHelpButton: View {
  @Environment(FieldModel.self) private var model
  @State private var progress: CGFloat = 0
  @State private var holdStarted: Date?
  @State private var showHint = false
  @State private var confirm = false

  var body: some View {
    let active = model.mySos != nil
    HStack(spacing: 6) {
      Image(systemName: active ? "checkmark.circle.fill" : "exclamationmark.triangle.fill").imageScale(.small)
      Text(active ? "HELP CALLED" : "NEED HELP").font(Ledger.label).lineLimit(1).fixedSize()
    }
    .padding(.horizontal, 10)
    .frame(minWidth: 44, minHeight: 44)
    .foregroundStyle(Ledger.onStrong)
    .background(alignment: .leading) {
      GeometryReader { g in
        ZStack(alignment: .leading) {
          Ledger.danger
          // Hold progress: a darker band growing left to right.
          Rectangle().fill(Ledger.ink.opacity(0.45)).frame(width: g.size.width * progress)
        }
      }
    }
    .border(Ledger.ink, width: Ledger.hair)
    .contentShape(Rectangle())
    .onLongPressGesture(minimumDuration: active ? 0.01 : holdSeconds, maximumDistance: 40) {
      holdStarted = nil
      progress = 0
      Task { await model.raiseSos() }
    } onPressingChanged: { pressing in
      guard !active else { return }
      if pressing {
        holdStarted = Date()
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        withAnimation(.linear(duration: holdSeconds)) { progress = 1 }
      } else {
        let held = holdStarted.map { Date().timeIntervalSince($0) } ?? holdSeconds
        holdStarted = nil
        withAnimation(.easeOut(duration: 0.15)) { progress = 0 }
        if held < holdSeconds - 0.05 { showHint = true }
      }
    }
    .popover(isPresented: $showHint, attachmentAnchor: .rect(.bounds), arrowEdge: .top) {
      Text("Hold for 2 seconds to call for help")
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(Ledger.ink)
        .padding(12)
        .presentationCompactAdaptation(.popover)
        .task {
          try? await Task.sleep(for: .seconds(2.5))
          showHint = false
        }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(.isButton)
    .accessibilityLabel(active ? "Help called" : "Need help")
    .accessibilityHint(active ? "Opens the details of your call for help" : "Calls the team for help, with your position")
    .accessibilityAction {
      if active { model.sosDetailsOpen = true } else { confirm = true }
    }
    .alert("Call for help?", isPresented: $confirm) {
      Button("Call for help", role: .destructive) { Task { await model.raiseSos() } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Your team gets an SOS with your position and battery, ahead of everything else on the mesh.")
    }
  }
}

/// Full-width `danger` strips above every tab: this phone's own active SOS, and other devices'.
struct SosStrips: View {
  @Environment(FieldModel.self) private var model

  var body: some View {
    VStack(spacing: 0) {
      if let mine = model.mySos { MySosStrip(s: mine) }
      ForEach(model.othersSos.prefix(2)) { OtherSosStrip(s: $0) }
    }
  }
}

private struct SosStripChrome: ViewModifier {
  func body(content: Content) -> some View {
    content
      .padding(.horizontal, Ledger.pad).padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .foregroundStyle(Ledger.onStrong)
      .background(Ledger.danger)
      .overlay(alignment: .bottom) { Rectangle().fill(Ledger.ink).frame(height: Ledger.hair) }
  }
}

/// Buttons on the red strip: `surface` cells with a 1 pt ink border, so they read on the fill.
private struct SosActions<Content: View>: View {
  @ViewBuilder var content: Content
  var body: some View {
    LedgerActionRow { content }
      .border(Ledger.ink, width: Ledger.hair)
  }
}

struct MySosStrip: View {
  @Environment(FieldModel.self) private var model
  let s: SosView
  @State private var confirmOK = false

  var body: some View {
    let seen = s.acks.map { "\($0.by) (\($0.deviceId))" }
    VStack(alignment: .leading, spacing: 6) {
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Image(systemName: "exclamationmark.triangle.fill").imageScale(.small)
          Text("HELP REQUESTED · \(model.sosDelivery(s))").font(Ledger.label)
        }
        Text(seen.isEmpty ? "Not seen by anyone yet. Your call goes to every phone in range." : "Seen by \(seen.joined(separator: ", "))")
          .font(.subheadline.weight(.semibold))
          .fixedSize(horizontal: false, vertical: true)
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(
        "Help requested. Delivery: \(model.sosDelivery(s).lowercased()). " + (seen.isEmpty ? "Not seen by anyone yet." : "Seen by \(seen.joined(separator: ", ")).")
      )
      .accessibilityAddTraits(.isHeader)
      SosActions {
        Button("Add details") { model.sosDetailsOpen = true }.buttonStyle(.ledgerCell)
        Button("I'm OK now") { confirmOK = true }.buttonStyle(.ledgerCellStrong)
      }
    }
    .modifier(SosStripChrome())
    .alert("Are you OK now?", isPresented: $confirmOK) {
      Button("I'm OK now") { Task { await model.resolveSos(s) } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("This closes your call for help for everyone.")
    }
  }
}

struct OtherSosStrip: View {
  @Environment(FieldModel.self) private var model
  let s: SosView
  @State private var confirmReached = false

  var body: some View {
    let reasons = s.reasons.map(\.rawValue).joined(separator: ", ")
    let parts = ["\(model.label(s.deviceId)) needs help", model.sosDirection(s)] + (reasons.isEmpty ? [] : [reasons]) + ["\(model.sosMinutesAgo(s)) min ago"]
    VStack(alignment: .leading, spacing: 6) {
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Image(systemName: "exclamationmark.triangle.fill").imageScale(.small)
          Text("SOS · " + parts.joined(separator: " · "))
            .font(.subheadline.weight(.bold))
            .fixedSize(horizontal: false, vertical: true)
        }
        if !s.note.isEmpty { Text(s.note).font(.subheadline).fixedSize(horizontal: false, vertical: true) }
        if !s.acks.isEmpty {
          Text("On the way: " + s.acks.map(\.by).joined(separator: ", ")).font(Ledger.mono)
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(
        "SOS. " + parts.joined(separator: ", ") + (s.note.isEmpty ? "" : ". \(s.note)")
          + (s.acks.isEmpty ? "" : ". On the way: \(s.acks.map(\.by).joined(separator: ", "))")
      )
      .accessibilityAddTraits(.isHeader)
      SosActions {
        if model.hasAcknowledged(s) {
          Text("You're on your way").font(.body.weight(.semibold)).foregroundStyle(Ledger.ink)
            .frame(maxWidth: .infinity, minHeight: Ledger.minTap).background(Ledger.surface)
        } else {
          Button("I'm on my way") { Task { await model.acknowledgeSos(s) } }.buttonStyle(.ledgerCellStrong)
        }
        Button("Help reached them") { confirmReached = true }.buttonStyle(.ledgerCell)
      }
    }
    .modifier(SosStripChrome())
    .alert("Has help reached them?", isPresented: $confirmReached) {
      Button("Help reached them") { Task { await model.resolveSos(s) } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("This closes \(model.label(s.deviceId))'s call for help for everyone, signed \(model.signingName).")
    }
  }
}

/// After raising: optional reasons and a short note, sent to everyone as a chat message.
struct SosDetailsSheet: View {
  @Environment(FieldModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var reasons: [SosReason] = []
  @State private var note = ""

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if let s = model.mySos {
            Text("Help requested. Your team has your position" + (s.location == nil ? " (not known yet)" : "") + ". Delivery: \(model.sosDelivery(s)).")
              .font(.body.weight(.semibold))
              .fixedSize(horizontal: false, vertical: true)
          }
          LedgerLabel("What is wrong? (optional)")
          FlowChips(reasons: $reasons)
          LedgerLabel("Short note (optional)")
          TextField("e.g. Leg hurt, under the stairs", text: $note, axis: .vertical)
            .lineLimit(2...4)
            .ledgerInput()
            .onChange(of: note) { _, v in if v.count > 140 { note = String(v.prefix(140)) } }
            .accessibilityLabel("Short note")
          Text("\(note.count)/140 · sent to everyone as a message about your SOS").ledgerNote()
          Button("Send details") {
            Task {
              await model.sendSosDetails(reasons: reasons, note: note)
              dismiss()
            }
          }
          .buttonStyle(.ledgerPrimary)
          .disabled(reasons.isEmpty && note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          Button("Skip") { dismiss() }.buttonStyle(.ledgerSecondary)
        }
        .padding(Ledger.pad)
      }
      .background(Ledger.ground)
      .foregroundStyle(Ledger.ink)
      .navigationTitle("Help requested")
      .navigationBarTitleDisplayMode(.inline)
    }
  }
}

/// Toggle chips for SOS reasons; selected ones are filled and ticked (not colour alone).
private struct FlowChips: View {
  @Binding var reasons: [SosReason]
  var body: some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), spacing: 8)], alignment: .leading, spacing: 8) {
      ForEach(SosReason.allCases) { r in
        let on = reasons.contains(r)
        Button {
          if on { reasons.removeAll { $0 == r } } else { reasons.append(r) }
        } label: {
          HStack(spacing: 6) {
            Image(systemName: on ? "checkmark.square.fill" : "square").accessibilityHidden(true)
            Text(r.rawValue.capitalized)
          }
          .font(.body.weight(on ? .bold : .regular))
          .frame(maxWidth: .infinity, minHeight: Ledger.minTap)
          .foregroundStyle(on ? Ledger.onStrong : Ledger.ink)
          .background(on ? Ledger.danger : Ledger.surface)
          .border(Ledger.ink, width: Ledger.hair)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
      }
    }
  }
}
