import { deviceLabel, type CommentTargetType } from "@beacongrid/mesh-core";
import { useEffect, useState } from "react";
import type { PreSendResult } from "../ai/fieldChecks.ts";
import type { CatchUpResult } from "../ai/router.ts";
import type { CommandNode, Snapshot } from "../state/commandNode.ts";
import { RouteBadge, time } from "./format.tsx";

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
    <img className="chat-photo" src={url} alt="Photo attached to the comment" />
  ) : (
    <p className="muted">Photo still crossing the mesh</p>
  );
}

/**
 * The comment thread on any report, task, place note, lead or call for help. Anyone can add to it:
 * Command, HQ or the rescuer standing there. Comments travel the mesh like reports.
 */
export function CommentThread({
  snap,
  node,
  targetType,
  targetId,
  subject,
}: {
  snap: Snapshot;
  node: CommandNode;
  targetType: CommentTargetType;
  targetId: string;
  subject: string;
}) {
  const comments = snap.view.comments.get(`${targetType}:${targetId}`) ?? [];
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [person, setPerson] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<PreSendResult | null>(null);
  const [summary, setSummary] = useState<CatchUpResult | null>(null);
  const [note, setNote] = useState("");
  const send = async (body: string) => {
    setBusy(true);
    try {
      await node.addComment({
        targetType,
        targetId,
        text: body,
        file,
        personRelated: person,
      });
      setText("");
      setFile(null);
      setPerson(false);
      setReview(null);
    } catch (err) {
      setNote(String((err as Error).message));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="thread" aria-label="Comments">
      <h3 className="mono thread-h">COMMENTS ({comments.length})</h3>
      {comments.length > 0 && (
        <ol className="chat-list">
          {comments.map((c) => (
            <li
              key={c.commentId}
              className={`chat-row ${c.authorDeviceId === snap.deviceId ? "mine" : ""}`}
            >
              <div className="mono chat-meta">
                {time(c.at)} ·{" "}
                {c.authorDeviceId === snap.deviceId
                  ? "THIS STATION"
                  : snap.view.deviceNames.has(c.authorDeviceId)
                    ? deviceLabel(snap.view, c.authorDeviceId)
                    : c.authorLabel
                      ? `${c.authorLabel} (${c.authorDeviceId})`
                      : c.authorDeviceId}
                {c.privacyClass === "person_related" && (
                  <span className="badge warn">PERSON · OFF CLOUD</span>
                )}
              </div>
              {c.text && <p>{c.text}</p>}
              {c.evidenceHashes[0] && (
                <Photo node={node} hash={c.evidenceHashes[0]} />
              )}
            </li>
          ))}
        </ol>
      )}
      {comments.length >= 3 && (
        <div className="actions" style={{ marginTop: 0 }}>
          <button
            disabled={busy}
            onClick={async () => {
              setNote("");
              setBusy(true);
              try {
                setSummary(await node.summarizeThread(subject, comments));
              } catch (err) {
                setNote(String((err as Error).message));
              } finally {
                setBusy(false);
              }
            }}
          >
            Summarise this thread
          </button>
        </div>
      )}
      {summary && (
        <article className="ledger-card">
          <header>
            <span>THREAD SUMMARY</span>
            <RouteBadge route={summary.route} model={summary.model} />
          </header>
          <ol>
            {summary.points.map((p, i) => (
              <li key={i}>
                {p.text}{" "}
                <small className="muted">
                  (comment {p.item}, {summary.items[p.item - 1].from})
                </small>
              </li>
            ))}
          </ol>
          {summary.needsReply && (
            <p className="caution">Open question: {summary.needsReply}</p>
          )}
        </article>
      )}
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!text.trim() && !file) return;
          setNote("");
          if (person) return void send(text);
          setBusy(true);
          try {
            const r = await node.checkMessage(text, file);
            if (r.personal || r.photoProblem !== "none") {
              setReview(r);
              setBusy(false);
            } else await send(text);
          } catch {
            await send(text);
          }
        }}
      >
        <label>
          Add a comment
          <textarea
            rows={2}
            maxLength={500}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="What you know, what you are doing about it"
          />
        </label>
        <div className="actions" style={{ marginTop: 0 }}>
          <label className="inline">
            Photo{" "}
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
            About a person (off the cloud)
          </label>
        </div>
        {review && (
          <div className="ledger-card" role="status">
            <header>
              <span>BEFORE YOU SEND</span>
              <span>
                {review.checkedBy === "model"
                  ? "ON THIS STATION"
                  : "RULES ONLY"}
              </span>
            </header>
            {review.personal && (
              <p>
                Personal details (
                {review.personal.kinds.join(", ").replace(/_/g, " ")}).
                Suggested: <q>{review.personal.redacted}</q>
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
        {!review && (
          <button
            className="primary"
            type="submit"
            disabled={busy || (!text.trim() && !file)}
          >
            {busy ? "Working…" : "Check and add comment"}
          </button>
        )}
        {note && <p className="muted">{note}</p>}
      </form>
    </section>
  );
}
