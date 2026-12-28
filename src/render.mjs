// Server-rendered pages. No client framework; a few lines of script for the
// filter, the hover tips and the "how long ago" notes. Pages must make sense as
// static files read hours after they were built, so nothing here prints a relative
// time: the browser works that out from the timestamp.
import { CATEGORY_LABELS, CATEGORY_ORDER, SEVERITY } from './queries.mjs';

/** What every page needs to say about itself: the site's settings and the last full check. */
let CTX = { site: { name: 'Watchmen', check_time_utc: '12:00', stale_after_hours: 30 }, run: null };
export function setContext(c) { CTX = { ...CTX, ...c }; }
export const getContext = () => CTX;

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
export const a = (u, text, cls = '') => (safeUrl(u)
  ? `<a href="${esc(u)}" rel="noopener noreferrer" target="_blank"${cls ? ` class="${cls}"` : ''}>${esc(text ?? u)}</a>`
  : esc(text ?? u ?? ''));
export const hostLabel = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u || ''; } };
/** Escape text and turn bare URLs in it into short links labelled with the hostname. */
export const rich = (text) => String(text ?? '').split(/(https?:\/\/[^\s)\]>"']+)/g).map((part, i) => {
  if (i % 2 === 0) return esc(part);
  const trail = /[.,;:]+$/.exec(part)?.[0] || '';
  const url = trail ? part.slice(0, -trail.length) : part;
  return `${a(url, hostLabel(url))}${esc(trail)}`;
}).join('');
export const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? `${s.slice(0, n).trimEnd()}…` : s; };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(iso, withTime = true) {
  if (!iso) return '';
  // A source that gives only a month or a year gets only that back.
  const partial = /^(\d{4})(?:-(\d{2}))?$/.exec(String(iso).trim());
  if (partial) return partial[2] ? `${MONTHS[Number(partial[2]) - 1] || ''} ${partial[1]}`.trim() : partial[1];
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const day = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  if (!withTime || !/T\d\d:\d\d/.test(String(iso))) return day;
  return `${day}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}
/** A date the reader can trust on a page of any age; the browser adds "(3 hours ago)" after it. */
export function when(iso, withTime = true) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || /^\d{4}(-\d{2})?$/.test(String(iso).trim())) return esc(fmtDate(iso, withTime));
  return `<time datetime="${esc(d.toISOString())}" data-rel>${esc(fmtDate(iso, withTime))}</time>`;
}
/** The next daily check after `iso`, from the configured UTC time of day. */
export function nextCheck(iso, hhmm = '12:00') {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const [h, m] = String(hhmm).split(':').map(Number);
  const n = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h || 0, m || 0));
  // A check that started on time finishes a few minutes later, so "next" is the following day.
  while (n.getTime() <= d.getTime() + 3600_000) n.setUTCDate(n.getUTCDate() + 1);
  return n.toISOString();
}

export const STATE = {
  down: { label: 'Offline', plural: 'offline',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5.3 5.3l5.4 5.4M10.7 5.3l-5.4 5.4" stroke="var(--surface)" stroke-width="1.8" stroke-linecap="round"/></svg>' },
  degraded: { label: 'Problems', plural: 'with problems',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.6l6.8 12H1.2z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M8 6v3.6" stroke="#0b0b0b" stroke-width="1.7" stroke-linecap="round"/><circle cx="8" cy="11.7" r=".95" fill="#0b0b0b"/></svg>' },
  gated: { label: 'Not visible', plural: 'not visible',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.6 2.2"/><path d="M5 8h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>' },
  up: { label: 'Online', plural: 'online',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.6 8.3l2.3 2.3 4.5-4.9" fill="none" stroke="var(--surface)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' },
  none: { label: 'Not checked yet', plural: 'not checked yet',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>' },
  // Where a claim of fabricated evidence stands. The fuller the mark, the further the claim has been borne out.
  claimed: { label: 'Claimed', plural: 'claimed',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="8" r="1.7" fill="currentColor"/></svg>' },
  acknowledged: { label: 'Acknowledged', plural: 'acknowledged',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5 8.3l2.1 2.1 4-4.3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' },
  likely: { label: 'Likely', plural: 'likely',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 1.8a6.2 6.2 0 0 0 0 12.4z" fill="currentColor"/></svg>' },
  proven: { label: 'Proven', plural: 'proven',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M8 4.3v4.5" stroke="var(--surface)" stroke-width="1.8" stroke-linecap="round"/><circle cx="8" cy="11.5" r="1" fill="var(--surface)"/></svg>' },
  disproven: { label: 'Disproven', plural: 'disproven',
    icon: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.7 12.3l8.6-8.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' },
};
const ORDER = ['down', 'degraded', 'gated', 'up'];
export const CLAIM_ORDER = ['proven', 'likely', 'acknowledged', 'claimed', 'disproven'];
export const badge = (state, text) => `<span class="st st-${state}">${STATE[state].icon}<span>${esc(text ?? STATE[state].label)}</span></span>`;

const CSS = `
:root{color-scheme:light;--bg:#f9f9f9;--surface:#fff;--ink:#191919;--ink2:#666;--line:#e7e7e7;--axis:#c2c2c2;
  --good:#0aac23;--warn:#fbb315;--crit:#dc3c3d;--neutral:#8a8a8a;--link:#1b64be;--wash:rgba(11,11,11,.04);
  --sans:system-ui,-apple-system,"Segoe UI",sans-serif;--radius:10px}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])){color-scheme:dark;--bg:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--line:#303030;--axis:#474747;--neutral:#8a8a8a;--link:#6aabf1;--wash:rgba(255,255,255,.05)}}
:root[data-theme="dark"]{color-scheme:dark;--bg:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--line:#303030;--axis:#474747;--link:#6aabf1;--wash:rgba(255,255,255,.05)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 var(--sans)}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:1120px;margin:0 auto;padding:0 16px 120px}
.float{position:fixed;right:16px;bottom:16px;z-index:9;width:238px;display:flex;flex-direction:column;gap:2px;background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:8px;box-shadow:0 6px 24px rgba(0,0,0,.16);font-size:13.5px;line-height:1.35}
.float a{display:block;padding:7px 9px;border-radius:7px;color:var(--ink)}
.float a:hover{background:var(--wash);text-decoration:none}
.float a b{display:block;font-weight:600}
.float a span{display:block;color:var(--ink2);font-size:12.5px}
.float a:first-of-type{padding-right:26px}
.float .fx{position:absolute;top:5px;right:6px;border:0;background:none;color:var(--ink2);font:inherit;font-size:17px;line-height:1;cursor:pointer;padding:4px 6px;border-radius:6px}
.float .fx:hover{background:var(--wash);color:var(--ink)}
@media (max-width:640px){.float{left:8px;right:8px;bottom:8px;width:auto;flex-direction:row;align-items:center;padding:5px 30px 5px 5px}.float a{flex:1;padding:6px 8px}.float a:first-of-type{padding-right:8px}.float a span{display:none}.float a b{font-size:13px}.float .fx{top:50%;transform:translateY(-50%)}}
@media print{.float,.fresh{display:none}}
header.top{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 24px;padding:28px 0 10px}
header.top h1{font-size:22px;margin:0;letter-spacing:-.01em}
header.top h1 a{color:inherit}
nav{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:14px;margin-left:auto}
.fresh{display:flex;flex-wrap:wrap;gap:2px 10px;align-items:baseline;font-size:13.5px;color:var(--ink2);background:var(--wash);border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin:0 0 22px}
.fresh b{color:var(--ink);font-weight:600}
.fresh.stale{border-color:var(--warn);background:color-mix(in srgb,var(--warn) 14%,transparent);color:var(--ink)}
.rel{color:var(--ink2)}
.pagetitle{font-size:22px;margin:8px 0 6px;letter-spacing:-.01em}
.prose{max-width:74ch}.prose h2{margin-top:30px}.prose li{margin:4px 0}
.defs{display:grid;grid-template-columns:max-content 1fr;gap:8px 16px;font-size:14px;margin:0}
.defs dt{margin:0}.defs dd{margin:0;color:var(--ink)}
@media (max-width:640px){.defs{grid-template-columns:1fr;gap:2px 0}.defs dd{margin-bottom:10px}}
.counts{display:inline-flex;align-items:center;gap:4px 12px;flex-wrap:wrap}.counts .st{font-weight:500;gap:4px}
.tag{display:inline-block;font-size:11.5px;border:1px solid var(--line);border-radius:999px;padding:0 7px;color:var(--ink2);white-space:nowrap}
nav a[aria-current]{color:var(--ink);font-weight:600}
.lede{color:var(--ink2);margin:0 0 20px;max-width:70ch}
h2{font-size:16px;margin:36px 0 12px}
h3{font-size:14px;margin:0 0 6px}
.muted{color:var(--ink2)}.small{font-size:13px}.nowrap{white-space:nowrap}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:16px}
.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.tiles.five{grid-template-columns:repeat(5,minmax(0,1fr))}
@media (max-width:860px){.tiles.five{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:640px){.tiles,.tiles.five{grid-template-columns:repeat(2,minmax(0,1fr))}}
.tile{display:block;color:inherit;text-align:left;font:inherit;cursor:pointer;background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:14px 16px}
.tile:hover{text-decoration:none;border-color:var(--axis)}
.tile[aria-pressed="true"]{border-color:var(--ink);box-shadow:inset 0 0 0 1px var(--ink)}
.tile .n{font-size:32px;line-height:1.1;font-weight:650;letter-spacing:-.02em}
.tile .of{color:var(--ink2);font-size:13px}
.st{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-weight:550}
.st svg{width:15px;height:15px;flex:none}
.st-down svg{color:var(--crit)}.st-degraded svg{color:var(--warn)}.st-up svg{color:var(--good)}.st-gated svg,.st-none svg{color:var(--neutral)}
.st-proven svg{color:var(--crit)}.st-likely svg{color:var(--warn)}.st-claimed svg,.st-acknowledged svg{color:var(--neutral)}.st-disproven svg{color:var(--ink)}
.issue{margin-bottom:12px}
.issue .head{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline}
.issue .head h3{font-size:16px;margin:0}
.reason{margin:12px 0 0;padding:10px 14px;border-left:3px solid var(--axis);background:var(--wash);border-radius:0 6px 6px 0}
.reason .k{font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--ink2);margin-bottom:2px}
blockquote{margin:6px 0 0;font-style:italic;color:var(--ink)}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.chip{display:inline-flex;align-items:center;gap:5px;font-size:13px;padding:2px 9px 2px 7px;border:1px solid var(--line);border-radius:999px;background:var(--surface);color:var(--ink)}
.chip svg{width:12px;height:12px}
a.chip:hover{text-decoration:none;border-color:var(--axis)}
.tablewrap{overflow-x:auto;background:var(--surface);border:1px solid var(--line);border-radius:var(--radius)}
table{border-collapse:collapse;width:100%;font-size:14px}
th{font-weight:550;text-align:left;color:var(--ink2);font-size:12px;letter-spacing:.03em;text-transform:uppercase;padding:9px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}
tr:last-child td{border-bottom:0}
td.num{font-variant-numeric:tabular-nums;white-space:nowrap}
.site b{font-weight:600}.site .org{display:block;color:var(--ink2);font-size:12.5px}
.note{color:var(--ink2);font-size:12.5px;max-width:46ch;overflow-wrap:anywhere}
.strip{display:flex;align-items:flex-end;gap:2px;height:22px;min-width:208px;border-bottom:1px solid var(--line)}
.strip i{display:block;flex:0 0 5px;height:2px;background:var(--line);border-radius:1.5px 1.5px 0 0}
.strip i.up{height:7px;background:var(--good)}
.strip i.gated{height:7px;background:transparent;border:1px solid var(--neutral);border-bottom:0}
.strip i.degraded{height:14px;background:repeating-linear-gradient(135deg,var(--warn) 0 2px,transparent 2px 3.5px),color-mix(in srgb,var(--warn) 55%,transparent)}
.strip i.down{height:22px;background:var(--crit)}
.strip i:hover{outline:2px solid var(--ink);outline-offset:1px}
.bar{display:flex;gap:2px;height:14px;min-width:120px}
.bar span{min-width:5px;border-radius:3px}
.bar .up{background:var(--good)}.bar .down{background:var(--crit)}.bar .gated{background:transparent;box-shadow:inset 0 0 0 1px var(--neutral)}
.bar .degraded{background:repeating-linear-gradient(135deg,var(--warn) 0 2px,transparent 2px 3.5px),color-mix(in srgb,var(--warn) 55%,transparent)}
.controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 12px}
.controls input{font:inherit;padding:7px 11px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);min-width:220px}
.pill{font:inherit;font-size:13px;padding:5px 11px;border:1px solid var(--line);border-radius:999px;background:var(--surface);color:var(--ink);cursor:pointer}
.pill[aria-pressed="true"]{background:var(--ink);color:var(--surface);border-color:var(--ink)}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13px;color:var(--ink2);margin:10px 0 0}
.legend .st{font-weight:400;color:var(--ink2)}
.cat{margin-top:22px}.cat h3{display:flex;gap:8px;align-items:baseline;margin-bottom:8px}
[hidden]{display:none!important}
#tip{position:fixed;z-index:10;pointer-events:none;max-width:320px;background:var(--ink);color:var(--surface);font-size:12.5px;line-height:1.35;padding:6px 9px;border-radius:6px;opacity:0;transition:opacity .08s}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0;font-size:14px}
dl.meta dt{color:var(--ink2)}dl.meta dd{margin:0}
ol.tl{list-style:none;margin:0;padding:0}
ol.tl li{display:grid;grid-template-columns:170px 1fr;gap:12px;padding:9px 0;border-bottom:1px solid var(--line)}
ol.tl li:last-child{border-bottom:0}
@media (max-width:640px){ol.tl li{grid-template-columns:1fr;gap:2px}}
.kind{display:inline-block;font-size:11.5px;letter-spacing:.03em;text-transform:uppercase;border:1px solid var(--line);border-radius:4px;padding:0 6px;color:var(--ink2);white-space:nowrap}
footer{margin-top:44px;color:var(--ink2);font-size:13px;border-top:1px solid var(--line);padding-top:14px}
details summary{cursor:pointer;font-weight:550}
/* Inline in a T3 thread: take the host's colors and drop the page chrome. */
body.embed{background:transparent;--bg:transparent;--surface:var(--card,#fff);--ink:var(--foreground,#191919);--ink2:var(--muted-foreground,#666);--line:var(--border,#e7e7e7);--link:var(--primary,#1b64be);--good:var(--success,#0aac23);--warn:var(--warning,#fbb315);--crit:var(--destructive,#dc3c3d);font-family:var(--font-sans,var(--sans))}
.w-bar{width:45%}
body.embed .w-bar{width:auto}
body.embed th,body.embed td{padding:8px 9px}
body.embed h2{margin-top:26px}
body.embed .tile{cursor:default}
body.embed a[href^="/"]{color:inherit;pointer-events:none;text-decoration:none}
body.embed .wrap{padding:0;max-width:none}
`;

const SCRIPT = `
const tip=document.getElementById('tip');
document.addEventListener('mouseover',e=>{const t=e.target.closest('[data-tip]');if(!t){tip.style.opacity=0;return}
  tip.textContent=t.dataset.tip;tip.style.opacity=1;const r=t.getBoundingClientRect();
  const w=tip.offsetWidth,h=tip.offsetHeight;let x=r.left+r.width/2-w/2;x=Math.max(8,Math.min(x,innerWidth-w-8));
  let y=r.top-h-8;if(y<8)y=r.bottom+8;tip.style.left=x+'px';tip.style.top=y+'px'});
document.addEventListener('scroll',()=>{tip.style.opacity=0},true);
let state='all';const q=document.getElementById('q');
function apply(){const s=(q?q.value:'').trim().toLowerCase();
  document.querySelectorAll('tr[data-state]').forEach(tr=>{tr.hidden=!((state==='all'||tr.dataset.state.split(' ').includes(state))&&(!s||tr.dataset.text.includes(s)))});
  document.querySelectorAll('.cat').forEach(c=>{c.hidden=!c.querySelector('tr[data-state]:not([hidden])')});
  document.querySelectorAll('[data-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.filter===state)))}
document.querySelectorAll('[data-filter]').forEach(b=>b.addEventListener('click',()=>{state=(state===b.dataset.filter&&state!=='all')?'all':b.dataset.filter;apply();
  const s=document.getElementById('sites');if(s&&b.classList.contains('tile'))s.scrollIntoView({behavior:'smooth'})}));
if(q)q.addEventListener('input',apply);
// A link such as /claims#proven opens the list already filtered.
const hb=location.hash.length>1&&document.querySelector('.pill[data-filter="'+CSS.escape(location.hash.slice(1))+'"]');if(hb)hb.click();
// Pages are built once a day and read later, so "how long ago" is worked out here, at reading time.
function rel(ms){const m=Math.round(ms/60000);if(m<1)return'just now';if(m<90)return m+' min ago';const h=Math.round(m/60);if(h<48)return h+' hours ago';return Math.round(h/24)+' days ago'}
document.querySelectorAll('time[data-rel]').forEach(t=>{const d=Date.now()-new Date(t.dateTime).getTime();if(!(d>=0))return;
  const s=document.createElement('span');s.className='rel';s.textContent=' ('+rel(d)+')';t.after(s)});
const fl=document.getElementById('float');
if(fl){try{if(sessionStorage.getItem('wm-float')==='0')fl.hidden=true}catch(e){}
  fl.querySelector('.fx').addEventListener('click',()=>{fl.hidden=true;try{sessionStorage.setItem('wm-float','0')}catch(e){}})}
const fr=document.getElementById('fresh');
if(fr&&fr.dataset.checked){const age=(Date.now()-new Date(fr.dataset.checked).getTime())/3600000;
  if(age>Number(fr.dataset.staleHours||30)){fr.classList.add('stale');fr.querySelector('.ok').hidden=true;fr.querySelector('.late').hidden=false}}
`;

/** The line under the header on every page: this is a daily snapshot, and when it was taken. */
function freshness() {
  const { site, run } = CTX;
  const at = site.check_time_utc || '12:00';
  if (!run?.finished_at) return `<div class="fresh"><b>Updated once a day, not live.</b><span>No check has run yet.</span></div>`;
  const next = nextCheck(run.finished_at, at);
  return `<div class="fresh" id="fresh" data-checked="${esc(run.finished_at)}" data-stale-hours="${Number(site.stale_after_hours) || 30}">
    <b>Updated once a day, not live.</b>
    <span class="ok">Every site is checked at about ${esc(at)} UTC. Last check: ${when(run.finished_at)}. Next: about ${esc(fmtDate(next))}.</span>
    <span class="late" hidden>The daily check has not run since ${esc(fmtDate(run.finished_at))}. What is below may be out of date.</span></div>`;
}

/** The card that floats at the corner of every page: where corrections go, and whom to follow. */
function floatCard() {
  const { site } = CTX;
  const links = [];
  if (safeUrl(site.contact)) {
    links.push(`<a href="${esc(site.contact)}" rel="noopener" target="_blank"><b>Corrections and comments</b><span>${/github\.com/.test(site.contact) ? 'Open an issue on GitHub' : 'Tell us what is wrong'}</span></a>`);
  }
  const handle = String(site.x || '').replace(/^@/, '');
  if (/^\w{1,15}$/.test(handle)) links.push(`<a href="https://x.com/${handle}" rel="noopener" target="_blank"><b>Follow @${handle}</b><span>Updates on X</span></a>`);
  if (!links.length) return '';
  return `<aside class="float" id="float" aria-label="Corrections and updates"><button type="button" class="fx" aria-label="Hide this card">×</button>${links.join('')}</aside>`;
}

export function layout({ title, body, current = '', embed = false, description = '', path = null }) {
  const { site } = CTX;
  const nav = [['/', 'Status'], ['/incidents', 'Outages'], ['/claims', 'Fabrication claims'], ['/institutions', 'Institutions'], ['/sources', 'Sources'], ['/about', 'About']]
    .map(([href, label]) => `<a href="${href}"${current === href ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const desc = description || 'A daily record of whether research publishers, repositories and citation services are online, why when they are not, and where public claims of fabricated evidence in papers stand.';
  const canonical = site.url && path ? `<link rel="canonical" href="${esc(site.url.replace(/\/$/, '') + path)}">` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:type" content="website">
${canonical}<link rel="alternate" type="application/atom+xml" title="${esc(site.name)}: record changes" href="/feed.xml">
<style>${CSS}</style></head>
<body${embed ? ' class="embed"' : ''}><div class="wrap">
${embed ? '' : `<header class="top"><h1><a href="/">${esc(site.name)}</a></h1><span class="muted small">A public record of research sites, outages and fabrication claims</span><nav>${nav}</nav></header>${freshness()}`}
${body}
${embed ? '' : `<footer>${esc(site.name)} records what it observes and what operators and others say, each with its source. A stated reason is a statement, and a claim is a claim; neither is a finding.
  <a href="/about">About and method</a> · <a href="/about#corrections">Corrections</a>${safeUrl(site.repo) ? ` · ${a(site.repo, 'Source on GitHub')}` : ''} · <a href="/feed.xml">Feed</a> · <a href="/api/status.json">status.json</a> · <a href="/api/incidents.json">incidents.json</a> · <a href="/api/claims.json">claims.json</a></footer>`}
</div>${embed ? '' : floatCard()}<div id="tip" role="tooltip"></div><script>${SCRIPT}</script></body></html>`;
}

const BASIS = {
  official: 'Stated by the operator',
  reported: 'Reported by others; no statement from the operator found',
  none: 'No reason has been stated',
};

function reasonBlock(inc) {
  const basis = BASIS[inc.reason_basis] || BASIS.none;
  if (!inc.stated_reason && !inc.stated_reason_quote) {
    return `<div class="reason"><div class="k">Stated reason</div>None found. ${esc(BASIS.none)}.</div>`;
  }
  return `<div class="reason"><div class="k">Stated reason · ${esc(basis)}</div>${esc(inc.stated_reason || '')}
    ${inc.stated_reason_quote ? `<blockquote>“${esc(inc.stated_reason_quote.replace(/^["“]|["”]$/g, ''))}”</blockquote>` : ''}
    ${safeUrl(inc.stated_reason_source) ? `<div class="small muted" style="margin-top:6px">Source: ${a(inc.stated_reason_source, hostLabel(inc.stated_reason_source))}</div>` : ''}</div>`;
}

export function strip(hist, id) {
  const m = hist.byTarget.get(id);
  return `<div class="strip" role="img" aria-label="Daily state, last ${hist.days.length} days">${hist.days.map((day) => {
    const c = m?.get(day);
    if (!c) return '<i></i>';
    const d = new Date(`${day}T00:00:00Z`);
    const label = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
    const extra = c.state !== 'up' && c.note ? ` — ${clip(c.note, 150)}` : '';
    return `<i class="${c.state}" data-tip="${esc(`${label}: ${STATE[c.state].label}${extra}`)}"></i>`;
  }).join('')}</div>`;
}

/** What one check saw, spelled out so that a response time cannot be read as "seconds ago". */
export function checkDetail(t) {
  if (!t.checked_at) return '';
  return [t.http ? `HTTP ${t.http}` : (t.error || ''), t.latency_ms != null ? `answered in ${(t.latency_ms / 1000).toFixed(1)} s` : '',
    t.via === 'browser' ? 'seen in a browser' : t.via === 'alt' ? 'confirmed through its API' : ''].filter(Boolean).join(' · ');
}

function siteRow(t, hist) {
  const st = t.state || 'none';
  const up = hist.uptime(t.id);
  const detail = checkDetail(t);
  return `<tr data-state="${st}" data-text="${esc(`${t.name} ${t.org || ''} ${t.host}`.toLowerCase())}">
    <td>${badge(st)}</td>
    <td class="site"><b><a href="/site/${esc(t.slug)}">${esc(t.name)}</a></b><span class="org">${esc(t.org || '')}</span></td>
    <td>${strip(hist, t.id)}</td>
    <td class="num">${up == null ? '<span class="muted">n/a</span>' : `${(up * 100).toFixed(up === 1 || up === 0 ? 0 : 1)}%`}</td>
    <td><div class="small nowrap">${esc(detail)}</div>${t.note ? `<div class="note" title="${esc(t.note)}">${esc(clip(t.note, 120))}</div>` : ''}</td></tr>`;
}

function countBy(rows) {
  const c = { up: 0, gated: 0, degraded: 0, down: 0, none: 0 };
  for (const r of rows) c[r.state || 'none']++;
  return c;
}

function segBar(c) {
  return `<div class="bar">${ORDER.filter((s) => c[s]).map((s) =>
    `<span class="${s}" style="flex:${c[s]} 1 0" data-tip="${c[s]} ${STATE[s].plural}"></span>`).join('')}</div>`;
}

/** Counts of fabrication claims by status, with the newest movements, for the front page. */
function claimsSummary(claims, embed) {
  if (!claims.length) return '';
  const n = Object.fromEntries(CLAIM_ORDER.map((s) => [s, claims.filter((c) => c.status === s).length]));
  const recent = claims.slice(0, embed ? 4 : 6);
  return `<h2>Fabrication claims <span class="muted small" style="font-weight:400">· public claims that evidence in a paper was made up, and where each stands</span></h2>
    <div class="tiles five">${CLAIM_ORDER.map((s) => `<a class="tile" href="/claims#${s}">${badge(s)}<div class="n">${n[s]}</div><div class="of">of ${claims.length} on record</div></a>`).join('')}</div>
    <div class="tablewrap" style="margin-top:12px"><table><thead><tr><th>Status</th><th>Paper or set of papers</th><th>Claimed by</th><th>Latest movement</th></tr></thead><tbody>
    ${recent.map((c) => `<tr><td>${badge(c.status)}</td><td style="min-width:240px"><a href="/claim/${esc(c.slug)}">${esc(clip(c.title, 150))}</a></td>
      <td class="small">${esc(clip(c.claimed_by || '', 60))}</td><td class="small nowrap">${esc(fmtDate(c.status_changed_at || c.claimed_at, false))}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="small muted" style="margin-top:8px">A claim is not a finding. "Proven" is used only when a journal, institution, regulator or court has found fabrication or an author has admitted it; "Disproven" only when the claim was checked and rejected or withdrawn. <a href="/claims">All ${claims.length} claims</a> · <a href="/about#claims">How the statuses are set</a></p>`;
}

export function renderDashboard({ run, sites, hist, incidents, claims = [], embed = false }) {
  const c = countBy(sites);
  const total = sites.length;
  const tile = (s) => `<button class="tile" data-filter="${s}" aria-pressed="false">${badge(s)}
    <div class="n">${c[s]}</div><div class="of">of ${total} sites</div></button>`;

  // Open issues: sites in trouble, grouped under the record that covers them.
  const troubled = sites.filter((t) => t.state === 'down' || t.state === 'degraded');
  const covered = new Set();
  // A closure or retirement ("not-an-outage") still explains why a site does not answer.
  const live = incidents.filter((i) => ['ongoing', 'partial', 'unverified', 'not-an-outage'].includes(i.status));
  const elsewhere = [];
  const explained = new Map();
  const issueCards = live.map((inc) => {
    const ids = new Set(inc.targets.map((t) => t.id));
    const hit = troubled.filter((t) => ids.has(t.id) && !covered.has(t.id));
    // A record with none of our sites in trouble (a university portal we do not
    // watch, a partial restriction) is listed below rather than raised as an issue.
    if (!hit.length) { if (inc.status !== 'not-an-outage') elsewhere.push(inc); return ''; }
    hit.forEach((t) => covered.add(t.id));
    // A full card for an incident that spans several sites or has contested claims;
    // a one-site maintenance window gets a row in the table below.
    if (hit.length < 2 && !inc.claims.length) { hit.forEach((t) => explained.set(t.id, inc)); return ''; }
    const worst = hit.some((t) => t.state === 'down') ? 'down' : 'degraded';
    return `<div class="card issue"><div class="head">${badge(worst)}
      <h3><a href="/incident/${esc(inc.slug)}">${esc(inc.title)}</a></h3>
      <span class="muted small">${inc.started_at ? `since ${esc(fmtDate(inc.started_at, false))}` : ''}${hit.length ? ` · ${hit.length} of our sites` : ''}</span></div>
      ${reasonBlock(inc)}
      ${hit.length ? `<div class="chips">${hit.slice(0, 14).map((t) => `<span class="chip st-${t.state}" data-tip="${esc(clip(t.note || '', 200))}">${STATE[t.state].icon}${esc(t.name)}</span>`).join('')}${hit.length > 14 ? `<span class="chip">+${hit.length - 14} more</span>` : ''}</div>` : ''}
      ${hit[0].note ? `<div class="small" style="margin-top:10px"><span class="muted">What ${hit.length > 1 ? 'these sites answer' : 'the site answers'} now:</span> ${esc(clip(hit[0].note.replace(/^Redirects to \S+: /, '').replace(/^HTTP \d+: /, ''), 230))}</div>` : ''}
      <div class="small muted" style="margin-top:10px">${inc.sources.length} sources on record · ${inc.claims.length} third-party claims recorded · reviewed ${when(inc.reviewed_at)} · <a href="/incident/${esc(inc.slug)}">Full record</a></div></div>`;
  });
  const loose = troubled.filter((t) => !covered.has(t.id) || explained.has(t.id)).sort((x, y) => SEVERITY[y.state] - SEVERITY[x.state] || x.name.localeCompare(y.name));
  const why = (t) => {
    const inc = explained.get(t.id);
    if (!inc) return `<span class="muted">Not researched yet. The site says:</span> ${esc(clip(t.note || 'nothing', embed ? 120 : 220))}`;
    const reason = inc.stated_reason ? esc(clip(inc.stated_reason, embed ? 150 : 240)) : '<span class="muted">No reason has been stated.</span>';
    return `${reason} <a class="nowrap" href="/incident/${esc(inc.slug)}">Record</a>`;
  };
  const looseTable = loose.length ? `<h3 style="margin-top:18px">Other sites in trouble</h3>
    <div class="tablewrap"><table><thead><tr><th>State</th><th>Site</th><th>Stated reason</th></tr></thead><tbody>
    ${loose.map((t) => `<tr><td>${badge(t.state)}</td><td class="site"><b>${a(t.homepage, t.name)}</b><span class="org">${esc(t.org || '')}</span></td>
      <td><div class="note" style="max-width:70ch;font-size:13px;color:var(--ink)">${why(t)}</div></td></tr>`).join('')}</tbody></table></div>` : '';

  const byCat = CATEGORY_ORDER.map((k) => [k, sites.filter((t) => t.category === k)]).filter(([, rows]) => rows.length);
  const catSummary = `<div class="tablewrap"><table><thead><tr><th>Kind of site</th><th>Sites</th><th class="w-bar">State now</th><th>Offline</th><th>Problems</th><th>Not visible</th></tr></thead><tbody>
    ${byCat.map(([k, rows]) => { const cc = countBy(rows); return `<tr><td class="nowrap"><a href="#cat-${k}">${esc(CATEGORY_LABELS[k])}</a></td><td class="num">${rows.length}</td><td>${segBar(cc)}</td>
      <td class="num">${cc.down || '<span class="muted">0</span>'}</td><td class="num">${cc.degraded || '<span class="muted">0</span>'}</td><td class="num">${cc.gated || '<span class="muted">0</span>'}</td></tr>`; }).join('')}
    </tbody></table></div>`;

  const legend = `<div class="legend">${ORDER.map((s) => badge(s)).join('')}
    <span>Online: the site answered with its own content. Offline: a server error, no answer, or a page saying the site is off. Problems: a maintenance or trouble notice. Not visible: an anti-bot challenge answered instead, so the site was not seen.</span></div>`;

  const head = `<p class="lede">${total} publishers, preprint servers, data repositories and citation services, checked once a day.
    ${embed ? (run ? `Last check: ${esc(fmtDate(run.finished_at))}.` : 'No check has run yet.') : 'The counts below are what the last check saw, not what is true this minute.'}</p>
    <div class="tiles">${['down', 'degraded', 'gated', 'up'].map(tile).join('')}</div>`;

  const elsewhereTable = elsewhere.length ? `<h3 style="margin-top:22px">Also on record <span class="muted small" style="font-weight:400">· reported incidents where no site we watch is in trouble right now</span></h3>
    <div class="tablewrap"><table><thead><tr><th>Status</th><th>Record</th><th>Stated reason</th></tr></thead><tbody>
    ${elsewhere.map((i) => `<tr><td class="nowrap">${esc(STATUS_LABEL[i.status] || i.status)}</td>
      <td style="min-width:220px"><a href="/incident/${esc(i.slug)}">${esc(i.title)}</a><div class="small muted">${esc(i.operator || '')}</div></td>
      <td class="small" style="min-width:240px">${esc(clip(i.stated_reason || 'None stated.', 200))}</td></tr>`).join('')}</tbody></table></div>` : '';
  const noticed = sites.filter((t) => t.state === 'up' && /^Notice on page: /.test(t.note || ''));
  const noticeTable = noticed.length ? `<h3 style="margin-top:22px">Online, with a notice on the page <span class="muted small" style="font-weight:400">· the site's own words</span></h3>
    <div class="tablewrap"><table><thead><tr><th>Site</th><th>Notice</th></tr></thead><tbody>
    ${noticed.map((t) => `<tr><td class="site" style="min-width:180px"><b>${a(t.homepage, t.name)}</b><span class="org">${esc(t.org || '')}</span></td>
      <td><div class="note" style="max-width:80ch">${esc(clip(t.note.replace(/^Notice on page: /, ''), 260))}</div></td></tr>`).join('')}</tbody></table></div>` : '';
  const issues = `<h2>Open issues</h2>${issueCards.join('') || (loose.length ? '' : '<p class="muted">Nothing is in trouble right now.</p>')}${looseTable}${noticeTable}${elsewhereTable}`;

  if (embed) {
    return layout({ title: 'Watchmen', embed, body: `${head}<h2>Open issues</h2>${issueCards.join('')}${looseTable}<h2>By kind of site</h2>${catSummary}` });
  }

  const all = `<h2 id="sites">All sites</h2>
    <div class="controls"><input id="q" type="search" placeholder="Search sites" aria-label="Search sites">
      <button class="pill" data-filter="all" aria-pressed="true">All</button>
      ${ORDER.map((s) => `<button class="pill" data-filter="${s}" aria-pressed="false">${STATE[s].label} ${c[s]}</button>`).join('')}</div>
    ${byCat.map(([k, rows]) => `<section class="cat" id="cat-${k}"><h3>${esc(CATEGORY_LABELS[k])} <span class="muted small" style="font-weight:400">${rows.length}</span></h3>
      <div class="tablewrap"><table><thead><tr><th>State</th><th>Site</th><th>Last ${hist.days.length} days</th><th>Uptime</th><th>What the last check saw</th></tr></thead><tbody>
      ${rows.sort((x, y) => SEVERITY[y.state || 'up'] - SEVERITY[x.state || 'up'] || x.name.localeCompare(y.name)).map((t) => siteRow(t, hist)).join('')}
      </tbody></table></div></section>`).join('')}
    <p class="small muted" style="margin-top:14px">Every row is from the daily check${run ? ` of ${esc(fmtDate(run.finished_at))}` : ''}; "answered in 0.4 s" is how long the site took to reply, not how long ago we asked. Uptime is the share of checks that saw the site online, leaving out checks where a bot challenge hid it. In the day strip a taller mark is worse: short green is online, a hollow mark is not visible, striped amber is problems, full-height red is offline.</p>`;

  return layout({ title: `${CTX.site.name}: research sites, outages and fabrication claims`, current: '/', path: '/',
    body: `${head}${issues}${claimsSummary(claims, embed)}<h2>By kind of site</h2>${catSummary}${legend}${all}` });
}

export const STATUS_LABEL = { ongoing: 'Ongoing', partial: 'Partial', resolved: 'Resolved', 'not-an-outage': 'Not an outage', unverified: 'Unverified', context: 'Background' };

export function renderIncident(inc, siteState) {
  const sourceCell = (u) => (safeUrl(u) ? a(u, hostLabel(u)) : esc(u || ''));
  const isContext = inc.kind === 'context';
  const body = `
    <p class="small"><a href="/incidents">← All outage records</a></p>
    <h2 class="pagetitle" style="margin-bottom:10px">${esc(inc.title)}</h2>
    <div class="card"><dl class="meta">
      <dt>Status</dt><dd>${esc(STATUS_LABEL[inc.status] || inc.status || '')}</dd>
      ${inc.operator ? `<dt>Operator</dt><dd>${esc(inc.operator)}</dd>` : ''}
      ${inc.started_at ? `<dt>Began</dt><dd>${esc(fmtDate(inc.started_at))}</dd>` : ''}
      ${inc.ended_at ? `<dt>Ended</dt><dd>${esc(fmtDate(inc.ended_at))}</dd>` : ''}
      <dt>Last reviewed</dt><dd>${when(inc.reviewed_at)}</dd></dl>
      ${isContext ? '' : reasonBlock(inc)}</div>
    ${inc.summary ? `<h2>Summary</h2><p style="max-width:78ch">${rich(inc.summary)}</p>` : ''}
    ${inc.targets.length ? `<h2>Sites of ours this covers</h2><div class="chips">${inc.targets.map((t) => { const st = siteState.get(t.id) || 'none'; return `<a class="chip st-${st}" href="/site/${esc(t.slug)}" data-tip="${esc(STATE[st].label)} at the last check">${STATE[st].icon}${esc(t.name)}</a>`; }).join('')}</div>` : ''}
    ${inc.hosts.length ? `<p class="small muted" style="margin-top:12px">Hosts named in the record: ${inc.hosts.map(esc).join(', ')}</p>` : ''}
    ${inc.unaffected_hosts.length ? `<p class="small muted">Checked and answering normally: ${inc.unaffected_hosts.map(esc).join(', ')}</p>` : ''}
    ${inc.content_availability ? `<h2>Where the content can still be read</h2><p style="max-width:78ch">${rich(inc.content_availability)}</p>` : ''}
    ${inc.timeline.length ? `<h2>${isContext ? 'Dated events' : 'Timeline'}</h2><div class="card"><ol class="tl">${inc.timeline.map((e) => `<li><span class="muted small">${esc(fmtDate(e.at))}</span><span>${rich(e.event)} ${e.source_url ? `<span class="small">(${sourceCell(e.source_url)})</span>` : ''}</span></li>`).join('')}</ol></div>` : ''}
    ${inc.claims.length ? `<h2>What others claim</h2><p class="small muted" style="margin-top:-6px">Recorded as made. The last two columns say what evidence the claimant gave and what independent sources show.</p>
      <div class="tablewrap"><table><thead><tr><th>Claim</th><th>Made by</th><th>Evidence offered</th><th>What independent sources show</th></tr></thead><tbody>
      ${inc.claims.map((c) => `<tr><td style="min-width:220px">${esc(c.claim)}</td><td><div>${safeUrl(c.url) ? a(c.url, c.made_by || hostLabel(c.url)) : esc(c.made_by || '')}</div><div class="small muted">${esc(fmtDate(c.made_at))}${c.reach ? ` · ${esc(c.reach)}` : ''}</div></td>
        <td class="small" style="min-width:180px">${rich(c.evidence_offered || '')}</td><td class="small" style="min-width:220px">${rich(c.corroboration || '')}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${inc.open_questions.length ? `<h2>Open questions</h2><ul style="max-width:86ch">${inc.open_questions.map((q) => `<li>${rich(q)}</li>`).join('')}</ul>` : ''}
    ${inc.sources.length ? `<h2>Sources <span class="muted small" style="font-weight:400">${inc.sources.length}</span></h2>${sourcesTable(inc.sources)}` : ''}`;
  return layout({ title: `${inc.title} · ${CTX.site.name}`, current: '/incidents', path: `/incident/${inc.slug}`, description: clip(inc.summary || inc.stated_reason || '', 220), body });
}

export function sourcesTable(rows, withIncident = false) {
  return `<div class="tablewrap"><table><thead><tr><th>Kind</th><th>Source</th>${withIncident ? '<th>Record</th>' : ''}<th>Published</th><th>What it says</th></tr></thead><tbody>
    ${rows.map((s) => `<tr><td><span class="kind">${esc(s.kind || 'source')}</span></td>
      <td style="min-width:200px"><div>${a(s.url, s.title || hostLabel(s.url))}</div><div class="small muted">${esc(s.publisher || hostLabel(s.url))}</div></td>
      ${withIncident ? `<td class="small"><a href="/${s.incident_kind === 'paper-claim' ? 'claim' : 'incident'}/${esc(s.incident_slug)}">${esc(s.incident_title)}</a></td>` : ''}
      <td class="small nowrap">${esc(fmtDate(s.published_at, false))}</td>
      <td class="small" style="min-width:260px">${s.quote ? `<div>“${esc(clip(s.quote, 320))}”</div>` : ''}${s.relevance ? `<div class="muted">${esc(s.relevance)}</div>` : ''}</td></tr>`).join('')}
    </tbody></table></div>`;
}

export function renderIncidents(list) {
  const row = (i) => `<tr><td class="nowrap">${esc(STATUS_LABEL[i.status] || i.status || '')}</td>
    <td style="min-width:240px"><b><a href="/incident/${esc(i.slug)}">${esc(i.title)}</a></b><div class="small muted">${esc(i.operator || '')}</div></td>
    <td class="small nowrap">${esc(fmtDate(i.started_at, false))}</td>
    <td class="small" style="min-width:260px">${i.kind === 'context' ? esc(clip(i.summary || '', 240)) : esc(clip(i.stated_reason || 'No reason has been stated.', 240))}</td>
    <td class="num">${i.n_sources}</td><td class="num">${i.n_claims}</td></tr>`;
  const body = `<h2 class="pagetitle">Outage records</h2>
    <p class="lede">What is known about why a site went offline. Each record keeps four things apart: what we observed, what the operator states, what others report, and what third parties claim. Every line carries its source.</p>
    <div class="tablewrap"><table><thead><tr><th>Status</th><th>Record</th><th>Began</th><th>Stated reason</th><th>Sources</th><th>Claims</th></tr></thead>
    <tbody>${list.map(row).join('') || '<tr><td colspan="6" class="muted">No records yet.</td></tr>'}</tbody></table></div>`;
  return layout({ title: `Outage records · ${CTX.site.name}`, current: '/incidents', path: '/incidents', body });
}

export function renderSources(rows) {
  const body = `<h2 class="pagetitle">Sources</h2>
    <p class="lede">Every place a statement in an outage record or a fabrication claim comes from: ${rows.length} sources. Official statements, filings, press, posts and our own observations are labelled as such.</p>
    ${sourcesTable(rows, true)}`;
  return layout({ title: `Sources · ${CTX.site.name}`, current: '/sources', path: '/sources', body });
}

export function renderNotFound() {
  return layout({ title: `Not found · ${CTX.site.name}`, body: '<h2 class="pagetitle">Not found</h2><p>That page is not here. <a href="/">Back to status</a></p>' });
}
