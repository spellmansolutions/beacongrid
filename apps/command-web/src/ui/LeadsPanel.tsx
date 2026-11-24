import { TASK_KINDS, type TaskKind } from "@beacongrid/mesh-core";
import { deviceLabel } from "@beacongrid/mesh-core";
import type { LeadView } from "@beacongrid/mesh-core";
import { verificationTask, type Contradiction } from "../ai/contradictions.ts";
import { useState } from "react";
import type { CommandNode, Snapshot } from "../state/commandNode.ts";
import { obsTitle, RouteBadge, time } from "./format.tsx";

export function ObsLink({
  id,
  snap,
  onSelect,
  tone,
}: {
  id: string;
  snap: Snapshot;
  onSelect: (id: string) => void;
  tone: "neutral" | "danger";
}) {
  const o = snap.view.observations.get(id);
  return (
    <button
      className={`badge ${tone}`}
      style={{ minHeight: "2rem", border: "none" }}
      onClick={() => onSelect(id)}
      title={o?.humanStatement}
    >
      {o
        ? `${obsTitle(o)} · ${o.authorDeviceId === snap.deviceId ? "here" : o.authorDeviceId}`
        : id}
    </button>
  );
}

interface TaskSource {
  leadId: string | null;
  observationIds: string[];
  suggested: string;
}

function ApproveTask({
  source,
  snap,
  node,
}: {
  source: TaskSource;
  snap: Snapshot;
  node: CommandNode;
}) {
  const authors = [
    ...new Set(
      source.observationIds
        .map((id) => snap.view.observations.get(id)?.authorDeviceId)
        .filter(Boolean),
    ),
  ] as string[];
  const peers = snap.peers.filter((p) => p.compatible).map((p) => p.deviceId);
  // Tasks travel the mesh hop by hop, so any field device this station has heard from can take one,
  // not only those in direct radio range.
  const known = snap.events
    .map((e) => e.authorDeviceId)
    .filter((a) => !a.startsWith("seed-"));
  const options = [...new Set([...authors, ...peers, ...known])].filter(
    (a) => a !== snap.deviceId && !a.startsWith("seed-"),
  );
  const [description, setDescription] = useState(source.suggested);
  const [assignee, setAssignee] = useState(options[0] ?? "");
  const [kind, setKind] = useState<TaskKind>("check");
  const [error, setError] = useState("");
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        setError("");
        node
          .approveTask({
            description,
            leadId: source.leadId,
            observationIds: source.observationIds,
            assigneeDeviceId: assignee || null,
            kind,
          })
          .catch((err: Error) => setError(err.message));
      }}
    >
      <label>
        Verification task
        <input
          type="text"
          maxLength={200}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          required
        />
      </label>
      <label>
        Kind of task
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as TaskKind)}
        >
          {TASK_KINDS.map((k) => (
            <option key={k} value={k}>
              {k.replace(/_/g, " ")}
            </option>
          ))}
        </select>
      </label>
      <label>
        Assign to
        <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
          <option value="">Anyone in range</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {deviceLabel(snap.view, o)}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="flag">{error}</p>}
      <button
        className="primary"
        type="submit"
        disabled={!snap.commanderName.trim()}
      >
        Approve task as {snap.commanderName.trim() || "…"}
      </button>
    </form>
  );
}

export function LeadsPanel({
  snap,
  node,
  onSelect,
}: {
  snap: Snapshot;
  node: CommandNode;
  onSelect: (id: string) => void;
}) {
  const leads = [...snap.view.leads.values()].sort((a, b) =>
    a.proposedAt < b.proposedAt ? 1 : -1,
  );
  const tasksFor = (leadId: string) =>
    [...snap.view.tasks.values()].filter((t) => t.leadId === leadId);
  const general = [...snap.view.observations.values()].filter(
    (o) => o.privacyClass === "general",
  ).length;
  return (
    <div>
      <label className="form-grid" style={{ marginBottom: "0.75rem" }}>
        <span style={{ fontWeight: 600 }}>
          Commander on duty (named on every decision)
        </span>
        <input
          type="text"
          value={snap.commanderName}
          maxLength={60}
          placeholder="Your name"
          onChange={(e) => node.setCommanderName(e.target.value)}
        />
      </label>
      <div
        className="actions"
        style={{ marginTop: 0, marginBottom: "0.75rem" }}
      >
        <button
          className="primary"
          onClick={() => void node.findLeads()}
          disabled={snap.correlating || !snap.uplink || general < 2}
        >
          {snap.correlating
            ? "Correlating in the cloud…"
            : "Find related reports"}
        </button>
        <small>
          {!snap.uplink
            ? "Needs the uplink (cloud only)"
            : general < 2
              ? "Needs two or more reports"
              : "Cloud model reads every general report; person-related reports are never sent"}
        </small>
      </div>
      <Conflicts snap={snap} node={node} onSelect={onSelect} />
      {leads.length === 0 && (
        <p className="muted">
          No leads yet. A lead is a proposal that several reports are about the
          same problem, with its evidence cited.
        </p>
      )}
      <ul
        style={{
          listStyle: "none",
          padding: 0,
          margin: 0,
          display: "grid",
          gap: "0.6rem",
        }}
      >
        {leads.map((l) => (
          <li key={l.leadId} className="suggestion">
            <header>
              <strong>Lead</strong>
              <RouteBadge route={l.route} model={l.model} />
              <span
                className={`badge ${l.disposition === "accepted" ? "ondevice" : l.disposition === "dismissed" ? "neutral" : "warn"}`}
              >
                {l.disposition === "pending"
                  ? "awaiting a decision"
                  : `${l.disposition} by ${l.dispositionBy}`}
              </span>
              <small>{time(l.proposedAt)}</small>
            </header>
            <p style={{ margin: "0 0 0.4rem" }}>{l.summary}</p>
            <div className="tags" aria-label="Supporting reports">
              <small>Supported by:</small>
              {l.supportingObservationIds.map((id) => (
                <ObsLink
                  key={id}
                  id={id}
                  snap={snap}
                  onSelect={onSelect}
                  tone="neutral"
                />
              ))}
            </div>
            {l.contradictingObservationIds.length > 0 && (
              <div
                className="tags"
                style={{ marginTop: "0.3rem" }}
                aria-label="Contradicting reports"
              >
                <small>Contradicted by:</small>
                {l.contradictingObservationIds.map((id) => (
                  <ObsLink
                    key={id}
                    id={id}
                    snap={snap}
                    onSelect={onSelect}
                    tone="danger"
                  />
                ))}
              </div>
            )}
            {l.unknowns.length > 0 && (
              <p className="muted" style={{ margin: "0.4rem 0 0" }}>
                Unknown: {l.unknowns.join("; ")}
              </p>
            )}
            {l.disposition === "pending" && (
              <div className="actions">
                <button
                  disabled={!snap.commanderName.trim()}
                  onClick={() => void node.disposeLead(l.leadId, "accepted")}
                >
                  Accept lead
                </button>
                <button
                  disabled={!snap.commanderName.trim()}
                  onClick={() => void node.disposeLead(l.leadId, "dismissed")}
                >
                  Dismiss
                </button>
              </div>
            )}
            {l.disposition === "accepted" &&
              (tasksFor(l.leadId).length ? (
                <p className="muted" style={{ margin: "0.5rem 0 0" }}>
                  Task approved: {tasksFor(l.leadId)[0].description} (
                  {tasksFor(l.leadId)[0].status})
                </p>
              ) : (
                <div style={{ marginTop: "0.6rem" }}>
                  <ApproveTask
                    source={{
                      leadId: l.leadId,
                      observationIds: l.supportingObservationIds,
                      suggested: l.suggestedTask || `Verify: ${l.summary}`,
                    }}
                    snap={snap}
                    node={node}
                  />
                </div>
              ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

const clock = (iso: string) => time(iso);

function SideList({
  label: heading,
  sides,
  snap,
  onSelect,
  tone,
}: {
  label: string;
  sides: Contradiction["open"];
  snap: Snapshot;
  onSelect: (id: string) => void;
  tone: "neutral" | "danger";
}) {
  return (
    <div className="tags" aria-label={heading}>
      <small>{heading}:</small>
      {sides.map((s) => (
        <span
          key={s.observationId}
          style={{
            display: "inline-flex",
            gap: "0.3rem",
            alignItems: "center",
          }}
        >
          <ObsLink
            id={s.observationId}
            snap={snap}
            onSelect={onSelect}
            tone={tone}
          />
          <small>
            {clock(s.occurredAt)},{" "}
            {s.confirmed ? "confirmed" : "AI, unconfirmed"}
          </small>
        </span>
      ))}
    </div>
  );
}

/** S5: reports that disagree on open vs blocked, found by a rule. Shown, never resolved. */
function Conflicts({
  snap,
  node,
  onSelect,
}: {
  snap: Snapshot;
  node: CommandNode;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  if (!snap.contradictions.length) return null;
  const covered = (c: Contradiction) =>
    [...snap.view.tasks.values()].find((t) =>
      c.observationIds.every((id) => t.observationIds.includes(id)),
    );
  return (
    <section aria-labelledby="conflicts-h" style={{ marginBottom: "0.9rem" }}>
      <h3 id="conflicts-h" style={{ margin: "0 0 0.4rem" }}>
        Reports that disagree ({snap.contradictions.length})
      </h3>
      <p className="muted" style={{ margin: "0 0 0.5rem" }}>
        Found by a fixed rule, not AI, so it works with no network: reports
        within 150 m of each other where one says the way is open and another
        says blocked. Neither is assumed right.
      </p>
      <ul
        style={{
          listStyle: "none",
          padding: 0,
          margin: 0,
          display: "grid",
          gap: "0.6rem",
        }}
      >
        {snap.contradictions.map((c) => {
          const task = covered(c);
          return (
            <li key={c.key} className="suggestion">
              <header>
                <strong>Open or blocked?</strong>
                <span className="badge danger">Conflict</span>
                <small>within {c.spanM} m</small>
              </header>
              <SideList
                label="Blocked"
                sides={c.blocked}
                snap={snap}
                onSelect={onSelect}
                tone="danger"
              />
              <div style={{ marginTop: "0.3rem" }}>
                <SideList
                  label="Open"
                  sides={c.open}
                  snap={snap}
                  onSelect={onSelect}
                  tone="neutral"
                />
              </div>
              <p className="muted" style={{ margin: "0.4rem 0 0" }}>
                {c.mayHaveCleared
                  ? "The open reports came at least 10 minutes later: the way may have been cleared since."
                  : c.mayHaveClosed
                    ? "The blocked reports came at least 10 minutes later: the way may have closed since."
                    : "The reports came within minutes of each other: one of them may be wrong."}
              </p>
              {task ? (
                <p className="muted" style={{ margin: "0.5rem 0 0" }}>
                  Task approved: {task.description} ({task.status})
                </p>
              ) : open === c.key ? (
                <div style={{ marginTop: "0.6rem" }}>
                  <ApproveTask
                    source={{
                      leadId: null,
                      observationIds: c.observationIds,
                      suggested: verificationTask(c),
                    }}
                    snap={snap}
                    node={node}
                  />
                </div>
              ) : (
                <div className="actions">
                  <button onClick={() => setOpen(c.key)}>
                    Send someone to check
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
