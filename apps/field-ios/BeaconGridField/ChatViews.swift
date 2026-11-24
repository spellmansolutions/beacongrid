import BeaconGridKit
import PhotosUI
import SwiftUI

/// Team chat and broadcasts (web reference: apps/command-web/src/ui/ChatPanel.tsx). Messages and
/// broadcasts are journal events, so they travel the mesh like reports: store-and-forward, signed,
/// relayed hop by hop, and uploaded by a gateway (except person-related messages, which stay off
/// the cloud). "To" addresses a message; it does not hide it.

/// "HH:mm" in local time from an ISO timestamp.
func clockTime(_ iso: String) -> String {
  guard let d = parseTimestamp(iso) else { return "--:--" }
  let f = DateFormatter()
  f.dateFormat = "HH:mm"
  return f.string(from: d)
}

// MARK: broadcasts

/// Urgent broadcasts, shown above every tab while one is active. Tapping opens the chat.
struct UrgentBroadcastStrip: View {
  @Environment(FieldModel.self) private var model
  let open: () -> Void

  var body: some View {
    let urgent = model.activeBroadcastList.filter { $0.priority == "urgent" }
    if !urgent.isEmpty {
      Button(action: open) {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(urgent.prefix(2)) { b in
            VStack(alignment: .leading, spacing: 2) {
              Text("URGENT BROADCAST · \(b.issuedBy.uppercased()) · \(clockTime(b.at))").font(Ledger.label)
              Text(b.text).font(.subheadline.weight(.semibold)).multilineTextAlignment(.leading)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Urgent broadcast from \(b.issuedBy) at \(clockTime(b.at)): \(b.text)")
          }
        }
        .padding(.horizontal, Ledger.pad).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Ledger.onStrong)
        .background(Ledger.danger)
        .overlay(alignment: .bottom) { Rectangle().fill(Ledger.ink).frame(height: Ledger.hair) }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(.isHeader)
      .accessibilityHint("Opens the chat")
    }
  }
}

/// A broadcast as a ledger card; urgent ones have a filled `danger` header.
struct BroadcastCard: View {
  let b: FieldBroadcast

  var body: some View {
    let urgent = b.priority == "urgent"
    VStack(alignment: .leading, spacing: 0) {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text("BROADCAST · \(b.priority.uppercased())")
          Spacer(minLength: 8)
          Text("\(b.issuedBy) · \(clockTime(b.at)) · until \(clockTime(b.expiresAt))")
        }
        VStack(alignment: .leading, spacing: 2) {
          Text("BROADCAST · \(b.priority.uppercased())")
          Text("\(b.issuedBy) · \(clockTime(b.at)) · until \(clockTime(b.expiresAt))")
        }
      }
      .font(Ledger.label)
      .padding(.horizontal, 12).padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .foregroundStyle(urgent ? Ledger.onStrong : Ledger.ink)
      .background(urgent ? Ledger.danger : Ledger.surface)
      .overlay(alignment: .bottom) { LedgerRule(color: Ledger.ink) }
      CardBody { Text(b.text).font(.body.weight(urgent ? .semibold : .regular)) }
    }
    .background(Ledger.surface)
    .border(Ledger.ink, width: Ledger.hair)
    .accessibilityElement(children: .combine)
  }
}

// MARK: chat screen

struct ChatView: View {
  @Environment(FieldModel.self) private var model
  @State private var replyTo: FieldMessage?

  var body: some View {
    let messages = chatTimeline(model.view)
    LedgerScreen(title: "Team chat", trailing: model.headerId) {
      FieldStatusStrip()
    } content: {
      ForEach(model.activeBroadcastList) { b in BroadcastCard(b: b) }
      CatchUpBox()
      if messages.isEmpty {
        Text("No messages yet. Messages travel the mesh like reports, so they reach phones with no network.")
          .foregroundStyle(Ledger.muted)
      } else {
        LedgerCard {
          Text("\(messages.count) MESSAGE\(messages.count == 1 ? "" : "S") · OLDEST FIRST")
        } content: {
          ForEach(Array(messages.enumerated()), id: \.element.id) { i, m in
            if i > 0 { LedgerRule() }
            MessageRow(m: m) { replyTo = m }
          }
        }
      }
      ChatComposer(replyTo: $replyTo)
    }
  }
}

struct MessageRow: View {
  @Environment(FieldModel.self) private var model
  let m: FieldMessage
  let reply: () -> Void

  var body: some View {
    let mine = m.authorDeviceId == model.deviceId
    let named = model.view.deviceNames[m.authorDeviceId] != nil
    let sender =
      mine
      ? "THIS PHONE"
      : named || m.authorLabel.isEmpty ? model.label(m.authorDeviceId) : "\(m.authorLabel) (\(m.authorDeviceId))"
    VStack(alignment: .leading, spacing: 6) {
      VStack(alignment: .leading, spacing: 4) {
        Text("\(clockTime(m.at)) · \(sender) → \(m.to.map(model.label) ?? "EVERYONE")")
          .font(Ledger.mono).foregroundStyle(Ledger.muted)
        if m.privacyClass == "person_related" {
          LedgerBadge(text: "Person · off cloud", color: Ledger.ink, systemImage: "lock.fill")
        }
        if let id = m.replyTo, let q = model.view.messages[id] {
          Text("↳ \(String(q.text.prefix(80)))").font(.footnote).foregroundStyle(Ledger.muted)
            .padding(.leading, 8)
            .overlay(alignment: .leading) { Rectangle().fill(Ledger.rule).frame(width: 2) }
        }
        if !m.text.isEmpty { Text(m.text) }
        if let hash = m.evidenceHashes.first { MessagePhoto(hash: hash) }
      }
      .accessibilityElement(children: .combine)
      HStack(alignment: .center, spacing: 8) {
        Text(model.messageDelivery(m)).font(Ledger.label).foregroundStyle(Ledger.muted)
        Spacer(minLength: 8)
        Button("Reply", action: reply)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(Ledger.accent)
          .frame(minWidth: Ledger.minTap, minHeight: 44)
          .contentShape(Rectangle())
          .accessibilityLabel("Reply to \(mine ? "your message" : model.label(m.authorDeviceId))")
      }
    }
    .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 2)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct MessagePhoto: View {
  @Environment(FieldModel.self) private var model
  let hash: String
  @State private var image: UIImage?

  var body: some View {
    Group {
      if let image {
        Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 220).accessibilityLabel("Photo sent with the message")
      } else {
        Text("Photo still crossing the mesh").font(.footnote).foregroundStyle(Ledger.muted)
      }
    }
    .task(id: "\(hash)-\(model.blobs.contains(hash))") {
      if image == nil, let d = await model.photo(hash) { image = UIImage(data: d) }
    }
  }
}

// MARK: catch-up

/// "What did I miss": up to 3 points since the last look, each citing a message or broadcast.
/// Shown on this phone only; never journaled or sent.
struct CatchUpBox: View {
  @Environment(FieldModel.self) private var model
  @State private var working = false
  @State private var shown: CatchUpResult?
  @State private var error: String?

  var body: some View {
    let unread = model.unreadCount
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Button {
          Task {
            working = true
            error = nil
            do { shown = try await model.catchUp() } catch { self.error = error.localizedDescription }
            working = false
          }
        } label: {
          HStack(spacing: 8) {
            Text(working ? "Summarising…" : unread > 0 ? "What did I miss (\(unread) new)" : "What did I miss")
            if working { ProgressView().tint(Ledger.ink) }
          }
        }
        .buttonStyle(.ledgerSecondary)
        .disabled(working)
        Button("Mark all read") { model.markChatRead() }
          .buttonStyle(.ledgerSecondary)
          .disabled(unread == 0)
          .frame(maxWidth: 150)
      }
      if let error { Text(error).font(.footnote).foregroundStyle(Ledger.danger) }
      if let c = shown {
        LedgerCard {
          Text("CATCH-UP · \(c.items.count) ITEMS")
          Spacer()
          RouteBadge(route: c.route, model: c.route == "ON_DEVICE" ? "this iPhone" : c.model)
        } content: {
          ForEach(Array(c.answer.points.enumerated()), id: \.offset) { i, p in
            if i > 0 { LedgerRule() }
            VStack(alignment: .leading, spacing: 4) {
              Text(p.text).font(.body.weight(.semibold))
              if p.item >= 1, p.item <= c.items.count {
                let it = c.items[p.item - 1]
                Text("\(it.kind) from \(it.from), \(it.minutesAgo) min ago".uppercased())
                  .font(Ledger.mono).foregroundStyle(Ledger.muted)
                Text("“\(it.text)”").font(.footnote).foregroundStyle(Ledger.muted).lineLimit(2)
              }
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
          }
          if !c.answer.needsReply.isEmpty {
            LedgerRule()
            Label {
              Text("\(Text("Waiting on an answer:").bold()) \(c.answer.needsReply)")
            } icon: {
              Image(systemName: "questionmark.bubble")
            }
            .font(.subheadline)
            .padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(Ledger.ink)
            .background(Ledger.highlight)
          }
          Text("Shown on this phone only. AI suggests; you decide.")
            .ledgerNote()
            .padding(.horizontal, 12).padding(.vertical, 8)
        }
      }
    }
  }
}

// MARK: composer

struct ChatComposer: View {
  @Environment(FieldModel.self) private var model
  @Binding var replyTo: FieldMessage?
  @State private var text = ""
  /// "" = everyone on the incident.
  @State private var to = ""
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
    VStack(alignment: .leading, spacing: 8) {
      LedgerCard {
        Text("NEW MESSAGE")
      } content: {
        if let r = replyTo {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("Replying to \(r.authorDeviceId == model.deviceId ? "your message" : model.label(r.authorDeviceId)): \(String(r.text.prefix(80)))")
              .font(.footnote).foregroundStyle(Ledger.muted)
            Spacer(minLength: 8)
            Button("Cancel reply") { replyTo = nil }
              .font(.footnote.weight(.semibold)).foregroundStyle(Ledger.accent)
              .frame(minHeight: 44)
          }
          .padding(.horizontal, 12)
          LedgerRule()
        }
        LedgerField(key: "To", combine: false) {
          Picker("To", selection: $to) {
            Text("Everyone on the incident").tag("")
            ForEach(model.knownDevices, id: \.self) { Text(model.label($0)).tag($0) }
          }
          .labelsHidden()
          .tint(Ledger.ink)
        }
        LedgerRule(color: Ledger.ink)
        TextField("e.g. Footbridge team on its way to the north road", text: $text, axis: .vertical)
          .lineLimit(2...6)
          .focused($focused)
          .padding(12)
          .frame(minHeight: 72, alignment: .topLeading)
          .accessibilityLabel("Message")
          .onChange(of: text) { _, t in if t.count > 500 { text = String(t.prefix(500)) } }
        LedgerRule(color: Ledger.ink)
        Toggle("About a person: stays on the mesh, never the cloud", isOn: $person)
          .tint(Ledger.accent)
          .padding(.horizontal, 12).padding(.vertical, 8)
          .frame(minHeight: Ledger.minTap)
      } actions: {
        PhotosPicker(selection: $pickerItem, matching: .images) {
          Label(photo == nil ? "Attach a photo" : "Photo attached", systemImage: photo == nil ? "photo.badge.plus" : "photo.fill")
        }
        .buttonStyle(.ledgerCell)
        if photo != nil {
          Button("Remove photo") {
            photo = nil
            pickerItem = nil
          }
          .buttonStyle(.ledgerCell)
        }
      }

      switch stage {
      case .idle, .checking, .sending:
        Button(action: submit) {
          HStack(spacing: 8) {
            Text(stage == .checking ? "Checking on this phone…" : stage == .sending ? "Sending…" : "Check and send")
            if stage != .idle { ProgressView().tint(Ledger.onAccent) }
          }
        }
        .buttonStyle(.ledgerPrimary)
        .disabled(stage != .idle || empty)
      case .review(let r):
        MessageReview(result: r) { action in
          switch action {
          case .redacted: Task { await send(r.personal?.redacted ?? text) }
          case .asWritten: Task { await send(text) }
          case .edit:
            model.say("Message check: back to editing")
            stage = .idle
            focused = true
          }
        }
      }
      Text("Addressed, not private: every device that relays a message can read it.")
        .ledgerNote()
    }
    .onChange(of: pickerItem) { _, item in
      Task {
        guard let data = try? await item?.loadTransferable(type: Data.self), let img = UIImage(data: data) else { return }
        photo = downscaleJPEG(img)
      }
    }
    .onChange(of: replyTo) { _, r in
      guard let r else { return }
      to = r.authorDeviceId == model.deviceId ? "" : r.authorDeviceId
    }
  }

  /// Check on this phone first (skipped when marked about a person), then seal it or show what was found.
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
    await model.postMessage(
      text: body, to: to.isEmpty ? nil : to, photo: photo, personRelated: person, replyTo: replyTo?.messageId)
    text = ""
    photo = nil
    pickerItem = nil
    person = false
    replyTo = nil
    stage = .idle
  }
}

/// What the message check found: personal details, with a redacted version.
struct MessageReview: View {
  enum Action { case redacted, asWritten, edit }
  let result: PreSendResult
  let act: (Action) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      LedgerLabel("Before you send", color: Ledger.ink).accessibilityAddTraits(.isHeader)
      if let p = result.personal {
        let kinds = p.kinds.map { $0.rawValue.replacingOccurrences(of: "_", with: " ") }.joined(separator: ", ")
        LedgerCard {
          Text("PERSONAL DETAILS: \(kinds.uppercased())")
        } content: {
          CardBody {
            Text("This message has personal details: \(kinds).")
            VStack(alignment: .leading, spacing: 2) {
              LedgerLabel("Suggested")
              Text(redactionMarked(p.redacted))
            }
            .accessibilityElement(children: .combine)
          }
        } actions: {
          Button("Send redacted") { act(.redacted) }.buttonStyle(.ledgerCellStrong)
          Button("Send as written") { act(.asWritten) }.buttonStyle(.ledgerCell)
          Button("Edit") { act(.edit) }.buttonStyle(.ledgerCell)
        }
      }
      PreSendReview.CheckedBy(result: result)
    }
  }
}
