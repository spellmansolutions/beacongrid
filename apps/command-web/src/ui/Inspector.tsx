import { CommentThread } from "./CommentThread.tsx";
import { deviceLabel } from "@beacongrid/mesh-core";
import {
  PHOTO_HOP_BUDGET,
  type ObservationView,
  type Provenance,
  type SuggestionView,
} from "@beacongrid/mesh-core";
import { useEffect, useState } from "react";
import {
  ACCESS_STATES,
  AI_CATEGORIES,
  AI_TAGS,
  LIMITS,
} from "../ai/contract.ts";
import type { CommandNode, Snapshot } from "../state/commandNode.ts";
import { observationTimeline } from "../state/replay.ts";
import {
  label,
  obsTitle,
  primarySuggestion,
  RouteBadge,
  time,
} from "./format.tsx";

function Photo({
  node,
  hash,
  present,
}: {
  node: CommandNode;
  hash?: string;
  present: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (hash && present) void node.blobUrl(hash).then(setUrl);
  }, [node, hash, present]);
  if (!hash) return null;
  if (!url)
    return (
      <div className="photo-missing">
        The record arrived first. The photo is still crossing the mesh; it
        follows when the link allows.
      </div>
    );
  return <img src={url} alt="Field photo attached to this observation" />;
}

function Suggestion({ s, snap }: { s: SuggestionView; snap: Snapshot }) {
  const by =
    s.inferredByDeviceId === snap.deviceId
      ? "this station"
      : deviceLabel(snap.view, s.inferredByDeviceId);
  return (
    <div className="suggestion">
      <header>
        <strong>
          {s.purpose === "second_opinion"
            ? "Cloud second opinion"
            : "AI suggestion"}
        </strong>
        <RouteBadge route={s.route} model={s.model} by={by} />
        <small>
          {s.promptVersion} · {time(s.at)}
        </small>
      </header>
      <div>
        <strong>{label(s.output.category)}</strong> · access{" "}
        {s.output.accessState}
      </div>
      <div className="tags">
        {s.output.tags.map((t) => (
          <span key={t} className="badge neutral">
            {label(t)}
          </span>
        ))}
      </div>
      {s.output.summary && (
        <p style={{ margin: "0.35rem 0 0" }}>{s.output.summary}</p>
      )}
      {(s.output.needsHumanReview || s.output.mentionsPerson) && (
        <div className="tags" style={{ marginTop: "0.35rem" }}>
          {s.output.needsHumanReview && (
            <span className="badge warn">Model unsure</span>
          )}
          {s.output.mentionsPerson && (
            <span className="badge warn">Mentions a person</span>
          )}
        </div>
      )}
    </div>
  );
}

function ConfirmForm({
  obs,
  node,
  onDone,
}: {
  obs: ObservationView;
  node: CommandNode;
  onDone: () => void;
}) {
  const s = primarySuggestion(obs);
  const [category, setCategory] = useState(
    s?.output.category ?? "general_observation",
  );
  const [tags, setTags] = useState<string[]>(s?.output.tags ?? []);
  const [accessState, setAccess] = useState<string>(
    s?.output.accessState ?? "unknown",
  );
  const [summary, setSummary] = useState(
    s?.output.summary ?? obs.humanStatement,
  );
  const toggle = (t: string) =>
    setTags((cur) =>
      cur.includes(t)
        ? cur.filter((x) => x !== t)
        : cur.length < LIMITS.maxTags
          ? [...cur, t]
          : cur,
    );
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        void node
          .confirm(obs, "edited", {
            category,
            tags,
            accessState,
            summary: summary.slice(0, LIMITS.maxSummaryChars),
          })
          .then(onDone);
      }}
    >
      <label>
        Category
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {AI_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {label(c)}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend>Tags (up to {LIMITS.maxTags})</legend>
        {AI_TAGS.map((t) => (
          <label key={t}>
            <input
              type="checkbox"
              checked={tags.includes(t)}
              onChange={() => toggle(t)}
            />{" "}
            {label(t)}
          </label>
        ))}
      </fieldset>
      <label>
        Access
        <select value={accessState} onChange={(e) => setAccess(e.target.value)}>
          {ACCESS_STATES.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </label>
      <label>
        Summary
        <input
          type="text"
          maxLength={LIMITS.maxSummaryChars}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </label>
      <div className="actions">
        <button className="primary" type="submit">
          Confirm as edited
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function Inspector({
  obs,
  snap,
  node,
}: {
  obs: ObservationView | null;
  snap: Snapshot;
  node: CommandNode;
}) {
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [obs?.observationId]);

  if (!obs)
    return (
      <section className="panel inspector" aria-labelledby="insp-h">
        <h2 id="insp-h">Evidence</h2>
        <p className="muted">
          Select an observation to see its photo, both timestamps and every AI
          answer with its route.
        </p>
      </section>
    );

  const s = primarySuggestion(obs);
  const ai = snap.aiStatus.get(obs.observationId);
  const hash = obs.evidenceHashes[0];
  const received = snap.receivedAt.get(obs.createdEventId);
  const acks = snap.acks.get(obs.createdEventId) ?? [];
  const hasSecond = obs.suggestions.some((x) => x.purpose === "second_opinion");

  return (
    <section className="panel inspector" aria-labelledby="insp-h">
      <h2 id="insp-h">{obsTitle(obs)}</h2>
      <Photo node={node} hash={hash} present={!!hash && snap.blobs.has(hash)} />
      <dl className="facts">
        <dt>Responder said</dt>
        <dd>{obs.humanStatement || "—"}</dd>
        <dt>Author</dt>
        <dd>
          {obs.authorDeviceId === snap.deviceId
            ? "this station"
            : deviceLabel(snap.view, obs.authorDeviceId)}
        </dd>
        <dt>Signature</dt>
        <dd>
          <ProvenanceText p={snap.provenance.get(obs.createdEventId)} />
        </dd>
        <dt>Happened</dt>
        <dd>{time(obs.occurredAt)} (author's clock)</dd>
        <dt>Received here</dt>
        <dd>
          {received
            ? time(received)
            : obs.authorDeviceId === snap.deviceId
              ? "authored here"
              : "before this session"}
        </dd>
        <dt>Delivery</dt>
        <dd>
          {obs.cloudAccepted
            ? "cloud accepted"
            : obs.privacyClass === "person_related"
              ? "on the mesh only: person-related reports never go to the cloud"
              : obs.authorDeviceId !== snap.deviceId
                ? "received over the mesh; not yet in the cloud"
                : acks.length
                  ? `held by ${acks.length} peer${acks.length > 1 ? "s" : ""}`
                  : "this device only"}
        </dd>
        {hash &&
          snap.blobs.has(hash) &&
          obs.authorDeviceId !== snap.deviceId &&
          node.photoHops(hash) > 0 && (
            <>
              <dt>Photo route</dt>
              <dd>
                {node.photoHops(hash)} radio hop
                {node.photoHops(hash) === 1 ? "" : "s"} from the author (photos
                travel at most {PHOTO_HOP_BUDGET}; records go any distance)
              </dd>
            </>
          )}
        <dt>Location</dt>
        <dd>
          {obs.location
            ? `${obs.location.simulated ? "simulated, " : ""}±${obs.location.accuracyM} m`
            : "none"}
        </dd>
        <dt>Privacy</dt>
        <dd>
          {obs.privacyClass === "person_related"
            ? "person-related: on-device only"
            : "general"}
        </dd>
      </dl>
      <details className="timeline">
        <summary>Timeline</summary>
        <ol>
          {observationTimeline(
            obs,
            snap.events,
            snap.receivedAt,
            snap.deviceId,
          ).map((t, i) => (
            <li key={i}>
              <time dateTime={t.at}>{time(t.at)}</time> {t.label}{" "}
              <small className="muted">
                ({t.clock === snap.deviceId ? "this station's" : `${t.clock}'s`}{" "}
                clock)
              </small>
            </li>
          ))}
        </ol>
      </details>

      {obs.aiDisagreement && (
        <div className="flag" role="alert">
          The cloud second opinion disagrees with the first answer. A person
          should look at the photo.
        </div>
      )}
      {ai?.kind === "working" && (
        <p className="muted">
          Asking the model (
          {ai.purpose === "second_opinion" ? "cloud" : "on-device first"})…
        </p>
      )}
      {ai?.kind === "waiting" && (
        <p className="badge warn">Waiting: {ai.reason}</p>
      )}
      {ai?.kind === "error" && (
        <p className="flag">AI request failed: {ai.message}</p>
      )}

      {obs.suggestions.map((x) => (
        <Suggestion key={x.eventId} s={x} snap={snap} />
      ))}

      {obs.confirmed ? (
        <div className="suggestion">
          <header>
            <strong>Confirmed by a person</strong>
            <span className="badge ondevice">{obs.confirmed.disposition}</span>
            <small>
              {obs.confirmed.byDeviceId === snap.deviceId
                ? "this station"
                : obs.confirmed.byDeviceId}{" "}
              · {time(obs.confirmed.at)}
            </small>
          </header>
          <div>
            <strong>{label(obs.confirmed.category)}</strong> · access{" "}
            {obs.confirmed.accessState}
          </div>
          <div className="tags">
            {obs.confirmed.tags.map((t) => (
              <span key={t} className="badge neutral">
                {label(t)}
              </span>
            ))}
          </div>
          {obs.confirmed.summary && (
            <p style={{ margin: "0.35rem 0 0" }}>{obs.confirmed.summary}</p>
          )}
        </div>
      ) : editing ? (
        <ConfirmForm obs={obs} node={node} onDone={() => setEditing(false)} />
      ) : (
        <div className="actions">
          {s && (
            <button
              className="primary"
              onClick={() =>
                void node.confirm(obs, "accepted", {
                  category: s.output.category,
                  tags: s.output.tags,
                  accessState: s.output.accessState,
                  summary: s.output.summary,
                })
              }
            >
              Accept suggestion
            </button>
          )}
          <button onClick={() => setEditing(true)}>
            {s ? "Edit, then confirm" : "Confirm manually"}
          </button>
          {!s && (obs.kind === "photo" || obs.humanStatement.trim()) && (
            <button onClick={() => void node.retag(obs)}>Retry AI</button>
          )}
        </div>
      )}
      {obs.kind === "photo" &&
        s &&
        !hasSecond &&
        obs.privacyClass === "general" && (
          <div className="actions">
            <button
              onClick={() => void node.secondOpinion(obs)}
              disabled={!snap.uplink}
            >
              Cloud second opinion
            </button>
            {!snap.uplink && <small>Needs the uplink</small>}
          </div>
        )}
      <p className="muted" style={{ marginTop: "0.75rem" }}>
        AI suggests; a person confirms. AI never changes what a responder said
        and never dispatches a task.
      </p>
      <FollowUps obs={obs} snap={snap} node={node} />
      <CommentThread
        snap={snap}
        node={node}
        targetType="observation"
        targetId={obs.observationId}
        subject={
          obs.privacyClass === "person_related"
            ? "a person-related report"
            : obs.humanStatement || obsTitle(obs)
        }
      />
    </section>
  );
}

/** Report-backs: what someone found when they went. A person applies one to this report. */
function FollowUps({
  obs,
  snap,
  node,
}: {
  obs: ObservationView;
  snap: Snapshot;
  node: CommandNode;
}) {
  const [error, setError] = useState("");
  const origin = obs.followsUp
    ? snap.view.observations.get(obs.followsUp)
    : undefined;
  if (!obs.followUpIds.length && !origin) return null;
  return (
    <section className="ledger-card" aria-label="Report-backs">
      <header>
        <span>
          {origin
            ? "THIS IS A REPORT-BACK"
            : `REPORT-BACKS (${obs.followUpIds.length})`}
        </span>
      </header>
      {origin && <p>Follows up: {origin.humanStatement || obsTitle(origin)}</p>}
      {obs.followUpIds.map((id) => {
        const f = snap.view.observations.get(id);
        if (!f) return null;
        const task = f.taskId ? snap.view.tasks.get(f.taskId) : undefined;
        const tags =
          f.confirmed ??
          f.suggestions.find((s) => s.purpose === "capture_tags")?.output;
        return (
          <div
            key={id}
            style={{
              padding: "0.5rem 0.6rem",
              borderTop: "1px solid var(--border)",
            }}
          >
            <div className="mono chat-meta">
              {time(f.occurredAt)} · {deviceLabel(snap.view, f.authorDeviceId)}
              {task?.outcome && (
                <span className="badge neutral">
                  {task.outcome.outcome.replace(/_/g, " ").toUpperCase()}
                </span>
              )}
            </div>
            <p style={{ margin: "0.2rem 0" }}>{f.humanStatement}</p>
            {tags ? (
              <button
                onClick={() =>
                  node
                    .applyFollowUp(obs.observationId, id)
                    .catch((e: Error) => setError(e.message))
                }
              >
                Apply to this report: {label(tags.category)}, access{" "}
                {tags.accessState}
              </button>
            ) : (
              <small className="muted">
                Waiting for the report-back to be tagged
              </small>
            )}
          </div>
        );
      })}
      {error && <p className="flag">{error}</p>}
    </section>
  );
}

function ProvenanceText({
  p,
}: {
  p: { status: Provenance; keyId?: string } | undefined;
}) {
  if (!p) return <>checking…</>;
  switch (p.status) {
    case "signed":
      return (
        <>valid, device key {p.keyId}, the only key this device id has used</>
      );
    case "unsigned":
      return <>none (an older app version); the content hash still checks</>;
    case "stripped":
      return (
        <span className="danger-text">
          missing, though this device signs its other reports: check with the
          author
        </span>
      );
    case "key-conflict":
      return (
        <span className="danger-text">
          valid for key {p.keyId}, but this device id has used more than one
          key: someone may be posing as it
        </span>
      );
  }
}
