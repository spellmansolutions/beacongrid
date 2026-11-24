import {
  deviceLabel,
  distanceAndDirection,
  type SosView,
} from "@beacongrid/mesh-core";
import { useState } from "react";
import {
  INCIDENT_CENTRE,
  type CommandNode,
  type Snapshot,
} from "../state/commandNode.ts";
import { time } from "./format.tsx";

export const activeSos = (snap: Snapshot): SosView[] =>
  [...snap.view.sos.values()]
    .filter((s) => !s.resolved)
    .sort((a, b) => (a.at < b.at ? 1 : -1));

const centreE7 = {
  latE7: Math.round(INCIDENT_CENTRE.lat * 1e7),
  lonE7: Math.round(INCIDENT_CENTRE.lon * 1e7),
};

/** Every active call for help, on every tab, until someone resolves it. Not AI. */
export function SosAlert({
  snap,
  node,
  onLocate,
}: {
  snap: Snapshot;
  node: CommandNode;
  onLocate: (s: SosView) => void;
}) {
  const calls = activeSos(snap);
  const [error, setError] = useState("");
  if (!calls.length) return null;
  const named = !!snap.commanderName.trim();
  return (
    <section className="sos-alert" role="alert" aria-label="Calls for help">
      {calls.map((s) => {
        const mins = Math.max(
          0,
          Math.round((Date.now() - Date.parse(s.at)) / 60_000),
        );
        const mine = s.acks.some((a) => a.deviceId === snap.deviceId);
        return (
          <div key={s.sosId} className="sos-row">
            <p>
              <strong>
                SOS · {deviceLabel(snap.view, s.deviceId)} needs help
              </strong>
              {s.reasons.length > 0 && (
                <span className="mono">
                  {" "}
                  · {s.reasons.join(", ").toUpperCase()}
                </span>
              )}
              {s.note && <> · “{s.note}”</>}
            </p>
            <p className="mono">
              {time(s.at)} ({mins} min ago) ·{" "}
              {s.location
                ? `${distanceAndDirection(centreE7, s.location)} of the staging post${s.location.simulated ? " (simulated)" : ""}`
                : "no location"}
              {s.battery !== null && ` · battery ${s.battery}%`}
              {s.acks.length > 0 &&
                ` · acknowledged by ${s.acks.map((a) => a.by).join(", ")}`}
            </p>
            <div className="actions" style={{ marginTop: "0.3rem" }}>
              {!mine && (
                <button
                  disabled={!named}
                  onClick={() =>
                    node
                      .acknowledgeSos(s.sosId)
                      .catch((e: Error) => setError(e.message))
                  }
                >
                  Acknowledge: I'm on it
                </button>
              )}
              {s.location && (
                <button onClick={() => onLocate(s)}>Show on map</button>
              )}
              <button
                disabled={!named}
                onClick={() =>
                  node
                    .resolveSos(s.sosId)
                    .catch((e: Error) => setError(e.message))
                }
              >
                Help reached them
              </button>
              {!named && (
                <small>
                  Enter the commander name (Leads tab) to act on it.
                </small>
              )}
            </div>
          </div>
        );
      })}
      {error && <p>{error}</p>}
    </section>
  );
}
