'use strict';
// The starter set: the sounds and songs a new TalkMix begins with, so the pads and the music list are not empty.
// Nothing in this folder is a sound file. Every sound is made by the code in sounds.js (the pads) and songs.js
// (the music) at the moment it is asked for, and comes out the same on every run.
//   list()     what there is, in the order it is shown: [{ key, kind: 'pads' or 'music', name, color (pads only) }]
//   make(key)  the finished .wav file of one of them, as a Buffer
const sounds = require('./sounds'), songs = require('./songs');

const ALL = [
  ...sounds.map(s => ({ key: s.key, kind: 'pads', name: s.name, color: s.color, make: s.make })),
  ...songs.map(s => ({ key: s.key, kind: 'music', name: s.name, make: s.make })),
];
const list = () => ALL.map(e => e.kind === 'pads' ? { key: e.key, kind: e.kind, name: e.name, color: e.color } : { key: e.key, kind: e.kind, name: e.name });
function make(key) {
  const entry = ALL.find(e => e.key === key);
  if (!entry) throw new Error('There is no starter sound called "' + key + '".');
  return entry.make();
}
module.exports = { list, make };

// The server makes the sounds in a thread of their own, so that it is never held up while it carries sound
// (the songs take a moment). Started as such a thread, this file makes the keys it was given and hands each
// finished file back. Loaded in the ordinary way, the two lines below do nothing.
const { isMainThread, parentPort, workerData } = require('worker_threads');
if (!isMainThread && parentPort && workerData && Array.isArray(workerData.starterKeys)) for (const key of workerData.starterKeys) parentPort.postMessage({ key, wav: make(key) });
