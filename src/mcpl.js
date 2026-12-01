// The protocol face: MCP tools, plus MCPL push events when the host grants them.
// Modelled on heartbeat-mcpl's handshake (MCPL 0.5): the host must send
// featureSets/update as a Request before any push is allowed.

import { McplConnection, method } from '@animalabs/mcpl-core';

export const FEATURE_SET = 'minecraft.events';
const PUSH_TIMEOUT_MS = 30_000;

export class McplFace {
  /**
   * @param {object} o
   * @param {string} o.name
   * @param {string} o.version
   * @param {Array<{name:string, description:string, inputSchema:object}>} o.tools
   * @param {(name:string, args:object) => Promise<{text:string, isError?:boolean, images?:Buffer[]}>} o.onCall   images are PNGs
   * @param {(...a:unknown[]) => void} o.log
   */
  constructor({ name, version, tools, onCall, log }) {
    this.name = name;
    this.version = version;
    this.tools = tools;
    this.onCall = onCall;
    this.log = log;
    this.conn = null;
    this.mcplHost = false;
    this.policyReady = false;
    this.granted = new Set();
    this.featureSetOn = false;
  }

  get canPush() {
    return !!this.conn && !this.conn.isClosed && this.mcplHost && this.policyReady
      && this.granted.has('pushEvents') && this.featureSetOn;
  }

  whyNoPush() {
    if (!this.conn || this.conn.isClosed) return 'no connection to the host';
    if (!this.mcplHost) return 'the host speaks plain MCP, which has no push';
    if (!this.policyReady) return "the host has not sent its policy yet";
    if (!this.granted.has('pushEvents')) return 'the host did not grant pushEvents';
    if (!this.featureSetOn) return `the host disabled the ${FEATURE_SET} feature set`;
    return null;
  }

  async serve(conn) {
    this.conn = conn;
    conn.on('error', (e) => this.log('connection error:', e.message));
    await this.#initialize();
    try {
      while (!conn.isClosed) {
        const msg = await conn.nextMessage();
        if (msg.type === 'request') this.#request(msg.request);
        else this.#notification(msg.notification);
      }
    } catch (e) {
      if (e?.name !== 'ConnectionClosedError') this.log('connection error:', e);
    }
    this.conn = null;
  }

  async #initialize() {
    const conn = this.conn;
    const msg = await conn.nextMessage();
    if (msg.type !== 'request' || msg.request.method !== 'initialize') {
      this.log('expected initialize, got', msg.type);
      conn.close();
      return;
    }
    const params = msg.request.params ?? {};
    this.mcplHost = params.capabilities?.experimental?.mcpl !== undefined;
    const mcpl = {
      version: '0.5',
      pushEvents: true,
      featureSets: [{
        name: FEATURE_SET,
        description: 'What happens to the player in the world while the mind is away: someone speaks to them, they are hurt or die, a long action ends, the connection drops.',
        uses: ['pushEvents'],
        rollback: false,
      }],
    };
    conn.sendResponse(msg.request.id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {}, ...(this.mcplHost ? { experimental: { mcpl } } : {}) },
      serverInfo: { name: this.name, version: this.version },
    });
    this.log(`initialize answered (${this.mcplHost ? 'MCPL host' : 'plain MCP host'})`);
  }

  // Not awaited by the read loop: `wait` blocks for a long time by design, and
  // other calls must go through meanwhile.
  #request(req) {
    const conn = this.conn;
    const params = req.params ?? {};
    switch (req.method) {
      case 'tools/list':
        conn.sendResponse(req.id, { tools: this.tools });
        return;
      case 'tools/call': {
        const name = String(params.name);
        Promise.resolve()
          .then(() => this.onCall(name, params.arguments ?? {}))
          .then(
            (out) => out,
            (e) => {
              this.log(`${name} threw:`, e?.stack ?? e);
              return { text: `${name} failed: ${e?.message ?? e}`, isError: true };
            },
          )
          .then((out) => {
            if (conn.isClosed) return;
            conn.sendResponse(req.id, {
              content: [
                { type: 'text', text: out.text },
                ...(out.images ?? []).map((png) => ({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' })),
              ],
              ...(out.isError ? { isError: true } : {}),
            });
          });
        return;
      }
      case method.FEATURE_SETS_UPDATE:
        this.#policy(params);
        conn.sendResponse(req.id, {
          accepted: true,
          ...(this.canPush ? {} : { mode: 'degraded' }),
          unavailableFeatures: this.canPush ? [] : [{
            featureSet: FEATURE_SET,
            missingCapabilities: this.granted.has('pushEvents') ? [] : ['pushEvents'],
            effect: 'disabled',
          }],
          notes: this.canPush ? [] : [`${FEATURE_SET}: world events will only be told through tool results and the wait tool`],
        });
        return;
      case 'ping':
        conn.sendResponse(req.id, {});
        return;
      default:
        conn.sendError(req.id, -32601, `Method not found: ${req.method}`);
    }
  }

  #notification(notif) {
    if (notif.method === 'notifications/initialized') return;
    if (notif.method === method.FEATURE_SETS_UPDATE) {
      // SPEC 6.7: a Notification can only narrow an established policy.
      if (!this.policyReady) return;
      const p = notif.params ?? {};
      if (Array.isArray(p.effectiveCapabilities)) {
        const allowed = new Set(p.effectiveCapabilities);
        for (const g of [...this.granted]) if (!allowed.has(g)) this.granted.delete(g);
      }
      if (Array.isArray(p.disabled) && p.disabled.some((d) => matchesFeatureSet(d, FEATURE_SET))) this.featureSetOn = false;
      return;
    }
    this.log('ignored notification:', notif.method);
  }

  #policy(params) {
    const eff = Array.isArray(params.effectiveCapabilities) ? params.effectiveCapabilities.filter((x) => typeof x === 'string') : [];
    this.granted = new Set(eff);
    const disabled = Array.isArray(params.disabled) ? params.disabled : [];
    const enabled = Array.isArray(params.enabled) ? params.enabled : null;
    this.featureSetOn = !disabled.some((d) => matchesFeatureSet(d, FEATURE_SET))
      && (enabled === null || enabled.some((d) => matchesFeatureSet(d, FEATURE_SET)));
    this.policyReady = true;
    this.log(`policy: granted=[${eff.join(', ')}] ${FEATURE_SET}=${this.featureSetOn ? 'on' : 'off'}`);
  }

  /** @returns {Promise<{delivered:boolean, reason?:string}>} */
  async push(text, { kind = 'event', tags = [], origin = {} } = {}) {
    const blocked = this.whyNoPush();
    if (blocked) return { delivered: false, reason: blocked };
    try {
      const answer = await this.conn.sendRequest(method.PUSH_EVENT, {
        featureSet: FEATURE_SET,
        eventId: `${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        timestamp: new Date().toISOString(),
        tags,
        origin: { source: 'minecraft', ...origin },
        payload: { content: [{ type: 'text', text }] },
      }, PUSH_TIMEOUT_MS);
      if (answer?.accepted === false) return { delivered: false, reason: `the host refused it${answer.reason ? `: ${answer.reason}` : ''}` };
      return { delivered: true };
    } catch (e) {
      return { delivered: false, reason: `the push failed: ${e?.message ?? e}` };
    }
  }
}

function matchesFeatureSet(pattern, name) {
  if (pattern === name || pattern === '*') return true;
  if (typeof pattern === 'string' && pattern.endsWith('.*')) return name.startsWith(pattern.slice(0, -1));
  return false;
}

export function stdioConnection() {
  return McplConnection.fromStreams(process.stdin, process.stdout);
}
