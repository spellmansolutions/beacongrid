import { useState } from "react";
import { rosterFor, useMinuteClock } from "./TeamPanel.tsx";
import { buildAfterAction } from "../state/afterAction.ts";
import type { CommandNode, Snapshot } from "../state/commandNode.ts";
import { RouteBadge, time } from "./format.tsx";
import { ObsLink } from "./LeadsPanel.tsx";

/** Offline incident briefing for the team lead: a summary of this station's journal, every point cited. */
export function BriefingPanel({
  snap,
  node,
  onSelect,
}: {
  snap: Snapshot;
  node: CommandNode;
  onSelect: (id: string) => void;
}) {
  const b = snap.briefing;
  const st = snap.briefingStatus;
  const local = snap.modelState === "available";
  const canRun = local || snap.uplink;
  return (
    <div>
      <div
        className="actions"
        style={{ marginTop: 0, marginBottom: "0.75rem" }}
      >
        <button
          className="primary"
          onClick={() => void node.makeBriefing()}
          disabled={st.kind === "working" || !canRun}
        >
          {st.kind === "working"
            ? local
              ? "Briefing on this station…"
              : "Briefing in the cloud…"
            : "Brief me"}
        </button>
        <small>
          {local
            ? `On-device (Gemini Nano in Chrome)${snap.uplink ? "" : ": works with the uplink down"}`
            : snap.uplink
              ? "No on-device model here: the cloud writes it"
              : "Needs an on-device model or the uplink"}
        </small>
      </div>
      <Handover node={node} disabled={st.kind === "working" || !canRun} />
      <OverdueLine snap={snap} />
      {st.kind === "error" && <p className="flag">{st.message}</p>}
      {!b && st.kind !== "error" && (
        <p className="muted">
          A 30-second summary of the reports this station holds, for the team
          lead. Every point cites the reports it rests on. Person-related
          reports are counted, never described.
        </p>
      )}
      {b && (
        <article className="suggestion" aria-label="Incident briefing">
          <header>
            <strong>
              {b.since
                ? `Handover: changes since ${time(b.since)}`
                : "Briefing"}
            </strong>
            <RouteBadge route={b.route} model={b.model} />
            <small>
              {b.reportCount} reports · {(b.latencyMs / 1000).toFixed(1)} s
            </small>
          </header>
          <p style={{ margin: "0 0 0.5rem", fontWeight: 600 }}>
            {b.briefing.headline}
          </p>
          <ol
            style={{
              margin: 0,
              paddingLeft: "1.25rem",
              display: "grid",
              gridTemplateColumns: "minmax(0, 1fr)",
              gap: "0.5rem",
            }}
          >
            {b.briefing.points.map((p, i) => (
              <li key={i}>
                <span>{p.text}</span>
                <div
                  className="tags"
                  style={{ marginTop: "0.25rem" }}
                  aria-label="Reports this point rests on"
                >
                  {p.observationIds.map((id) => (
                    <ObsLink
                      key={id}
                      id={id}
                      snap={snap}
                      onSelect={onSelect}
                      tone="neutral"
                    />
                  ))}
                </div>
              </li>
            ))}
          </ol>
          {b.briefing.unchecked && (
            <p className="muted" style={{ margin: "0.5rem 0 0" }}>
              Not yet checked: {b.briefing.unchecked}
            </p>
          )}
          <p className="muted" style={{ margin: "0.5rem 0 0" }}>
            Shown on this station only: not saved to the journal or sent
            anywhere.
            {b.dropped
              ? ` ${b.dropped} point${b.dropped === 1 ? "" : "s"} dropped for citing no real report.`
              : ""}
          </p>
        </article>
      )}
      <AfterActionExport snap={snap} />
    </div>
  );
}

function download(name: string, mime: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: mime }));
  const a = Object.assign(document.createElement("a"), {
    href: url,
    download: name,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** S12: the run's record for the debrief, checkable by anyone with tools/verify-export.ts. */
function AfterActionExport({ snap }: { snap: Snapshot }) {
  const make = () =>
    buildAfterAction(snap.events, {
      incidentId: snap.incidentId,
      exportedByDeviceId: snap.deviceId,
      exportedAt: new Date().toISOString(),
      provenance: snap.provenance,
    });
  return (
    <section aria-labelledby="aar-h" style={{ marginTop: "1.25rem" }}>
      <h3 id="aar-h" style={{ margin: "0 0 0.4rem" }}>
        After-action record
      </h3>
      <p className="muted" style={{ margin: "0 0 0.5rem" }}>
        Every event this station holds, still sealed and signed, with a map
        layer of the reports and who decided each one: a person or an AI route.
        Anyone can re-check it offline with{" "}
        <code>node tools/verify-export.ts</code>. Person-related reports are
        left out and only counted.
      </p>
      <div className="actions" style={{ marginTop: 0 }}>
        <button
          disabled={!snap.events.length}
          onClick={() =>
            download(
              `${snap.incidentId}-after-action.json`,
              "application/json",
              JSON.stringify(make(), null, 2),
            )
          }
        >
          Export record (JSON)
        </button>
        <button
          disabled={!snap.events.length}
          onClick={() =>
            download(
              `${snap.incidentId}.geojson`,
              "application/geo+json",
              JSON.stringify(make().geojson, null, 2),
            )
          }
        >
          Map layer only (GeoJSON)
        </button>
      </div>
    </section>
  );
}

/** Shift handover: the same briefing, limited to what is new or updated since a chosen time. */
function Handover({
  node,
  disabled,
}: {
  node: CommandNode;
  disabled: boolean;
}) {
  const hhmm = (d: Date) =>
    `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const [from, setFrom] = useState(() =>
    hhmm(new Date(Date.now() - 60 * 60_000)),
  );
  const since = () => {
    const [h, m] = from.split(":").map(Number);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
    return d.toISOString();
  };
  return (
    <div className="actions" style={{ marginTop: 0, marginBottom: "0.75rem" }}>
      <label
        style={{ display: "inline-flex", gap: "0.4rem", alignItems: "center" }}
      >
        Shift handover: changes since
        <input
          type="time"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          required
        />
      </label>
      <button
        onClick={() => void node.makeBriefing(since())}
        disabled={disabled || !from}
      >
        Write handover
      </button>
    </div>
  );
}

/** Not AI: exactly who is overdue, from the roster, above any briefing. */
function OverdueLine({ snap }: { snap: Snapshot }) {
  const now = useMinuteClock();
  const overdue = rosterFor(snap, now).filter((r) => r.state === "overdue");
  if (!overdue.length) return null;
  return (
    <p className="flag" role="alert">
      Not heard from in {snap.overdueMin}+ min:{" "}
      {overdue
        .map(
          (r) =>
            `${r.label} (${r.silentMin} min${r.positionAgeMin !== null ? `, last position ${r.positionAgeMin} min old` : ", no position"})`,
        )
        .join("; ")}
    </p>
  );
}
