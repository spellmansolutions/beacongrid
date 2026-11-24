import { deviceLabel } from "@beacongrid/mesh-core";
import type { BroadcastView, MessageView } from "@beacongrid/mesh-core";
import { useEffect, useState } from "react";
import type { PreSendResult } from "../ai/fieldChecks.ts";
import type { CommandNode, Snapshot } from "../state/commandNode.ts";
import { RouteBadge, time } from "./format.tsx";

/**
 * Team chat and broadcasts. Messages and broadcasts are journal events, so they travel the mesh
 * like reports: store-and-forward, signed, relayed hop by hop, and uploaded by a gateway (except
 * person-related messages, which stay off the cloud). "To" addresses a message; it does not hide
 * it: every device that relays it can read it.
 */

export const activeBroadcasts = (snap: Snapshot, now = new Date()) =>
  [...snap.view.broadcasts.values()]
    .filter((b) => Date.parse(b.expiresAt) > now.getTime())
    .sort((a, b) => (a.at < b.at ? 1 : -1));

export const unreadCount = (snap: Snapshot) =>
  [...snap.view.messages.values()].filter(
    (m) => m.authorDeviceId !== snap.deviceId && m.at > snap.chatReadAt,
  ).length;

export function BroadcastBanner({ snap }: { snap: Snapshot }) {
  const urgent = activeBroadcasts(snap).filter((b) => b.priority === "urgent");
  if (!urgent.length) return null;
  return (
    <div className="broadcast-banner" role="alert">
      {urgent.slice(0, 2).map((b) => (
        <p key={b.broadcastId}>
          <span className="mono">
            URGENT BROADCAST · {b.issuedBy} · {time(b.at)}
          </span>{" "}
          {b.text}
        </p>
      ))}
    </div>
  );
}

function Photo({ node, hash }: { node: CommandNode; hash: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void node.blobUrl(hash).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [node, hash]);
  return url ? (
    <img className="chat-photo" src={url} alt="Photo sent with the message" />
  ) : (
    <p className="muted">Photo still crossing the mesh</p>
  );
}

function BroadcastCard({ b }: { b: BroadcastView }) {
  return (
    <article
      className={`ledger-card ${b.priority === "urgent" ? "urgent" : ""}`}
    >
      <header>
        <span>BROADCAST · {b.priority.toUpperCase()}</span>
        <span>
          {b.issuedBy} · {time(b.at)} · until {time(b.expiresAt)}
        </span>
      </header>
      <p>{b.text}</p>
    </article>
  );
}

function MessageRow({
  m,
  snap,
  node,
  onReply,
}: {
  m: MessageView;
  snap: Snapshot;
  node: CommandNode;
  onReply: (m: MessageView) => void;
}) {
  const mine = m.authorDeviceId === snap.deviceId;
  const acks = snap.acks.get(m.eventId)?.length ?? 0;
  const filed = [...snap.events].some(
    (e) =>
      e.eventType === "observation.created" &&
      e.payload.fromMessageId === m.messageId,
  );
  const reply = m.replyTo ? snap.view.messages.get(m.replyTo) : undefined;
  return (
    <li className={`chat-row ${mine ? "mine" : ""}`}>
      <div className="mono chat-meta">
        {time(m.at)} ·{" "}
        {mine
          ? "THIS STATION"
          : snap.view.deviceNames.has(m.authorDeviceId)
            ? deviceLabel(snap.view, m.authorDeviceId)
            : m.authorLabel
              ? `${m.authorLabel} (${m.authorDeviceId})`
              : m.authorDeviceId}{" "}
        → {m.to ? deviceLabel(snap.view, m.to) : "EVERYONE"}
        {m.privacyClass === "person_related" && (
          <span className="badge warn">PERSON · OFF CLOUD</span>
        )}
      </div>
      {reply && <div className="chat-quote">↳ {reply.text.slice(0, 80)}</div>}
      {m.text && <p>{m.text}</p>}
      {m.evidenceHashes[0] && <Photo node={node} hash={m.evidenceHashes[0]} />}
      <div className="chat-actions">
        <small className="mono">
          {snap.view.cloudAcceptedEventIds.has(m.eventId)
            ? "IN THE CLOUD"
            : mine
              ? acks
                ? `HELD BY ${acks} PEER${acks > 1 ? "S" : ""}`
                : "THIS DEVICE ONLY"
              : "RECEIVED OVER THE MESH"}
        </small>
        <button onClick={() => onReply(m)}>Reply</button>
        {!mine && m.text.trim() && (
          <button
            onClick={() => void node.fileMessageAsReport(m.messageId)}
            disabled={filed}
            title="Adds it to the reports; the AI then tags it like any note"
          >
            {filed ? "Filed as a report" : "File as a report"}
          </button>
        )}
      </div>
    </li>
  );
}

function CatchUp({ snap, node }: { snap: Snapshot; node: CommandNode }) {
  const st = snap.catchUpStatus;
  const c = snap.catchUp;
  const unread = unreadCount(snap);
  return (
    <section aria-label="Catch up">
      <div className="actions" style={{ marginTop: 0 }}>
        <button
          onClick={() => void node.makeCatchUp()}
          disabled={st.kind === "working"}
        >
          {st.kind === "working"
            ? "Summarising…"
            : `What did I miss${unread ? ` (${unread} new)` : ""}`}
        </button>
        <button onClick={() => node.markChatRead()} disabled={!unread}>
          Mark all read
        </button>
      </div>
      {st.kind === "error" && <p className="flag">{st.message}</p>}
      {c && (
        <article className="ledger-card">
          <header>
            <span>CATCH-UP · {c.items.length} ITEMS</span>
            <RouteBadge route={c.route} model={c.model} />
          </header>
          <ol>
            {c.points.map((p, i) => {
              const it = c.items[p.item - 1];
              return (
                <li key={i}>
                  {p.text}{" "}
                  <small className="muted">
                    ({it.kind} from {it.from}, {it.minutesAgo} min ago)
                  </small>
                </li>
              );
            })}
          </ol>
          {c.needsReply && (
            <p className="caution">Waiting on an answer: {c.needsReply}</p>
          )}
          <p className="muted">
            Shown on this station only. AI suggests; you decide.
          </p>
        </article>
      )}
    </section>
  );
}

function Composer({
  snap,
  node,
  replyTo,
  clearReply,
}: {
  snap: Snapshot;
  node: CommandNode;
  replyTo: MessageView | null;
  clearReply: () => void;
}) {
  const [text, setText] = useState("");
  const [to, setTo] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [person, setPerson] = useState(false);
  const [busy, setBusy] = useState<"" | "checking" | "sending">("");
  const [review, setReview] = useState<
    (PreSendResult & { latencyMs: number }) | null
  >(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (replyTo)
      setTo(
        replyTo.authorDeviceId === snap.deviceId ? "" : replyTo.authorDeviceId,
      );
  }, [replyTo, snap.deviceId]);
  const devices = [...new Set(snap.events.map((e) => e.authorDeviceId))].filter(
    (d) => d !== snap.deviceId && !d.startsWith("seed-"),
  );
  const send = async (body: string) => {
    setBusy("sending");
    try {
      await node.postMessage({
        text: body,
        to: to || null,
        file,
        personRelated: person,
        replyTo: replyTo?.messageId ?? null,
      });
      setText("");
      setFile(null);
      setPerson(false);
      setReview(null);
      clearReply();
    } catch (err) {
      setError(String((err as Error).message ?? err));
    } finally {
      setBusy("");
    }
  };
  return (
    <form
      className="form-grid chat-composer"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim() && !file) return;
        setError("");
        if (person) return void send(text);
        setBusy("checking");
        try {
          const r = await node.checkMessage(text, file);
          if (r.personal || r.photoProblem !== "none") {
            setReview(r);
            setBusy("");
          } else await send(text);
        } catch {
          await send(text);
        }
      }}
    >
      {replyTo && (
        <p className="chat-quote">
          Replying to {deviceLabel(snap.view, replyTo.authorDeviceId)}:{" "}
          {replyTo.text.slice(0, 80)}{" "}
          <button type="button" onClick={clearReply}>
            Cancel reply
          </button>
        </p>
      )}
      <label>
        To
        <select value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Everyone on the incident</option>
          {devices.map((d) => (
            <option key={d} value={d}>
              {deviceLabel(snap.view, d)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Message
        <textarea
          rows={2}
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. Chainsaw team on its way to the north road"
        />
      </label>
      <label>
        Photo (optional)
        <input
          type="file"
          accept="image/jpeg,image/png"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </label>
      <label className="inline">
        <input
          type="checkbox"
          checked={person}
          onChange={(e) => setPerson(e.target.checked)}
        />{" "}
        About a person: stays on the mesh, never the cloud
      </label>
      {review && (
        <div className="ledger-card" role="status">
          <header>
            <span>BEFORE YOU SEND</span>
            <span>
              {review.checkedBy === "model"
                ? `ON THIS STATION · ${(review.latencyMs / 1000).toFixed(1)} S`
                : "RULES ONLY"}
            </span>
          </header>
          {review.personal && (
            <p>
              Personal details (
              {review.personal.kinds.join(", ").replace(/_/g, " ")}). Suggested:{" "}
              <q>{review.personal.redacted}</q>
            </p>
          )}
          {review.photoProblem !== "none" && (
            <p>
              The photo may be unusable:{" "}
              {review.photoProblem.replace(/_/g, " ")}.
            </p>
          )}
          <div className="joined">
            {review.personal && (
              <button
                type="button"
                className="primary"
                onClick={() => void send(review.personal!.redacted)}
              >
                Send redacted
              </button>
            )}
            <button type="button" onClick={() => void send(text)}>
              Send as written
            </button>
            <button type="button" onClick={() => setReview(null)}>
              Edit
            </button>
          </div>
        </div>
      )}
      {error && <p className="flag">{error}</p>}
      {!review && (
        <div className="actions" style={{ marginTop: 0 }}>
          <button
            className="primary"
            type="submit"
            disabled={!!busy || (!text.trim() && !file)}
          >
            {busy === "checking"
              ? "Checking on this station…"
              : busy === "sending"
                ? "Sending…"
                : "Check and send"}
          </button>
          <small>
            Addressed, not private: every device that relays a message can read
            it.
          </small>
        </div>
      )}
    </form>
  );
}

function BroadcastComposer({
  snap,
  node,
}: {
  snap: Snapshot;
  node: CommandNode;
}) {
  const [text, setText] = useState("");
  const [priority, setPriority] = useState<"info" | "urgent">("info");
  const [minutes, setMinutes] = useState(120);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const who = snap.commanderName.trim();
  return (
    <details className="ledger-details">
      <summary>Broadcast to every device</summary>
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          setNote("");
          try {
            await node.issueBroadcast({ text, priority, minutes });
            setText("");
          } catch (err) {
            setNote(String((err as Error).message));
          }
        }}
      >
        <label>
          Broadcast
          <textarea
            rows={2}
            maxLength={280}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="e.g. Avoid Elm St: mudslide. Use the north road."
            required
          />
        </label>
        <div className="actions" style={{ marginTop: 0 }}>
          <label className="inline">
            Priority{" "}
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as "info" | "urgent")}
            >
              <option value="info">Info</option>
              <option value="urgent">Urgent</option>
            </select>
          </label>
          <label className="inline">
            Shown for{" "}
            <select
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
            >
              <option value={30}>30 min</option>
              <option value={60}>1 hour</option>
              <option value={120}>2 hours</option>
              <option value={240}>4 hours</option>
            </select>
          </label>
          <button
            type="button"
            disabled={busy || text.trim().length < 20}
            onClick={async () => {
              setBusy(true);
              setNote("");
              try {
                const r = await node.shorten(text);
                if (r.text) {
                  setText(r.text);
                  setNote(
                    `Shortened ${r.route === "ON_DEVICE" ? "on this station" : "in the cloud"} in ${(r.latencyMs / 1000).toFixed(1)} s. Check it before sending.`,
                  );
                } else
                  setNote(
                    "The shortened version changed a fact or ran long, so it was discarded.",
                  );
              } catch (err) {
                setNote(String((err as Error).message));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Shortening…" : "Shorten for a phone screen"}
          </button>
        </div>
        {note && <p className="muted">{note}</p>}
        <button
          className="primary"
          type="submit"
          disabled={!who || !text.trim()}
        >
          Broadcast as {who || "… (enter the commander name in Leads)"}
        </button>
      </form>
    </details>
  );
}

export function ChatPanel({
  snap,
  node,
}: {
  snap: Snapshot;
  node: CommandNode;
}) {
  const [replyTo, setReplyTo] = useState<MessageView | null>(null);
  const messages = [...snap.view.messages.values()]
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .slice(-60);
  const broadcasts = activeBroadcasts(snap);
  return (
    <div className="chat">
      {broadcasts.map((b) => (
        <BroadcastCard key={b.broadcastId} b={b} />
      ))}
      <CatchUp snap={snap} node={node} />
      {messages.length === 0 ? (
        <p className="muted">
          No messages yet. Messages travel the mesh like reports, so they reach
          phones with no network.
        </p>
      ) : (
        <ol className="chat-list">
          {messages.map((m) => (
            <MessageRow
              key={m.messageId}
              m={m}
              snap={snap}
              node={node}
              onReply={setReplyTo}
            />
          ))}
        </ol>
      )}
      <Composer
        snap={snap}
        node={node}
        replyTo={replyTo}
        clearReply={() => setReplyTo(null)}
      />
      <BroadcastComposer snap={snap} node={node} />
    </div>
  );
}
