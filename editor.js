// Drum Charts: bar editor. Loaded after app.js and uses its globals (song, written, osmd, boxes …).
//
// A bar is edited as a grid: 16 columns (4 beats × 4 sixteenths) × one row per instrument. The grid is
// turned into drumchart tokens ("H+S8 H8 …", the song.json format) and from those into MusicXML,
// with the same rules as tools/drumchart.py (rests only where nothing is struck, beams per beat).
// Edits are kept on the device per song ("edits:<file name>" → { written bar index: {hands, kick} })
// and laid over the file each time it opens (applyEdits), in both the as-written score and every
// played copy of that bar. The file itself is never changed; "Share changes" sends the edits as a
// small .edits.json that tools/applyedits.py writes into song.json on the laptop.

const ED = (() => {
  // code: [GM note, display step, octave, notehead]   (as DRUMS in drumchart.py)
  const KIT = {
    K: [36, 'F', 4, null], S: [38, 'C', 5, null], X: [37, 'C', 5, 'x'], H: [42, 'G', 5, 'x'],
    O: [46, 'G', 5, 'x'], P: [44, 'D', 4, 'x'], R: [51, 'F', 5, 'x'], B: [53, 'F', 5, 'diamond'],
    C: [49, 'A', 5, 'circle-x'], T: [50, 'E', 5, null], M: [47, 'D', 5, null], F: [43, 'A', 4, null],
  };
  const ROWS = [['C', 'Crash'], ['R', 'Ride'], ['B', 'Bell'], ['O', 'Open HH'], ['H', 'Hi-hat'], ['T', 'Tom 1'],
    ['M', 'Tom 2'], ['S', 'Snare'], ['X', 'Stick'], ['F', 'Floor'], ['K', 'Kick'], ['P', 'HH foot']];
  const FEET = new Set(['K', 'P']);
  const ORDER = 'CRBOHTMXSFKP';                     // order of codes inside a chord token
  const CODE_OF_GM = Object.fromEntries(Object.entries(KIT).map(([c, v]) => [v[0], c]));
  const DUR = { 1: '16', 2: '8', 3: '8.', 4: '4', 6: '4.', 8: '2', 12: '2.', 16: '1' };
  const BASE = { 1: 96, 2: 48, 4: 24, 8: 12, 16: 6, 32: 3 };   // in divisions of 24 per quarter
  const TYPE = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd' };
  const BEAMS = { 8: 1, 16: 2, 32: 3 };
  return { KIT, ROWS, FEET, ORDER, CODE_OF_GM, DUR, BASE, TYPE, BEAMS };
})();

const editKey = name => 'edits:' + name;

// ---------------------------------------------------------------- grid <-> tokens

// grid: { hands: Map slot -> Set codes, feet: Map slot -> Set codes, accH: Set slots, accK: Set slots }
const emptyGrid = () => ({ hands: new Map(), feet: new Map(), accH: new Set(), accK: new Set() });

function untilBeat(slot, stop) {
  let n = stop - slot;
  if (slot % 4) n = Math.min(n, 4 - slot % 4);      // off the beat: stay inside this beat
  while (!ED.DUR[n]) n--;
  return n;
}

// one voice -> tokens (as voice_tokens in tools/audio2chart.py, with notes of at most a quarter)
function voiceTokens(events, accents, other, hands) {
  const toks = [], starts = [...events.keys()].sort((a, b) => a - b);
  const others = [...other].sort((a, b) => a - b);
  let slot = 0;
  while (slot < 16) {
    const nxt = starts.find(s => s > slot) ?? 16;
    if (events.has(slot)) {
      const names = [...events.get(slot)].sort((a, b) => ED.ORDER.indexOf(a) - ED.ORDER.indexOf(b));
      // at most a quarter, then gaps: the chart's style ("K4 s8 K8 K4 s4", not "K4. K8 K2")
      const len = Math.min(untilBeat(slot, nxt), 4);
      toks.push(names.join('+') + ED.DUR[len] + (accents.has(slot) ? '>' : ''));
      slot += len;
    } else {
      // hands: a gap stops where the feet play (a rest must not cover them); feet: one spacer
      const stop = hands ? Math.min(others.find(s => s > slot) ?? 16, nxt) : nxt;
      const len = untilBeat(slot, stop);
      toks.push((hands && !other.has(slot) ? 'r' : 's') + ED.DUR[len]);
      slot += len;
    }
  }
  return toks.join(' ');
}

function gridToTokens(g) {
  const handSlots = new Set(g.hands.keys()), footSlots = new Set(g.feet.keys());
  if (!handSlots.size && !footSlots.size) return { hands: 'r1', kick: '' };
  return {
    hands: voiceTokens(g.hands, g.accH, footSlots, true),
    kick: footSlots.size ? voiceTokens(g.feet, g.accK, handSlots, false) : '',
  };
}

function tokensToGrid(t) {
  const g = emptyGrid();
  for (const [line, feet] of [[t.hands, false], [t.kick, true]]) {
    let slot = 0;
    for (const tok of (line || '').split(/\s+/).filter(Boolean)) {
      const m = /^([A-Za-z+]+?)(1|2|4|8|16)(\.?)(>?)$/.exec(tok);
      if (!m) return null;
      const len = 16 / +m[2] * (m[3] ? 1.5 : 1);
      if (m[1] !== 'r' && m[1] !== 's') {
        g[feet ? 'feet' : 'hands'].set(slot, new Set(m[1].split('+')));
        if (m[4]) g[feet ? 'accK' : 'accH'].add(slot);
      }
      slot += len;
    }
  }
  return g;
}

// ---------------------------------------------------------------- MusicXML measure <-> grid

// -> grid, or { problem } when the bar has what the grid cannot show
function measureToGrid(m, divisions, gmById) {
  const g = emptyGrid(), slotLen = divisions / 4;
  let pos = 0, lastStart = 0;
  for (const el of m.children) {
    const tag = el.tagName;
    if (tag === 'backup') { pos -= +el.querySelector('duration').textContent; continue; }
    if (tag === 'forward') { pos += +el.querySelector('duration').textContent; continue; }
    if (tag !== 'note') continue;
    if (el.querySelector('grace')) return { problem: 'flams' };
    if (el.querySelector('time-modification')) return { problem: 'triplets' };
    if (el.querySelector('tremolo')) return { problem: 'buzz rolls' };
    if (el.querySelector('notehead[parentheses="yes"]')) return { problem: 'ghost notes' };
    const chord = !!el.querySelector('chord');
    const start = chord ? lastStart : pos;
    const dEl = el.querySelector('duration');
    const dur = dEl ? +dEl.textContent : 0;
    if (!el.querySelector('rest')) {
      const slot = start / slotLen;
      if (slot !== Math.floor(slot) || slot < 0 || slot >= 16) return { problem: 'notes finer than 16ths' };
      const inst = el.querySelector('instrument');
      const code = ED.CODE_OF_GM[gmById[inst && inst.getAttribute('id')]];
      if (!code) return { problem: 'an instrument the editor does not know' };
      const feet = ED.FEET.has(code);
      const map = feet ? g.feet : g.hands;
      if (!map.has(slot)) map.set(slot, new Set());
      map.get(slot).add(code);
      if (el.querySelector('accent')) (feet ? g.accK : g.accH).add(slot);
    }
    if (!chord) { lastStart = pos; pos += dur; }
  }
  return g;
}

function parseTokens(line) {
  return line.split(/\s+/).filter(Boolean).map(tok => {
    const m = /^([A-Za-z+]+?)(1|2|4|8|16|32)(\.*)(>?)$/.exec(tok);
    let dur = ED.BASE[m[2]], add = dur;
    for (let i = 0; i < m[3].length; i++) { add /= 2; dur += add; }
    const kind = m[1] === 'r' ? 'rest' : m[1] === 's' ? 'gap' : 'note';
    return { kind, codes: kind === 'note' ? m[1].split('+') : [], base: m[2], dots: m[3].length, dur, accent: !!m[4] };
  });
}

function xmlBeams(events, beat) {
  const marks = events.map(() => []), groups = [];
  let cur = [], curBeat = null, pos = 0;
  events.forEach((e, i) => {
    const b = Math.floor(pos / beat), beamable = e.kind === 'note' && ED.BEAMS[e.base];
    if (!beamable || b !== curBeat) { if (cur.length > 1) groups.push(cur); cur = []; }
    if (beamable) { cur.push(i); curBeat = b; } else curBeat = null;
    pos += e.dur;
  });
  if (cur.length > 1) groups.push(cur);
  for (const g of groups) {
    const levels = g.map(i => ED.BEAMS[events[i].base]);
    g.forEach((i, j) => {
      marks[i].push([1, j === 0 ? 'begin' : j === g.length - 1 ? 'end' : 'continue']);
      for (let lv = 2; lv <= levels[j]; lv++) {
        const prev = j > 0 && levels[j - 1] >= lv, nxt = j < g.length - 1 && levels[j + 1] >= lv;
        marks[i].push([lv, prev && nxt ? 'continue' : prev ? 'end' : nxt ? 'begin' : j === 0 ? 'forward hook' : 'backward hook']);
      }
    });
  }
  return marks;
}

function xmlVoice(events, voice, stem, beat, mix) {
  const bm = xmlBeams(events, beat);
  return events.map((e, i) => {
    if (e.kind === 'gap') return `<forward><duration>${e.dur}</duration><voice>${voice}</voice></forward>`;
    const nots = e.accent ? '<notations><articulations><accent placement="above"/></articulations></notations>' : '';
    if (e.kind === 'rest') {
      return `<note><rest/><duration>${e.dur}</duration><voice>${voice}</voice><type>${ED.TYPE[e.base]}</type>` +
        '<dot/>'.repeat(e.dots) + nots + '</note>';
    }
    return e.codes.map((code, k) => {
      const [gm, step, oct, head] = ED.KIT[code];
      const pct = mix && mix[code] !== undefined ? mix[code] : 100;
      const vel = 80 * pct / 100 * (e.accent ? 1.2 : 1);
      let x = pct !== 100 ? `<note dynamics="${(vel / 90 * 100).toFixed(1)}">` : '<note>';
      if (k > 0) x += '<chord/>';
      x += `<unpitched><display-step>${step}</display-step><display-octave>${oct}</display-octave></unpitched>`;
      x += `<duration>${e.dur}</duration><instrument id="P1-I${gm}"/><voice>${voice}</voice>`;
      x += `<type>${ED.TYPE[e.base]}</type>` + '<dot/>'.repeat(e.dots) + `<stem>${stem}</stem>`;
      if (head) x += `<notehead>${head}</notehead>`;
      if (k === 0) x += bm[i].map(([lv, v]) => `<beam number="${lv}">${v}</beam>`).join('') + nots;
      return x + '</note>';
    }).join('');
  }).join('');
}

// lower-voice rests become invisible where the upper voice plays (quiet_rests in drumchart.py)
function quietRests(lower, upper) {
  const onsets = new Set();
  let pos = 0;
  for (const e of upper) { if (e.kind === 'note') onsets.add(pos); pos += e.dur; }
  pos = 0;
  return lower.map(e => { const o = e.kind === 'rest' && onsets.has(pos) ? { ...e, kind: 'gap' } : e; pos += e.dur; return o; });
}

// tokens -> the inside of a <measure> (notes, backup, forward); mix: volume % per code (written-out part only)
function tokensToXml(t, mix, quiet) {
  const beat = 24;
  const hands = parseTokens(t.hands || 'r1');
  let x = xmlVoice(hands, 1, 'up', beat, mix);
  if (t.kick) {
    let kick = parseTokens(t.kick);
    if (quiet) kick = quietRests(kick, hands);
    x += `<backup><duration>96</duration></backup>` + xmlVoice(kick, 2, 'down', beat, mix);
  }
  return x;
}

function replaceMeasureNotes(doc, m, inner) {
  const old = [...m.children].filter(el => ['note', 'backup', 'forward'].includes(el.tagName));
  const anchor = old.length ? old[old.length - 1].nextSibling : null;
  old.forEach(el => el.remove());
  const frag = new DOMParser().parseFromString(`<x>${inner}</x>`, 'application/xml').documentElement;
  for (const n of [...frag.childNodes]) m.insertBefore(doc.importNode(n, true), anchor);
}

// same hits, however they are spelled ("K2 K2" = "K4 s4 K4 s4")
function sameTokens(a, b) {
  const norm = t => { const g = tokensToGrid(t); return g ? gridToTokens(g) : t; };
  const x = norm(a), y = norm(b);
  return (x.hands || '') === (y.hands || '') && (x.kick || '') === (y.kick || '');
}

// ---------------------------------------------------------------- applying edits to a song file

function gmMap(doc) {
  const out = {};
  doc.querySelectorAll('midi-instrument').forEach(mi => {
    const u = mi.querySelector('midi-unpitched');
    if (u) out[mi.getAttribute('id')] = +u.textContent - 1;
  });
  return out;
}

// volume % per drum used in the written-out part (notes carry it as "dynamics")
function mixOf(doc, gmById) {
  const mix = {};
  doc.querySelectorAll('part note[dynamics]').forEach(n => {
    const inst = n.querySelector('instrument');
    const code = ED.CODE_OF_GM[gmById[inst && inst.getAttribute('id')]];
    if (!code || mix[code] !== undefined) return;
    const acc = n.querySelector('accent') ? 1.2 : 1;
    mix[code] = Math.round(+n.getAttribute('dynamics') * 0.9 / 0.8 / acc);
  });
  return mix;
}

function b64utf8(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function measuresOf(doc) { return [...doc.querySelector('part').children].filter(e => e.tagName === 'measure'); }

// Lays the stored edits over the file's MusicXML. An edit the file already has (applied on the laptop
// and copied again) is dropped.
function applyEdits(xml, name) {
  const store_ = store.get(editKey(name), null);
  if (!store_ || !Object.keys(store_.bars || {}).length) return xml;
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const gm = gmMap(doc), mix = mixOf(doc, gm);
    const full = measuresOf(doc);
    const wField = doc.querySelector('miscellaneous-field[name="drumcharts-written"]');
    const mField = doc.querySelector('miscellaneous-field[name="drumcharts-map"]');
    let wdoc = null, wMeasures = null, map = null;
    if (wField && mField) {
      const bin = atob(wField.textContent.trim());
      wdoc = new DOMParser().parseFromString(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))), 'application/xml');
      wMeasures = measuresOf(wdoc);
      map = mField.textContent.split(',').map(e => +e.split('/')[0]);
    }
    let changed = false;
    for (const [key, t] of Object.entries(store_.bars)) {
      const i = +key;
      if (wdoc && store_.mode !== 'played') {
        const wm = wMeasures[i];
        if (!wm) continue;
        const j = map.indexOf(i);
        const now = j >= 0 && full[j] ? measureToGrid(full[j], 24, gm) : { problem: 'none' };
        if (!now.problem && sameTokens(gridToTokens(now), t)) { delete store_.bars[key]; changed = true; continue; }
        replaceMeasureNotes(wdoc, wm, tokensToXml(t, null, false));
        map.forEach((w, j) => { if (w === i && full[j]) replaceMeasureNotes(doc, full[j], tokensToXml(t, mix, true)); });
      } else if (full[i]) {
        const now = measureToGrid(full[i], 24, gm);
        if (!now.problem && sameTokens(gridToTokens(now), t)) { delete store_.bars[key]; changed = true; continue; }
        replaceMeasureNotes(doc, full[i], tokensToXml(t, mix, true));
      }
    }
    if (changed) store.set(editKey(name), store_);
    if (wdoc) wField.textContent = b64utf8(new XMLSerializer().serializeToString(wdoc));
    return new XMLSerializer().serializeToString(doc);
  } catch (e) {
    console.error('edits not applied', e);
    return xml;
  }
}

// ---------------------------------------------------------------- edit mode and the editor screen

let editing = false, edBar = null, edGrid = null, edPreview = null;

const edStore = () => store.get(editKey(openedSong.s.name), { mode: written ? 'written' : 'played', bars: {} });
const edCount = () => Object.keys(edStore().bars).length;

function setEditMode(on) {
  editing = on;
  if (on) stop();
  $('#editBtn').classList.toggle('on', on);
  $('#editBar').hidden = !on;
  updateEditBar();
}

function updateEditBar() {
  const n = openedSong ? edCount() : 0;
  $('#editInfo').textContent = n ? `Tap a bar to edit it · ${n} bar${n > 1 ? 's' : ''} changed` : 'Tap a bar to edit it';
  $('#edShare').hidden = $('#edUndoAll').hidden = !n;
}

// the bar on the page -> what the edit is stored under: the written bar (all its plays), or the played bar
function editTarget(d) {
  if (written) {
    const w = isWritten() ? d : written.map[d];
    if (written.similes[w]) return { problem: 'This is a "% n" bar: edit the bar it repeats.' };
    const plays = written.map.filter(x => x === w).length;
    return { key: w, mode: 'written', label: w + 1, plays };
  }
  return { key: d, mode: 'played', label: d + 1, plays: 1 };
}

// The grid starts from what is PLAYED (the written-out part): a written bar marked "H.H. sim." shows no
// hi-hat on the page but plays one, and the edit must keep it.
function playedMeasure(xml, target) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const ms = measuresOf(doc);
  const j = target.mode === 'written' ? written.map.indexOf(target.key) : target.key;
  return measureToGrid(ms[j], 24, gmMap(doc));
}
function currentGrid(target) {
  const saved = edStore().bars[target.key];
  return saved ? tokensToGrid(saved) : playedMeasure(songXml, target);
}
function originalGrid(target) { return playedMeasure(openedSong.raw, target); }

function openEditor(d) {
  const target = editTarget(d);
  if (target.problem) { flashHint(target.problem); return; }
  const g = currentGrid(target);
  if (!g || g.problem) { flashHint(`Bar ${target.label} has ${g ? g.problem : 'notes'} the grid cannot show: change it on the laptop.`); return; }
  edBar = target;
  edGrid = g;
  $('#edTitle').textContent = `Bar ${target.label}`;
  $('#edPlays').textContent = target.plays > 1 ? `Changes all ${target.plays} times it is played` : '';
  $('#edRestore').hidden = !edStore().bars[target.key];
  $('#editor').hidden = false;
  drawGrid();
  drawPreview();
}

function closeEditor() {
  $('#editor').hidden = true;
  edBar = edGrid = null;
}

function drawGrid() {
  const tbl = $('#edGrid');
  tbl.innerHTML = '';
  const row = (label, cls, cellFn) => {
    const tr = document.createElement('tr');
    tr.className = cls || '';
    const th = document.createElement('th');
    th.textContent = label;
    tr.appendChild(th);
    for (let s = 0; s < 16; s++) {
      const td = document.createElement('td');
      if (s % 4 === 0) td.classList.add('beat');
      cellFn(td, s);
      tr.appendChild(td);
    }
    tbl.appendChild(tr);
  };
  row('', 'count', (td, s) => { td.textContent = s % 4 === 0 ? s / 4 + 1 : ['', 'e', '&', 'a'][s % 4]; });
  row('Accent >', 'acc', (td, s) => cell(td, edGrid.accH.has(s), () => toggleSet(edGrid.accH, s)));
  for (const [code, label] of ED.ROWS) {
    const feet = ED.FEET.has(code);
    if (code === 'K') {
      row('Kick >', 'acc', (td, s) => cell(td, edGrid.accK.has(s), () => toggleSet(edGrid.accK, s)));
    }
    row(label, feet ? 'feet' : '', (td, s) => {
      const map = feet ? edGrid.feet : edGrid.hands;
      cell(td, map.has(s) && map.get(s).has(code), () => {
        if (!map.has(s)) map.set(s, new Set());
        const set = map.get(s);
        if (set.has(code)) set.delete(code); else {
          set.add(code);
          if (code === 'H') set.delete('O');           // a hi-hat is open or closed, not both
          if (code === 'O') set.delete('H');
        }
        if (!set.size) map.delete(s);
      });
    });
  }
}

function cell(td, on, toggle) {
  td.classList.toggle('on', on);
  td.onclick = () => { toggle(); drawGrid(); drawPreview(); };
}
function toggleSet(set, s) { if (set.has(s)) set.delete(s); else set.add(s); }

function drawPreview() {
  // accents only count where something is played
  for (const s of [...edGrid.accH]) if (!edGrid.hands.has(s)) edGrid.accH.delete(s);
  for (const s of [...edGrid.accK]) if (!edGrid.feet.has(s)) edGrid.accK.delete(s);
  const t = gridToTokens(edGrid);
  const doc = new DOMParser().parseFromString(songXml, 'application/xml');
  const partList = new XMLSerializer().serializeToString(doc.querySelector('part-list'));
  const xml = '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0">' + partList +
    '<part id="P1"><measure number="1"><attributes><divisions>24</divisions><key><fifths>0</fifths></key>' +
    '<time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>percussion</sign></clef></attributes>' +
    tokensToXml(t, null, false) + '</measure></part></score-partwise>';
  if (!edPreview) {
    edPreview = new opensheetmusicdisplay.OpenSheetMusicDisplay($('#edPreview'), {
      autoResize: false, backend: 'svg', drawTitle: false, drawComposer: false, drawPartNames: false,
      drawMeasureNumbers: false, pageFormat: 'Endless',
    });
  }
  edPreview.load(xml).then(() => { edPreview.zoom = 0.9; edPreview.render(); }).catch(() => {});
}

// hear the edited bar twice at the song's speed
async function hearBar() {
  await initAudio();
  const keepRec = useRec;
  useRec = false;                    // the chart's own sounds at full volume, even in play-along mode
  const t = gridToTokens(edGrid), q = spq(), t0 = ac.currentTime + 0.1;
  const mix = mixOf(new DOMParser().parseFromString(songXml, 'application/xml'), gmMap(new DOMParser().parseFromString(songXml, 'application/xml')));
  for (let rep = 0; rep < 2; rep++) {
    for (const [mapName, acc] of [['hands', 'accH'], ['feet', 'accK']]) {
      for (const [s, codes] of edGrid[mapName]) {
        for (const c of codes) {
          const vel = 80 * ((mix[c] ?? 100) / 100) * (edGrid[acc].has(s) ? 1.2 : 1);
          hit(ED.KIT[c][0], Math.min(127, vel), t0 + (rep * 16 + s) * q / 4);
        }
      }
    }
  }
  useRec = keepRec;
  return t;
}

async function saveEdit() {
  const st = edStore();
  const t = gridToTokens(edGrid);
  const orig = originalGrid(edBar);
  if (!orig.problem && sameTokens(gridToTokens(orig), t)) delete st.bars[edBar.key];   // back to the original
  else st.bars[edBar.key] = t;
  st.mode = edBar.mode;
  store.set(editKey(openedSong.s.name), st);
  closeEditor();
  await reloadSong();
}

async function restoreBar() {
  const st = edStore();
  delete st.bars[edBar.key];
  store.set(editKey(openedSong.s.name), st);
  closeEditor();
  await reloadSong();
}

async function undoAll() {
  if (!confirm('Undo all the changes made to this song in the app?')) return;
  store.set(editKey(openedSong.s.name), { mode: written ? 'written' : 'played', bars: {} });
  await reloadSong();
}

// the same song again with the edits laid over it; view, loop, speed and position stay
async function reloadSong() {
  $('#loading').hidden = false;
  await new Promise(r => setTimeout(r, 30));
  try {
    const xml = applyEdits(openedSong.raw, openedSong.s.name);
    song = parseSong(xml);
    songXml = xml;
    written = readExtras(xml);
    await loadView();
    showPosition(playFrom);
    updateEditBar();
  } finally {
    $('#loading').hidden = true;
  }
}

function shareEdits() {
  const st = edStore();
  const bars = {};
  for (const [k, t] of Object.entries(st.bars)) bars[+k + 1] = t;
  const data = { song: song.title, file: openedSong.s.name, mode: st.mode, bars,
    note: 'Bar numbers as on the score (' + (st.mode === 'written' ? 'Written view' : 'Full view') +
      '). On the laptop: python3 ~/personal/bataca/tools/applyedits.py <song folder> <this file>' };
  const text = JSON.stringify(data, null, 2) + '\n';
  const fname = openedSong.s.name.replace(/\.(musicxml|xml)$/i, '') + '.edits.json';
  if (native && native.shareFile) { native.shareFile(fname, text); return; }
  const file = typeof File === 'function' ? new File([text], fname, { type: 'application/json' }) : null;
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: fname }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = fname;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

let flashTimer = 0;
function flashHint(text) {
  showHint(text);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => showHint(''), 3500);
}

// tapping a bar in edit mode opens it (before the app's own tap handling)
$('#score').addEventListener('click', ev => {
  if (!editing) return;
  ev.stopImmediatePropagation();
  const d = barAtPoint(ev);
  if (d >= 0) openEditor(d);
}, true);

$('#editBtn').onclick = () => setEditMode(!editing);
$('#edDone').onclick = () => setEditMode(false);
$('#edShare').onclick = shareEdits;
$('#edUndoAll').onclick = undoAll;
$('#edCancel').onclick = closeEditor;
$('#edSave').onclick = saveEdit;
$('#edRestore').onclick = restoreBar;
$('#edHear').onclick = hearBar;
$('#edClear').onclick = () => { edGrid = emptyGrid(); drawGrid(); drawPreview(); };
// leaving the song ends edit mode
$('#back').addEventListener('click', () => { if (editing) setEditMode(false); closeEditor(); }, true);
