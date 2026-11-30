import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { RadioSim } from './sim.ts';
import type { LinkMode, SimOut } from './sim.ts';

/**
 * RadioSim server.
 *
 *   ws   /mesh?deviceId=..&label=..&platform=..&role=..&caps=..&internet=0|1   a device's radio
 *   GET  /                                                         topology view (who can hear whom)
 *   ws   /control                                                 live snapshots + traffic pulses for the view
 *   GET  /api/state                                               current snapshot
 *   POST /api/move      {id,x,y}        POST /api/range    {rangeM}
 *   POST /api/link      {a,b,mode}      POST /api/internet {id,on}
 *   POST /api/incident  {incidentId}    new demo run: devices switch journals, layout resets
 *
 * This is a development and demo tool with no authentication. It binds to 127.0.0.1 unless
 * HOST is set. HOST takes a comma-separated list: add one private address (a VPN or mesh
 * interface) for a simulator on another machine, e.g. HOST=127.0.0.1,100.64.0.1.
 */

export interface RadioSimServer {
  sim: RadioSim;
  http: Server;
  port: number;
  close(): Promise<void>;
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 1_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  res.end(JSON.stringify(value));
}

export async function startRadioSim(opts: { port?: number; host?: string; rangeM?: number } = {}): Promise<RadioSimServer> {
  const sim = new RadioSim({ rangeM: opts.rangeM });
  const controls = new Set<WebSocket>();
  const devices = new Set<WebSocket>();
  // The socket that currently speaks for each device id. A reloaded page reconnects under the
  // same id before its old socket's close arrives; that late close must not remove the device.
  const socketFor = new Map<string, WebSocket>();

  const http = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://radiosim');
    try {
      if (req.method === 'OPTIONS') return json(res, 204, {});
      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, sim.snapshot());
      if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
        const b = await readJson(req);
        switch (url.pathname) {
          case '/api/move':
            sim.move(String(b.id), Number(b.x), Number(b.y));
            break;
          case '/api/range':
            sim.setRange(Number(b.rangeM));
            break;
          case '/api/link':
            sim.setLink(String(b.a), String(b.b), String(b.mode) as LinkMode);
            break;
          case '/api/internet':
            sim.setInternet(String(b.id), Boolean(b.on));
            break;
          case '/api/incident':
            if (!/^[a-z0-9-]{3,40}$/.test(String(b.incidentId))) return json(res, 400, { error: 'bad incidentId' });
            sim.setIncident(String(b.incidentId));
            break;
          default:
            return json(res, 404, { error: 'unknown endpoint' });
        }
        return json(res, 200, sim.snapshot());
      }
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(readFileSync(new URL('../public/index.html', import.meta.url)));
      }
      json(res, 404, { error: 'not found' });
    } catch (err) {
      json(res, 400, { error: (err as Error).message });
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://radiosim');
    if (url.pathname !== '/mesh' && url.pathname !== '/control') return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (url.pathname === '/control') {
        controls.add(ws);
        ws.send(JSON.stringify(sim.snapshot()));
        ws.on('close', () => controls.delete(ws));
        return;
      }
      const id = url.searchParams.get('deviceId');
      if (!id) return ws.close(1008, 'deviceId required');
      devices.add(ws);
      socketFor.set(id, ws);
      const send = (out: SimOut) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(out));
      };
      sim.join(
        {
          id,
          label: url.searchParams.get('label') ?? id,
          platform: url.searchParams.get('platform') ?? 'unknown',
          role: url.searchParams.get('role') ?? 'responder',
          caps: url.searchParams.get('caps') ?? 'none',
          internet: url.searchParams.get('internet') === '1',
        },
        send,
      );
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg?.type === 'frame' && typeof msg.to === 'string') {
            const ok = sim.relay(id, msg.to, msg.data);
            pushTraffic(id, msg.to, typeof msg.data?.t === 'string' ? msg.data.t : 'frame', String(raw).length, ok);
          }
        } catch {
          /* ignore malformed frames */
        }
      });
      ws.on('close', () => {
        devices.delete(ws);
        if (socketFor.get(id) !== ws) return; // a newer connection already took over this id
        socketFor.delete(id);
        sim.leave(id);
      });
    });
  });

  // Traffic pulses for the topology view: one per frame kind per link every 150 ms at most.
  const lastPulse = new Map<string, number>();
  const pushTraffic = (from: string, to: string, kind: string, bytes: number, delivered: boolean) => {
    if (!controls.size) return;
    const k = `${from}>${to}>${kind}>${delivered}`;
    const now = Date.now();
    if ((lastPulse.get(k) ?? 0) > now - 150) return;
    lastPulse.set(k, now);
    const msg = JSON.stringify({ type: 'traffic', from, to, kind, bytes, delivered });
    for (const ws of controls) if (ws.readyState === ws.OPEN) ws.send(msg);
  };

  // Coalesce snapshot pushes so a burst of frames does not flood the topology view.
  let pushQueued = false;
  sim.onChange(() => {
    if (pushQueued) return;
    pushQueued = true;
    setTimeout(() => {
      pushQueued = false;
      const snap = JSON.stringify(sim.snapshot());
      for (const ws of controls) if (ws.readyState === ws.OPEN) ws.send(snap);
    }, 50);
  });

  // host may list several addresses (e.g. "127.0.0.1,100.64.0.1"): loopback for local apps plus
  // one private interface for a simulator on another machine. Never all interfaces by default.
  const [firstHost, ...moreHosts] = (opts.host ?? '127.0.0.1').split(',').map((h) => h.trim()).filter(Boolean);
  await new Promise<void>((resolve) => http.listen(opts.port ?? 8787, firstHost, resolve));
  const addr = http.address();
  const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? 8787);
  const extra: Server[] = [];
  for (const h of moreHosts) {
    const srv = createHttpServer((req, res) => http.emit('request', req, res));
    srv.on('upgrade', (req, socket, head) => http.emit('upgrade', req, socket, head));
    await new Promise<void>((resolve) => srv.listen(port, h, resolve));
    extra.push(srv);
  }

  return {
    sim,
    http,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const ws of [...controls, ...devices]) ws.terminate();
        wss.close();
        for (const srv of extra) srv.close();
        http.close(() => resolve());
      }),
  };
}

/**
 * Agent control channel: a pidfile and a user-private Unix socket (never a network port) so the
 * server can be stopped or restarted without process-group kills.
 * Commands: ping, status, stop, restart.
 */
function serveControl(app: string, handlers: { status: () => string; stop: () => void }): () => void {
  const dir = join(process.env.XDG_RUNTIME_DIR ?? '/tmp', 'agentctl');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pidFile = join(dir, `${app}.pid`);
  const sockFile = join(dir, `${app}.sock`);
  if (existsSync(sockFile)) rmSync(sockFile);
  writeFileSync(pidFile, String(process.pid));

  const server = createNetServer((conn) => {
    conn.setEncoding('utf8');
    let buf = '';
    conn.on('data', (chunk) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const cmd = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (cmd === 'ping') conn.write('pong\n');
        else if (cmd === 'status') conn.write(handlers.status() + '\n');
        else if (cmd === 'stop' || cmd === 'restart') {
          conn.end('stopping\n');
          handlers.stop();
        } else conn.write('unknown command\n');
      }
    });
    conn.on('error', () => {});
  });
  server.listen(sockFile, () => chmodSync(sockFile, 0o600));

  return () => {
    server.close();
    rmSync(pidFile, { force: true });
    rmSync(sockFile, { force: true });
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const host = process.env.HOST ?? '127.0.0.1';
  const srv = await startRadioSim({ port: Number(process.env.PORT ?? 8787), host });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    cleanup();
    void srv.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  const cleanup = serveControl('beacongrid-radiosim', {
    status: () => {
      const s = srv.sim.snapshot();
      return `ok port=${srv.port} nodes=${s.nodes.length} links=${s.links.length} relayed=${s.stats.relayed}`;
    },
    stop,
  });
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  console.log(`RadioSim listening on http://${host}:${srv.port}`);
}
