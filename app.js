'use strict';
// Drum Charts: shows a MusicXML drum part with a moving cursor, plays it with built-in drum
// sounds, loops sections or chosen bars, changes speed. Runs fully offline.
// Native side (MainActivity.java) exposes window.Android: pickFolder, getFolderName, listSongs, readFile,
// setFullscreen, sibling, readBase64.
// Play-along: when <song>.band.ogg, <song>.drums.ogg and <song>.audio.json (tools/addaudio.py) sit next to
// the song, it can play the real recording instead, with a mixer; the cursor follows the recording.

const $ = s => document.querySelector(s);
const native = window.Android || null;
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
};

// ---------------------------------------------------------------- song list

function listSongs() {
  if (native) return JSON.parse(native.listSongs());
  return (window.DEV_SONGS || []).map(s => ({ name: s.name, uri: s.name }));
}

// Songs that come inside the app (assets/www/songs, listed in songs/index.json; kept out of Git):
// shown even before a folder is chosen; a song of the same name in the folder wins.
function readAsset(path) {
  if (native && native.readAsset) return native.readAsset(path) || null;   // phone: file:// reads are blocked
  try {
    const x = new XMLHttpRequest();
    x.open('GET', path, false);
    x.send();
    return x.status === 200 || (x.status === 0 && x.responseText) ? x.responseText : null;
  } catch (e) { return null; }
}
function builtinSongs() {
  try { return JSON.parse(readAsset('songs/index.json') || '[]').map(n => ({ name: n, uri: 'builtin:' + n, builtin: true })); }
  catch (e) { return []; }
}

function readSong(uri) {
  if (uri.startsWith('app:')) return appSongXml(uri.slice(4));          // made in the app (editor.js)
  if (uri.startsWith('builtin:')) return readAsset('songs/' + uri.slice(8));
  if (native) return native.readFile(uri);
  return (window.DEV_SONGS || []).find(s => s.name === uri).xml;
}

function showList() {
  stop();
  $('#playerView').hidden = true;
  $('#listView').hidden = false;
  const folder = native ? native.getFolderName() : 'demo';
  $('#folderName').textContent = folder ? t('Folder: {name}', { name: folder }) : t('No folder chosen yet.');
  const songs = folder ? listSongs() : [];
  for (const b of builtinSongs()) if (!songs.some(s => s.name === b.name)) songs.push(b);
  if (typeof appSongs === 'function') songs.unshift(...appSongs());     // songs made in the app first
  const ul = $('#songs');
  ul.innerHTML = '';
  songs.forEach(s => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = s.label || s.name.replace(/\.(musicxml|xml)$/i, '');
    li.appendChild(name);
    li.onclick = () => openSong(s);
    ul.appendChild(li);
  });
  if (typeof addSongButtons === 'function') addSongButtons(songs);   // ⋯: Export, Delete (songfiles.js)
  $('#emptyHelp').hidden = songs.length > 0;
}

window.onFolderPicked = showList;   // called by the native folder picker
$('#pickFolder').onclick = () => native && native.pickFolder();

// ---------------------------------------------------------------- MusicXML → timed events

function parseSong(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const gmById = {};
  doc.querySelectorAll('midi-instrument').forEach(mi => {
    const u = mi.querySelector('midi-unpitched');
    if (u) gmById[mi.getAttribute('id')] = +u.textContent - 1;
  });
  const title = (doc.querySelector('work-title') || doc.querySelector('movement-title') || {}).textContent || '';
  let divisions = 1, beats = 4, beatType = 4, tempo = 0, t0 = 0;
  const measures = [], events = [];
  const part = doc.querySelector('part');
  for (const m of part.children) {
    if (m.tagName !== 'measure') continue;
    let pos = 0, lastStart = 0, chordAccent = false, label = null;
    for (const el of m.children) {
      const tag = el.tagName;
      if (tag === 'attributes') {
        const d = el.querySelector('divisions'); if (d) divisions = +d.textContent;
        const b = el.querySelector('time beats'), bt = el.querySelector('time beat-type');
        if (b && bt) { beats = +b.textContent; beatType = +bt.textContent; }
      } else if (tag === 'direction' || tag === 'sound') {
        const r = el.querySelector('rehearsal'); if (r && label === null) label = r.textContent.trim();
        const s = tag === 'sound' ? el : el.querySelector('sound');
        if (s && s.getAttribute('tempo') && !tempo) tempo = +s.getAttribute('tempo');
      } else if (tag === 'note') {
        const grace = !!el.querySelector('grace'), chord = !!el.querySelector('chord');
        const rest = !!el.querySelector('rest');
        const durEl = el.querySelector('duration');
        const dur = grace || !durEl ? 0 : +durEl.textContent / divisions;
        const start = chord ? lastStart : pos;
        if (!rest) {
          const inst = el.querySelector('instrument');
          const gm = inst && gmById[inst.getAttribute('id')] !== undefined ? gmById[inst.getAttribute('id')] : 38;
          const accent = !!el.querySelector('accent');
          if (!chord) chordAccent = accent;
          const dyn = el.getAttribute('dynamics');
          let vel = dyn ? +dyn * 0.9 : 80 * (accent || chordAccent ? 1.2 : 1);
          let t = t0 + start;
          if (grace) { t -= 0.06; vel *= 0.6; }
          events.push({ t, gm, vel: Math.min(127, vel) });
        }
        if (!chord && !grace) { lastStart = pos; pos += dur; }
      } else if (tag === 'backup') {
        pos -= +el.querySelector('duration').textContent / divisions;
      } else if (tag === 'forward') {
        pos += +el.querySelector('duration').textContent / divisions;
      }
    }
    const len = beats * 4 / beatType;
    measures.push({ start: t0, len, label, beats, beatType });
    t0 += len;
  }
  events.sort((a, b) => a.t - b.t);
  return { title, tempo: tempo || 100, measures, events, end: t0 };
}

// The as-written score (repeats, % bars, road map) that drumchart.py embeds. For every played bar the
// map says where it is on the page: "w" (written bar w), or "w/s" when it is played under the % bar s,
// w being the bar it repeats (the cursor goes through w's notes). `similes`: % bar index → count.
function readExtras(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const w = doc.querySelector('miscellaneous-field[name="drumcharts-written"]');
  const m = doc.querySelector('miscellaneous-field[name="drumcharts-map"]');
  const sm = doc.querySelector('miscellaneous-field[name="drumcharts-simile"]');
  if (!w || !m) return null;
  const bin = atob(w.textContent.trim());
  const wxml = new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
  const entries = m.textContent.split(',').map(e => e.split('/').map(Number));
  const similes = {};
  (sm ? sm.textContent : '').split(',').filter(Boolean).forEach(e => {
    const [i, n, where] = e.split(':');
    similes[+i] = { n: +n, below: where === 'below' };
  });
  return {
    xml: wxml, measures: parseSong(wxml).measures, similes,
    map: entries.map(e => e[0]),                                   // bar the cursor shows
    sim: entries.map(e => (e.length > 1 ? e[1] : -1)),             // its % bar, or -1
  };
}

// ---------------------------------------------------------------- audio

let ac = null, master = null;
const buffers = {};

async function initAudio() {
  if (ac) { if (ac.state === 'suspended') await ac.resume(); return; }
  ac = new (window.AudioContext || window.webkitAudioContext)();
  master = ac.createGain();
  master.gain.value = 0.9;
  master.connect(ac.destination);
  for (const [gm, url] of Object.entries(DRUM_SOUNDS)) {
    const bin = atob(url.split(',')[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    buffers[gm] = await ac.decodeAudioData(bytes.buffer);
  }
}

let openHat = null;   // the ringing open hi-hat, choked by the next closed/pedal hi-hat
function hit(gm, vel, when) {
  const buf = buffers[gm] || buffers[38];
  if (!buf) return;
  if ((gm === 42 || gm === 44) && openHat) { try { openHat.g.gain.setTargetAtTime(0, when, 0.02); } catch (e) { /* ignore */ } openHat = null; }
  const src = ac.createBufferSource();
  src.buffer = buf;
  const g = ac.createGain();
  g.gain.value = Math.pow(vel / 127, 1.5) * 1.6 * (gm !== 37 && usingRec() ? mix.chart : 1);
  src.connect(g).connect(master);
  src.start(when);
  if (gm === 46) openHat = { g };
}

// Metronome: a short beep on every quarter, 8th or 16th; the first of each beat is louder.
let metro = Object.assign({ on: false, sub: 1 }, store.get('metro', {}));   // sub: ticks per quarter
function tick(strong, when) {
  const o = ac.createOscillator(), g = ac.createGain();
  o.frequency.value = strong ? 1760 : 1320;
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(strong ? 0.9 : 0.3, when + 0.002);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.045);
  o.connect(g).connect(master);
  o.start(when);
  o.stop(when + 0.05);
}
// metronome ticks with song positions (quarters) in [a, b): fn(position, onTheBeat)
function metroTicks(a, b, fn) {
  if (!metro.on) return;
  const step = 1 / metro.sub;
  for (let i = measureAt(Math.max(0, a)); i < song.measures.length && song.measures[i].start < b; i++) {
    const m = song.measures[i];
    const beat = m.beatType === 8 && m.beats % 3 === 0 ? 1.5 : 4 / m.beatType;
    for (let q = 0; q < m.len - 1e-9; q += step) {
      const t = m.start + q;
      if (t >= a && t < b) fn(t, Math.abs(q / beat - Math.round(q / beat)) < 1e-6);
    }
  }
}

// ---------------------------------------------------------------- recording (play-along)

// rec: { bars: start time in the recording of every played bar + the end, band, drums: <audio> }
// With <song>.mix.ogg (four channels: band left/right, drums left/right) one player plays both, so
// they cannot drift apart: rec.band and rec.drums are then the same <audio>, rec.single is true and
// Web Audio splits it (recGraph); otherwise <song>.band.ogg and <song>.drums.ogg play side by side.
let rec = null, useRec = true, mix = { band: 1, drums: 1, chart: 0 }, recScheduled = 0, recTimer = 0;
const usingRec = () => !!(rec && useRec);

function readBlob(uri, type) {
  const parts = [];
  for (let off = 0; ; ) {
    const b64 = native.readBase64(uri, off, 1 << 20);
    if (!b64) break;
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    parts.push(bytes);
    off += bytes.length;
  }
  return parts.length ? URL.createObjectURL(new Blob(parts, { type })) : null;
}

function closeRec() {
  if (!rec) return;
  if (rec.node) rec.node.disconnect();
  for (const a of new Set([rec.band, rec.drums])) { a.pause(); URL.revokeObjectURL(a.src); a.removeAttribute('src'); }
  rec = null;
}

// Looks for the recording files next to the song; they must match this chart's bars.
function loadRec(s) {
  closeRec();
  if (!native || !native.sibling || s.builtin || s.app) return '';
  const base = s.name.replace(/\.(musicxml|xml)$/i, '');
  const j = native.sibling(s.uri, base + '.audio.json');
  if (!j) return '';
  const info = JSON.parse(native.readFile(j) || '{}');
  if (!info.bars || info.bars.length !== song.measures.length + 1) {
    return t('The recording does not match this chart any more: run addaudio.py again.');
  }
  const mk = url => { const a = new Audio(url); a.preload = 'auto'; a.preservesPitch = true; return a; };
  const mixUri = native.sibling(s.uri, `${base}.mix.ogg`);
  if (mixUri) {
    const one = mk(readBlob(mixUri, 'audio/ogg'));
    rec = { bars: info.bars, band: one, drums: one, single: true, node: null, gain: null };
    return '';
  }
  const urls = ['band', 'drums'].map(k => { const u = native.sibling(s.uri, `${base}.${k}.ogg`); return u && readBlob(u, 'audio/ogg'); });
  if (!urls[0] || !urls[1]) return t('Recording files missing: copy the .mix.ogg too.');
  rec = { bars: info.bars, band: mk(urls[0]), drums: mk(urls[1]) };
  return '';
}

// The four-channel player through Web Audio: channels 1-2 (band) and 3-4 (drums) get a volume each.
// Needs the AudioContext, so it is built at the first Play; an <audio> can be connected only once.
function recGraph() {
  if (!rec || !rec.single || rec.node || !ac) return;
  const src = ac.createMediaElementSource(rec.band), split = ac.createChannelSplitter(4);
  src.connect(split);
  rec.gain = {};
  ['band', 'drums'].forEach((k, n) => {
    const merge = ac.createChannelMerger(2), g = ac.createGain();
    split.connect(merge, 2 * n, 0);
    split.connect(merge, 2 * n + 1, 1);
    merge.connect(g).connect(ac.destination);
    rec.gain[k] = g;
  });
  rec.node = src;
}

// The recording time being heard now. Through Web Audio the sound comes out a while after the
// player has passed it (about 0.25 s on a phone), so the cursor goes by what is heard.
function recHeard() {
  const b = rec.band;
  if (!rec.single || !ac) return b.currentTime;
  return b.currentTime - Math.max(0, ac.currentTime - audioNow()) * b.playbackRate;
}

// song position (quarters) ↔ time in the recording (seconds)
function posToRec(p) {
  const i = Math.min(measureAt(p), song.measures.length - 1), m = song.measures[i];
  return rec.bars[i] + (p - m.start) / m.len * (rec.bars[i + 1] - rec.bars[i]);
}
function recToPos(r) {
  const b = rec.bars;
  if (r < b[0]) return null;
  if (r >= b[b.length - 1]) return song.end;
  let lo = 0, hi = b.length - 2;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (b[mid] <= r) lo = mid; else hi = mid - 1; }
  const m = song.measures[lo];
  return m.start + (r - b[lo]) / (b[lo + 1] - b[lo]) * m.len;
}

function applyMix() {
  if (!rec) return;
  if (rec.single) {
    if (rec.gain) { rec.gain.band.gain.value = mix.band; rec.gain.drums.gain.value = mix.drums; }
    return;
  }
  // never exactly 0: a phone may stop feeding a silent player, which then falls behind the other
  rec.band.volume = Math.max(mix.band, 0.001);
  rec.drums.volume = Math.max(mix.drums, 0.001);
}

function showMixer() {
  $('#mixRow').hidden = !rec;
  if (!rec) return;
  $('#useRec').checked = useRec;
  for (const k of ['band', 'drums', 'chart']) {
    const el = $('#mix_' + k);
    el.value = Math.round(mix[k] * 100);
    el.style.setProperty('--v', el.value + '%');      // the coloured part of the track
  }
  $('#mixSliders').classList.toggle('off', !useRec);
  applyMix();
}

// ---------------------------------------------------------------- player state

let song = null, songKey = '', songXml = '', osmd = null;
let written = null, view = store.get('view', 'written'), openedSong = null;
let stops = [], stopAt = [], cursorIdx = 0, boxes = [];
let speed = 1, loop = null, countIn = true;      // loop: {from, to} measure indices, inclusive
let playing = false, playFrom = 0, startTime = 0, scheduledTo = 0, timer = 0, raf = 0;
let selecting = null, selStart = 0;
let zoom = store.get('zoom', 0.75);

const spq = () => 60 / (song.tempo * speed);              // seconds per quarter note
const loopRange = () => loop
  ? [song.measures[loop.from].start, song.measures[loop.to].start + song.measures[loop.to].len]
  : [0, song.end];
const countInLen = () => {
  if (!countIn) return 0;
  const m = song.measures[Math.min(measureAt(playFrom), song.measures.length - 1)];
  return m.len;
};

// Bar count plus section starts: changes whenever the song is rebuilt with a different structure.
function saveSong() {
  store.set(songKey, { bpm: Math.round(speed * song.tempo), loop, shape: songShape(), mix, useRec });
}

function songShape() {
  return song.measures.length + ':' + song.measures.map((m, i) => (m.label ? i : '')).filter(String).join('.');
}

function measureAt(t) {
  const ms = song.measures;
  let i = 0;
  while (i + 1 < ms.length && ms[i + 1].start <= t + 1e-9) i++;
  return i;
}

async function openSong(s) {
  $('#loading').hidden = false;
  await new Promise(r => setTimeout(r, 30));
  try {
    const raw = readSong(s.uri);
    // bar edits made in the app (editor.js) are kept apart and laid over the file each time it opens
    const xml = typeof applyEdits === 'function' ? applyEdits(raw, s.name) : raw;
    openedSong = { s, raw };
    song = parseSong(xml);
    songXml = xml;
    written = readExtras(xml);
    songKey = 'song:' + s.name;
    $('#songTitle').textContent = song.title || s.name;
    $('#listView').hidden = true;
    $('#playerView').hidden = false;
    const saved = store.get(songKey, {});
    // speed is kept as beats per minute (older versions saved a fraction of the written tempo)
    setBpm(saved.bpm || Math.round((saved.speed || 1) * song.tempo));
    // a saved loop is in bar numbers: drop it if the song's structure changed since it was saved
    loop = saved.loop && saved.shape === songShape() ? saved.loop : null;
    mix = Object.assign({ band: 1, drums: 1, chart: 0 }, saved.mix);
    useRec = saved.useRec !== false;
    const recProblem = loadRec(s);
    showMixer();
    showHint(recProblem);
    if (!osmd) {
      osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay($('#score'), {
        autoResize: false, backend: 'svg', drawTitle: false, drawComposer: false, drawPartNames: false,
        drawMeasureNumbers: true, pageFormat: 'Endless', followCursor: true, newSystemFromXML: true,
        cursorsOptions: [{ type: 0, color: '#c4471c', alpha: 0.55, follow: true }],
      });
    }
    await loadView();
    playFrom = loop ? loopRange()[0] : 0;
    showPosition(playFrom);
    buildSections();
  } catch (e) {
    alert(t('Could not open this file:') + '\n' + e.message);
    showList();
  } finally {
    $('#loading').hidden = true;
  }
}

// ---------------------------------------------------------------- written / full view

const isWritten = () => view === 'written' && !!written;

async function loadView() {
  $('#viewBtn').hidden = !written;
  $('#viewBtn').textContent = isWritten() ? t('Written') : t('Full');
  await osmd.load(isWritten() ? written.xml : songXml);
  render();
}

// played bar → bar on screen, and played time → time on screen
function displayBar(i) { return isWritten() ? written.map[i] : i; }
function displayTime(p) {
  if (!isWritten()) return p;
  const i = measureAt(p), m = written.measures[written.map[i]];
  return m.start + Math.min(p - song.measures[i].start, m.len - 1e-6);
}
function showPosition(p) {
  const t = displayTime(p);
  moveCursorToTime(t);
  drawPlayhead(t);          // while stopped it marks where Play starts, blinking
  $('#playhead').classList.toggle('idle', !playing);
}

// A thin line that glides at an even speed from note to note (the coloured box jumps note by note).
// t: time on the page, in quarters. Between two notes of the same bar it moves from one to the other;
// after the last note of a bar it moves on to the bar's right edge.
function drawPlayhead(t) {
  const line = $('#playhead');
  const i = cursorIdx, a = stopAt[i];
  if (!a) { line.hidden = true; return; }
  const pageMeasures = isWritten() ? written.measures : song.measures;
  // a multi-bar rest ("17") is drawn as one box, on its first bar; the bars after it have none.
  // The line crosses that box evenly over all its bars.
  let k = a.bar;
  while (k > 0 && !boxes[k]) k--;
  let e = k + 1;
  while (e < pageMeasures.length && boxes[e] === null) e++;
  const box = boxes[k];
  if (!box) { line.hidden = true; return; }
  let x0, x1, t0, t1;
  if (e - k > 1 && pageMeasures[k] && pageMeasures[e - 1]) {
    x0 = box.x + 0.08 * box.w; x1 = box.x + box.w;
    t0 = pageMeasures[k].start; t1 = pageMeasures[e - 1].start + pageMeasures[e - 1].len;
  } else {
    const m = pageMeasures[a.bar], b = stopAt[i + 1];
    x0 = a.x; t0 = stops[i];
    if (b && b.bar === a.bar) { x1 = b.x; t1 = stops[i + 1]; }
    else { x1 = box.x + box.w; t1 = m ? m.start + m.len : stops[i] + 1; }
  }
  const f = t1 > t0 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 0;
  const u = 10 * osmd.zoom;
  const x = x0 + f * (x1 - x0), y = box.y + 1.5 * u;
  Object.assign(line.style, { transform: `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`, height: 7 * u + 'px' });
  line.hidden = false;
}
// the bar a played bar belongs to on the page (its % bar if it has one), for labels and scrolling
function pageBar(i) { return isWritten() && written.sim[i] >= 0 ? written.sim[i] : displayBar(i); }

// bar on screen → played bar: its first appearance from `after` on (a written bar can be played
// several times). A % bar matches the bars played under it.
function playedBar(d, after) {
  if (!isWritten()) return d;
  const at = i => written.sim[i] === d || (written.sim[i] < 0 && written.map[i] === d);
  const n = written.map.length;
  for (let i = after || 0; i < n; i++) if (at(i)) return i;
  for (let i = 0; i < n; i++) if (at(i)) return i;
  return -1;
}

$('#viewBtn').onclick = async () => {
  stop();
  view = isWritten() ? 'full' : 'written';
  store.set('view', view);
  $('#loading').hidden = false;
  await new Promise(r => setTimeout(r, 30));
  await loadView();
  showPosition(playFrom);
  scrollToBar(measureAt(playFrom));
  $('#loading').hidden = true;
};

function render() {
  osmd.zoom = zoom;
  osmd.render();
  // every cursor position and its time, so the cursor can follow the audio, and where its note is
  // (for the gliding line). The cursor is hidden while walking: moving a visible cursor redraws it
  // at every step, which takes most of a second on a phone for a long score.
  const unit = 10 * osmd.zoom, cur = osmd.cursor, sheet = osmd.GraphicSheet;
  stops = [];
  stopAt = [];
  cur.hide();
  cur.reset();
  const it = cur.Iterator;
  while (!it.EndReached) {
    stops.push(it.currentTimeStamp.RealValue * 4);
    stopAt.push({ x: sheet.calculateXPositionFromTimestamp(it.currentTimeStamp)[0] * unit, bar: it.CurrentMeasureIndex });
    cur.next();
  }
  cur.reset();
  cur.show();
  cursorIdx = 0;
  // bar boxes, for tapping bars and drawing the loop
  boxes = osmd.GraphicSheet.MeasureList.map(staves => {
    const g = staves.find(Boolean);
    if (!g) return null;
    const p = g.PositionAndShape, a = p.AbsolutePosition;
    return { x: a.x * unit, y: (a.y - 3) * unit, w: p.Size.width * unit, h: 10 * unit };   // staff ± margin
  });
  drawLoop();
  drawSimiles();
}

// The %-repeat sign (slash between two dots) inside each % bar, with the count above the staff.
let simText = {}, shownBar = -1;        // % counters by written bar; bar the guides were drawn for

function drawSimiles() {
  const svg = $('#marks');
  svg.innerHTML = '';
  simText = {};
  shownBar = -1;
  const score = $('#score svg');
  if (score) { svg.setAttribute('width', score.getAttribute('width')); svg.setAttribute('height', score.getAttribute('height')); }
  if (!isWritten()) return;
  const u = 10 * osmd.zoom;                 // one staff space
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; };
  for (const [i, { n, below }] of Object.entries(written.similes)) {
    const b = boxes[i];
    if (!b) continue;
    const cx = b.x + b.w / 2, top = b.y + 3 * u, cy = top + 2 * u;     // staff top, middle line
    el('line', { x1: cx - 1.3 * u, y1: cy + 1.6 * u, x2: cx + 1.3 * u, y2: cy - 1.6 * u,
                 stroke: '#000', 'stroke-width': 0.55 * u, 'stroke-linecap': 'butt' });
    el('circle', { cx: cx - 1.25 * u, cy: cy - 0.85 * u, r: 0.42 * u, fill: '#000' });
    el('circle', { cx: cx + 1.25 * u, cy: cy + 0.85 * u, r: 0.42 * u, fill: '#000' });
    // the count goes above the staff, or below it when the bar already has text above
    const ty = below ? top + 4 * u + 2.6 * u : top - 0.9 * u;
    const t = el('text', { x: cx, y: ty, 'text-anchor': 'middle', 'font-size': 2.3 * u,
                           'font-weight': 'bold', 'font-family': 'serif', fill: '#000' });
    t.textContent = n;
    simText[i] = { t, n };
  }
}

// ---------------------------------------------------------------- guides while playing

// Called when the playback enters played bar i: % counters show how many repetitions of the
// pattern are done ("k/n"), and from 2 bars before a jump (repeat, ending, D.S., coda, end of the loop) a green arrow
// points from the jump bar to where the music continues.
const JUMP_WARNING_BARS = 2;

function nextBar(i) {
  const j = loop && i === loop.to ? loop.from : i + 1;
  return j < song.measures.length ? j : -1;
}

function isJump(i, j) {
  if (isWritten() && written.sim[i] >= 0 && written.sim[i] === written.sim[j]) return false;   // inside a % bar
  return pageBar(j) !== pageBar(i) + 1;
}

function guides(i) {
  if (i === shownBar) return;
  shownBar = i;
  for (const { t, n } of Object.values(simText)) t.textContent = n;
  for (const id of ['#jump', '#simNow']) { const old = $(id); if (old) old.remove(); }
  if (i < 0) return;
  if (isWritten()) {
    const s = written.sim[i];
    if (s >= 0 && simText[s]) {
      // "% 6" = 6 more compases repeating the pattern before it (one bar, or two when the groove
      // alternates two). The counter shows which of those compases is playing: 1/6 … 6/6.
      let start = i;
      while (start > 0 && written.sim[start - 1] === s) start--;
      const count = `${i - start + 1}/${simText[s].n}`;
      simText[s].t.textContent = count;
      // the same count under the bar the cursor is in (the bar being repeated)
      const b = boxes[written.map[i]];
      if (b) {
        // a small badge just under the staff, readable over stems and beams
        const u = 10 * osmd.zoom, NS = 'http://www.w3.org/2000/svg';
        const g = document.createElementNS(NS, 'g');
        g.id = 'simNow';
        const mk = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); g.appendChild(e); return e; };
        const cx = b.x + b.w / 2, cy = b.y + 10.2 * u, w = (count.length * 1.05 + 1) * u, h = 2.5 * u;
        mk('rect', { x: cx - w / 2, y: cy - h / 2, width: w, height: h, rx: 0.6 * u, fill: '#fff',
                     stroke: '#c4471c', 'stroke-width': 0.2 * u });
        mk('text', { x: cx, y: cy + 0.7 * u, 'text-anchor': 'middle', 'font-size': 1.9 * u, 'font-weight': 'bold',
                     'font-family': 'serif', fill: '#c4471c' }).textContent = count;
        $('#marks').appendChild(g);
      }
    }
  }
  for (let ahead = 0, cur = i; ahead <= JUMP_WARNING_BARS; ahead++) {
    const nxt = nextBar(cur);
    if (nxt < 0) break;
    if (isJump(cur, nxt)) { drawJump(pageBar(cur), pageBar(nxt), ahead === 0); break; }
    cur = nxt;
  }
}

function drawJump(from, to, now) {
  const A = boxes[from], B = boxes[to];
  if (!A || !B) return;
  const u = 10 * osmd.zoom, NS = 'http://www.w3.org/2000/svg', green = '#16a34a';
  const g = document.createElementNS(NS, 'g');
  g.id = 'jump';
  g.setAttribute('opacity', now ? 1 : 0.55);       // faded while it is still coming, solid in the jump bar
  const add = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); g.appendChild(e); return e; };
  // outline the bar it jumps to
  add('rect', { x: B.x - 0.3 * u, y: B.y + 1.5 * u, width: B.w + 0.6 * u, height: 7 * u, rx: 0.8 * u,
                fill: 'rgba(22,163,74,.08)', stroke: green, 'stroke-width': 0.3 * u });
  // a curve from the end of this bar, over the staff, to the start of that bar
  const x1 = A.x + A.w - 0.6 * u, y1 = A.y + 2 * u, x2 = B.x + 0.8 * u, y2 = B.y + 2 * u;
  const lift = Math.max(5 * u, Math.min(14 * u, Math.abs(x2 - x1) / 4 + Math.abs(y2 - y1) / 6));
  const c1x = x1 + 3 * u, c1y = Math.min(y1, y2) - lift, c2x = x2 - 3 * u, c2y = Math.min(y1, y2) - lift;
  add('path', { d: `M${x1},${y1} C${c1x},${c1y} ${c2x},${c2y} ${x2},${y2}`, fill: 'none', stroke: green,
                'stroke-width': 0.3 * u, 'stroke-linecap': 'round' });
  // arrow head along the curve's last direction
  const ang = Math.atan2(y2 - c2y, x2 - c2x), L = 1.4 * u, W = 0.55;
  add('path', { d: `M${x2},${y2} L${x2 - L * Math.cos(ang - W)},${y2 - L * Math.sin(ang - W)} `
                 + `L${x2 - L * Math.cos(ang + W)},${y2 - L * Math.sin(ang + W)} Z`, fill: green });
  $('#marks').appendChild(g);
}

function moveCursorTo(i) {
  i = Math.max(0, Math.min(i, stops.length - 1));
  if (i === cursorIdx) return;
  const far = i < cursorIdx || i - cursorIdx > 1;     // a jump: walk with the cursor hidden (fast)
  if (far) osmd.cursor.hide();
  if (i < cursorIdx) { osmd.cursor.reset(); cursorIdx = 0; }
  while (cursorIdx < i) { osmd.cursor.next(); cursorIdx++; }
  if (far) osmd.cursor.show();
  paintNotes();
}

// The notes under the cursor turn red while playing (if "Red" is on).
let redNotes = [];
function paintNotes() {
  for (const g of redNotes) g.classList.remove('playing-note');
  redNotes = [];
  if (!playing || !shows.red) return;
  for (const gn of osmd.cursor.GNotesUnderCursor()) {
    const g = gn.getSVGGElement && gn.getSVGGElement();
    if (g) { g.classList.add('playing-note'); redNotes.push(g); }
  }
}

function moveCursorToTime(t) {
  let i = 0;
  while (i + 1 < stops.length && stops[i + 1] <= t + 1e-6) i++;
  moveCursorTo(i);
}

// ---------------------------------------------------------------- sections and loops

function buildSections() {
  const box = $('#sections');
  box.innerHTML = '';
  const add = (text, from, to) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.dataset.from = from ?? '';
    b.dataset.to = to ?? '';
    b.onclick = () => setLoop(from === null ? null : { from, to });
    box.appendChild(b);
  };
  add(t('Whole song'), null, null);
  const starts = song.measures.map((m, i) => m.label ? i : -1).filter(i => i >= 0);
  starts.forEach((s, k) => {
    const to = k + 1 < starts.length ? starts[k + 1] - 1 : song.measures.length - 1;
    add(song.measures[s].label, s, to);
  });
  markChips();
}

function markChips() {
  document.querySelectorAll('#sections button').forEach(b => {
    const on = loop ? (+b.dataset.from === loop.from && +b.dataset.to === loop.to && b.dataset.from !== '')
      : b.dataset.from === '';
    b.classList.toggle('on', on);
  });
}

function setLoop(l) {
  const was = playing;
  stop();
  loop = l;
  saveSong();
  playFrom = loop ? loopRange()[0] : 0;
  showPosition(playFrom);
  scrollToBar(measureAt(playFrom));
  drawLoop();
  markChips();
  if (was) play();
}

function drawLoop() {
  const ov = $('#overlay');
  ov.innerHTML = '';
  $('#clearLoop').hidden = !loop;
  const n = loop ? loop.to - loop.from + 1 : 0;
  $('#loopInfo').textContent = !loop ? ''
    : t('Loop: bars {from}–{to}', { from: pageBar(loop.from) + 1, to: pageBar(loop.to) + 1 }) + (isWritten() ? ' ' + t('({n} played)', { n }) : '');
  if (!loop) return;
  const shown = new Set();
  for (let i = loop.from; i <= loop.to; i++) {
    if (isWritten() && written.sim[i] >= 0) shown.add(written.sim[i]);   // the % bar, not its model
    else shown.add(displayBar(i));
  }
  for (const i of shown) {
    const b = boxes[i];
    if (!b) continue;
    const d = document.createElement('div');
    Object.assign(d.style, { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' });
    ov.appendChild(d);
  }
}

function scrollToBar(i) {          // i: played bar
  const b = boxes[pageBar(i)];
  if (b) $('#scoreWrap').scrollTo({ top: Math.max(0, b.y - 40), behavior: 'smooth' });
}

function barAtPoint(ev) {
  const r = $('#score').getBoundingClientRect();
  const x = ev.clientX - r.left, y = ev.clientY - r.top;
  return boxes.findIndex(b => b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
}

$('#setLoop').onclick = () => {
  if (selecting) { selecting = null; showHint(''); $('#setLoop').classList.remove('on'); return; }
  stop();
  selecting = 'start';
  $('#setLoop').classList.add('on');
  showHint(t('Tap the FIRST bar of the loop'));
};

$('#score').addEventListener('click', ev => {
  const d = barAtPoint(ev);
  if (d < 0) return;
  if (selecting === 'start') {
    const i = playedBar(d, measureAt(playFrom));
    selStart = i;
    selecting = 'end';
    loop = { from: i, to: i };
    drawLoop();
    showHint(t('Now tap the LAST bar of the loop'));
  } else if (selecting === 'end') {
    let i = playedBar(d, selStart);
    // a "% 7" bar stands for 7 played bars: the loop ends after the last of them
    while (isWritten() && written.sim[i] === d && i + 1 < written.map.length && written.sim[i + 1] === d) i++;
    selecting = null;
    $('#setLoop').classList.remove('on');
    showHint('');
    setLoop({ from: Math.min(selStart, i), to: Math.max(selStart, i) });
  } else if (!playing) {
    startAtBar(d);
  }
});

// Start from bar d on screen (tap or Go to); a bar outside the loop turns the loop off.
function startAtBar(d) {
  const [a, b] = loopRange();
  let i = playedBar(d, measureAt(a));
  if (i < 0) return false;
  if (loop && (song.measures[i].start < a || song.measures[i].start >= b)) {
    loop = null;
    saveSong();
    drawLoop();
    markChips();
    i = playedBar(d, 0);
  }
  playFrom = song.measures[i].start;
  showPosition(playFrom);
  return true;
}

// Go to: type a bar number (as printed on the score in this view) and tap ✓ (Enter). Then the box
// closes and the cursor goes there; a number that is not a bar of the song shows "Compass not found"
// and the box stays open to correct it. Tapping away cancels.
function closeGoto() {
  $('#gotoBox').hidden = true;
  $('#gotoNum').blur();
}
function gotoBar(n) {
  const was = playing;
  stop();
  if (!startAtBar(n - 1)) return;
  scrollToBar(measureAt(playFrom));
  if (was) play();
}
$('#gotoBtn').onclick = () => {
  const box = $('#gotoBox');
  if (!box.hidden) { closeGoto(); return; }
  $('#gotoNum').value = '';
  $('#gotoRange').textContent = `1–${boxes.length}`;
  box.hidden = false;
  $('#gotoNum').focus();
};
$('#gotoNum').addEventListener('input', e => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);   // digits only
});
let gotoHintTimer = 0;
function acceptGoto() {
  const el = $('#gotoNum'), v = el.value;
  if (!v) { closeGoto(); return; }
  const n = parseInt(v, 10);
  if (!(n >= 1 && n <= boxes.length) || !boxes[n - 1]) {
    showHint(t('Compass not found'));
    clearTimeout(gotoHintTimer);
    gotoHintTimer = setTimeout(() => showHint(''), 2000);
    el.select();
    return;
  }
  closeGoto();
  gotoBar(n);
}
$('#gotoNum').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); acceptGoto(); } });
$('#gotoNum').addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== $('#gotoNum')) $('#gotoBox').hidden = true; }, 150); });

function showHint(text) {
  $('#hint').textContent = text;
  $('#hint').hidden = !text;
}

$('#clearLoop').onclick = () => setLoop(null);

// ---------------------------------------------------------------- transport

// Elapsed quarters since play() → position in the song (count-in first, then loop laps).
function laps(e0, e1, fn) {
  const cq = countInLen();
  const [a, b] = loopRange();
  if (e0 < cq) {                                  // count-in clicks
    const m = song.measures[measureAt(playFrom)];
    const step = 4 / m.beatType * (m.beatType === 8 && m.beats % 3 === 0 ? 3 : 1);
    for (let q = 0; q < cq - 1e-9; q += step) if (q >= e0 && q < e1) fn(null, q, 37);
  }
  let lapStart = cq, from = playFrom;
  while (lapStart < e1) {
    const lapLen = b - from;
    if (lapLen <= 0) break;
    if (lapStart + lapLen > e0) {
      for (const ev of song.events) {
        // grace notes sit just before their main note, so the window is shifted by a hair
        if (ev.t < from - 0.07 || ev.t >= b - 0.07) continue;
        const e = lapStart + (ev.t - from);
        if (e >= e0 && e < e1) fn(ev, e);
      }
      metroTicks(from, b, (t, strong) => {
        const e = lapStart + (t - from);
        if (e >= e0 && e < e1) fn(null, e, strong ? 'M' : 'm');
      });
    }
    lapStart += lapLen;
    if (!loop) break;
    from = a;
  }
}

function songPos(e) {
  const cq = countInLen();
  if (e < cq) return null;
  const [a, b] = loopRange();
  let p = playFrom + (e - cq);
  if (loop && p >= b) p = a + ((p - b) % (b - a));
  return p;
}

// With the recording, its clock leads: chart sounds and count-in clicks are scheduled from it.
function scheduleRec() {
  if (!recWrap()) return;
  const r = rec.band.currentTime, now = ac.currentTime, rate = rec.band.playbackRate;
  const horizon = r + 0.25 * rate;
  const at = x => now + (x - r) / rate;
  for (const c of rec.clicks) if (c >= recScheduled && c < horizon && c >= r - 0.02) hit(37, 70, at(c));
  if (mix.chart > 0) {
    for (const ev of song.events) {
      const x = posToRec(ev.t);
      if (x >= recScheduled && x < horizon && x >= r - 0.02) hit(ev.gm, ev.vel, at(x));
    }
  }
  if (metro.on) {
    const lo = Math.max(recScheduled, r - 0.02);
    const pa = recToPos(lo), pb = recToPos(horizon);
    metroTicks(pa === null ? 0 : pa - 0.01, pb === null ? 0 : pb + 0.01, (t, strong) => {
      const x = posToRec(t);
      if (x >= lo && x < horizon) tick(strong, at(x));
    });
  }
  recScheduled = Math.max(recScheduled, horizon);
}

function schedule() {
  const now = ac.currentTime;
  const horizon = now + 0.2;
  const e0 = (scheduledTo - startTime) / spq(), e1 = (horizon - startTime) / spq();
  laps(e0, e1, (ev, e, click) => {
    const when = startTime + e * spq();
    if (ev) hit(ev.gm, ev.vel, when);
    else if (click === 'M' || click === 'm') tick(click === 'M', when);
    else hit(click, 70, when);
  });
  scheduledTo = horizon;
  if (!loop) {
    const endE = countInLen() + (song.end - playFrom);
    if ((now - startTime) / spq() > endE + 1) { stop(); playFrom = 0; showPosition(0); }
  }
}

// The drums follow the band. The two players drift apart a little, and on a phone their clocks
// only move in steps of tens of ms, so the gap is averaged and the drums are nudged back by
// playing them 2% faster or slower. Jumping the drums (a seek) is heard as a glitch and lands
// late on a phone, so it is kept for a big gap only (a stall).
const drift = { avg: 0, n: 0, until: 0 };
function resetDrift(wait) {
  drift.avg = 0; drift.n = 0; drift.until = performance.now() + wait;
  if (rec) rec.drums.playbackRate = rec.band.playbackRate;
}
function keepTogether() {
  const b = rec.band, d = rec.drums;
  if (b === d || b.paused || b.seeking || d.seeking || performance.now() < drift.until) return;
  const gap = d.currentTime - b.currentTime;
  if (Math.abs(gap) > 0.3) {
    d.currentTime = b.currentTime;
    resetDrift(1000);
    return;
  }
  drift.avg += (gap - drift.avg) * 0.03;
  if (++drift.n < 30) return;
  let f;
  if (drift.avg > 0.03) f = 0.98;                     // drums ahead: slow them down
  else if (drift.avg < -0.03) f = 1.02;               // drums behind: speed them up
  else if (Math.abs(drift.avg) < 0.01) f = 1;         // together again
  else return;                                        // in between: keep the current nudge
  const want = b.playbackRate * f;
  if (d.playbackRate !== want) d.playbackRate = want;
}

// Keeps the two tracks together, jumps back at the end of the loop, stops at the end of the song.
// Called by the scheduler and every frame; false once it has stopped.
function recWrap() {
  const b = rec.band, d = rec.drums;
  keepTogether();
  const [la, lb] = loopRange();
  if (loop && b.currentTime >= posToRec(lb)) {
    const r = posToRec(la);
    b.currentTime = d.currentTime = r;
    resetDrift(500);
    recScheduled = r;
    rec.clicks = [];
  } else if (!loop && (b.ended || b.currentTime >= rec.bars[rec.bars.length - 1] + 1.5)) {
    stop(); playFrom = 0; showPosition(0); return false;
  }
  return true;
}

// The browsers update their audio clocks in steps (every few tens of ms on phones; the recording's
// clock even less often). For drawing, the time runs on with the screen's own clock and is pulled
// gently towards the audio clock, so the line glides instead of ticking.
const glide = { v: null, t: 0 };
function smoothClock(raw, rate) {
  const now = performance.now() / 1000;
  if (glide.v === null) { glide.v = raw; glide.t = now; return raw; }
  let v = glide.v + (now - glide.t) * rate;
  const err = raw - v;
  if (Math.abs(err) > 0.25 * Math.max(rate, 1)) v = raw;   // a jump (loop, seek) or a stall: follow it
  else v = Math.max(glide.v, v + err * 0.1);                // never backwards in small steps
  glide.v = v; glide.t = now;
  return v;
}

// the time being heard now, from the audio output's own timestamp when the browser gives one
function audioNow() {
  const ts = ac.getOutputTimestamp ? ac.getOutputTimestamp() : null;
  if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
    return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
  }
  return ac.currentTime;
}

function frameRec() {
  if (!recWrap()) return;
  const b = rec.band;
  const p = recToPos(smoothClock(recHeard(), b.playbackRate));
  if (p !== null) { showPosition(Math.min(p, song.end - 1e-6)); guides(measureAt(Math.min(p, song.end - 1e-6))); }
  raf = requestAnimationFrame(frame);
}

function frame() {
  if (!playing) return;
  if (usingRec()) return frameRec();
  const p = songPos((smoothClock(audioNow(), 1) - startTime) / spq());
  if (p !== null) { showPosition(p); guides(measureAt(p)); }
  raf = requestAnimationFrame(frame);
}

async function play() {
  await initAudio();
  if (selecting) return;
  const [a, b] = loopRange();
  if (playFrom < a || playFrom >= b) playFrom = a;
  playing = true;
  glide.v = null;
  if (usingRec()) {
    // start one bar early when counting in: the recording's previous bar plays under the clicks
    const r0 = posToRec(playFrom), i = measureAt(playFrom), m = song.measures[i];
    const barLen = i > 0 ? rec.bars[i] - rec.bars[i - 1] : rec.bars[1] - rec.bars[0];
    const lead = countIn ? Math.min(barLen, r0) : 0;
    const beats = m.beatType === 8 && m.beats % 3 === 0 ? m.beats / 3 : m.beats;
    rec.clicks = countIn ? Array.from({ length: beats }, (_, k) => r0 - lead + k * barLen / beats).filter(c => c >= 0) : [];
    for (const a of [rec.band, rec.drums]) { a.playbackRate = speed; a.currentTime = r0 - lead; }
    resetDrift(300);
    recScheduled = r0 - lead;
    recGraph();
    applyMix();
    await Promise.all([...new Set([rec.band, rec.drums])].map(a => a.play()));
    recTimer = setInterval(scheduleRec, 25);
  } else {
    startTime = ac.currentTime + 0.1;
    scheduledTo = startTime;
    timer = setInterval(schedule, 25);
    schedule();
  }
  showPosition(playFrom);
  paintNotes();
  raf = requestAnimationFrame(frame);
  $('#play').textContent = t('❚❚ Pause');
  setFocus(true);
}

function stop() {
  if (!playing) return;
  let p = ac ? songPos((ac.currentTime - startTime) / spq()) : null;
  if (usingRec()) {
    p = recToPos(recHeard());
    if (p === null || p >= song.end) p = playFrom;
    rec.band.pause(); rec.drums.pause();
  }
  playing = false;
  clearInterval(timer);
  clearInterval(recTimer);
  cancelAnimationFrame(raf);
  if (master) {                       // silence what was already scheduled
    master.disconnect();
    master = ac.createGain();
    master.gain.value = 0.9;
    master.connect(ac.destination);
  }
  if (p !== null && song) {           // resume from the start of the bar where we stopped
    const m = song.measures[measureAt(p)];
    playFrom = m.start;
    showPosition(playFrom);         // cursor and line back to where Play will start
  }
  $('#play').textContent = t('▶ Play');
  guides(-1);
  paintNotes();
  setFocus(false);
}

// Fullscreen while playing: only the score and a pause button; the phone's bars hide too.
function setFocus(on) {
  document.body.classList.toggle('focus', on);
  if (native && native.setFullscreen) native.setFullscreen(on);
}
$('#focusPause').onclick = () => stop();

$('#play').onclick = () => (playing ? stop() : play());
$('#toStart').onclick = () => {
  const was = playing;
  stop();
  playFrom = loopRange()[0];
  showPosition(playFrom);
  scrollToBar(measureAt(playFrom));
  if (was) play();
};

$('#speed').oninput = e => {
  const was = playing;
  if (was) stop();
  setBpm(+e.target.value);
  saveSong();
  if (was) play();
};

// the slider runs from 40 bpm to half again the written tempo (at least 200)
function setBpm(bpm) {
  const el = $('#speed');
  el.min = 40;
  el.max = Math.max(200, Math.round(song.tempo * 1.5));
  bpm = Math.max(+el.min, Math.min(+el.max, bpm));
  el.value = bpm;
  speed = bpm / song.tempo;
  $('#speedOut').textContent = bpm + ' bpm';
}
$('#countIn').onchange = e => { countIn = e.target.checked; };
$('#metroOn').checked = metro.on;
$('#metroSub').value = metro.sub;
$('#metroSub').disabled = !metro.on;
const setMetro = () => {
  metro = { on: $('#metroOn').checked, sub: +$('#metroSub').value };
  $('#metroSub').disabled = !metro.on;
  store.set('metro', metro);
};
$('#metroOn').onchange = setMetro;
$('#metroSub').onchange = setMetro;

// Show or hide the note box (jumps note by note) and the gliding line; remembered for all songs.
const shows = Object.assign({ box: true, line: true, red: true }, store.get('shows', {}));
function applyShows() {
  $('#showBox').checked = shows.box;
  $('#showLine').checked = shows.line;
  $('#showRed').checked = shows.red;
  document.body.classList.toggle('no-box', !shows.box);
  document.body.classList.toggle('no-line', !shows.line);
}
$('#showBox').onchange = e => { shows.box = e.target.checked; store.set('shows', shows); applyShows(); };
$('#showLine').onchange = e => { shows.line = e.target.checked; store.set('shows', shows); applyShows(); };
$('#showRed').onchange = e => { shows.red = e.target.checked; store.set('shows', shows); paintNotes(); };
applyShows();

$('#useRec').onchange = e => {
  const was = playing;
  if (was) stop();
  useRec = e.target.checked;
  showMixer();
  saveSong();
  if (was) play();
};
for (const k of ['band', 'drums', 'chart']) {
  $('#mix_' + k).oninput = e => {
    mix[k] = e.target.value / 100;
    e.target.style.setProperty('--v', e.target.value + '%');
    applyMix(); saveSong();
  };
}

// − / +: the score is scaled at once, and drawn again at the new size when the taps stop
// (drawing takes up to 2 s on a phone in the Full view).
let zoomTimer = 0;
const zoomLayers = ['#score', '#overlay', '#marks'];
function rezoom(f) {
  if (!osmd) return;
  zoom = Math.max(0.4, Math.min(1.6, zoom * f));
  store.set('zoom', zoom);
  const k = zoom / osmd.zoom;
  for (const id of zoomLayers) Object.assign($(id).style, { transformOrigin: '0 0', transform: `scale(${k})` });
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(async () => {
    $('#loading').hidden = false;
    await new Promise(r => setTimeout(r, 30));
    const wrap = $('#scoreWrap'), frac = wrap.scrollTop / Math.max(1, wrap.scrollHeight);
    const t = stops[cursorIdx] || 0;
    for (const id of zoomLayers) $(id).style.transform = '';
    render();
    if (playing) moveCursorToTime(t); else showPosition(playFrom);
    wrap.scrollTop = frac * wrap.scrollHeight;
    $('#loading').hidden = true;
  }, 450);
}
$('#zoomIn').onclick = () => rezoom(1.15);

// ---------------------------------------------------------------- PDF
// The score exactly as on screen (Written or Full view, current size), cut into A4 pages between
// systems so no line of music is split. The phone hands it to Android's print service ("Save as
// PDF" or a printer); the laptop opens Chrome's print window.
async function makePdf() {
  if (!osmd || !song) return;
  stop();
  if ($('#score').style.transform) {                 // a zoom still waiting to be drawn: draw it now
    clearTimeout(zoomTimer);
    for (const id of zoomLayers) $(id).style.transform = '';
    render();
    showPosition(playFrom);
  }
  const svg = $('#score svg');
  if (!svg) return;
  const u = 10 * osmd.zoom;
  const W = parseFloat(svg.getAttribute('width')) || svg.getBoundingClientRect().width;
  const total = parseFloat(svg.getAttribute('height')) || svg.getBoundingClientRect().height;
  const printW = 190 / 25.4 * 96, printH = 277 / 25.4 * 96;   // A4 inside 10 mm margins, in CSS px
  const pz = printW / W;
  const pageH = printH / pz * 0.985;                          // a hair short, against rounding
  // where each system starts (with room for the texts above it), and where it ends
  const tops = [...new Set(boxes.filter(Boolean).map(b => Math.max(0, Math.round(b.y - 2.5 * u))))].sort((a, b) => a - b);
  const ends = tops.slice(1).concat([total]);
  const titleH = 7 * u, footH = 2 * u;
  const pages = [];
  let start = 0, room = pageH - titleH - footH;
  for (let i = 0; i < tops.length; i++) {
    if (ends[i] - start > room && tops[i] > start) {
      pages.push([start, tops[i]]);
      start = tops[i];
      room = pageH - footH;
    }
  }
  pages.push([start, total]);

  const marks = $('#marks').cloneNode(true);
  marks.querySelectorAll('#jump, #simNow').forEach(e => e.remove());
  const score = svg.cloneNode(true);
  score.querySelectorAll('.playing-note').forEach(e => e.classList.remove('playing-note'));
  const composer = (new DOMParser().parseFromString(songXml, 'application/xml')
    .querySelector('creator[type="composer"]') || {}).textContent || '';

  let area = $('#printArea');
  if (area) area.remove();
  area = document.createElement('div');
  area.id = 'printArea';
  area.style.setProperty('--pz', pz);
  pages.forEach(([a, b], k) => {
    const page = document.createElement('div');
    page.className = 'page';
    Object.assign(page.style, { width: W + 'px', height: pageH + 'px' });
    if (k === 0) {
      const t = document.createElement('div');
      t.className = 'ptitle';
      Object.assign(t.style, { height: titleH + 'px', fontSize: 1.6 * u + 'px' });
      t.innerHTML = `<b style="font-size:${2.6 * u}px">${song.title || ''}</b>${composer}`;
      page.appendChild(t);
    }
    const clip = document.createElement('div');
    clip.className = 'clip';
    clip.style.height = (b - a) + 'px';
    for (const src of [score, marks]) {
      const c = src.cloneNode(true);
      c.removeAttribute('id');
      c.style.top = -a + 'px';
      clip.appendChild(c);
    }
    page.appendChild(clip);
    const foot = document.createElement('div');
    foot.className = 'pfoot';
    foot.textContent = `${song.title || ''} · ${k + 1}/${pages.length}`;
    page.appendChild(foot);
    area.appendChild(page);
  });
  document.body.appendChild(area);
  await new Promise(r => setTimeout(r, 50));
  const name = (song.title || 'score').replace(/[\\/:*?"<>|]+/g, '');
  if (native && native.print) native.print(name);
  else { const old = document.title; document.title = name; window.print(); document.title = old; }
}
$('#pdfBtn').onclick = () => makePdf();
$('#zoomOut').onclick = () => rezoom(1 / 1.15);

let resizeTimer = 0, lastWidth = innerWidth;
window.addEventListener('resize', () => {
  if (innerWidth === lastWidth) return;      // fullscreen only changes the height: no re-layout
  lastWidth = innerWidth;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (song && !$('#playerView').hidden) rezoom(1); }, 300);
});

$('#back').onclick = showList;
// Android back button: native code calls this; returns true when handled here
window.handleBack = () => {
  if (!$('#playerView').hidden) { showList(); return true; }
  return false;
};
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });

// Keyboard (laptop): Space play/pause, Esc stop, Home back to the start of the loop.
document.addEventListener('keydown', e => {
  if ($('#playerView').hidden || e.target.tagName === 'INPUT') return;
  if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
  if (e.code === 'Space') { e.preventDefault(); if (playing) stop(); else play(); }
  else if (e.code === 'Escape') { if (playing) stop(); }
  else if (e.code === 'Home') { e.preventDefault(); $('#toStart').click(); }
});
// leaving fullscreen with the keyboard (Esc/F11) also pauses, so the controls come back
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && playing) stop(); });

showList();
