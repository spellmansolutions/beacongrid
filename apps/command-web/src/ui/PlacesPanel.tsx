import {
  DISTANCE_STEPS_M,
  PLACE_KINDS,
  PLACE_PRIORITIES,
  deviceLabel,
  distanceAndDirection,
  filterPlaces,
  type PlaceFilter,
  type PlaceKind,
  type PlacePriority,
} from "@beacongrid/mesh-core";
import { useState } from "react";
import {
  INCIDENT_CENTRE,
  type CommandNode,
  type Snapshot,
} from "../state/commandNode.ts";
import { CommentThread } from "./CommentThread.tsx";
import { time } from "./format.tsx";

export const STAGING_POST_E7 = {
  latE7: Math.round(INCIDENT_CENTRE.lat * 1e7),
  lonE7: Math.round(INCIDENT_CENTRE.lon * 1e7),
};
const label = (s: string) => s.replace(/_/g, " ");

/** The filter the Places tab and the map share. Distance is from the staging post. */
export function placesShown(snap: Snapshot, f: PlaceFilter) {
  return filterPlaces(snap.view.places.values(), {
    ...f,
    from: STAGING_POST_E7,
  });
}

function toggle<T>(list: T[] | undefined, v: T): T[] {
  const l = list ?? [];
  return l.includes(v) ? l.filter((x) => x !== v) : [...l, v];
}

function Filters({
  f,
  setF,
}: {
  f: PlaceFilter;
  setF: (f: PlaceFilter) => void;
}) {
  return (
    <fieldset className="form-grid" style={{ gap: "0.4rem" }}>
      <legend className="mono">FILTER (NONE SELECTED = ALL)</legend>
      <div className="chips" role="group" aria-label="Priority">
        {PLACE_PRIORITIES.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={!!f.priorities?.includes(p)}
            onClick={() => setF({ ...f, priorities: toggle(f.priorities, p) })}
          >
            {p}
          </button>
        ))}
      </div>
      <div className="chips" role="group" aria-label="Kind">
        {PLACE_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={!!f.kinds?.includes(k)}
            onClick={() => setF({ ...f, kinds: toggle(f.kinds, k) })}
          >
            {label(k)}
          </button>
        ))}
      </div>
      <div className="actions" style={{ marginTop: 0 }}>
        <label className="inline">
          Within{" "}
          <select
            value={f.maxDistanceM ?? ""}
            onChange={(e) =>
              setF({
                ...f,
                maxDistanceM: e.target.value ? Number(e.target.value) : null,
              })
            }
          >
            {DISTANCE_STEPS_M.map((d) => (
              <option key={String(d)} value={d ?? ""}>
                {d == null
                  ? "any distance"
                  : d >= 1000
                    ? `${d / 1000} km`
                    : `${d} m`}
              </option>
            ))}
          </select>{" "}
          of the staging post
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={!!f.includeRetired}
            onChange={(e) => setF({ ...f, includeRetired: e.target.checked })}
          />{" "}
          Show no-longer-valid
        </label>
      </div>
    </fieldset>
  );
}

function PinForm({
  node,
  pinAt,
  startPinning,
  done,
}: {
  node: CommandNode;
  pinAt: { lon: number; lat: number } | null;
  startPinning: () => void;
  done: () => void;
}) {
  const [kind, setKind] = useState<PlaceKind>("hazard");
  const [priority, setPriority] = useState<PlacePriority>("high");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [personRelated, setPersonRelated] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!pinAt) return;
        try {
          await node.pinPlace({
            kind,
            priority,
            title,
            text,
            lon: pinAt.lon,
            lat: pinAt.lat,
            personRelated,
          });
          setTitle("");
          setText("");
          setPersonRelated(false);
          done();
        } catch (err) {
          setError(String((err as Error).message));
        }
      }}
    >
      <div className="actions" style={{ marginTop: 0 }}>
        <label className="inline">
          Kind{" "}
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as PlaceKind)}
          >
            {PLACE_KINDS.map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          Priority{" "}
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as PlacePriority)}
          >
            {PLACE_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Title
        <input
          type="text"
          maxLength={80}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Gas smell, keep back 50 m"
          required
        />
      </label>
      <label>
        Details (optional)
        <textarea
          rows={2}
          maxLength={280}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
        <input
          type="checkbox"
          checked={personRelated}
          onChange={(e) => setPersonRelated(e.target.checked)}
        />
        About a person (stays on the mesh, never the cloud)
      </label>
      <div className="actions" style={{ marginTop: 0 }}>
        <button type="button" onClick={startPinning}>
          {pinAt
            ? "Move: click the map again"
            : "Choose the place: click the map"}
        </button>
        <small className="mono">
          {pinAt
            ? `AT ${pinAt.lat.toFixed(5)}, ${pinAt.lon.toFixed(5)} (SIMULATED AREA)`
            : "NO PLACE CHOSEN YET"}
        </small>
      </div>
      {error && <p className="flag">{error}</p>}
      <button
        className="primary"
        type="submit"
        disabled={!pinAt || !title.trim()}
      >
        Pin it
      </button>
    </form>
  );
}

export function PlacesPanel({
  snap,
  node,
  filter,
  setFilter,
  pinAt,
  startPinning,
  clearPin,
}: {
  snap: Snapshot;
  node: CommandNode;
  filter: PlaceFilter;
  setFilter: (f: PlaceFilter) => void;
  pinAt: { lon: number; lat: number } | null;
  startPinning: () => void;
  clearPin: () => void;
}) {
  const shown = placesShown(snap, filter);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  return (
    <div className="team">
      <details className="ledger-details" open={!!pinAt || undefined}>
        <summary>Pin a note to a place</summary>
        <PinForm
          node={node}
          pinAt={pinAt}
          startPinning={startPinning}
          done={clearPin}
        />
      </details>
      <Filters f={filter} setF={setFilter} />
      <p className="mono" style={{ margin: 0, fontSize: "0.75rem" }}>
        {shown.length} OF {snap.view.places.size} NOTES · MOST IMPORTANT FIRST,
        THEN NEAREST
      </p>
      {error && <p className="flag">{error}</p>}
      <ul className="place-list">
        {shown.map(({ place: p, distanceM }) => (
          <li key={p.placeId} className={p.retired ? "" : p.priority}>
            <div className="mono chat-meta">
              <span
                className={`badge ${p.priority === "urgent" ? "danger" : p.priority === "high" ? "warn" : "neutral"}`}
              >
                {p.priority}
              </span>
              {p.privacyClass === "person_related" && (
                <span className="badge warn">PERSON · OFF CLOUD</span>
              )}
              <span>{label(p.kind).toUpperCase()}</span>
              <span>
                ·{" "}
                {distanceM != null
                  ? distanceAndDirection(STAGING_POST_E7, p.location)
                  : ""}
              </span>
              <span>
                · {time(p.at)} · {deviceLabel(snap.view, p.authorDeviceId)}
              </span>
            </div>
            <strong
              style={p.retired ? { textDecoration: "line-through" } : undefined}
            >
              {p.title}
            </strong>
            {p.text && <span>{p.text}</span>}
            {p.retired && (
              <small className="muted">
                No longer valid ({p.retired.by}, {time(p.retired.at)})
                {p.retired.note ? `: ${p.retired.note}` : ""}
              </small>
            )}
            <div className="actions" style={{ marginTop: 0 }}>
              <button
                onClick={() => setOpen(open === p.placeId ? null : p.placeId)}
              >
                Comments (
                {snap.view.comments.get(`place:${p.placeId}`)?.length ?? 0})
              </button>
              {!p.retired && (
                <button
                  disabled={!snap.commanderName.trim()}
                  onClick={() =>
                    node
                      .retirePlace(p.placeId)
                      .catch((e: Error) => setError(e.message))
                  }
                >
                  No longer valid
                </button>
              )}
            </div>
            {open === p.placeId && (
              <CommentThread
                snap={snap}
                node={node}
                targetType="place"
                targetId={p.placeId}
                // Title/text can name a person; keep the AI subject generic.
                subject={
                  p.privacyClass === "person_related"
                    ? "a person-related place note"
                    : `place note (${label(p.kind)})`
                }
              />
            )}
          </li>
        ))}
      </ul>
      {!shown.length && (
        <p className="muted">No notes match. Change the filter, or pin one.</p>
      )}
    </div>
  );
}
