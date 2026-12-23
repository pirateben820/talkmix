// Background page. Two jobs:
//  1. keep the toolbar badge in step with TalkMix: "ON" while Firefox sound really is going out;
//  2. hold the "Only this tab" choice, so it keeps working after the popup is closed and
//     also covers tabs that start playing later.
const API = 'http://127.0.0.1:38917';

async function tick() {
  let text = '', color = '#2f9e5b';
  try {
    const s = await (await fetch(API + '/api/state', { cache: 'no-store' })).json();
    if (s.tap.on && s.tap.app === 'firefox') {
      // green ON only when the whole chain works; an amber ! when it is switched on but nothing arrives
      if (s.rt.engines > 0 && s.rt.send && s.rt.tap === 'attached') text = 'ON';
      else { text = '!'; color = '#d9822b'; }
    }
  } catch { /* TalkMix is not running */ }
  browser.browserAction.setBadgeText({ text });
  browser.browserAction.setBadgeBackgroundColor({ color });
}
setInterval(tick, 4000);
tick();

// ---------- "Only this tab" ----------
let solo = null;               // id of the one tab that may be heard, or null
const quiet = new Set();       // tabs muted the moment they opened, which have not made a sound yet
const isMuted = t => !!t.mutedInfo && t.mutedInfo.muted;
const mutedByUs = t => isMuted(t) && t.mutedInfo.reason === 'extension' && t.mutedInfo.extensionId === browser.runtime.id;
const setMuted = (id, muted) => browser.tabs.update(id, { muted }).catch(() => { });

async function applySolo() {
  const id = solo;
  if (id === null) return;
  const tabs = await browser.tabs.query({});
  await Promise.allSettled(tabs.map(t => {
    if (t.id === id) return isMuted(t) ? setMuted(t.id, false) : null;
    return t.audible && !isMuted(t) ? setMuted(t.id, true) : null;
  }));
}
// Undo our own mutes only: a tab the user muted by hand stays muted.
async function unmuteOurs() {
  solo = null; quiet.clear();
  const tabs = await browser.tabs.query({});
  await Promise.allSettled(tabs.filter(mutedByUs).map(t => setMuted(t.id, false)));
}

browser.tabs.onCreated.addListener(tab => {
  if (solo === null || tab.id === solo) return;
  quiet.add(tab.id);            // muted before it can make a sound, so nothing of it goes out
  setMuted(tab.id, true);
});
browser.tabs.onRemoved.addListener(id => {
  quiet.delete(id);
  if (id === solo) solo = null;          // the others stay muted until "Unmute the others"
});
browser.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.audible === true) quiet.delete(id);
  if (solo === null || id === solo) return;
  if (change.audible === true && !isMuted(tab)) setMuted(id, true);
  // the user unmuted another tab by hand: they want to hear it, so "Only this" is over
  if (change.mutedInfo && !change.mutedInfo.muted && change.mutedInfo.reason === 'user') solo = null;
}, { properties: ['audible', 'mutedInfo'] });

browser.runtime.onMessage.addListener(m => {
  if (m === 'tick') { tick(); return; }
  if (m === 'getSolo') return Promise.resolve({ solo, quiet: [...quiet] });
  if (m === 'unmuteOurs') return unmuteOurs().then(() => true);
  if (m && typeof m === 'object' && 'solo' in m) {
    solo = Number.isInteger(m.solo) ? m.solo : null;
    return applySolo().then(() => true);
  }
});
