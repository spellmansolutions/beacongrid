import { deviceLabel } from "@beacongrid/mesh-core";
import { useEffect, useState } from "react";
import type { CommandNode, Snapshot } from "../state/commandNode.ts";
import { teamRows, type TeamRow } from "../state/team.ts";
import { time } from "./format.tsx";

/** Re-render every 30 s so "heard N min ago" and overdue flags move with the clock. */
export function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

export function rosterFor(snap: Snapshot, now: Date): TeamRow[] {
  return teamRows(snap.view, {
    peers: snap.peers,
    heard: snap.heard,
    now,
    overdueMin: snap.overdueMin,
    stationId: snap.deviceId,
  });
}

function StateCell({ r, snap }: { r: TeamRow; snap: Snapshot }) {
  if (
    [...snap.view.sos.values()].some(
      (x) => !x.resolved && x.deviceId === r.deviceId,
    )
  )
    return <span className="badge danger">SOS · NEEDS HELP</span>;
  if (r.state === "in-range")
    return <span className="badge ondevice">IN RANGE</span>;
  if (r.state === "overdue")
    return <span className="badge danger">OVERDUE · {r.silentMin} MIN</span>;
  return (
    <span className="badge neutral">
      HEARD {r.silentMin} MIN AGO
      {r.via && r.via !== r.deviceId
        ? ` VIA ${deviceLabel(snap.view, r.via).toUpperCase()}`
        : ""}
    </span>
  );
}

export function TeamPanel({
  snap,
  node,
}: {
  snap: Snapshot;
  node: CommandNode;
}) {
  const now = useMinuteClock();
  const rows = rosterFor(snap, now);
  const latest = [...snap.view.rollCalls.values()].sort((a, b) =>
    a.at < b.at ? 1 : -1,
  )[0];
  const [error, setError] = useState("");
  return (
    <div className="team">
      <div className="actions" style={{ marginTop: 0 }}>
        <button
          className="primary"
          disabled={!snap.commanderName.trim()}
          onClick={() =>
            node.rollCall().catch((e: Error) => setError(e.message))
          }
        >
          Roll call
        </button>
        <label className="inline">
          Overdue after{" "}
          <select
            value={snap.overdueMin}
            onChange={(e) => node.setOverdueMin(Number(e.target.value))}
          >
            {[2, 5, 10, 15, 30].map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </label>
      </div>
      {!snap.commanderName.trim() && (
        <small>Enter the commander name (Leads tab) to call a roll.</small>
      )}
      {error && <p className="flag">{error}</p>}
      {latest && (
        <article className="ledger-card">
          <header>
            <span>
              ROLL CALL · {latest.issuedBy} · {time(latest.at)}
            </span>
            <span>
              {rows.filter((r) => latest.answers.has(r.deviceId)).length} OF{" "}
              {rows.length} ANSWERED
            </span>
          </header>
          <p>
            {rows.filter((r) => !latest.answers.has(r.deviceId)).length
              ? `Not yet: ${rows
                  .filter((r) => !latest.answers.has(r.deviceId))
                  .map((r) => r.label)
                  .join(", ")}`
              : "Everyone on the roster has answered."}
          </p>
        </article>
      )}
      {rows.length === 0 ? (
        <p className="muted">No field devices heard from yet in this run.</p>
      ) : (
        <ul className="team-list" aria-label="Team roster">
          {rows.map((r) => (
            <li
              key={r.deviceId}
              className={r.state === "overdue" ? "overdue" : ""}
            >
              <div className="team-name">{r.label}</div>
              <StateCell r={r} snap={snap} />
              <small className="mono">
                {r.member.position
                  ? `POSITION ${r.positionAgeMin} MIN OLD (${r.member.position.source.toUpperCase()}${r.member.position.location.simulated ? ", SIMULATED" : ""})`
                  : "NO POSITION"}
                {!r.member.sharing && " · LOCATION SHARING OFF"}
                {r.member.battery !== null && ` · BATTERY ${r.member.battery}%`}
              </small>
            </li>
          ))}
        </ul>
      )}
      <p className="muted">
        "In range" is direct radio contact now; otherwise the time since
        anything from that device reached this station, directly or relayed.
        Positions are shared by choice on each phone and never go to the cloud.
      </p>
    </div>
  );
}
