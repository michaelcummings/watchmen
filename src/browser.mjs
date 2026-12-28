// Headless Chromium, driven over the DevTools protocol with Node's built-in
// WebSocket. Used only for pages where a bot challenge answered the HTTP probe.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UA } from './probe.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChromium() {
  // The real binary first: the distro's `chromium` wrapper adds the desktop user's
  // own flags and extensions, which have no place in a monitoring browser.
  for (const bin of [process.env.WATCHMEN_CHROMIUM, '/usr/lib/chromium/chromium', 'chromium', 'chromium-browser', 'google-chrome-stable']) {
    if (!bin) continue;
    if (bin.startsWith('/')) { if (existsSync(bin)) return bin; continue; }
    try { execFileSync('which', [bin], { stdio: 'ignore' }); return bin; } catch { /* try next */ }
  }
  return null;
}

export class Browser {
  static async launch(bin = findChromium()) {
    if (!bin) return null;
    const b = new Browser();
    b.dir = await mkdtemp(join(tmpdir(), 'watchmen-chromium-'));
    b.proc = spawn(bin, [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${b.dir}`,
      '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--mute-audio',
      '--window-size=1366,900', `--user-agent=${UA}`, '--lang=en-US', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('chromium did not start in 20 s')), 20_000);
      b.proc.stderr.on('data', (d) => {
        buf += d;
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      b.proc.on('exit', () => { clearTimeout(timer); reject(new Error('chromium exited at start')); });
    });
    b.ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => { b.ws.onopen = resolve; b.ws.onerror = () => reject(new Error('devtools socket failed')); });
    b.nextId = 1; b.pending = new Map(); b.listeners = new Map();
    b.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && b.pending.has(msg.id)) {
        const { resolve, reject } = b.pending.get(msg.id);
        b.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method && msg.sessionId) {
        b.listeners.get(msg.sessionId)?.(msg.method, msg.params);
      }
    };
    return b;
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`${method} timed out`)); }, 30_000);
    });
  }

  /**
   * Load a page and wait for it to settle. `settled(page)` is called with the
   * current { status, title, text, body, finalUrl } and returns true to stop early.
   */
  async load(url, { maxMs = 20_000, minMs = 3_000, settled = () => true } = {}) {
    const t0 = Date.now();
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    let page = { ok: true, status: 0, headers: {}, title: '', text: '', body: '', finalUrl: url, ms: 0 };
    let sessionId;
    try {
      ({ sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true }));
      // Only the page's own document counts; challenge widgets load documents of their own in frames.
      let docStatus = 0, mainFrame = null;
      this.listeners.set(sessionId, (method, p) => {
        if (method === 'Network.responseReceived' && p.type === 'Document' && (!mainFrame || p.frameId === mainFrame)) docStatus = p.response.status;
      });
      await this.send('Network.enable', {}, sessionId);
      await this.send('Page.enable', {}, sessionId);
      const nav = await this.send('Page.navigate', { url }, sessionId);
      mainFrame = nav.frameId || null;
      if (nav.errorText) {
        const e = nav.errorText;
        const error = /NAME_NOT_RESOLVED/.test(e) ? 'dns' : /TIMED_OUT/.test(e) ? 'timeout'
          : /REFUSED/.test(e) ? 'refused' : /CERT|SSL/.test(e) ? 'tls' : /RESET|CLOSED|EMPTY/.test(e) ? 'reset' : 'network';
        return { ok: false, error, detail: e, finalUrl: url, ms: Date.now() - t0 };
      }
      const js = `JSON.stringify({t: document.title, x: document.body ? document.body.innerText.slice(0, 60000) : '',
        u: location.href, h: document.documentElement ? document.documentElement.outerHTML.slice(0, 600000) : ''})`;
      while (Date.now() - t0 < maxMs) {
        await sleep(1500);
        try {
          const r = await this.send('Runtime.evaluate', { expression: js, returnByValue: true }, sessionId);
          const v = JSON.parse(r.result.value);
          page = { ok: true, status: docStatus || 200, headers: {}, title: v.t.slice(0, 160),
            text: v.x.replace(/\s+/g, ' ').trim(), body: v.h, finalUrl: v.u, ms: Date.now() - t0 };
        } catch { continue; /* mid-navigation: the challenge is reloading the page */ }
        if (Date.now() - t0 >= minMs && settled(page)) break;
      }
      page.ms = Date.now() - t0;
      return page;
    } finally {
      this.listeners.delete(sessionId);
      await this.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  }

  async close() {
    try { this.ws?.close(); } catch { /* already closed */ }
    this.proc?.kill('SIGTERM');
    await sleep(300);
    await rm(this.dir, { recursive: true, force: true }).catch(() => {});
  }
}
