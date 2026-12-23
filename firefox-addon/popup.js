// Toolbar popup: a remote control for TalkMix plus a per-tab picker.
// TalkMix captures the sound of the whole of Firefox, so "Only this" works by muting the
// other tabs. The background page holds that choice, so it also covers tabs that start
// playing later; "Unmute the others" undoes it.
const API = 'http://127.0.0.1:38917';
const $ = id => document.getElementById(id);
let S = null, padSig = null, tabSig = null, volHold = 0;

async function post(path, body) {
  const r = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  if (!r.ok) throw new Error('TalkMix refused: ' + r.status);
  browser.runtime.sendMessage('tick').catch(() => { });
  return r.json();
}
const patch = set => post('/api/patch', { set });
const bg = m => browser.runtime.sendMessage(m).catch(() => null);
const isMuted = t => !!t.mutedInfo && t.mutedInfo.muted;
const mutedByUs = t => isMuted(t) && t.mutedInfo.reason === 'extension' && t.mutedInfo.extensionId === browser.runtime.id;

async function load() {
  try { S = await (await fetch(API + '/api/state', { cache: 'no-store' })).json(); }
  catch { S = null; }
  $('wait').hidden = true;
  $('offline').hidden = !!S; $('online').hidden = !S;
  $('dot').className = S ? 'ok' : ''; $('dot').title = S ? 'Connected to TalkMix' : 'Not connected';
  if (!S) { padSig = null; return; }
  const mine = S.tap.app === 'firefox';
  const open = S.rt.engines > 0;
  $('on').checked = S.tap.on && mine;
  // leave the slider alone while it is being moved, and for a moment after
  if (!$('vol').matches(':active') && Date.now() > volHold) $('vol').value = Math.round(S.tap.send * 100);
  $('volOut').textContent = $('vol').value + '%';
  const note = $('note');
  note.hidden = false;
  if (!open) note.textContent = 'The TalkMix window is closed, so nothing is being sent.';
  else if (!S.rt.send) note.textContent = 'TalkMix is not sending to a virtual microphone yet. Check "Devices & setup" in TalkMix.';
  else if (S.tap.on && !mine) note.textContent = 'TalkMix is set to send ' + S.tap.app + '. Switching this on changes it to Firefox.';
  else if (S.tap.on && S.rt.tap === 'attached') note.textContent = 'Firefox is going out through your mic.';
  else if (S.tap.on && S.rt.tap === 'error') note.textContent = 'TalkMix could not capture Firefox sound. Switch this off and on again.';
  else if (S.tap.on) note.textContent = 'Connecting to Firefox sound…';
  else note.hidden = true;
  $('openRow').hidden = open;

  // pads need the TalkMix window; rebuild the buttons only when something about them changed,
  // so a click or the keyboard focus is never lost to a refresh
  const sig = JSON.stringify([open, S.pads.items.map(p => [p.id, p.name, p.color])]);
  if (sig === padSig) return;
  padSig = sig;
  const pads = $('pads'); pads.textContent = '';
  $('padSec').hidden = !open || !S.pads.items.length;
  for (const p of S.pads.items) {
    const b = document.createElement('button');
    b.textContent = p.name; b.title = p.name; b.style.setProperty('--c', p.color || '#3e63dd');
    b.onclick = () => post('/api/cmd', { type: 'play', id: p.id }).catch(() => { });
    pads.append(b);
  }
}

async function loadTabs() {
  const [all, st] = await Promise.all([browser.tabs.query({}), bg('getSolo')]);
  const solo = st ? st.solo : null;
  const quiet = new Set(st ? st.quiet : []);
  const list = all.filter(t => t.audible || (mutedByUs(t) && !quiet.has(t.id)));
  const ours = all.some(mutedByUs);
  const sig = JSON.stringify([solo, ours, list.map(t => [t.id, t.windowId, t.title || t.url, t.audible, isMuted(t)])]);
  if (sig === tabSig) return;
  tabSig = sig;
  const box = $('tabs'); box.textContent = '';
  if (!list.length) { const d = document.createElement('div'); d.className = 'dim'; d.textContent = 'No tab is playing anything right now.'; box.append(d); }
  for (const t of list) {
    const muted = isMuted(t);
    const row = document.createElement('div'); row.className = 'tab' + (muted ? ' muted' : '');
    const title = document.createElement('span'); title.className = 't'; title.textContent = t.title || t.url || 'Tab'; title.title = 'Go to this tab';
    // every handler asks for the tab as it is now: the row may be a few seconds old
    title.onclick = async () => {
      const now = await browser.tabs.get(t.id).catch(() => null);
      if (!now) return loadTabs();
      browser.tabs.update(now.id, { active: true }); browser.windows.update(now.windowId, { focused: true });
    };
    const only = document.createElement('button'); only.textContent = 'Only this';
    if (solo === t.id) { only.className = 'on'; only.title = 'Only this tab is heard. Click to let the others be heard again.'; }
    only.onclick = async () => { await bg(solo === t.id ? 'unmuteOurs' : { solo: t.id }); loadTabs(); };
    const mute = document.createElement('button'); mute.textContent = muted ? 'Unmute' : 'Mute'; if (muted) mute.className = 'on';
    mute.onclick = async () => {
      const now = await browser.tabs.get(t.id).catch(() => null);
      if (now) { await bg({ solo: null }); await browser.tabs.update(now.id, { muted: !isMuted(now) }).catch(() => { }); }
      loadTabs();
    };
    row.append(title, only, mute); box.append(row);
  }
  $('unmuteRow').hidden = !ours;
}

$('unmuteAll').onclick = async () => { await bg('unmuteOurs'); loadTabs(); };
$('open').onclick = () => post('/api/show').then(load).catch(load);
$('on').onchange = e => patch(e.target.checked ? { 'tap.app': 'firefox', 'tap.on': true } : { 'tap.on': false }).then(load).catch(load);
let volTimer = null;
$('vol').oninput = e => {
  $('volOut').textContent = e.target.value + '%';
  volHold = Date.now() + 800;
  // at most one request per 60 ms, and it always carries the latest position
  if (!volTimer) volTimer = setTimeout(() => { volTimer = null; patch({ 'tap.send': $('vol').value / 100 }).catch(() => { }); }, 60);
};
$('stop').onclick = () => post('/api/cmd', { type: 'stopAll' }).catch(() => { });

// Private windows are part of Firefox's sound, but an add-on only sees them when allowed to.
browser.extension.isAllowedIncognitoAccess().then(ok => { $('private').hidden = ok; }).catch(() => { });

load(); loadTabs();
setInterval(load, 1500); setInterval(loadTabs, 2000);
