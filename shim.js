// Drum Charts as a web app (iPhone, iPad, any browser). The app itself (app.js) is the same as on
// Android; this file plays the part of the Android side (window.Android): songs are imported with
// the system file picker and kept on the device (IndexedDB), the app works offline (sw.js), the screen
// stays on while playing, and PDF goes through the browser's print. Loaded before app.js, which it
// starts once the stored songs are read.
(function () {
  'use strict';
  const DB = 'drumcharts', STORE = 'files';
  const files = new Map();              // name -> string (xml, json) or ArrayBuffer (ogg)
  const isText = n => /\.(musicxml|xml|json)$/i.test(n);
  const isSong = n => /\.(musicxml|xml)$/i.test(n);
  const WEB_HELP = 'No songs yet. Tap <b>Import…</b> and choose your <b>.musicxml</b> files (from Files, iCloud Drive, ' +
    'Google Drive, a download…). For play-along, also choose the song\'s <b>.band.ogg</b>, ' +
    '<b>.drums.ogg</b> and <b>.audio.json</b>. Songs stay on this device and work offline.';
  const wanted = n => /\.(musicxml|xml|json|ogg)$/i.test(n);

  function openDb() {
    return new Promise((ok, fail) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
  }
  async function tx(mode, fn) {
    const db = await openDb();
    return new Promise((ok, fail) => {
      const t = db.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => ok(out && out.result);
      t.onerror = () => fail(t.error);
    });
  }
  async function loadAll() {
    const db = await openDb();
    await new Promise((ok, fail) => {
      const t = db.transaction(STORE, 'readonly');
      const req = t.objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (c) { files.set(c.key, c.value); c.continue(); } else ok();
      };
      req.onerror = () => fail(req.error);
    });
  }
  const put = (name, data) => tx('readwrite', s => s.put(data, name));
  const del = name => tx('readwrite', s => s.delete(name));

  const text = v => (typeof v === 'string' ? v : new TextDecoder().decode(v));
  function base64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  // ---------------------------------------------------------------- import / remove
  function importFiles() {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;              // no "accept": iPhones grey out .musicxml otherwise
    input.onchange = async () => {
      let added = 0, skipped = 0;
      for (const f of input.files) {
        if (!wanted(f.name)) { skipped++; continue; }
        const data = isText(f.name) ? await f.text() : await f.arrayBuffer();
        await put(f.name, data);
        files.set(f.name, data);
        added++;
      }
      if (window.onFolderPicked) window.onFolderPicked();
      if (skipped && !added) alert(t('Choose .musicxml files (and, for play-along, their .band.ogg, .drums.ogg and .audio.json).'));
    };
    input.click();
  }

  let removing = false;
  function toggleRemove() {
    removing = !removing;
    document.getElementById('removeBtn').classList.toggle('on', removing);
    document.getElementById('removeHint').hidden = !removing;
  }
  async function removeSong(name) {
    const base = name.replace(/\.(musicxml|xml)$/i, '');
    if (!confirm(t('Remove "{name}" from this device?', { name: base }))) return;
    for (const n of [name, base + '.audio.json', base + '.band.ogg', base + '.drums.ogg']) {
      if (files.has(n)) { files.delete(n); await del(n); }
    }
    if (window.onFolderPicked) window.onFolderPicked();
  }

  // ---------------------------------------------------------------- screen on while playing
  let wake = null;
  async function keepAwake(on) {
    try {
      if (on && !wake && navigator.wakeLock) wake = await navigator.wakeLock.request('screen');
      if (!on && wake) { await wake.release(); wake = null; }
    } catch (e) { wake = null; }
  }

  window.Android = {
    getFolderName: () => t('this device'),
    listSongs: () => JSON.stringify([...files.keys()].filter(isSong).sort().map(n => ({ name: n, uri: n }))),
    readFile: uri => (files.has(uri) ? text(files.get(uri)) : ''),
    sibling: (songUri, name) => (files.has(name) ? name : ''),
    readBase64: (uri, offset, length) => {
      const v = files.get(uri);
      if (!v || typeof v === 'string' || offset >= v.byteLength) return '';
      return base64(v.slice(offset, offset + length));
    },
    pickFolder: importFiles,
    setFullscreen: on => {
      keepAwake(on);
      const d = document.documentElement;
      if (on && d.requestFullscreen && !document.fullscreenElement) d.requestFullscreen().catch(() => {});
      if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    },
    print: name => { const old = document.title; document.title = name; window.print(); document.title = old; },
  };

  // ---------------------------------------------------------------- start
  async function start() {
    // iPhone: let the sound play even with the silent switch on (Safari 17+)
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* older Safari */ }
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    try { await loadAll(); } catch (e) { /* private mode: songs last until the page is closed */ }

    // the list's texts and buttons for the web version
    const pick = document.getElementById('pickFolder');
    pick.textContent = t('Import…');
    const rm = document.createElement('button');
    rm.id = 'removeBtn';
    rm.className = 'btn';
    rm.textContent = t('Remove…');
    rm.onclick = toggleRemove;
    pick.after(rm);
    const hint = document.createElement('div');
    hint.id = 'removeHint';
    hint.className = 'hint';
    hint.hidden = true;
    hint.textContent = t('Tap a song to remove it from this device. Tap Remove… again when done.');
    document.getElementById('songs').before(hint);
    document.getElementById('songs').addEventListener('click', e => {
      if (!removing) return;
      const li = e.target.closest('li');
      if (!li) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      const n = [...files.keys()].filter(isSong).find(k => k.replace(/\.(musicxml|xml)$/i, '') === li.textContent);
      if (n) removeSong(n);
    }, true);
    document.getElementById('emptyHelp').innerHTML = t(WEB_HELP);

    for (const src of ['app.js', 'editor.js']) {           // in order, as on the phone
      await new Promise(ok => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = s.onerror = ok;
        document.body.appendChild(s);
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
