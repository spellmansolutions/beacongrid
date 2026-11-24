import { deviceLabel } from "@beacongrid/mesh-core";
import type { ObservationView } from "@beacongrid/mesh-core";
import type { Snapshot } from "../state/commandNode.ts";
import { obsTitle, primarySuggestion, RouteBadge, time } from "./format.tsx";

export function Queue({
  snap,
  observations,
  selectedId,
  onSelect,
  onAdd,
}: {
  snap: Snapshot;
  observations: ObservationView[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <div>
      <div className="header">
        <span className="muted">
          {observations.length} report{observations.length === 1 ? "" : "s"}
        </span>
        <button onClick={onAdd}>Add photo report</button>
      </div>
      {observations.length === 0 && (
        <p className="muted">
          Nothing yet. Reports from field devices arrive over the mesh, even
          with no internet. You can also add a photo report here.
        </p>
      )}
      <ul>
        {observations.map((o) => {
          const s = primarySuggestion(o);
          const ai = snap.aiStatus.get(o.observationId);
          const mine = o.authorDeviceId === snap.deviceId;
          return (
            <li key={o.observationId}>
              <button
                aria-current={o.observationId === selectedId}
                onClick={() => onSelect(o.observationId)}
              >
                <span className="title">{obsTitle(o)}</span>
                <span className="muted">{o.humanStatement || "No note"}</span>
                <span className="row">
                  {o.confirmed ? (
                    <span className="badge ondevice">Confirmed</span>
                  ) : s ? (
                    <RouteBadge route={s.route} />
                  ) : ai?.kind === "working" ? (
                    <span className="badge neutral">Tagging…</span>
                  ) : ai?.kind === "waiting" ? (
                    <span className="badge warn" title={ai.reason}>
                      Waiting for a model
                    </span>
                  ) : ai?.kind === "error" ? (
                    <span className="badge danger">AI failed</span>
                  ) : (
                    <span className="badge neutral">Untagged</span>
                  )}
                  {o.aiDisagreement && (
                    <span className="badge danger">AI disagreement</span>
                  )}
                  {(() => {
                    const p = snap.provenance.get(o.createdEventId)?.status;
                    return p === "key-conflict" ? (
                      <span className="badge danger">Author key conflict</span>
                    ) : p === "stripped" ? (
                      <span className="badge danger">Signature missing</span>
                    ) : null;
                  })()}
                  {s && s.inferredByDeviceId !== o.authorDeviceId && (
                    <span className="badge sim">
                      {s.inferredByDeviceId === snap.deviceId
                        ? "Tagged here for the author"
                        : `Tagged by ${deviceLabel(snap.view, s.inferredByDeviceId)}`}
                    </span>
                  )}
                  <small>
                    {mine ? "here" : deviceLabel(snap.view, o.authorDeviceId)} ·{" "}
                    {time(o.occurredAt)}
                  </small>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
