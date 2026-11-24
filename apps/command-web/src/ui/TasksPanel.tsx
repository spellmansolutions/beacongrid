import { deviceLabel } from "@beacongrid/mesh-core";
import type { Snapshot } from "../state/commandNode.ts";
import { time } from "./format.tsx";

const STATUS_TONE: Record<string, string> = {
  open: "warn",
  acknowledged: "cloud",
  in_progress: "cloud",
  done: "ondevice",
  unable: "danger",
};

export function TasksPanel({ snap }: { snap: Snapshot }) {
  const tasks = [...snap.view.tasks.values()].sort((a, b) =>
    a.createdAt < b.createdAt ? 1 : -1,
  );
  if (!tasks.length)
    return (
      <p className="muted">
        No tasks. Tasks exist only when a named commander approves one, usually
        from an accepted lead.
      </p>
    );
  return (
    <ul
      style={{
        listStyle: "none",
        padding: 0,
        margin: 0,
        display: "grid",
        gap: "0.6rem",
      }}
    >
      {tasks.map((t) => {
        const acks = snap.acks.get(t.eventId) ?? [];
        return (
          <li key={t.taskId} className="suggestion">
            <header>
              <strong>{t.description}</strong>
            </header>
            <div className="tags">
              <span className={`badge ${STATUS_TONE[t.status] ?? "neutral"}`}>
                {t.status.replace("_", " ")}
              </span>
              <span className="badge neutral">
                for{" "}
                {t.assigneeDeviceId
                  ? deviceLabel(snap.view, t.assigneeDeviceId)
                  : "anyone in range"}
              </span>
              <span className="badge neutral">approved by {t.approvedBy}</span>
            </div>
            <p className="muted" style={{ margin: "0.35rem 0 0" }}>
              {time(t.createdAt)} ·{" "}
              {acks.length
                ? `delivered to ${acks.join(", ")}`
                : "not yet delivered over the mesh"}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
