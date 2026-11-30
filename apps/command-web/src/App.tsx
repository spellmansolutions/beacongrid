import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  onThemeChange,
  setThemePref,
  themePref,
  type ThemePref,
} from "./ui/theme.ts";

const NEXT_THEME: Record<ThemePref, ThemePref> = {
  system: "light",
  light: "dark",
  dark: "system",
};

/** Cycles System → Light → Dark. The label says what is in force now. */
function ThemeToggle() {
  const [pref, setPref] = useState<ThemePref>(themePref);
  useEffect(() => onThemeChange(() => setPref(themePref())), []);
  return (
    <button
      className="theme-toggle"
      onClick={() => setThemePref(NEXT_THEME[pref])}
      aria-label={`Colour theme: ${pref}. Switch to ${NEXT_THEME[pref]}`}
    >
      THEME: {pref.toUpperCase()}
    </button>
  );
}
import type { CommandNode, Snapshot } from "./state/commandNode.ts";
import { BroadcastBanner, ChatPanel, unreadCount } from "./ui/ChatPanel.tsx";
import { TeamPanel, rosterFor, useMinuteClock } from "./ui/TeamPanel.tsx";
import { SosAlert, activeSos } from "./ui/SosAlert.tsx";
import { deviceLabel } from "@beacongrid/mesh-core";
import { PlacesPanel, placesShown } from "./ui/PlacesPanel.tsx";
import type { PlaceFilter } from "@beacongrid/mesh-core";
import { ActivityLog } from "./ui/ActivityLog.tsx";
import { AddReport } from "./ui/AddReport.tsx";
import { Inspector } from "./ui/Inspector.tsx";
import { BriefingPanel } from "./ui/BriefingPanel.tsx";
import { LeadsPanel } from "./ui/LeadsPanel.tsx";
import { TasksPanel } from "./ui/TasksPanel.tsx";
import { MapView } from "./ui/MapView.tsx";
import { Queue } from "./ui/Queue.tsx";
import { ReplayBar } from "./ui/ReplayBar.tsx";
import { findContradictions } from "./ai/contradictions.ts";
import { replayOrder, replayView } from "./state/replay.ts";

function ModelPill({ snap, node }: { snap: Snapshot; node: CommandNode }) {
  const s = snap.modelState;
  if (snap.downloadProgress !== null)
    return (
      <span className="pill warn">
        On-device model downloading {Math.round(snap.downloadProgress * 100)}%
      </span>
    );
  if (s === "available")
    return <span className="pill ok">On-device model ready (Chrome built-in AI)</span>;
  if (s === "downloadable" || s === "downloading")
    return (
      <button className="pill warn" onClick={() => void node.prepareModel()}>
        {s === "downloading"
          ? "On-device model downloading"
          : "Prepare on-device model"}
      </button>
    );
  return (
    <span
      className="pill bad"
      title="Desktop Chrome with the Prompt API is needed for on-device inference"
    >
      No on-device model · cloud only
    </span>
  );
}

function CloudPill({ snap }: { snap: Snapshot }) {
  const c = snap.cloud;
  const [cls, text] =
    c.kind === "synced"
      ? ["ok", `Cloud: in sync (${c.events} events)`]
      : c.kind === "syncing"
        ? ["warn", `Cloud: uploading ${c.pending}`]
        : c.kind === "connecting"
          ? ["warn", "Cloud: joining incident"]
          : c.kind === "offline"
            ? ["bad", "Cloud: offline, journal local"]
            : c.kind === "error"
              ? ["bad", "Cloud: error"]
              : ["", `Cloud: off (${c.reason})`];
  return (
    <span
      className={`pill ${cls}`}
      title={c.kind === "error" ? c.message : undefined}
    >
      {text}
    </span>
  );
}

function NewRunButton({ node }: { node: CommandNode }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return <button onClick={() => setAsking(true)}>New demo run</button>;
  return (
    <span className="confirm" role="group" aria-label="Start a new demo run">
      <span>
        Fresh incident with the starting reports; every simulated device
        switches to it.
      </span>
      <button className="primary" onClick={() => void node.newRun()}>
        Start new run
      </button>
      <button onClick={() => setAsking(false)}>Cancel</button>
    </span>
  );
}

export function App({ node }: { node: CommandNode }) {
  const live = useSyncExternalStore(node.subscribe, node.getSnapshot);
  const [replay, setReplay] = useState<number | null>(null);
  const ordered = useMemo(() => replayOrder(live.events), [live.events]);
  // While replaying, every panel reads the incident as it stood after that event.
  const snap = useMemo<Snapshot>(() => {
    if (replay === null) return live;
    const view = replayView(ordered, Math.abs(replay));
    return {
      ...live,
      view,
      contradictions: findContradictions([...view.observations.values()]),
    };
  }, [live, ordered, replay]);
  const [selectedId, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [tab, setTab] = useState<
    "obs" | "chat" | "leads" | "tasks" | "places" | "team" | "brief"
  >("obs");

  const now = useMinuteClock();
  const [placeFilter, setPlaceFilter] = useState<PlaceFilter>({});
  const [pinning, setPinning] = useState(false);
  const [pinAt, setPinAt] = useState<{ lon: number; lat: number } | null>(null);
  const [focus, setFocus] = useState<{
    lon: number;
    lat: number;
    key: string;
  } | null>(null);
  const roster = rosterFor(snap, now);
  const overdue = roster.filter((r) => r.state === "overdue").length;
  const teamMarkers = useMemo(
    () => [
      ...activeSos(snap)
        .filter((s) => s.location)
        .map((s) => ({
          id: `sos:${s.sosId}`,
          label: deviceLabel(snap.view, s.deviceId),
          lon: s.location!.lonE7 / 1e7,
          lat: s.location!.latE7 / 1e7,
          overdue: false,
          sos: true,
          ageMin: 0,
        })),
      ...roster
        .filter((r) => r.member.position)
        .map((r) => ({
          id: r.deviceId,
          label: r.label,
          lon: r.member.position!.location.lonE7 / 1e7,
          lat: r.member.position!.location.latE7 / 1e7,
          overdue: r.state === "overdue",
          ageMin: r.positionAgeMin ?? 0,
        })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snap.view, snap.peers, now, snap.overdueMin],
  );
  const observations = useMemo(
    () =>
      [...snap.view.observations.values()].sort((a, b) =>
        a.occurredAt < b.occurredAt ? 1 : -1,
      ),
    [snap.view],
  );
  const selected =
    (selectedId && snap.view.observations.get(selectedId)) || null;
  const radioPeers = snap.peers.filter((p) => p.compatible);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="dot" aria-hidden="true" />
          <h1>BeaconGrid Command</h1>
          <span className="muted">
            {snap.label} · demo run {snap.incidentId}
          </span>
        </div>
        <div
          className="pills"
          role="status"
          aria-label="Connectivity and model status"
        >
          <span
            className={`pill ${snap.radio === "open" ? "ok" : "bad"}`}
            title="RadioSim: simulated local radio"
          >
            Mesh (simulated radio):{" "}
            {snap.radio === "open"
              ? `${radioPeers.length} peer${radioPeers.length === 1 ? "" : "s"} in range`
              : "not connected (RadioSim runs on the demo machine)"}
          </span>
          <span className={`pill ${snap.uplink ? "ok" : "bad"}`}>
            Uplink:{" "}
            {snap.uplink
              ? "online"
              : !snap.online
                ? "offline"
                : "cut in RadioSim"}
          </span>
          <CloudPill snap={snap} />
          <ModelPill snap={snap} node={node} />
          <ThemeToggle />
          <NewRunButton node={node} />
        </div>
      </header>
      <div className="safety">
        Prototype for decision support only. Not certified for dispatch, rescue
        navigation, medical triage or structural assessment. All incident data
        is simulated.
      </div>
      <SosAlert
        snap={snap}
        node={node}
        onLocate={(s) =>
          s.location &&
          setFocus({
            lon: s.location.lonE7 / 1e7,
            lat: s.location.latE7 / 1e7,
            key: `${s.sosId}:${Date.now()}`,
          })
        }
      />
      <BroadcastBanner snap={snap} />
      <main className="main">
        <section className="panel queue" aria-label="Reports, leads and tasks">
          <div className="tabs" role="tablist">
            {(
              [
                ["obs", `Reports (${observations.length})`],
                [
                  "chat",
                  `Chat${unreadCount(snap) ? ` (${unreadCount(snap)} new)` : ""}`,
                ],
                [
                  "leads",
                  `Leads (${snap.view.leads.size + snap.contradictions.length})`,
                ],
                ["tasks", `Tasks (${snap.view.tasks.size})`],
                ["places", `Places (${placesShown(snap, placeFilter).length})`],
                ["team", `Team${overdue ? ` (${overdue} overdue)` : ""}`],
                ["brief", "Briefing"],
              ] as const
            ).map(([id, text]) => (
              <button
                key={id}
                role="tab"
                id={`tab-${id}`}
                aria-selected={tab === id}
                aria-controls={`panel-${id}`}
                onClick={() => setTab(id)}
              >
                {text}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id={`panel-${tab}`}
            aria-labelledby={`tab-${tab}`}
          >
            {tab === "obs" && (
              <Queue
                snap={snap}
                observations={observations}
                selectedId={selectedId}
                onSelect={setSelected}
                onAdd={() => setAdding(true)}
              />
            )}
            {tab === "chat" && <ChatPanel snap={snap} node={node} />}
            {tab === "team" && <TeamPanel snap={snap} node={node} />}
            {tab === "places" && (
              <PlacesPanel
                snap={snap}
                node={node}
                filter={placeFilter}
                setFilter={setPlaceFilter}
                pinAt={pinAt}
                startPinning={() => setPinning(true)}
                clearPin={() => {
                  setPinAt(null);
                  setPinning(false);
                }}
              />
            )}
            {tab === "leads" && (
              <LeadsPanel snap={snap} node={node} onSelect={setSelected} />
            )}
            {tab === "tasks" && <TasksPanel snap={snap} node={node} />}
            {tab === "brief" && (
              <BriefingPanel snap={snap} node={node} onSelect={setSelected} />
            )}
          </div>
        </section>
        <section className="panel mapwrap" aria-label="Map">
          <ReplayBar ordered={ordered} step={replay} onStep={setReplay} />
          <MapView
            observations={observations}
            selectedId={selectedId}
            onSelect={setSelected}
            team={teamMarkers}
            focus={focus}
            places={placesShown(snap, placeFilter).map(({ place: p }) => ({
              id: p.placeId,
              kind: p.kind,
              priority: p.priority,
              title: p.title,
              lon: p.location.lonE7 / 1e7,
              lat: p.location.latE7 / 1e7,
              retired: !!p.retired,
            }))}
            onMapClick={
              pinning
                ? (lon, lat) => {
                    setPinAt({ lon, lat });
                    setPinning(false);
                  }
                : null
            }
          />
        </section>
        <Inspector obs={selected} snap={snap} node={node} />
        <ActivityLog log={snap.log} />
      </main>
      <AddReport open={adding} onClose={() => setAdding(false)} node={node} />
    </div>
  );
}
