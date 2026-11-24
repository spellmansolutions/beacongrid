import BeaconGridKit
import PhotosUI
import SwiftUI

struct RootView: View {
  @Environment(FieldModel.self) private var model
  /// Scripted Simulator runs (simctl cannot tap) may open on another tab: BEACONGRID_TAB=journal|tasks|status.
  @State private var tab: String = {
    #if DEBUG
      return ProcessInfo.processInfo.environment["BEACONGRID_TAB"] ?? "report"
    #else
      return "report"
    #endif
  }()

  var body: some View {
    TabView(selection: $tab) {
      Tab("Report", systemImage: "square.and.pencil", value: "report") { NavigationStack { CaptureView() } }
      Tab("Journal", systemImage: "list.bullet.rectangle", value: "journal") { NavigationStack { JournalView() } }
      Tab("Tasks", systemImage: "checklist", value: "tasks") { NavigationStack { TasksView() } }
        .badge(model.myTasks.filter { $0.status == "open" }.count)
      Tab("Status", systemImage: "antenna.radiowaves.left.and.right", value: "status") { NavigationStack { StatusView() } }
    }
  }
}

// MARK: shared pieces

struct RouteBadge: View {
  let route: String
  let model: String
  var body: some View {
    Label(route == "ON_DEVICE" ? "On this phone · \(model)" : "Cloud · \(model)", systemImage: route == "ON_DEVICE" ? "iphone" : "cloud")
      .font(.caption.weight(.semibold))
      .padding(.horizontal, 8).padding(.vertical, 3)
      .background(route == "ON_DEVICE" ? Color.green.opacity(0.18) : Color.blue.opacity(0.18), in: Capsule())
      .foregroundStyle(route == "ON_DEVICE" ? Color.green : Color.blue)
      .accessibilityLabel(route == "ON_DEVICE" ? "Answered on this phone" : "Answered in the cloud")
  }
}

struct DeliveryBadge: View {
  let state: DeliveryState
  var body: some View {
    Label(state.rawValue, systemImage: state == .cloudAccepted ? "checkmark.icloud" : state == .peerReceived ? "dot.radiowaves.left.and.right" : "iphone")
      .font(.caption)
      .foregroundStyle(state == .localOnly ? Color.secondary : state == .peerReceived ? Color.orange : Color.green)
  }
}

struct SafetyNote: View {
  var body: some View {
    Text("Prototype for decision support only. AI suggests; you confirm. AI never dispatches. All incident data is simulated.")
      .font(.footnote)
      .foregroundStyle(.secondary)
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
    Form {
      Section {
        TextField("What do you see? e.g. Bridge on 5th closed, cracks across the deck", text: $note, axis: .vertical)
          .lineLimit(3...8)
          .focused($focused)
        Toggle("About a person (stays on this phone)", isOn: $personRelated)
        PhotosPicker(selection: $pickerItem, matching: .images) {
          Label(photo == nil ? "Attach a photo" : "Photo attached", systemImage: photo == nil ? "photo.badge.plus" : "photo.fill")
        }
      } footer: {
        Text(
          personRelated
            ? "Person-related reports are structured only by this phone's model and are never sent to a cloud model."
            : "Saved to this phone first. Apple's on-device model structures the note; photos are tagged by the first device on the mesh that has an image model."
        )
      }
      switch stage {
      case .idle:
        Section {
          Button(action: submit) { Text("Save report") }
            .disabled(note.trimmingCharacters(in: .whitespaces).isEmpty && photo == nil)
        }
      case .checking:
        Section {
          HStack {
            ProgressView()
            Text(model.modelAvailability.isAvailable ? "Checking on this phone…" : "Checking by rules…").padding(.leading, 6)
            Spacer()
            Button("Skip", action: skip)
          }
        } footer: {
          Text("Looks for personal details and repeats of nearby reports before the report is sealed. Nothing leaves this phone.")
        }
      case .saving:
        Section { HStack { Text("Saving…"); Spacer(); ProgressView() } }
      case .review(let r):
        PreSendReview(result: r, hasPhoto: photo != nil) { action in apply(action, to: r) }
      }
      if let latest = model.myReports.first {
        Section("Last report") { ReportRow(obs: latest) }
      }
      Section { SafetyNote() }
    }
    .navigationTitle("New report")
    .toolbar { ToolbarItem(placement: .topBarTrailing) { StatusPill() } }
    .onChange(of: pickerItem) { _, item in
      Task {
        guard let data = try? await item?.loadTransferable(type: Data.self), let img = UIImage(data: data) else { return }
        photo = downscale(img)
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

  /// Field photos are downscaled before they enter the journal: smaller mesh frames, same evidence.
  private func downscale(_ img: UIImage, maxSide: CGFloat = 1280) -> Data? {
    let scale = min(1, maxSide / max(img.size.width, img.size.height))
    let size = CGSize(width: img.size.width * scale, height: img.size.height * scale)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: size, format: format).image { _ in img.draw(in: CGRect(origin: .zero, size: size)) }
      .jpegData(compressionQuality: 0.85)
  }
}

/// What the pre-send check found, one finding at a time: personal details first, then a repeat.
struct PreSendReview: View {
  enum Action { case sendRedacted, markPerson, edit, noteOnly, sendAnyway, cancel }
  let result: PreSendResult
  let hasPhoto: Bool
  let act: (Action) -> Void

  var body: some View {
    if let p = result.personal {
      Section {
        Text("This note has personal details: \(p.kinds.map { $0.rawValue.replacingOccurrences(of: "_", with: " ") }.joined(separator: ", ")).")
        VStack(alignment: .leading, spacing: 4) {
          Text("Redacted").font(.caption).foregroundStyle(.secondary)
          Text(p.redacted)
        }
        Button("Send redacted") { act(.sendRedacted) }.bold()
        Button("Mark as about a person") { act(.markPerson) }
        Button("Edit") { act(.edit) }
      } header: {
        Text("Before you send")
      } footer: {
        CheckedBy(result: result)
      }
    } else if let d = result.sameAs {
      Section {
        Text("Looks the same as nearby report \(d.n):")
        Text("“\(d.note)”").italic()
        Text("\(d.metres) m away · \(d.minutesAgo) min ago").font(.callout).foregroundStyle(.secondary)
        if hasPhoto { Button("Send note only") { act(.noteOnly) } }
        Button("Send anyway") { act(.sendAnyway) }.bold()
        Button("Cancel", role: .cancel) { act(.cancel) }
      } header: {
        Text("Already reported?")
      } footer: {
        CheckedBy(result: result)
      }
    }
  }

  struct CheckedBy: View {
    let result: PreSendResult
    var body: some View {
      Label(
        result.checkedBy == .model ? "Checked on this iPhone (Apple on-device model)" : "Checked by rules only",
        systemImage: result.checkedBy == .model ? "iphone" : "list.bullet.rectangle")
    }
  }
}

struct StatusPill: View {
  @Environment(FieldModel.self) private var model
  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: model.radio == .open ? "antenna.radiowaves.left.and.right" : "antenna.radiowaves.left.and.right.slash")
      Text("\(model.peers.count)")
      Image(systemName: model.uplink ? "icloud" : "icloud.slash")
      Image(systemName: model.modelAvailability.isAvailable ? "cpu" : "cpu.fill").opacity(model.modelAvailability.isAvailable ? 1 : 0.35)
    }
    .font(.caption)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      "\(model.peers.count) peers in range, uplink \(model.uplink ? "on" : "off"), on-device model \(model.modelAvailability.isAvailable ? "ready" : "not available")")
  }
}

// MARK: journal

struct ReportRow: View {
  @Environment(FieldModel.self) private var model
  let obs: FieldObservation

  var body: some View {
    NavigationLink(value: obs.observationId) {
      VStack(alignment: .leading, spacing: 4) {
        Text(title).font(.headline)
        if !obs.humanStatement.isEmpty { Text(obs.humanStatement).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
        HStack {
          DeliveryBadge(state: model.delivery(obs))
          if obs.privacyClass == "person_related" { Label("Person", systemImage: "lock.fill").font(.caption).foregroundStyle(.purple) }
        }
        if let s = obs.suggestions.first, obs.confirmed == nil { RouteBadge(route: s.route, model: s.model) }
        if case .waiting(let why) = model.aiState[obs.observationId] { Text(why).font(.caption).foregroundStyle(.orange) }
        if case .working = model.aiState[obs.observationId] { Text("Structuring…").font(.caption).foregroundStyle(.secondary) }
      }
    }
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
    List {
      if model.myReports.isEmpty { Text("No reports yet. Reports are saved here first, even with no signal.").foregroundStyle(.secondary) }
      ForEach(model.myReports) { ReportRow(obs: $0) }
    }
    .navigationTitle("My reports")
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
      Form {
        if let hash = obs.evidenceHashes.first {
          Section("Photo") {
            if let image { Image(uiImage: image).resizable().scaledToFit().accessibilityLabel("Attached photo") } else { Text("Photo not on this phone") }
          }
          .task(id: hash) { if let d = await model.photo(hash) { image = UIImage(data: d) } }
        }
        Section("You said") {
          Text(obs.humanStatement.isEmpty ? "—" : obs.humanStatement)
          LabeledContent("Recorded", value: obs.occurredAt.replacingOccurrences(of: "T", with: " ").prefix(19))
          DeliveryBadge(state: model.delivery(obs))
        }
        ForEach(obs.suggestions) { s in
          Section(s.purpose == "second_opinion" ? "Cloud second opinion" : "AI suggestion") {
            RouteBadge(route: s.route, model: s.model)
            if s.inferredByDeviceId != model.deviceId { Text("Tagged by \(s.inferredByDeviceId) over the mesh").font(.caption) }
            LabeledContent("Category", value: Taxonomy.label(s.output.category))
            LabeledContent("Access", value: s.output.accessState)
            if !s.output.tags.isEmpty { LabeledContent("Tags", value: s.output.tags.map(Taxonomy.label).joined(separator: ", ")) }
            if !s.output.summary.isEmpty { Text(s.output.summary) }
            if s.output.needsHumanReview { Label("Model unsure: check carefully", systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
          }
        }
        if let c = obs.confirmed {
          Section("Confirmed by a person (\(c.disposition))") {
            LabeledContent("Category", value: Taxonomy.label(c.category))
            LabeledContent("Access", value: c.accessState)
            if !c.tags.isEmpty { LabeledContent("Tags", value: c.tags.map(Taxonomy.label).joined(separator: ", ")) }
            if !c.summary.isEmpty { Text(c.summary) }
          }
        } else if let edit = editing {
          EditSection(output: edit) { out in
            Task {
              await model.confirm(obs, output: out, disposition: "edited")
              editing = nil
            }
          } cancel: { editing = nil }
        } else {
          Section {
            if let s = obs.suggestions.first(where: { $0.purpose == "capture_tags" }) {
              Button("Accept suggestion") { Task { await model.confirm(obs, output: s.output, disposition: "accepted") } }
              Button("Edit, then confirm") { editing = s.output }
            } else {
              Button("Tag it myself") {
                editing = AIOutput(category: "general_observation", tags: [], accessState: "unknown", summary: String(obs.humanStatement.prefix(120)), mentionsPerson: false, needsHumanReview: false)
              }
              if !obs.humanStatement.isEmpty { Button("Try AI again") { Task { await model.structure(obs.observationId) } } }
            }
          } footer: { SafetyNote() }
        }
      }
      .navigationTitle(obs.confirmed.map { Taxonomy.label($0.category) } ?? "Report")
    } else {
      Text("Report not found")
    }
  }
}

struct EditSection: View {
  @State var output: AIOutput
  let save: (AIOutput) -> Void
  let cancel: () -> Void

  var body: some View {
    Section("Confirm the report") {
      Picker("Category", selection: $output.category) {
        ForEach(Taxonomy.categories, id: \.self) { Text(Taxonomy.label($0)).tag($0) }
      }
      Picker("Access", selection: $output.accessState) {
        ForEach(Taxonomy.accessStates, id: \.self) { Text($0).tag($0) }
      }
      ForEach(Taxonomy.tags, id: \.self) { t in
        Toggle(Taxonomy.label(t), isOn: Binding(
          get: { output.tags.contains(t) },
          set: { on in
            if on, output.tags.count < 4 { output.tags.append(t) } else if !on { output.tags.removeAll { $0 == t } }
          }))
      }
      TextField("Summary", text: $output.summary, axis: .vertical)
      Button("Confirm") { save(output) }.bold()
      Button("Cancel", role: .cancel, action: cancel)
    }
  }
}

// MARK: tasks

struct TasksView: View {
  @Environment(FieldModel.self) private var model
  var body: some View {
    List {
      if model.myTasks.isEmpty {
        Text("No tasks. Tasks arrive over the mesh only after a named commander approves them.").foregroundStyle(.secondary)
      }
      ForEach(model.myTasks) { t in
        VStack(alignment: .leading, spacing: 6) {
          Text(t.description).font(.headline)
          Text("Approved by \(t.approvedBy) · \(t.status.replacingOccurrences(of: "_", with: " "))").font(.caption).foregroundStyle(.secondary)
          TaskBriefBox(task: t)
          HStack {
            if t.status == "open" { Button("Acknowledge") { Task { await model.setTask(t, status: "acknowledged") } }.buttonStyle(.borderedProminent) }
            if t.status == "acknowledged" || t.status == "in_progress" {
              Button("Done") { Task { await model.setTask(t, status: "done") } }.buttonStyle(.borderedProminent)
              Button("Unable") { Task { await model.setTask(t, status: "unable") } }.buttonStyle(.bordered)
            }
          }
        }
        .padding(.vertical, 4)
      }
    }
    .navigationTitle("Tasks")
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
    VStack(alignment: .leading, spacing: 6) {
      if let shown {
        Label(shown.result.route == "ON_DEVICE" ? "On this iPhone" : "Cloud", systemImage: shown.result.route == "ON_DEVICE" ? "iphone" : "cloud")
          .font(.caption.weight(.semibold))
          .foregroundStyle(shown.result.route == "ON_DEVICE" ? Color.green : Color.blue)
        ForEach(Array(shown.result.brief.points.enumerated()), id: \.offset) { _, p in
          VStack(alignment: .leading, spacing: 2) {
            Text("• " + p.text).font(.subheadline)
            if let r = shown.reports.first(where: { $0.n == p.report }) {
              Text("Report \(r.n): “\(r.note)”\(r.metres.map { " · \($0) m" } ?? "") · \(r.minutesAgo) min ago")
                .font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
          }
        }
        if !shown.result.brief.caution.isEmpty {
          Label(shown.result.brief.caution, systemImage: "exclamationmark.triangle").font(.subheadline).foregroundStyle(.orange)
        }
        Text("AI brief from reports on this phone; check the cited reports. Not saved or sent.").font(.caption).foregroundStyle(.secondary)
      } else if let error {
        Text(error).font(.caption).foregroundStyle(.orange)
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
          HStack {
            Text(working ? "Briefing…" : "Brief me")
            if working { ProgressView() }
          }
        }
        .buttonStyle(.bordered)
        .disabled(working)
      }
    }
  }
}

// MARK: status

struct StatusView: View {
  @Environment(FieldModel.self) private var model
  @State private var confirmReset = false

  var body: some View {
    @Bindable var model = model
    Form {
      Section("This device") {
        LabeledContent("Device", value: model.deviceId)
        LabeledContent("Incident", value: model.incidentId)
        LabeledContent("Signing key", value: model.keyProtection)
        LabeledContent("On-device model", value: model.modelAvailability.text)
        LabeledContent("Uplink", value: model.uplink ? "online" : "offline")
      }
      Section {
        LabeledContent("Radio", value: model.radio == .open ? "on" : model.radio == .connecting ? "connecting" : "off")
        ForEach(model.peers, id: \.deviceId) { p in
          LabeledContent(p.deviceId, value: p.caps == .imageText ? "image model" : p.caps == .text ? "text model" : "no model")
        }
        TextField("RadioSim URL", text: $model.radioSimURL)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .onSubmit { model.connectRadio() }
      } header: {
        Text("Mesh (simulated radio)")
      } footer: {
        Text("RadioSim decides which devices are in range. The sync and the apps are real.")
      }
      Section("Activity") {
        ForEach(model.log.prefix(30)) { l in
          VStack(alignment: .leading) {
            Text(l.text).font(.callout)
            Text(l.at, style: .time).font(.caption2).foregroundStyle(.secondary)
          }
        }
      }
      Section {
        Button("Reset demo journal", role: .destructive) { confirmReset = true }
      }
    }
    .navigationTitle("Status")
    .confirmationDialog("Delete every report on this phone?", isPresented: $confirmReset, titleVisibility: .visible) {
      Button("Delete and restart", role: .destructive) { Task { await model.reset() } }
    }
  }
}
