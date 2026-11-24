import BeaconGridKit
import PhotosUI
import SwiftUI

struct RootView: View {
  @Environment(FieldModel.self) private var model
  /// Scripted Simulator runs (simctl cannot tap) may open on another tab: BEACONGRID_TAB=journal|tasks|chat|status.
  @State private var tab: String = {
    #if DEBUG
      return ProcessInfo.processInfo.environment["BEACONGRID_TAB"] ?? "report"
    #else
      return "report"
    #endif
  }()

  var body: some View {
    @Bindable var model = model
    VStack(spacing: 0) {
      // Calls for help (this phone's and others') stay on screen whatever the tab.
      SosStrips()
      // While an urgent broadcast is active it stays on screen whatever the tab.
      UrgentBroadcastStrip { tab = "chat" }
      // While location sharing is on, say so on every tab.
      SharingLocationStrip()
      TabView(selection: $tab) {
        Tab("Report", systemImage: "square.and.pencil", value: "report") { NavigationStack { CaptureView() } }
        Tab("Journal", systemImage: "list.bullet.rectangle", value: "journal") { NavigationStack { JournalView() } }
        Tab("Tasks", systemImage: "checklist", value: "tasks") { NavigationStack { TasksView() } }
          // Open tasks, plus urgent place notes within 500 m.
          .badge(model.myTasks.filter { $0.status == "open" }.count + model.urgentPlacesNearby)
        Tab("Chat", systemImage: "bubble.left.and.bubble.right", value: "chat") { NavigationStack { ChatView() } }
          .badge(model.unreadCount)
        Tab("Status", systemImage: "antenna.radiowaves.left.and.right", value: "status") { NavigationStack { StatusView() } }
      }
    }
    .background(Ledger.ground)
    .tint(Ledger.accent)
    .sheet(isPresented: $model.sosDetailsOpen) { SosDetailsSheet() }
  }
}

// MARK: shared pieces

struct RouteBadge: View {
  let route: String
  let model: String
  var body: some View {
    LedgerBadge(
      text: route == "ON_DEVICE" ? "On-device · \(model)" : "Cloud · \(model)",
      color: route == "ON_DEVICE" ? Ledger.ondevice : Ledger.cloud,
      systemImage: route == "ON_DEVICE" ? "iphone" : "cloud"
    )
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(route == "ON_DEVICE" ? "Answered on this phone" : "Answered in the cloud")
  }
}

struct DeliveryBadge: View {
  let state: DeliveryState
  var body: some View {
    LedgerBadge(
      text: state.rawValue,
      color: state == .localOnly ? Ledger.muted : state == .peerReceived ? Ledger.cloud : Ledger.ondevice,
      systemImage: state == .cloudAccepted ? "checkmark.icloud" : state == .peerReceived ? "dot.radiowaves.left.and.right" : "iphone"
    )
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(state.rawValue)
  }
}

struct SafetyNote: View {
  var body: some View {
    Text("Prototype for decision support only. AI suggests; you confirm. AI never dispatches. All incident data is simulated.")
      .ledgerNote()
  }
}

/// Mesh, uplink and on-device model as joined ledger cells; problems are filled `danger`, a ready
/// model is filled `ondevice`.
struct FieldStatusStrip: View {
  @Environment(FieldModel.self) private var model
  var body: some View {
    StatusStrip(cells: [
      model.radio == .open
        ? StatusCell(id: "mesh", text: "MESH \(model.peers.count)")
        : StatusCell(id: "mesh", text: model.radio == .connecting ? "RADIO …" : "RADIO OFF", fill: model.radio == .closed ? .danger : .none),
      StatusCell(id: "uplink", text: model.uplink ? "UPLINK ON" : "UPLINK CUT", fill: model.uplink ? .none : .danger),
      StatusCell(
        id: "model", text: model.modelAvailability.isAvailable ? "AI ON-DEVICE" : "NO AI MODEL",
        fill: model.modelAvailability.isAvailable ? .ondevice : .none),
    ])
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      "Radio \(model.radio == .open ? "on" : model.radio == .connecting ? "connecting" : "off"), \(model.peers.count) peers in range, uplink \(model.uplink ? "on" : "off"), on-device model \(model.modelAvailability.isAvailable ? "ready" : "not available")"
    )
  }
}

/// A thin `ondevice` strip above every tab while this phone shares its location.
struct SharingLocationStrip: View {
  @Environment(FieldModel.self) private var model
  var body: some View {
    if model.sharingLocation {
      HStack(spacing: 6) {
        Image(systemName: "location.fill").imageScale(.small)
        Text("SHARING LOCATION").font(Ledger.label)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, Ledger.pad).padding(.vertical, 4)
      .frame(maxWidth: .infinity, alignment: .leading)
      .foregroundStyle(Ledger.onStrong)
      .background(Ledger.ondevice)
      .overlay(alignment: .bottom) { Rectangle().fill(Ledger.ink).frame(height: Ledger.hair) }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("Sharing your location with the team")
    }
  }
}

// MARK: capture

struct CaptureView: View {
  @Environment(FieldModel.self) private var model
  @State private var note = ""
  @State private var personRelated = false
  @State private var pickerItem: PhotosPickerItem?
  @State private var photo: Data?
  @State private var stage: Stage = .idle
  @State private var place: (lat: Double, lon: Double)?
  @State private var checkTask: Task<Void, Never>?
  @FocusState private var focused: Bool

  enum Stage: Equatable {
    case idle, checking, saving
    case review(PreSendResult)
  }

  var body: some View {
    LedgerScreen(title: "New report", trailing: model.headerId) {
      FieldStatusStrip()
    } content: {
      VStack(alignment: .leading, spacing: 8) {
        LedgerCard {
          Text("NOTE")
        } content: {
          TextField("What do you see? e.g. Bridge on 5th closed, cracks across the deck", text: $note, axis: .vertical)
            .lineLimit(3...8)
            .focused($focused)
            .padding(12)
            .frame(minHeight: 96, alignment: .topLeading)
            .accessibilityLabel("What do you see?")
          LedgerRule(color: Ledger.ink)
          Toggle("About a person (stays on this phone)", isOn: $personRelated)
            .tint(Ledger.accent)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .frame(minHeight: Ledger.minTap)
        } actions: {
          PhotosPicker(selection: $pickerItem, matching: .images) {
            Label(photo == nil ? "Attach a photo" : "Photo attached", systemImage: photo == nil ? "photo.badge.plus" : "photo.fill")
          }
          .buttonStyle(.ledgerCell)
        }
        Text(
          personRelated
            ? "Person-related reports are structured only by this phone's model and are never sent to a cloud model."
            : "Saved to this phone first. Apple's on-device model structures the note; photos are tagged by the first device on the mesh that has an image model."
        )
        .ledgerNote()
      }

      switch stage {
      case .idle:
        Button(action: submit) { Text("Save report") }
          .buttonStyle(.ledgerPrimary)
          .disabled(note.trimmingCharacters(in: .whitespaces).isEmpty && photo == nil)
      case .checking:
        VStack(alignment: .leading, spacing: 8) {
          LedgerCard {
            Text("PRE-SEND CHECK")
          } content: {
            HStack(spacing: 10) {
              ProgressView().tint(Ledger.ink)
              Text(model.modelAvailability.isAvailable ? "Checking on this phone…" : "Checking by rules…")
            }
            .padding(12)
          } actions: {
            Button("Skip", action: skip).buttonStyle(.ledgerCell)
          }
          Text("Looks for personal details and repeats of nearby reports before the report is sealed. Nothing leaves this phone.")
            .ledgerNote()
        }
      case .saving:
        LedgerCard {
          Text("SAVING")
        } content: {
          HStack(spacing: 10) {
            Text("Saving…")
            Spacer()
            ProgressView().tint(Ledger.ink)
          }
          .padding(12)
        }
      case .review(let r):
        PreSendReview(result: r, hasPhoto: photo != nil) { action in apply(action, to: r) }
      }

      if let latest = model.myReports.first {
        LedgerCard {
          Text("LAST REPORT")
        } content: {
          ReportRow(obs: latest)
        }
      }
      SafetyNote()
    }
    .onChange(of: pickerItem) { _, item in
      Task {
        guard let data = try? await item?.loadTransferable(type: Data.self), let img = UIImage(data: data) else { return }
        photo = downscaleJPEG(img)
      }
    }
  }

  /// Save: run the pre-send check first (on this phone only), then seal it or show what was found.
  private func submit() {
    focused = false
    let at = model.newReportLocation()
    place = at
    guard !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      Task { await send() }
      return
    }
    stage = .checking
    let text = note
    checkTask = Task {
      let r = await model.preSendCheck(note: text, at: at)
      guard !Task.isCancelled, stage == .checking else { return }
      if r.personal == nil && r.sameAs == nil { await send() } else { stage = .review(r) }
    }
  }

  private func skip() {
    checkTask?.cancel()
    model.say("Pre-send check skipped; sending as written")
    Task { await send() }
  }

  private func apply(_ action: PreSendReview.Action, to r: PreSendResult) {
    var rest = r
    switch action {
    case .sendRedacted:
      note = r.personal?.redacted ?? note
      model.say("Pre-send: sending the redacted note")
      rest.personal = nil
    case .markPerson:
      personRelated = true
      model.say("Pre-send: marked as about a person; it stays on this phone")
      rest.personal = nil
    case .edit:
      model.say("Pre-send: back to editing")
      stage = .idle
      focused = true
      return
    case .noteOnly:
      photo = nil
      pickerItem = nil
      model.say("Pre-send: same as nearby report \(r.sameAs?.n ?? 0); sending the note without the photo")
      rest.sameAs = nil
    case .sendAnyway:
      model.say("Pre-send: same as nearby report \(r.sameAs?.n ?? 0); sending anyway")
      rest.sameAs = nil
    case .cancel:
      model.say("Pre-send: cancelled; the report was not saved")
      stage = .idle
      return
    }
    if rest.personal == nil && rest.sameAs == nil { Task { await send() } } else { stage = .review(rest) }
  }

  private func send() async {
    stage = .saving
    await model.saveReport(note: note, personRelated: personRelated, photo: photo, at: place)
    note = ""
    personRelated = false
    photo = nil
    pickerItem = nil
    place = nil
    stage = .idle
  }

}

/// Field photos are downscaled before they enter the journal: smaller mesh frames, same evidence.
func downscaleJPEG(_ img: UIImage, maxSide: CGFloat = 1280) -> Data? {
  let scale = min(1, maxSide / max(img.size.width, img.size.height))
  let size = CGSize(width: img.size.width * scale, height: img.size.height * scale)
  let format = UIGraphicsImageRendererFormat()
  format.scale = 1
  return UIGraphicsImageRenderer(size: size, format: format).image { _ in img.draw(in: CGRect(origin: .zero, size: size)) }
    .jpegData(compressionQuality: 0.85)
}

/// What the pre-send check found, one finding at a time: personal details first, then a repeat.
struct PreSendReview: View {
  enum Action { case sendRedacted, markPerson, edit, noteOnly, sendAnyway, cancel }
  let result: PreSendResult
  let hasPhoto: Bool
  let act: (Action) -> Void

  var body: some View {
    if let p = result.personal {
      let kinds = p.kinds.map { $0.rawValue.replacingOccurrences(of: "_", with: " ") }.joined(separator: ", ")
      VStack(alignment: .leading, spacing: 8) {
        LedgerLabel("Before you send", color: Ledger.ink).accessibilityAddTraits(.isHeader)
        LedgerCard {
          Text("PERSONAL DETAILS: \(kinds.uppercased())")
        } content: {
          CardBody {
            Text("This note has personal details: \(kinds).")
            VStack(alignment: .leading, spacing: 2) {
              LedgerLabel("Redacted")
              Text(redactionMarked(p.redacted))
            }
            .accessibilityElement(children: .combine)
          }
        } actions: {
          Button("Send redacted") { act(.sendRedacted) }.buttonStyle(.ledgerCellStrong)
          Button("Mark as about a person") { act(.markPerson) }.buttonStyle(.ledgerCell)
          Button("Edit") { act(.edit) }.buttonStyle(.ledgerCell)
        }
        CheckedBy(result: result)
      }
    } else if let d = result.sameAs {
      VStack(alignment: .leading, spacing: 8) {
        LedgerLabel("Already reported?", color: Ledger.ink).accessibilityAddTraits(.isHeader)
        LedgerCard {
          Text("SAME AS NEARBY REPORT \(d.n)")
        } content: {
          CardBody {
            Text("Looks the same as nearby report \(d.n):")
            Text("“\(d.note)”").italic()
            Text("\(d.metres) m away · \(d.minutesAgo) min ago".uppercased())
              .font(Ledger.mono).foregroundStyle(Ledger.muted)
              .accessibilityLabel("\(d.metres) metres away, \(d.minutesAgo) minutes ago")
          }
        } actions: {
          if hasPhoto { Button("Send note only") { act(.noteOnly) }.buttonStyle(.ledgerCell) }
          Button("Send anyway") { act(.sendAnyway) }.buttonStyle(.ledgerCellStrong)
          Button("Cancel", role: .cancel) { act(.cancel) }.buttonStyle(.ledgerCell)
        }
        CheckedBy(result: result)
      }
    }
  }

  struct CheckedBy: View {
    let result: PreSendResult
    var body: some View {
      Label(
        result.checkedBy == .model ? "Checked on this iPhone (Apple on-device model)" : "Checked by rules only",
        systemImage: result.checkedBy == .model ? "iphone" : "list.bullet.rectangle"
      )
      .font(.footnote)
      .foregroundStyle(result.checkedBy == .model ? Ledger.ondevice : Ledger.muted)
    }
  }
}

// MARK: journal

struct ReportRow: View {
  @Environment(FieldModel.self) private var model
  let obs: FieldObservation

  var body: some View {
    NavigationLink(value: obs.observationId) {
      HStack(alignment: .center, spacing: 8) {
        VStack(alignment: .leading, spacing: 6) {
          Text(title).font(.headline).foregroundStyle(Ledger.ink)
          if !obs.humanStatement.isEmpty {
            Text(obs.humanStatement).font(.subheadline).foregroundStyle(Ledger.muted).lineLimit(2)
          }
          HStack(spacing: 6) {
            DeliveryBadge(state: model.delivery(obs))
            if obs.privacyClass == "person_related" { LedgerBadge(text: "Person", color: Ledger.ink, systemImage: "lock.fill") }
          }
          if let s = obs.suggestions.first, obs.confirmed == nil { RouteBadge(route: s.route, model: s.model) }
          if case .waiting(let why) = model.aiState[obs.observationId] {
            Text(why).font(.footnote).foregroundStyle(Ledger.accent)
          }
          if case .working = model.aiState[obs.observationId] {
            Text("STRUCTURING…").font(Ledger.mono).foregroundStyle(Ledger.muted)
          }
        }
        .multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Ledger.muted)
          .accessibilityHidden(true)
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  var title: String {
    if let c = obs.confirmed { return "✓ " + Taxonomy.label(c.category) }
    if let s = obs.suggestions.first { return Taxonomy.label(s.output.category) + " (suggested)" }
    return obs.kind == "photo" ? "Photo report" : "Field note"
  }
}

struct JournalView: View {
  @Environment(FieldModel.self) private var model
  var body: some View {
    LedgerScreen(title: "My reports", trailing: model.headerId) {
      if model.myReports.isEmpty {
        Text("No reports yet. Reports are saved here first, even with no signal.").foregroundStyle(Ledger.muted)
      } else {
        LedgerCard {
          Text("\(model.myReports.count) ON THIS PHONE")
        } content: {
          ForEach(Array(model.myReports.enumerated()), id: \.element.id) { i, obs in
            if i > 0 { LedgerRule() }
            ReportRow(obs: obs)
          }
        }
      }
    }
    .navigationDestination(for: String.self) { id in ReportDetail(observationId: id) }
  }
}

struct ReportDetail: View {
  @Environment(FieldModel.self) private var model
  let observationId: String
  @State private var image: UIImage?
  @State private var editing: AIOutput?

  var body: some View {
    if let obs = model.view.observations[observationId] {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if let hash = obs.evidenceHashes.first {
            LedgerCard {
              Text("PHOTO")
            } content: {
              if let image {
                Image(uiImage: image).resizable().scaledToFit().accessibilityLabel("Attached photo")
              } else {
                CardBody { Text("Photo not on this phone").foregroundStyle(Ledger.muted) }
              }
            }
            .task(id: hash) { if let d = await model.photo(hash) { image = UIImage(data: d) } }
          }
          LedgerCard {
            Text("YOU SAID")
          } content: {
            CardBody { Text(obs.humanStatement.isEmpty ? "—" : obs.humanStatement) }
            LedgerRule()
            LedgerField("Recorded", value: obs.occurredAt.replacingOccurrences(of: "T", with: " ").prefix(19))
            LedgerRule()
            DeliveryBadge(state: model.delivery(obs)).padding(12)
          }
          ForEach(obs.suggestions) { s in
            LedgerCard {
              Text(s.purpose == "second_opinion" ? "CLOUD SECOND OPINION" : "AI SUGGESTION")
            } content: {
              CardBody {
                RouteBadge(route: s.route, model: s.model)
                if s.inferredByDeviceId != model.deviceId {
                  Text("Tagged by \(model.label(s.inferredByDeviceId)) over the mesh").ledgerNote()
                }
              }
              LedgerRule()
              LedgerField("Category", value: Taxonomy.label(s.output.category))
              LedgerRule()
              LedgerField("Access", value: s.output.accessState)
              if !s.output.tags.isEmpty {
                LedgerRule()
                LedgerField("Tags", value: s.output.tags.map(Taxonomy.label).joined(separator: ", "))
              }
              if !s.output.summary.isEmpty {
                LedgerRule()
                CardBody { Text(s.output.summary) }
              }
              if s.output.needsHumanReview {
                Label("Model unsure: check carefully", systemImage: "exclamationmark.triangle")
                  .padding(12)
                  .frame(maxWidth: .infinity, alignment: .leading)
                  .foregroundStyle(Ledger.ink)
                  .background(Ledger.highlight)
              }
            }
          }
          if obs.followsUp != nil || !obs.followUpIds.isEmpty {
            LedgerCard {
              Text("REPORT-BACKS")
            } content: {
              if let f = obs.followsUp {
                LedgerField("Follows up", value: model.view.observations[f].map { String($0.humanStatement.prefix(60)) } ?? f)
              }
              ForEach(obs.followUpIds, id: \.self) { id in
                LedgerRule()
                LedgerField("Followed up", value: model.view.observations[id].map { String($0.humanStatement.prefix(60)) } ?? id)
              }
            }
          }
          LedgerCard {
            Text("COMMENTS (\(model.comments(.observation, obs.observationId).count))")
          } content: {
            CommentThread(type: .observation, id: obs.observationId)
          }
          if let c = obs.confirmed {
            LedgerCard {
              Text("CONFIRMED BY A PERSON")
              Spacer()
              LedgerBadge(text: c.disposition, color: Ledger.ondevice)
            } content: {
              LedgerField("Category", value: Taxonomy.label(c.category))
              LedgerRule()
              LedgerField("Access", value: c.accessState)
              if !c.tags.isEmpty {
                LedgerRule()
                LedgerField("Tags", value: c.tags.map(Taxonomy.label).joined(separator: ", "))
              }
              if !c.summary.isEmpty {
                LedgerRule()
                CardBody { Text(c.summary) }
              }
            }
          } else if let edit = editing {
            EditSection(output: edit) { out in
              Task {
                await model.confirm(obs, output: out, disposition: "edited")
                editing = nil
              }
            } cancel: { editing = nil }
          } else {
            VStack(alignment: .leading, spacing: 8) {
              if let s = obs.suggestions.first(where: { $0.purpose == "capture_tags" }) {
                Button("Accept suggestion") { Task { await model.confirm(obs, output: s.output, disposition: "accepted") } }
                  .buttonStyle(.ledgerPrimary)
                Button("Edit, then confirm") { editing = s.output }
                  .buttonStyle(.ledgerSecondary)
              } else {
                Button("Tag it myself") {
                  editing = AIOutput(category: "general_observation", tags: [], accessState: "unknown", summary: String(obs.humanStatement.prefix(120)), mentionsPerson: false, needsHumanReview: false)
                }
                .buttonStyle(.ledgerPrimary)
                if !obs.humanStatement.isEmpty {
                  Button("Try AI again") { Task { await model.structure(obs.observationId) } }
                    .buttonStyle(.ledgerSecondary)
                }
              }
              SafetyNote()
            }
          }
        }
        .padding(Ledger.pad)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .background(Ledger.ground)
      .foregroundStyle(Ledger.ink)
      .navigationTitle(obs.confirmed.map { Taxonomy.label($0.category) } ?? "Report")
      .navigationBarTitleDisplayMode(.inline)
    } else {
      Text("Report not found")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Ledger.ground)
        .foregroundStyle(Ledger.ink)
    }
  }
}

struct EditSection: View {
  @State var output: AIOutput
  let save: (AIOutput) -> Void
  let cancel: () -> Void

  var body: some View {
    LedgerCard {
      Text("CONFIRM THE REPORT")
    } content: {
      LedgerField(key: "Category", combine: false) {
        Picker("Category", selection: $output.category) {
          ForEach(Taxonomy.categories, id: \.self) { Text(Taxonomy.label($0)).tag($0) }
        }
        .labelsHidden()
        .tint(Ledger.ink)
      }
      LedgerRule()
      LedgerField(key: "Access", combine: false) {
        Picker("Access", selection: $output.accessState) {
          ForEach(Taxonomy.accessStates, id: \.self) { Text($0).tag($0) }
        }
        .labelsHidden()
        .tint(Ledger.ink)
      }
      LedgerRule()
      CardBody(spacing: 0) {
        LedgerLabel("Tags (up to 4)").padding(.bottom, 4)
        ForEach(Taxonomy.tags, id: \.self) { t in
          Toggle(Taxonomy.label(t), isOn: Binding(
            get: { output.tags.contains(t) },
            set: { on in
              if on, output.tags.count < 4 { output.tags.append(t) } else if !on { output.tags.removeAll { $0 == t } }
            }))
            .tint(Ledger.accent)
            .frame(minHeight: 44)
        }
      }
      LedgerRule()
      CardBody {
        LedgerLabel("Summary")
        TextField("Summary", text: $output.summary, axis: .vertical).ledgerInput()
      }
    } actions: {
      Button("Confirm") { save(output) }.buttonStyle(.ledgerCellStrong)
      Button("Cancel", role: .cancel, action: cancel).buttonStyle(.ledgerCell)
    }
  }
}

// MARK: tasks

struct TasksView: View {
  @Environment(FieldModel.self) private var model
  var body: some View {
    LedgerScreen(title: "Tasks", trailing: model.headerId) {
      if model.myTasks.isEmpty {
        Text("No tasks. Tasks arrive over the mesh only after a named commander approves them.").foregroundStyle(Ledger.muted)
      }
      ForEach(model.myTasks) { t in TaskCard(task: t) }
      PlacesSection().padding(.top, 8)
    }
  }
}

struct TaskCard: View {
  @Environment(FieldModel.self) private var model
  let task: FieldTask
  @State private var reporting = false
  @State private var commentsOpen = false

  var body: some View {
    let t = task
    let status = t.status.replacingOccurrences(of: "_", with: " ")
    VStack(alignment: .leading, spacing: 8) {
      LedgerCard {
        Text("TASK · \(t.kind.label.uppercased()) · \(status.uppercased())")
      } content: {
        CardBody(spacing: 6) {
          LedgerBadge(text: t.kind.label, color: Ledger.ink, systemImage: "tag")
          Text(t.description).font(.headline)
          Text("Approved by \(t.approvedBy) · \(status)").ledgerNote()
          if let o = t.outcome {
            VStack(alignment: .leading, spacing: 2) {
              Text("REPORT-BACK: \(o.outcome.label.uppercased())").font(Ledger.label)
              if !o.note.isEmpty { Text(o.note).font(.subheadline) }
              Text("\(o.byDeviceId == model.deviceId ? "you" : model.label(o.byDeviceId)) · \(clockTime(o.at))")
                .font(Ledger.mono).foregroundStyle(Ledger.muted)
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Ledger.surface2)
            .border(Ledger.rule, width: Ledger.hair)
            .accessibilityElement(children: .combine)
          }
        }
        if commentsOpen {
          LedgerRule(color: Ledger.ink)
          CommentThread(type: .task, id: t.taskId)
        }
      } actions: {
        if t.status == "open" {
          Button("Acknowledge") { Task { await model.setTask(t, status: "acknowledged") } }.buttonStyle(.ledgerCellStrong)
        }
        if (t.status == "open" || t.status == "acknowledged" || t.status == "in_progress") && !reporting {
          Button("Report back") { reporting = true }.buttonStyle(t.status == "open" ? .ledgerCell : .ledgerCellStrong)
        }
        CommentsToggle(type: .task, id: t.taskId, open: $commentsOpen)
      }
      if reporting { ReportBackForm(task: t) { reporting = false } }
      TaskBriefBox(task: t)
    }
  }
}

/// "Brief me": a short brief from this phone's journal, every point citing a report. Shown only.
struct TaskBriefBox: View {
  @Environment(FieldModel.self) private var model
  let task: FieldTask
  @State private var working = false
  @State private var shown: (result: TaskBriefResult, reports: [TaskBriefReport])?
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let shown {
        let onDevice = shown.result.route == "ON_DEVICE"
        LedgerCard {
          Label(onDevice ? "BRIEF · ON THIS IPHONE" : "BRIEF · CLOUD", systemImage: onDevice ? "iphone" : "cloud")
            .foregroundStyle(onDevice ? Ledger.ondevice : Ledger.cloud)
            .accessibilityLabel(onDevice ? "Brief, on this iPhone" : "Brief, cloud")
          Spacer()
          Text("from \(shown.reports.count) reports").font(Ledger.mono).foregroundStyle(Ledger.muted)
        } content: {
          ForEach(Array(shown.result.brief.points.enumerated()), id: \.offset) { i, p in
            if i > 0 { LedgerRule() }
            VStack(alignment: .leading, spacing: 4) {
              Text(p.text).font(.body.weight(.semibold))
              if let r = shown.reports.first(where: { $0.n == p.report }) {
                Text("REPORT \(r.n)\(r.metres.map { " · \($0) M" } ?? "") · \(r.minutesAgo) MIN AGO")
                  .font(Ledger.mono).foregroundStyle(Ledger.muted)
                Text("“\(r.note)”").font(.footnote).foregroundStyle(Ledger.muted).lineLimit(2)
              }
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
          }
          if !shown.result.brief.caution.isEmpty {
            LedgerRule()
            Label {
              Text("\(Text("Caution:").bold()) \(shown.result.brief.caution)")
            } icon: {
              Image(systemName: "exclamationmark.triangle")
            }
            .font(.subheadline)
            .padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(Ledger.ink)
            .background(Ledger.highlight)
          }
          Text("AI brief from reports on this phone; check the cited reports. Not saved or sent.")
            .ledgerNote()
            .padding(.horizontal, 12).padding(.vertical, 8)
        }
      } else if let error {
        Text(error).font(.footnote).foregroundStyle(Ledger.danger)
      }
      if shown == nil {
        Button {
          Task {
            working = true
            error = nil
            do { shown = try await model.briefTask(task) } catch { self.error = error.localizedDescription }
            working = false
          }
        } label: {
          HStack(spacing: 8) {
            Text(working ? "Briefing…" : "Brief me")
            if working { ProgressView().tint(Ledger.ink) }
          }
        }
        .buttonStyle(.ledgerSecondary)
        .disabled(working)
      }
    }
  }
}

// MARK: status

struct StatusView: View {
  @Environment(FieldModel.self) private var model
  @State private var confirmReset = false
  @State private var nameDraft = ""
  @State private var nameLoaded = false

  var body: some View {
    @Bindable var model = model
    LedgerScreen(title: "Status", trailing: model.headerId) {
      FieldStatusStrip()
    } content: {
      LedgerCard {
        Text("THIS DEVICE")
      } content: {
        LedgerField("Device", value: model.deviceId)
        LedgerRule()
        CardBody(spacing: 6) {
          LedgerLabel("Your name")
          Text("Name shown to the team, e.g. Sam · team B").ledgerNote()
          HStack(spacing: 8) {
            TextField("Your name", text: $nameDraft)
              .textInputAutocapitalization(.words)
              .autocorrectionDisabled()
              .submitLabel(.done)
              .onSubmit { saveName() }
              .onChange(of: nameDraft) { _, v in if v.count > 40 { nameDraft = String(v.prefix(40)) } }
              .ledgerInput()
              .accessibilityHint("Up to 40 characters")
            Button("Save") { saveName() }
              .buttonStyle(.ledgerSecondary)
              .fixedSize()
              .disabled(cleanDeviceName(nameDraft) == model.publishedName && cleanDeviceName(nameDraft) == model.deviceName)
          }
        }
        LedgerRule()
        LedgerField("Incident", value: model.incidentId)
        LedgerRule()
        LedgerField("Signing key", value: model.keyProtection)
        LedgerRule()
        LedgerField("On-device model", value: model.modelAvailability.text)
        LedgerRule()
        LedgerField("Uplink", value: model.uplink ? "online" : "offline")
      }
      LedgerCard {
        Text("LOCATION SHARING")
      } content: {
        CardBody(spacing: 6) {
          Toggle("Share my location with the team", isOn: Binding(get: { model.sharingLocation }, set: { v in Task { await model.setSharing(v) } }))
            .tint(Ledger.ondevice)
            .frame(minHeight: Ledger.minTap)
          Text("Your position goes to the team over the mesh, never to the cloud. Every device that relays it can read it.").ledgerNote()
        }
        LedgerRule()
        LedgerField(
          "Position",
          value: model.currentLocation.map { String(format: "%.5f, %.5f (simulated)", $0.lat, $0.lon) } ?? "not known yet")
        LedgerRule()
        LedgerField(
          "Last check-in",
          value: model.lastCheckin.map { clockTime(isoTimestamp($0.at)) } ?? (model.sharingLocation ? "not yet" : "off"))
      }
      if let rc = model.latestRollCallView {
        LedgerCard {
          Text("ROLL CALL")
        } content: {
          LedgerField("From", value: "\(rc.issuedBy) · \(clockTime(rc.at))")
          LedgerRule()
          LedgerField(
            "This phone",
            value: rc.answers[model.deviceId].map { "answered \(clockTime($0))" } ?? "not answered")
          LedgerRule()
          LedgerField("Answers heard", value: "\(rc.answers.count)")
        }
      }
      VStack(alignment: .leading, spacing: 8) {
        LedgerCard {
          Text("MESH (SIMULATED RADIO)")
        } content: {
          LedgerField("Radio", value: model.radio == .open ? "on" : model.radio == .connecting ? "connecting" : "off")
          ForEach(model.peers, id: \.deviceId) { p in
            LedgerRule()
            LedgerField(key: model.label(p.deviceId)) {
              Text(p.caps == .imageText ? "image model" : p.caps == .text ? "text model" : "no model")
            }
          }
          LedgerRule()
          CardBody(spacing: 4) {
            LedgerLabel("RadioSim URL")
            TextField("RadioSim URL", text: $model.radioSimURL)
              .font(Ledger.monoBody)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
              .onSubmit { model.connectRadio() }
              .ledgerInput()
          }
        }
        Text("RadioSim decides which devices are in range. The sync and the apps are real.").ledgerNote()
      }
      LedgerCard {
        Text("ACTIVITY")
      } content: {
        ForEach(Array(model.log.prefix(30).enumerated()), id: \.element.id) { i, l in
          if i > 0 { LedgerRule() }
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(l.at, style: .time)
              .font(Ledger.mono).foregroundStyle(Ledger.muted)
            Text(l.text).font(.callout)
          }
          .padding(.horizontal, 12).padding(.vertical, 8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityElement(children: .combine)
        }
      }
      Button("Reset demo journal", role: .destructive) { confirmReset = true }
        .buttonStyle(.ledgerDanger)
    }
    .onAppear {
      guard !nameLoaded else { return }
      nameLoaded = true
      nameDraft = model.deviceName
    }
    .confirmationDialog("Delete every report on this phone?", isPresented: $confirmReset, titleVisibility: .visible) {
      Button("Delete and restart", role: .destructive) { Task { await model.reset() } }
    }
  }

  private func saveName() {
    let raw = nameDraft
    Task {
      await model.saveDeviceName(raw)
      nameDraft = model.deviceName
    }
  }
}
