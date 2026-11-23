import { useMemo, useState, useSyncExternalStore } from 'react';
import type { CommandNode, Snapshot } from './state/commandNode.ts';
import { ActivityLog } from './ui/ActivityLog.tsx';
import { AddReport } from './ui/AddReport.tsx';
import { Inspector } from './ui/Inspector.tsx';
import { MapView } from './ui/MapView.tsx';
import { Queue } from './ui/Queue.tsx';

function ModelPill({ snap, node }: { snap: Snapshot; node: CommandNode }) {
  const s = snap.modelState;
  if (snap.downloadProgress !== null)
    return <span className="pill warn">On-device model downloading {Math.round(snap.downloadProgress * 100)}%</span>;
  if (s === 'available') return <span className="pill ok">On-device model ready (Gemini Nano)</span>;
  if (s === 'downloadable' || s === 'downloading')
    return (
      <button className="pill warn" onClick={() => void node.prepareModel()}>
        {s === 'downloading' ? 'On-device model downloading' : 'Prepare on-device model'}
      </button>
    );
  return (
    <span className="pill bad" title="Desktop Chrome with the Prompt API is needed for on-device inference">
      No on-device model · cloud only
    </span>
  );
}

export function App({ node }: { node: CommandNode }) {
  const snap = useSyncExternalStore(node.subscribe, node.getSnapshot);
  const [selectedId, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const observations = useMemo(
    () => [...snap.view.observations.values()].sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : -1)),
    [snap.view],
  );
  const selected = (selectedId && snap.view.observations.get(selectedId)) || null;
  const radioPeers = snap.peers.filter((p) => p.compatible);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="dot" aria-hidden="true" />
          <h1>BeaconGrid Command</h1>
          <span className="muted">
            {snap.label} · incident {snap.incidentId}
          </span>
        </div>
        <div className="pills" role="status" aria-label="Connectivity and model status">
          <span className={`pill ${snap.radio === 'open' ? 'ok' : 'bad'}`} title="RadioSim: simulated local radio">
            Mesh (simulated radio): {snap.radio === 'open' ? `${radioPeers.length} peer${radioPeers.length === 1 ? '' : 's'} in range` : snap.radio}
          </span>
          <span className={`pill ${snap.uplink ? 'ok' : 'bad'}`}>
            Uplink: {snap.uplink ? 'online' : !snap.online ? 'offline' : 'cut in RadioSim'}
          </span>
          <ModelPill snap={snap} node={node} />
          <button
            onClick={() => {
              if (confirm('Delete this station’s local journal and start the demo incident again?')) void node.reset();
            }}
          >
            Reset demo
          </button>
        </div>
      </header>
      <div className="safety">
        Prototype for decision support only. Not certified for dispatch, rescue navigation, medical triage or structural
        assessment. All incident data is simulated.
      </div>
      <main className="main">
        <Queue snap={snap} observations={observations} selectedId={selectedId} onSelect={setSelected} onAdd={() => setAdding(true)} />
        <section className="panel mapwrap" aria-label="Map">
          <MapView observations={observations} selectedId={selectedId} onSelect={setSelected} />
        </section>
        <Inspector obs={selected} snap={snap} node={node} />
        <ActivityLog log={snap.log} />
      </main>
      <AddReport open={adding} onClose={() => setAdding(false)} node={node} />
    </div>
  );
}
