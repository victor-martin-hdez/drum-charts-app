// Drum Charts: languages. Every text the app shows is written in English in the code and passed
// through t('…'); a language file (locales/<code>.js) maps those English texts to its own:
//
//   addLanguage('es', 'Español', { 'Play': 'Tocar', 'Bar {n}': 'Compás {n}', … });
//
// A text missing from a language file stays in English. {name} in a text is filled in by the app.
// To add a language: copy locales/en.js (it lists every text) to locales/<code>.js, translate the
// right-hand sides, and add its <script> line in index.html next to the others.
// The texts in index.html are translated when the page loads: each text, label, aria-label and
// placeholder whose English is in the file; an element with data-i18n-html is translated as a whole
// (its HTML is the key). The language is chosen in the song list and kept on the device.

const I18N = { langs: {}, cur: 'en' };

function addLanguage(code, name, strings) {
  I18N.langs[code] = { name, strings };
}

function t(key, params) {
  const L = I18N.langs[I18N.cur];
  let s = (L && L.strings[key]) || key;
  if (params) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m));
  return s;
}

function pickLanguage() {
  let saved = null;
  try { saved = localStorage.getItem('lang'); } catch (e) { /* no storage */ }
  if (saved && I18N.langs[saved]) return saved;
  for (const l of navigator.languages || [navigator.language || 'en']) {
    const c = String(l).toLowerCase().split('-')[0];
    if (I18N.langs[c]) return c;
  }
  return 'en';
}

function setLanguage(code) {
  try { localStorage.setItem('lang', code); } catch (e) { /* no storage */ }
  location.reload();                         // everything is drawn again in the new language
}

function translatePage(root) {
  const norm = s => s.replace(/\s+/g, ' ').trim();
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(norm(el.innerHTML));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    if (n.parentElement.closest('[data-i18n-html], script, style')) continue;
    const key = norm(n.nodeValue);
    if (!key) continue;
    const tr = t(key);
    if (tr !== key) n.nodeValue = n.nodeValue.replace(key, tr);
  }
  for (const a of ['aria-label', 'placeholder', 'title']) {
    for (const el of root.querySelectorAll(`[${a}]`)) el.setAttribute(a, t(el.getAttribute(a)));
  }
  document.documentElement.lang = I18N.cur;
}

// the language menu in the song list
function buildLanguageMenu() {
  const sel = document.getElementById('langSel');
  if (!sel) return;
  sel.innerHTML = '';
  const codes = Object.keys(I18N.langs).sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 :
    I18N.langs[a].name.localeCompare(I18N.langs[b].name)));
  for (const c of codes) {
    const o = document.createElement('option');
    o.value = c;
    o.textContent = I18N.langs[c].name;
    sel.appendChild(o);
  }
  sel.value = I18N.cur;
  sel.onchange = () => setLanguage(sel.value);
}

// called by the last locale file's script (see index.html)
function startLanguages() {
  I18N.cur = pickLanguage();
  translatePage(document.body);
  buildLanguageMenu();
}
