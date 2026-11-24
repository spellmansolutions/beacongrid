import {
  createEnvelope,
  signEnvelope,
  ulid,
  webCryptoSigner,
  type EventEnvelope,
  type EventSigner,
  type MeshNode,
} from "@beacongrid/mesh-core";

/**
 * The starting state of a demo run: three reports two field teams sent before the take starts,
 * so the map is not empty. Human reports only, with no AI output: photos are tagged live by
 * whichever route is available, like any other report. Authors are named seed-* so nobody
 * mistakes them for a live device. Each seed team signs with its own key, made for this run, so
 * the seed reports look to HQ like any signed field report.
 */

export function newRunId(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `run-${[...bytes].map((b) => alphabet[b % alphabet.length]).join("")}`;
}

interface SeedReport {
  author: string;
  minutesAgo: number;
  dLat: number;
  dLon: number;
  statement: string;
  photo?: string;
}

const REPORTS: SeedReport[] = [
  {
    author: "seed-team-a",
    minutesAgo: 34,
    dLat: 0.0012,
    dLon: -0.0018,
    statement: "Front wall of the corner store has come down onto the pavement",
    photo: "building-partial-collapse.jpg",
  },
  {
    author: "seed-team-b",
    minutesAgo: 22,
    dLat: 0.0031,
    dLon: 0.0009,
    statement:
      "North road past the reservoir: trees down, could not drive through to the bridge",
  },
  {
    author: "seed-team-a",
    minutesAgo: 11,
    dLat: -0.0021,
    dLon: 0.0024,
    statement: "Power lines down across the side street, keeping people back",
    photo: "power-lines-down.jpg",
  },
];

export async function seedRun(
  node: MeshNode,
  centre: { lat: number; lon: number },
): Promise<number> {
  const events: EventEnvelope[] = [];
  const signers = new Map<string, EventSigner>();
  for (const r of REPORTS) {
    if (!signers.has(r.author)) signers.set(r.author, await webCryptoSigner());
    const evidenceHashes: string[] = [];
    if (r.photo) {
      const res = await fetch(`${import.meta.env.BASE_URL}seed/${r.photo}`);
      if (res.ok)
        evidenceHashes.push(
          (
            await node.addBlob(
              "image/jpeg",
              new Uint8Array(await res.arrayBuffer()),
            )
          ).hash,
        );
    }
    const at = new Date(Date.now() - r.minutesAgo * 60_000);
    events.push(
      await signEnvelope(
        await createEnvelope({
          incidentId: node.incidentId,
          authorDeviceId: r.author,
          eventType: "observation.created",
          payload: {
            observationId: `obs-${ulid(at.getTime()).slice(-10).toLowerCase()}`,
            kind: evidenceHashes.length ? "photo" : "note",
            humanStatement: r.statement,
            privacyClass: "general",
            location: {
              latE7: Math.round((centre.lat + r.dLat) * 1e7),
              lonE7: Math.round((centre.lon + r.dLon) * 1e7),
              accuracyM: 15,
              simulated: true,
            },
            evidenceHashes,
          },
          occurredAt: at,
        }),
        signers.get(r.author)!,
      ),
    );
  }
  return node.importEvents(events);
}
