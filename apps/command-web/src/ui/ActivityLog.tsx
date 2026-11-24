import type { LogEntry } from "../state/commandNode.ts";
import { time } from "./format.tsx";

export function ActivityLog({ log }: { log: LogEntry[] }) {
  return (
    <section className="panel log" aria-labelledby="log-h">
      <h2 id="log-h">Activity</h2>
      <ol aria-live="polite">
        {log.map((l) => (
          <li key={l.id}>
            <span className="mono">{time(l.at)}</span>
            <span className={`k-${l.kind}`}>{l.kind}</span>
            <span>{l.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
