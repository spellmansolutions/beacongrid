import type { EventEnvelope } from "@beacongrid/mesh-core";
import { useEffect } from "react";
import { time } from "./format.tsx";

const WHAT: Record<string, string> = {
  "observation.created": "new report",
  "observation.confirmed": "confirmed by a person",
  "ai.suggestion": "AI answer",
  "sync.cloud_accepted": "cloud accepted",
  "lead.proposed": "lead proposed",
  "lead.disposition": "lead decided",
  "task.created": "task approved",
  "task.status": "task update",
};

/**
 * S9: step through the run one recorded event at a time. While replaying, the queue, map and
 * leads show the incident as it stood after that event; "Live" returns to the present.
 */
export function ReplayBar({
  ordered,
  step,
  onStep,
}: {
  ordered: EventEnvelope[];
  /** Events shown (1..n), or null when live. */
  step: number | null;
  onStep: (step: number | null) => void;
}) {
  const n = ordered.length;
  const playing = step !== null && step < 0;
  const at = step === null ? n : Math.abs(step);

  // Negative step = playing: advance one event every 700 ms until the end.
  useEffect(() => {
    if (!playing) return;
    const id = setTimeout(() => onStep(at >= n ? at : -(at + 1)), 700);
    return () => clearTimeout(id);
  }, [playing, at, n, onStep]);

  if (step === null) {
    return (
      <div className="replay">
        <button onClick={() => onStep(1)} disabled={n === 0}>
          Replay the run
        </button>
        <small>Step through every event in the order it was recorded</small>
      </div>
    );
  }
  const e = ordered[at - 1];
  return (
    <div className="replay active" role="group" aria-label="Timeline replay">
      <button onClick={() => onStep(playing ? at : at >= n ? -1 : -at)}>
        {playing ? "Pause" : at >= n ? "Play from start" : "Play"}
      </button>
      <label>
        <span className="sr-only">Replay position</span>
        <input
          type="range"
          min={1}
          max={n}
          value={at}
          onChange={(ev) => onStep(Number(ev.target.value))}
        />
      </label>
      <span aria-live="polite">
        <strong>{e ? time(e.recordedAt) : ""}</strong> · event {at} of {n}
        {e
          ? `: ${WHAT[e.eventType] ?? e.eventType} from ${e.authorDeviceId}`
          : ""}
      </span>
      <button className="primary" onClick={() => onStep(null)}>
        Live
      </button>
    </div>
  );
}
