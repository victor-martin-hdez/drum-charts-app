// Drum Charts: send a song to someone (Export: one .zip), take one in (Import), delete one.
// Loaded after app.js and editor.js.
//
// A song's .zip holds <song>.musicxml (with the bar edits made in the app laid in) and, when the
// song has a recording, <song>.audio.json and <song>.mix.ogg (or the older .band.ogg + .drums.ogg).
// A song made in the app (+ New) also carries <song>.drumsong.json, its editable form, so it is
// still editable in the app that imports it.
//
// Where the files go: on the phone into the chosen folder (window.Android: canWrite, deleteFile,
// pickZip → window.onZipPicked(uri), begin/add/writeToFolder, begin/add/share); in the web app into
// the browser's storage (shim.js: its Import… takes .zip files and calls importZipBytes).

// ---------------------------------------------------------------- zip, without a library
// Writing stores the files as they are (the .ogg is compressed already). Reading also takes
// compressed (deflated) entries, from zips made elsewhere, where the browser can inflate them.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// entries: [{ name, data: Uint8Array }] -> Uint8Array (.zip)
function makeZip(entries) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const e of entries) {
    const name = enc.encode(e.name), crc = crc32(e.data), n = e.data.length;
    const loc = new DataView(new ArrayBuffer(30));
    loc.setUint32(0, 0x04034b50, true); loc.setUint16(4, 20, true); loc.setUint16(6, 0x0800, true);  // UTF-8 names
    loc.setUint16(8, 0, true); loc.setUint16(10, time, true); loc.setUint16(12, date, true);
    loc.setUint32(14, crc, true); loc.setUint32(18, n, true); loc.setUint32(22, n, true);
    loc.setUint16(26, name.length, true); loc.setUint16(28, 0, true);
    parts.push(new Uint8Array(loc.buffer), name, e.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true); cen.setUint16(10, 0, true); cen.setUint16(12, time, true); cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, n, true); cen.setUint32(24, n, true);
    cen.setUint16(28, name.length, true); cen.setUint32(42, off, true);
    central.push(new Uint8Array(cen.buffer), name);
    off += 30 + name.length + n;
  }
  const cenSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cenSize, true); end.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

// Uint8Array (.zip) -> [{ name (without folders), data: Uint8Array }]; throws if it is not a zip
async function readZip(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let e = bytes.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error(t('This is not a .zip file.'));
  const count = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  const dec = new TextDecoder(), out = [];
  for (let i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;                        // a folder
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    let data = bytes.subarray(start, start + size);
    if (method === 8) {
      if (typeof DecompressionStream !== 'function') throw new Error(t('This .zip is compressed in a way this device cannot open.'));
      const s = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data = new Uint8Array(await new Response(s).arrayBuffer());
    } else if (method !== 0) continue;
    const base = name.split('/').pop();
    if (base && !base.startsWith('.') && !name.includes('__MACOSX')) out.push({ name: base, data });
  }
  return out;
}

// ---------------------------------------------------------------- bytes in and out

function b64ToBytes(b64) {
  const bin = atob(b64), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
// a whole file through the bridge's readBase64, 1 MB at a time
function readBytes(uri) {
  const parts = [];
  let n = 0;
  for (let off = 0; ; ) {
    const b64 = native.readBase64(uri, off, 1 << 20);
    if (!b64) break;
    const b = b64ToBytes(b64);
    parts.push(b);
    n += b.length;
    off += b.length;
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
// hands a file to the phone in pieces: native.begin(name), native.add(base64)…
function sendToNative(name, bytes) {
  native.begin(name);
  for (let i = 0; i < bytes.length; i += 1 << 19) native.add(bytesToB64(bytes.subarray(i, i + (1 << 19))));
}

const songBase = s => (s.app ? (appGet(s.id)?.title || 'song') : s.name.replace(/\.(musicxml|xml)$/i, ''))
  .replace(/[\\/:*?"<>|]/g, '_');
const RECORDING = ['.audio.json', '.mix.ogg', '.band.ogg', '.drums.ogg'];

// ---------------------------------------------------------------- Export

function songZipEntries(s) {
  const enc = new TextEncoder(), base = songBase(s);
  const raw = readSong(s.uri);
  const xml = typeof applyEdits === 'function' ? applyEdits(raw, s.name) : raw;
  const out = [{ name: base + '.musicxml', data: enc.encode(xml) }];
  if (s.app) {
    const m = Object.assign({}, appGet(s.id));
    delete m.id;
    out.push({ name: base + '.drumsong.json', data: enc.encode(JSON.stringify(m)) });
  } else if (!s.builtin && native && native.sibling) {
    const fileBase = s.name.replace(/\.(musicxml|xml)$/i, '');
    for (const ext of RECORDING) {
      if (ext !== '.audio.json' && ext !== '.mix.ogg' && out.some(e => e.name.endsWith('.mix.ogg'))) continue;
      const u = native.sibling(s.uri, fileBase + ext);
      // text through readFile: the web app and the laptop give readBase64 only for the .ogg files
      if (u) out.push({ name: base + ext, data: ext.endsWith('.json') ? enc.encode(native.readFile(u)) : readBytes(u) });
    }
  }
  return out;
}

async function exportSong(s) {
  $('#loading').hidden = false;
  await new Promise(r => setTimeout(r, 30));
  try {
    const zip = makeZip(songZipEntries(s)), fname = songBase(s) + '.zip';
    if (native && native.share) {                         // phone: WhatsApp, email, Drive …
      sendToNative(fname, zip);
      native.share('application/zip');
      return;
    }
    const file = typeof File === 'function' ? new File([zip], fname, { type: 'application/zip' }) : null;
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: fname }).catch(() => {});
      return;
    }
    const a = document.createElement('a');                 // laptop: download
    a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  } catch (e) {
    alert(t('Could not export this song:') + '\n' + e.message);
  } finally {
    $('#loading').hidden = true;
  }
}

// ---------------------------------------------------------------- Delete

const canDelete = s => !s.builtin && (s.app || !!(native && native.deleteFile));

// the folder was chosen read-only (before version 3.6): ask for it again, with permission to change it
async function needWrite() {
  if (!native || !native.canWrite || native.canWrite()) return false;
  const r = await dialog(t('Permission needed'), [], [
    { id: 'pick', label: t('Choose the folder'), primary: true }, { id: 'cancel', label: t('Cancel') }],
  t('To add or delete songs, the app needs permission to change the folder. Choose the same folder again (Music/Drums) and allow it.'));
  if (r.button === 'pick') native.pickFolder();
  return true;
}

function forgetSong(name) {
  for (const k of ['song:' + name, 'edits:' + name]) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
}

async function deleteSong(s) {
  const title = s.label ? s.label.replace(/^✎ /, '') : songBase(s);
  const r = await dialog(t('Delete "{name}"?', { name: title }), [], [
    { id: 'del', label: t('Delete'), danger: true }, { id: 'cancel', label: t('Cancel'), primary: true }],
  s.app ? t('The song is removed from the app. This cannot be undone.')
    : t('Its files (score and recording) are deleted from this device. This cannot be undone.'));
  if (r.button !== 'del') return;
  if (s.app) {
    appDelete(s.id);
  } else {
    if (await needWrite()) return;
    const fileBase = s.name.replace(/\.(musicxml|xml)$/i, '');
    const uris = [s.uri, ...RECORDING.map(ext => native.sibling(s.uri, fileBase + ext)).filter(Boolean)];
    let bad = 0;
    for (const u of uris) if (!native.deleteFile(u)) bad++;
    if (bad) alert(t('Some files could not be deleted.'));
  }
  forgetSong(s.name);
  showList();
}

// ---------------------------------------------------------------- Import

const IMPORTABLE = /\.(musicxml|xml|audio\.json|mix\.ogg|band\.ogg|drums\.ogg|drumsong\.json)$/i;

// files: [{name, data}] from a zip (or picked one by one in the web app).
// put(name, bytes) stores one file where the songs are; exists(name) says if one is there already.
// A song made in the app (.drumsong.json) becomes an app song again; its .musicxml is then not needed.
async function importFiles(files, put, exists) {
  files = files.filter(f => IMPORTABLE.test(f.name));
  const appModels = files.filter(f => /\.drumsong\.json$/i.test(f.name));
  const appBases = appModels.map(f => f.name.replace(/\.drumsong\.json$/i, ''));
  const toFolder = files.filter(f => !/\.drumsong\.json$/i.test(f.name) &&
    !appBases.includes(f.name.replace(/\.(musicxml|xml)$/i, '')));
  if (!appModels.length && !toFolder.some(f => /\.(musicxml|xml)$/i.test(f.name))) {
    alert(t('There is no song in this file.'));
    return 0;
  }
  const clash = toFolder.filter(f => exists(f.name)).map(f => f.name);
  if (clash.length) {
    const songs = [...new Set(clash.map(n => n.replace(/\.(musicxml|xml|audio\.json|mix\.ogg|band\.ogg|drums\.ogg)$/i, '')))];
    const r = await dialog(t('Replace?'), [], [
      { id: 'yes', label: t('Replace'), danger: true }, { id: 'cancel', label: t('Cancel'), primary: true }],
    t('You already have: {names}. Replace with the imported version?', { names: songs.join(', ') }));
    if (r.button !== 'yes') return 0;
  }
  let n = 0;
  for (const f of toFolder) {
    if (!(await put(f.name, f.data))) throw new Error(t('Could not save {name}.', { name: f.name }));
    if (/\.(musicxml|xml)$/i.test(f.name)) { forgetSong(f.name); n++; }
  }
  for (const f of appModels) {
    const m = JSON.parse(new TextDecoder().decode(f.data));
    if (!m || !Array.isArray(m.bars)) continue;
    m.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    appPut(m);
    n++;
  }
  return n;
}

// web app (shim.js) and phone: a zip's bytes -> the songs in it
async function importZipBytes(bytes, put, exists) {
  const n = await importFiles(await readZip(bytes), put, exists);
  if (n) showList();
  return n;
}

// phone: Import… button → system picker → here
window.onZipPicked = async uri => {
  $('#loading').hidden = false;
  await new Promise(r => setTimeout(r, 30));
  try {
    const put = (name, data) => { sendToNative(name, data); return native.writeToFolder(); };
    const exists = name => !!native.sibling('', name);
    const n = await importZipBytes(readBytes(uri), put, exists);
    if (n) alert(t('Imported: {n} song(s).', { n }));
  } catch (e) {
    alert(t('Could not import:') + '\n' + e.message);
  } finally {
    $('#loading').hidden = true;
  }
};

if (native && native.pickZip) {
  const b = $('#importZip');
  b.hidden = false;
  b.onclick = async () => {
    if (!native.getFolderName()) { alert(t('Choose a folder first (Folder…).')); return; }
    if (await needWrite()) return;
    native.pickZip();
  };
}

// ---------------------------------------------------------------- the ⋯ button of each song

async function songMenu(s) {
  const title = s.label ? s.label.replace(/^✎ /, '') : songBase(s);
  const buttons = [{ id: 'export', label: t('Export (.zip)'), primary: true }];
  if (canDelete(s)) buttons.push({ id: 'delete', label: t('Delete'), danger: true });
  buttons.push({ id: 'cancel', label: t('Cancel') });
  const r = await dialog(title, [], buttons,
    t('Export makes one .zip with the score (and the recording, if it has one) to send to someone; they open it with Import… in their Drum Charts app.'));
  if (r.button === 'export') exportSong(s);
  else if (r.button === 'delete') deleteSong(s);
}

// adds the ⋯ buttons to the list showList() has just drawn
function addSongButtons(songs) {
  const items = [...document.querySelectorAll('#songs > li')];
  items.forEach((li, i) => {
    const s = songs[i];
    if (!s) return;
    const b = document.createElement('button');
    b.className = 'more';
    b.textContent = '⋯';
    b.setAttribute('aria-label', t('Song options'));
    b.onclick = e => { e.stopPropagation(); songMenu(s); };
    li.appendChild(b);
  });
}
if (!$('#listView').hidden) showList();         // the list drawn before this file was loaded
