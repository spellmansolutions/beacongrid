import { deviceLabel } from "@beacongrid/mesh-core";
import type { CommandNode, Snapshot } from "../state/commandNode.ts";
import { CommentThread } from "./CommentThread.tsx";
import { time } from "./format.tsx";

const STATUS_TONE: Record<string, string> = {
  open: "warn",
  acknowledged: "cloud",
  in_progress: "cloud",
  done: "ondevice",
  unable: "danger",
};

export function TasksPanel({
  snap,
  node,
}: {
  snap: Snapshot;
  node: CommandNode;
}) {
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
              <span className="badge neutral">{t.kind.replace(/_/g, " ")}</span>
            </div>
            {t.outcome && (
              <p style={{ margin: "0.35rem 0 0" }}>
                <strong>
                  Report-back: {t.outcome.outcome.replace(/_/g, " ")}
                </strong>
                {t.outcome.note && ` · ${t.outcome.note}`}{" "}
                <small className="muted">
                  ({deviceLabel(snap.view, t.outcome.byDeviceId)},{" "}
                  {time(t.outcome.at)})
                </small>
              </p>
            )}
            <p className="muted" style={{ margin: "0.35rem 0 0" }}>
              {time(t.createdAt)} ·{" "}
              {acks.length
                ? `delivered to ${acks.join(", ")}`
                : "not yet delivered over the mesh"}
            </p>
            <details>
              <summary className="mono">
                COMMENTS (
                {snap.view.comments.get(`task:${t.taskId}`)?.length ?? 0})
              </summary>
              <CommentThread
                snap={snap}
                node={node}
                targetType="task"
                targetId={t.taskId}
                // Never send the task text to cloud AI — it may name a person.
                subject={`task (${t.kind.replace(/_/g, " ")})`}
              />
            </details>
          </li>
        );
      })}
    </ul>
  );
}
