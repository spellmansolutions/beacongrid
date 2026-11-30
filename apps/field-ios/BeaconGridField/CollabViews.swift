import BeaconGridKit
import PhotosUI
import SwiftUI

/// Comments, task report-backs and place notes (web reference: apps/command-web/src/ui/
/// CommentThread.tsx, PlacesPanel.tsx, TasksPanel.tsx). All are journal events: they travel the
/// mesh like reports.

// MARK: chips

/// A ledger toggle chip: selected is an ink fill with a check mark, never colour alone.
struct LedgerChip: View {
  let text: String
  let selected: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 4) {
        Image(systemName: selected ? "checkmark" : "circle").imageScale(.small).accessibilityHidden(true)
        Text(text.uppercased()).lineLimit(1)
      }
      .font(Ledger.label)
      .padding(.horizontal, 10).padding(.vertical, 6)
      .frame(minHeight: 44)
      .foregroundStyle(selected ? Ledger.surface : Ledger.ink)
      .background(selected ? Ledger.ink : Ledger.surface)
      .border(Ledger.ink, width: Ledger.hair)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(text)
    .accessibilityAddTraits(selected ? [.isSelected] : [])
  }
}

/// Chips that wrap onto as many lines as they need.
struct ChipFlow: Layout {
  var spacing: CGFloat = 6

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? .infinity
    var x: CGFloat = 0
    var y: CGFloat = 0
    var row: CGFloat = 0
    var widest: CGFloat = 0
    for s in subviews {
      let size = s.sizeThatFits(.unspecified)
      if x > 0 && x + size.width > width {
        y += row + spacing
        x = 0
        row = 0
      }
      x += size.width + spacing
      widest = max(widest, x - spacing)
      row = max(row, size.height)
    }
    return CGSize(width: proposal.width ?? widest, height: y + row)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var x = bounds.minX
    var y = bounds.minY
    var row: CGFloat = 0
    for s in subviews {
      let size = s.sizeThatFits(.unspecified)
      if x > bounds.minX && x + size.width > bounds.maxX {
        y += row + spacing
        x = bounds.minX
        row = 0
      }
      s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
      x += size.width + spacing
      row = max(row, size.height)
    }
  }
}

// MARK: comments

/// "Comments (n)" that opens the thread underneath.
struct CommentsToggle: View {
  @Environment(FieldModel.self) private var model
  let type: CommentTargetType
  let id: String
  @Binding var open: Bool

  var body: some View {
    let n = model.comments(type, id).count
    Button {
      open.toggle()
    } label: {
      Label(open ? "Hide comments" : "Comments (\(n))", systemImage: open ? "chevron.up" : "text.bubble")
    }
    .buttonStyle(.ledgerCell)
    .accessibilityLabel(open ? "Hide comments" : "Comments, \(n)")
  }
}

/// A comment thread (oldest first) and a composer: optional photo, "About a person", and the same
/// on-device check as messages.
struct CommentThread: View {
  @Environment(FieldModel.self) private var model
  let type: CommentTargetType
  let id: String

  var body: some View {
    let thread = model.comments(type, id)
    VStack(alignment: .leading, spacing: 0) {
      if thread.isEmpty {
        Text("No comments yet.").ledgerNote().padding(.horizontal, 12).padding(.vertical, 8)
      }
      ForEach(Array(thread.enumerated()), id: \.element.id) { i, c in
        if i > 0 { LedgerRule() }
        CommentRow(c: c)
      }
      LedgerRule(color: Ledger.ink)
      CommentComposer(type: type, id: id)
    }
    .background(Ledger.surface)
  }
}

struct CommentRow: View {
  @Environment(FieldModel.self) private var model
  let c: CommentView

  var body: some View {
    let mine = c.authorDeviceId == model.deviceId
    let named = model.view.deviceNames[c.authorDeviceId] != nil
    let who = mine ? "THIS PHONE" : named || c.authorLabel.isEmpty ? model.label(c.authorDeviceId) : "\(c.authorLabel) (\(c.authorDeviceId))"
    VStack(alignment: .leading, spacing: 4) {
      Text("\(clockTime(c.at)) · \(who)").font(Ledger.mono).foregroundStyle(Ledger.muted)
      if c.privacyClass == "person_related" {
        LedgerBadge(text: "Person · off cloud", color: Ledger.ink, systemImage: "lock.fill")
      }
      if !c.text.isEmpty { Text(c.text) }
      if let hash = c.evidenceHashes.first { MessagePhoto(hash: hash) }
    }
    .padding(.horizontal, 12).padding(.vertical, 8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

struct CommentComposer: View {
  @Environment(FieldModel.self) private var model
  let type: CommentTargetType
  let id: String
  @State private var text = ""
  @State private var pickerItem: PhotosPickerItem?
  @State private var photo: Data?
  @State private var person = false
  @State private var stage: Stage = .idle
  @FocusState private var focused: Bool

  enum Stage: Equatable {
    case idle, checking, sending
    case review(PreSendResult)
  }

  var body: some View {
    let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && photo == nil
    VStack(alignment: .leading, spacing: 0) {
      TextField("Add a comment", text: $text, axis: .vertical)
        .lineLimit(1...5)
        .focused($focused)
        .padding(12)
        .frame(minHeight: Ledger.minTap, alignment: .topLeading)
        .accessibilityLabel("Comment")
        .onChange(of: text) { _, t in if t.count > 500 { text = String(t.prefix(500)) } }
      LedgerRule()
      Toggle("About a person (stays off the cloud)", isOn: $person)
        .tint(Ledger.accent)
        .padding(.horizontal, 12).padding(.vertical, 4)
        .frame(minHeight: Ledger.minTap)
      if case .review(let r) = stage {
        LedgerRule()
        MessageReview(result: r) { action in
          switch action {
          case .redacted: Task { await send(r.personal?.redacted ?? text) }
          case .asWritten: Task { await send(text) }
          case .edit:
            model.say("Comment check: back to editing")
            stage = .idle
            focused = true
          }
        }
        .padding(12)
      }
      LedgerActionRow {
        PhotosPicker(selection: $pickerItem, matching: .images) {
          Label(photo == nil ? "Photo" : "Photo attached", systemImage: photo == nil ? "photo.badge.plus" : "photo.fill")
        }
        .buttonStyle(.ledgerCell)
        if photo != nil {
          Button("Remove photo") {
            photo = nil
            pickerItem = nil
          }
          .buttonStyle(.ledgerCell)
        }
        Button(stage == .checking ? "Checking…" : stage == .sending ? "Sending…" : "Check and post", action: submit)
          .buttonStyle(.ledgerCellStrong)
          .disabled(empty || stage != .idle)
      }
    }
    .onChange(of: pickerItem) { _, item in
      Task {
        guard let data = try? await item?.loadTransferable(type: Data.self), let img = UIImage(data: data) else { return }
        photo = downscaleJPEG(img)
      }
    }
  }

  /// The message check on this phone first (skipped when marked about a person).
  private func submit() {
    focused = false
    let body = text
    if person || body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      Task { await send(body) }
      return
    }
    stage = .checking
    Task {
      let r = await model.checkMessage(body)
      if r.personal == nil { await send(body) } else { stage = .review(r) }
    }
  }

  private func send(_ body: String) async {
    stage = .sending
    await model.addComment(type, id, text: body, photo: photo, personRelated: person)
    text = ""
    photo = nil
    pickerItem = nil
    person = false
    stage = .idle
  }
}

// MARK: report-back

/// "Report back": what you found (outcome), a note and an optional photo. Filed as a follow-up
/// report through the normal pre-send check, then the task is marked done (or unable).
struct ReportBackForm: View {
  @Environment(FieldModel.self) private var model
  let task: FieldTask
  let close: () -> Void
  @State private var outcome: TaskOutcome?
  @State private var note = ""
  @State private var pickerItem: PhotosPickerItem?
  @State private var photo: Data?
  @State private var personRelated = false
  @State private var stage: CaptureView.Stage = .idle
  @State private var place: (lat: Double, lon: Double)?
  @FocusState private var focused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      LedgerCard {
        Text("REPORT BACK")
      } content: {
        CardBody(spacing: 6) {
          LedgerLabel("What did you find?")
          ChipFlow {
            ForEach(TaskOutcome.allCases) { o in
              LedgerChip(text: o.label, selected: outcome == o) { outcome = o }
            }
          }
          if outcome == .unreachable {
            Text("Unreachable marks the task as unable.").ledgerNote()
          }
        }
        LedgerRule(color: Ledger.ink)
        TextField("Note, e.g. Moved the tree, one lane open", text: $note, axis: .vertical)
          .lineLimit(2...5)
          .focused($focused)
          .padding(12)
          .frame(minHeight: 72, alignment: .topLeading)
          .accessibilityLabel("Note")
          .onChange(of: note) { _, t in if t.count > 280 { note = String(t.prefix(280)) } }
        if personRelated {
          LedgerRule()
          LedgerBadge(text: "About a person · stays on the mesh", color: Ledger.ink, systemImage: "lock.fill").padding(12)
        }
      } actions: {
        PhotosPicker(selection: $pickerItem, matching: .images) {
          Label(photo == nil ? "Attach a photo" : "Photo attached", systemImage: photo == nil ? "photo.badge.plus" : "photo.fill")
        }
        .buttonStyle(.ledgerCell)
        Button("Cancel", role: .cancel, action: close).buttonStyle(.ledgerCell)
      }
      switch stage {
      case .idle, .checking, .saving:
        Button(action: submit) {
          HStack(spacing: 8) {
            Text(stage == .checking ? "Checking on this phone…" : stage == .saving ? "Sending…" : "Send report-back")
            if stage != .idle { ProgressView().tint(Ledger.onAccent) }
          }
        }
        .buttonStyle(.ledgerPrimary)
        .disabled(outcome == nil || stage != .idle)
      case .review(let r):
        PreSendReview(result: r, hasPhoto: photo != nil) { action in apply(action, to: r) }
      }
      Text("Filed as a follow-up report linked to the task's report; the task shows what you found.").ledgerNote()
    }
    .onChange(of: pickerItem) { _, item in
      Task {
        guard let data = try? await item?.loadTransferable(type: Data.self), let img = UIImage(data: data) else { return }
        photo = downscaleJPEG(img)
      }
    }
  }

  private func submit() {
    focused = false
    let at = model.newReportLocation()
    place = at
    // Always run the pre-send check (photo problems and personal details), even when the note is empty.
    stage = .checking
    let text = note
    Task {
      let r = await model.preSendCheck(note: text, at: at)
      guard stage == .checking else { return }
      if r.personal == nil && r.sameAs == nil && r.photoProblem == "none" { await send() } else { stage = .review(r) }
    }
  }

  private func apply(_ action: PreSendReview.Action, to r: PreSendResult) {
    var rest = r
    switch action {
    case .sendRedacted:
      note = r.personal?.redacted ?? note
      rest.personal = nil
    case .markPerson:
      personRelated = true
      rest.personal = nil
    case .edit:
      stage = .idle
      focused = true
      return
    case .noteOnly:
      photo = nil
      pickerItem = nil
      rest.sameAs = nil
    case .sendAnyway:
      rest.sameAs = nil
    case .cancel:
      model.say("Report-back cancelled; nothing was saved")
      stage = .idle
      return
    }
    if rest.personal == nil && rest.sameAs == nil { Task { await send() } } else { stage = .review(rest) }
  }

  private func send() async {
    guard let outcome else { return }
    stage = .saving
    await model.reportBack(task, outcome: outcome, note: note, photo: photo, personRelated: personRelated, at: place ?? model.newReportLocation())
    stage = .idle
    close()
  }
}

// MARK: places

/// Priority as a badge with an icon and a word: urgent filled `danger`, high outlined `accent`.
struct PriorityBadge: View {
  let priority: PlacePriority
  var body: some View {
    switch priority {
    case .urgent: LedgerBadge(text: "Urgent", color: Ledger.danger, filled: true, systemImage: "exclamationmark.triangle.fill")
    case .high: LedgerBadge(text: "High", color: Ledger.accent, systemImage: "exclamationmark.circle")
    case .normal: LedgerBadge(text: "Normal", color: Ledger.muted)
    }
  }
}

/// "Places near you": place notes through the shared filter, nearest important first.
struct PlacesSection: View {
  @Environment(FieldModel.self) private var model
  @State private var pinning = false
  @State private var filtersOpen = false

  var body: some View {
    let shown = model.nearbyPlaces
    VStack(alignment: .leading, spacing: 8) {
      LedgerLabel("Places near you", color: Ledger.ink).accessibilityAddTraits(.isHeader)
      PlaceFilters(open: $filtersOpen)
      if pinning {
        PinPlaceForm { pinning = false }
      } else {
        Button {
          pinning = true
        } label: {
          Label("Pin a note here", systemImage: "mappin.and.ellipse")
        }
        .buttonStyle(.ledgerSecondary)
        .disabled(model.currentLocation == nil)
        if model.currentLocation == nil {
          Text("Your position is not known yet, so a note cannot be pinned and distances are not shown. RadioSim gives it once connected.")
            .ledgerNote()
        }
      }
      Text("\(shown.count) OF \(model.view.places.count) NOTES · MOST IMPORTANT FIRST, THEN NEAREST")
        .font(Ledger.mono).foregroundStyle(Ledger.muted)
      if shown.isEmpty {
        Text(model.view.places.isEmpty ? "No place notes yet. Pin a hazard, a closed road or a water point for the team." : "No notes match. Change the filter, or pin one.")
          .foregroundStyle(Ledger.muted)
      } else {
        LedgerCard {
          Text("PLACE NOTES")
        } content: {
          ForEach(Array(shown.enumerated()), id: \.element.place.id) { i, item in
            if i > 0 { LedgerRule(color: Ledger.ink) }
            PlaceRow(place: item.place)
          }
        }
      }
    }
  }
}

struct PlaceFilters: View {
  @Environment(FieldModel.self) private var model
  @Binding var open: Bool

  private var summary: String {
    var parts: [String] = []
    parts.append(model.placePriorities.isEmpty ? "all priorities" : PlacePriority.allCases.filter(model.placePriorities.contains).map(\.rawValue).joined(separator: ", "))
    parts.append(model.placeKinds.isEmpty ? "all kinds" : "\(model.placeKinds.count) kind\(model.placeKinds.count == 1 ? "" : "s")")
    parts.append(model.placeMaxDistance == 0 ? "any distance" : "within \(distanceLabel(model.placeMaxDistance))")
    if model.placeShowRetired { parts.append("with no-longer-valid") }
    return parts.joined(separator: " · ")
  }

  var body: some View {
    @Bindable var model = model
    LedgerCard {
      Text("FILTER")
      Spacer()
      Button(open ? "Done" : "Change") { open.toggle() }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(Ledger.accent)
        .frame(minHeight: 44)
    } content: {
      if !open {
        Text(summary).font(.footnote).foregroundStyle(Ledger.muted).padding(.horizontal, 12).padding(.vertical, 8)
      } else {
        CardBody(spacing: 6) {
          LedgerLabel("Priority (none ticked: all)")
          ChipFlow {
            ForEach(PlacePriority.allCases) { p in
              LedgerChip(text: p.rawValue, selected: model.placePriorities.contains(p)) {
                if model.placePriorities.contains(p) { model.placePriorities.remove(p) } else { model.placePriorities.insert(p) }
              }
            }
          }
        }
        LedgerRule()
        CardBody(spacing: 6) {
          LedgerLabel("Kind (none ticked: all)")
          ChipFlow {
            ForEach(PlaceKind.allCases) { k in
              LedgerChip(text: k.label, selected: model.placeKinds.contains(k)) {
                if model.placeKinds.contains(k) { model.placeKinds.remove(k) } else { model.placeKinds.insert(k) }
              }
            }
          }
        }
        LedgerRule()
        CardBody(spacing: 6) {
          LedgerLabel("Distance")
          Picker("Distance", selection: $model.placeMaxDistance) {
            ForEach(placeDistanceStepsM, id: \.self) { d in Text(distanceLabel(d ?? 0)).tag(d ?? 0) }
          }
          .pickerStyle(.segmented)
        }
        LedgerRule()
        Toggle("Show no-longer-valid notes", isOn: $model.placeShowRetired)
          .tint(Ledger.accent)
          .padding(.horizontal, 12).padding(.vertical, 4)
          .frame(minHeight: Ledger.minTap)
      }
    }
  }

  private func distanceLabel(_ m: Int) -> String { m == 0 ? "Any" : m >= 1000 ? "\(m / 1000) km" : "\(m) m" }
}

struct PlaceRow: View {
  @Environment(FieldModel.self) private var model
  let place: PlaceView
  @State private var commentsOpen = false
  @State private var confirmRetire = false

  var body: some View {
    let direction = model.currentLocation.map { distanceAndDirection(from: $0, to: place.location) } ?? "position unknown"
    let author = place.authorDeviceId == model.deviceId ? "you" : model.label(place.authorDeviceId)
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 6) {
          PriorityBadge(priority: place.priority)
          LedgerBadge(text: place.kind.label, color: Ledger.ink)
          if place.privacyClass == "person_related" {
            LedgerBadge(text: "Person · off cloud", color: Ledger.ink, systemImage: "lock.fill")
          }
          Text(direction.uppercased()).font(Ledger.label).foregroundStyle(Ledger.ink)
        }
        Text(place.title)
          .font(.headline)
          .strikethrough(place.retired != nil)
        if !place.text.isEmpty { Text(place.text).font(.subheadline) }
        Text("\(author) · \(model.ago(place.at))").font(Ledger.mono).foregroundStyle(Ledger.muted)
        if let r = place.retired {
          Label("No longer valid (\(r.by), \(clockTime(r.at)))\(r.note.isEmpty ? "" : ": \(r.note)")", systemImage: "xmark.circle")
            .font(.footnote).foregroundStyle(Ledger.muted)
        }
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      LedgerActionRow {
        CommentsToggle(type: .place, id: place.placeId, open: $commentsOpen)
        if place.retired == nil {
          Button("No longer valid") { confirmRetire = true }.buttonStyle(.ledgerCell)
        }
      }
      if commentsOpen {
        LedgerRule(color: Ledger.ink)
        CommentThread(type: .place, id: place.placeId)
      }
    }
    .confirmationDialog("Mark “\(place.title)” as no longer valid?", isPresented: $confirmRetire, titleVisibility: .visible) {
      Button("No longer valid (signed \(model.signingName))") { Task { await model.retirePlace(place) } }
    }
  }
}

struct PinPlaceForm: View {
  @Environment(FieldModel.self) private var model
  let close: () -> Void
  @State private var kind: PlaceKind = .hazard
  @State private var priority: PlacePriority = .normal
  @State private var title = ""
  @State private var details = ""
  @State private var personRelated = false
  @State private var saving = false

  var body: some View {
    LedgerCard {
      Text("PIN A NOTE HERE")
      Spacer()
      if let here = model.currentLocation {
        Text(String(format: "%.5f, %.5f", here.lat, here.lon)).font(Ledger.mono).foregroundStyle(Ledger.muted)
      }
    } content: {
      LedgerField(key: "Kind", combine: false) {
        Picker("Kind", selection: $kind) {
          ForEach(PlaceKind.allCases) { Text($0.label.capitalized).tag($0) }
        }
        .labelsHidden()
        .tint(Ledger.ink)
      }
      LedgerRule()
      CardBody(spacing: 6) {
        LedgerLabel("Priority")
        Picker("Priority", selection: $priority) {
          ForEach(PlacePriority.allCases) { Text($0.rawValue.capitalized).tag($0) }
        }
        .pickerStyle(.segmented)
      }
      LedgerRule()
      CardBody(spacing: 6) {
        LedgerLabel("Title")
        TextField("e.g. Gas leak, keep back", text: $title)
          .onChange(of: title) { _, t in if t.count > 80 { title = String(t.prefix(80)) } }
          .ledgerInput()
        LedgerLabel("Details")
        TextField("Optional", text: $details, axis: .vertical)
          .lineLimit(2...4)
          .onChange(of: details) { _, t in if t.count > 280 { details = String(t.prefix(280)) } }
          .ledgerInput()
        Toggle("About a person (stays on the mesh)", isOn: $personRelated)
      }
    } actions: {
      Button(saving ? "Pinning…" : "Pin note") {
        saving = true
        Task {
          if await model.pinPlace(kind: kind, priority: priority, title: title, text: details, personRelated: personRelated) { close() }
          saving = false
        }
      }
      .buttonStyle(.ledgerCellStrong)
      .disabled(saving || title.trimmingCharacters(in: .whitespaces).isEmpty || model.currentLocation == nil)
      Button("Cancel", role: .cancel, action: close).buttonStyle(.ledgerCell)
    }
  }
}
