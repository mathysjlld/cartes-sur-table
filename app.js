'use strict';

/* ---------- Constantes ---------- */
const CAT = {
  question: { label: 'Question', desc: 'Réponds franchement. +1 point', weight: 1 },
  action:   { label: 'Action',   desc: 'Relève le défi. +2 points', weight: 1 },
  debat:    { label: 'Débat',    desc: 'Deux joueurs, deux camps, le groupe tranche. +2 au gagnant', weight: 0.6 },
  vote:     { label: 'Qui de nous', desc: 'Tout le monde désigne quelqu\'un (3 joueurs min.)', weight: 0.7 },
  twist:    { label: 'Twist',    desc: 'Des règles temporaires qui changent la partie', weight: 0.35 },
};
const LEVELS = [
  { label: 'Tranquille', desc: 'Entre amis, en famille, entre collègues.' },
  { label: 'Piquant',    desc: 'On commence à se dévoiler.' },
  { label: 'Sans filtre', desc: 'Téléphones, ex, secrets. Rien d\'explicite.' },
];
// Mode « À deux · Flirt » : mêmes mécaniques, autres cartes, passer est toujours gratuit.
const FLIRT_CAT = {
  question: { label: 'Question', desc: 'Confidences et souvenirs. +1 point' },
  action:   { label: 'Action',   desc: 'Gestes, baisers, défis. +2 points' },
  vote:     { label: 'Qui de nous deux', desc: 'Au 3, pointez l\'un de vous deux' },
  de:       { label: 'Dé du flirt', desc: 'Geste, endroit, durée : le hasard décide. +2 points' },
  twist:    { label: 'Twist',    desc: 'Des règles douces… ou pas' },
};
const WEIGHT = { question: 1, action: 1, debat: 0.6, vote: 0.7, de: 0.6, twist: 0.35 };
// Catégories où l'on peut écrire ses propres cartes (pas les twists : ils ont une durée et des effets)
const CUSTOM_CATS = { soiree: ['question', 'action', 'debat', 'vote', 'gage'], flirt: ['question', 'action', 'vote', 'gage', 'sanction'] };
const MAX_CUSTOM = 300;
const LEVELS_FLIRT = [
  { label: 'Doux',     desc: 'Romantique et complice.' },
  { label: 'Complice', desc: 'Ça se rapproche…' },
  { label: 'Brûlant',  desc: 'Sensuel, pour adultes consentants. Rien d\'explicite.' },
];
const STORE = 'cartes-sur-table-v1';
const MAX_PLAYERS = 12;
const DEMO = new URLSearchParams(location.search).has('demo'); // mode démo : jamais sauvegardé

/* ---------- État ---------- */
function freshState() {
  return {
    screen: 'setup',
    players: [],
    duo: ['', ''],
    genders: {},      // mode Soirée : { prénom en minuscules: 'h' | 'f' }
    duoG: ['', ''],   // mode À deux : genre des deux joueurs
    custom: [],   // cartes perso : { id, mode, cat, lvl, text }
    seen: {},     // cartes déjà tirées, d'une partie à l'autre : { 'soiree:question': [id, …] }
    settings: {
      mode: 'soiree',
      cats: { question: true, action: true, debat: true, vote: true, de: true, twist: true },
      level: 1, jokers: 2, rounds: 10, gages: true,
      penalites: { verre: false, sauce: false }, // en plus des −2 quand un gage est refusé (mode Soirée)
      sanctions: false, // mode À deux : sanction coquine si gage refusé, à activer ensemble
      escalade: true,   // chaque refus rend la sanction suivante plus forte (plafonnée à l'intensité)
    },
    game: null,
  };
}

function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE));
    if (s && Array.isArray(s.players) && s.settings && s.settings.cats) {
      // Sauvegardes d'avant le mode flirt
      if (!s.settings.mode) s.settings.mode = 'soiree';
      if (!Array.isArray(s.duo) || s.duo.length !== 2) s.duo = ['', ''];
      if (!Array.isArray(s.custom)) s.custom = [];
      if (!s.genders || typeof s.genders !== 'object') s.genders = {};
      if (!Array.isArray(s.duoG) || s.duoG.length !== 2) s.duoG = ['', ''];
      if (!s.seen || typeof s.seen !== 'object') s.seen = {};
      if (s.settings.cats.de === undefined) s.settings.cats.de = true;
      if (s.settings.gages === undefined) s.settings.gages = true;
      if (!s.settings.penalites) s.settings.penalites = { verre: false, sauce: false };
      if (s.settings.sanctions === undefined) s.settings.sanctions = false;
      if (s.settings.escalade === undefined) s.settings.escalade = true;
      // Parties lancées avant les identifiants de cartes : on les abandonne proprement
      if (s.game && s.game.card && s.game.card.id === undefined) { s.game = null; s.screen = 'setup'; }
      return s;
    }
  } catch (e) { /* état corrompu : on repart de zéro */ }
  return freshState();
}

let S = loadState();
let overlay = null;      // 'scores' | null (non persisté)
let timerId = null;
let lastDealt = -1;      // pour n'animer la carte qu'une fois

function save() {
  if (DEMO) return;
  try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) { /* stockage plein ou privé */ }
}

/* ---------- Utilitaires ---------- */
const rand = (n) => Math.floor(Math.random() * n);

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function weighted(pairs) {
  const total = pairs.reduce((t, [, w]) => t + w, 0);
  let r = Math.random() * total;
  for (const [k, w] of pairs) { if ((r -= w) < 0) return k; }
  return pairs[pairs.length - 1][0];
}

// Fabrique un élément DOM. Le texte passe toujours par textContent : un prénom
// saisi comme "<img onerror=...>" reste du texte, jamais du HTML.
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v; // CSSOM : autorisé par la CSP, contrairement à setAttribute('style')
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(nbsp(String(c))));
  }
  return e;
}

// Typographie française : espace insécable avant ? ! : ; » et après «
function nbsp(s) { return s.replace(/ ([?!:;»])/g, ' $1').replace(/« /g, '« ').replace(/(\d) (points?|tours?)/g, '$1 $2'); }

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.remove('show');
  void t.offsetWidth;
  t.classList.add('show');
}

/* ---------- Logique de partie ---------- */
const G = () => S.game;
const cur = () => G().turn % G().players.length;
const hasFx = (fx) => G().rules.some((r) => r.fx === fx);

const isFlirt = (g) => (g || G()).settings.mode === 'flirt';
const catInfo = (cat, flirt) => (cat === 'gage' ? { label: 'Gage' } : cat === 'sanction' ? { label: 'Sanction' } : flirt ? FLIRT_CAT[cat] : CAT[cat]);

// Identifiant stable d'une carte intégrée = empreinte de son texte (survit aux ajouts et réordonnancements).
function hash(s) {
  let x = 5381;
  for (let i = 0; i < s.length; i++) x = ((x << 5) + x + s.charCodeAt(i)) | 0;
  return 'b' + (x >>> 0).toString(36);
}

// Toutes les cartes d'une catégorie jusqu'à un niveau : intégrées + perso.
function pool(mode, cat, level) {
  const base = (mode === 'flirt' ? FLIRT : CARDS)[cat] || [];
  const out = base.filter((c) => c[0] <= level)
    .map((c) => ({ id: hash(c[1]), lvl: c[0], text: c[1], turns: c[2], fx: c[3], raw: c }));
  for (const c of S.custom) {
    if (c.mode === mode && c.cat === cat && c.lvl <= level) out.push({ id: c.id, lvl: c.lvl, text: c.text, custom: true });
  }
  return out;
}
const cardById = (mode, cat, id) => pool(mode, cat, 3).find((c) => c.id === id) || null;

// Cartes jamais vues pour un mode et un niveau (affiché sur l'accueil)
function unseenCount(mode, level) {
  const st = S.settings;
  return Object.keys(mode === 'flirt' ? FLIRT_CAT : CAT)
    .filter((c) => c !== 'de' && st.cats[c])
    .reduce((t, c) => {
      const seen = new Set(S.seen[`${mode}:${c}`] || []);
      return t + pool(mode, c, level).filter((x) => !seen.has(x.id)).length;
    }, 0);
}

function addPoints(i, n) { G().players[i].score += n; }

function availableCats(noTwist) {
  const g = G();
  const flirt = isFlirt(g);
  return Object.keys(flirt ? FLIRT_CAT : CAT).filter((c) =>
    g.settings.cats[c] &&
    (c !== 'vote' || flirt || g.players.length >= 3) &&
    (c !== 'twist' || (!noTwist && g.turn > 0 && g.rules.length < 2))
  );
}

// Pioche : on prend d'abord les cartes jamais vues (d'une partie à l'autre).
// Quand tout le niveau a été vu, on remet ce niveau à zéro.
// exact : ne tirer que les cartes de ce niveau précis (sanction qui monte)
function takeFromDeck(cat, exact) {
  const g = G();
  const key = `${g.settings.mode}:${cat}`;
  const dk = exact ? `${cat}@${exact}` : cat;
  if (!g.decks[dk] || g.decks[dk].length === 0) {
    let cards = pool(g.settings.mode, cat, exact || g.settings.level);
    if (exact && cards.some((c) => c.lvl === exact)) cards = cards.filter((c) => c.lvl === exact);
    const all = cards.map((c) => c.id);
    const seen = new Set(S.seen[key] || []);
    let fresh = all.filter((id) => !seen.has(id));
    if (fresh.length === 0) {
      const inLevel = new Set(all);
      S.seen[key] = (S.seen[key] || []).filter((id) => !inLevel.has(id));
      fresh = all;
    }
    g.decks[dk] = shuffle(fresh);
  }
  const id = g.decks[dk].pop();
  (S.seen[key] = S.seen[key] || []).push(id);
  return id;
}

function rollDice(level) {
  const pick = (list) => { const ok = list.map((x, i) => [x[0], i]).filter(([l]) => l <= level); return ok[rand(ok.length)][1]; };
  return [pick(DICE.geste), pick(DICE.endroit), pick(DICE.duree)];
}

function drawCard(noTwist) {
  const g = G();
  const cats = availableCats(noTwist);
  const cat = weighted(cats.map((c) => [c, WEIGHT[c] * (c === g.lastCat ? 0.5 : 1)]));
  const c = cur();
  const others = g.players.map((_, i) => i).filter((i) => i !== c);
  g.card = { cat, id: cat === 'de' ? null : takeFromDeck(cat), cur: c, o: others[rand(others.length)], seq: (g.card ? g.card.seq : 0) + 1 };
  if (cat === 'de') { g.card.dice = rollDice(g.settings.level); g.card.rerolled = false; }
  g.step = 'card';
  g.pick = null;
  g.lastCat = cat;
}

function endTurn() {
  const g = G();
  g.turn++;
  g.rules.forEach((r) => r.left--);
  g.rules = g.rules.filter((r) => r.left > 0);
  if (g.settings.rounds && g.turn >= g.settings.rounds * g.players.length) return finish();
  drawCard(false);
  go();
}

function startGame() {
  const flirtMode = S.settings.mode === 'flirt';
  const names = flirtMode ? S.duo.map((n) => n.trim()) : S.players;
  const genderOf = (name, i) => (flirtMode ? S.duoG[i] : S.genders[name.toLowerCase()]) || '';
  S.game = {
    active: true,
    settings: JSON.parse(JSON.stringify(S.settings)),
    players: names.map((name, i) => ({ name, g: genderOf(name, i), score: 0, jokers: S.settings.jokers, refus: 0 })),
    turn: 0, rules: [], decks: {}, card: null, lastCat: null, dettes: [],
  };
  drawCard(false);
  S.screen = 'game';
  go();
}

function finish() {
  G().active = false;
  S.screen = 'end';
  overlay = null;
  go();
}

function passTurn() {
  const g = G(), c = cur(), p = g.players[c];
  if (g.step === 'gage' || g.step === 'penalty' || g.step === 'sanction') return;
  // En flirt, dire non ne coûte jamais rien : le consentement n'est pas un enjeu de points.
  // Le gage proposé est lui aussi refusable gratuitement.
  if (isFlirt(g)) {
    if (g.settings.gages) return startGage();
    toast('Carte passée, sans souci');
    return endTurn();
  }
  if (hasFx('frozen')) return;
  for (const r of g.rules) {
    if (r.fx === 'link' && r.pair.includes(c)) {
      const other = r.pair[0] === c ? r.pair[1] : r.pair[0];
      addPoints(other, -1);
      toast(`Liés : ${g.players[other].name} perd aussi 1 point`);
    }
  }
  if (hasFx('invert')) { addPoints(c, 1); toast(`${p.name} passe… et gagne 1 point`); }
  else if (p.jokers > 0) { p.jokers--; toast(`Joker utilisé — reste ${p.jokers}`); }
  else if (g.settings.gages) return startGage();
  else { addPoints(c, -1); toast(`${p.name} passe : −1 point`); }
  endTurn();
}

function startGage() {
  const g = G();
  g.gage = takeFromDeck('gage');
  g.step = 'gage';
  go();
}

/* ---------- Rendu ---------- */
function go() { save(); render(); }

function render() {
  if (timerId) { clearInterval(timerId); timerId = null; }
  const app = document.getElementById('app');
  let view;
  if (S.screen === 'game' && S.game && S.game.active) view = viewGame();
  else if (S.screen === 'end' && S.game) view = viewEnd();
  else if (S.screen === 'custom') view = viewCustom();
  else { S.screen = 'setup'; view = viewSetup(); }
  app.replaceChildren(view);
  if (overlay === 'scores' && S.screen === 'game') app.append(viewScores());
}

// Accorde le texte au genre des joueurs ('h' / 'f'). Genre inconnu : on garde la forme inclusive.
//  - « il ou elle », « le ou la », « lui ou elle » → le joueur nommé juste avant ({p} ou {o}), sinon l'autre joueur
//  - « tu l'as vu·e » → l'autre joueur ; les autres « ·e » (« embrassé·e », « seul·e »…) → celui qui joue (« tu »)
function genderize(text, card) {
  const g = G();
  const gp = g.players[card.cur].g, gother = g.players[card.o].g;
  const ref = (str, idx) => {
    const before = str.slice(0, idx);
    return before.lastIndexOf('{p}') > before.lastIndexOf('{o}') ? gp : gother;
  };
  const by = (re, fn) => { text = text.replace(re, (...a) => { const gg = ref(a[a.length - 1], a[a.length - 2]); return gg ? fn(gg, ...a) : a[0]; }); };

  by(/([Ss]'|[Qq]u'|\b)([Ii])l ou elle\b/g, (gg, m, pre, I) => {
    if (gg === 'h') return pre + I + 'l';
    if (pre === 's\'' || pre === 'S\'') return (pre === 'S\'' ? 'Si' : 'si') + ' elle';
    return pre + (pre ? 'elle' : I === 'I' ? 'Elle' : 'elle');
  });
  by(/\ble ou la\b/g, (gg) => (gg === 'h' ? 'le' : 'la'));
  by(/\blui ou elle\b/g, (gg) => (gg === 'h' ? 'lui' : 'elle'));
  by(/lui-même ou elle-même/g, (gg) => (gg === 'h' ? 'lui-même' : 'elle-même'));
  if (gother) text = text.replace(/l'as vu·e/g, gother === 'h' ? 'l\'as vu' : 'l\'as vue');
  if (gp) {
    text = text.replace(/([A-Za-zÀ-ÿ]+)x·se\b/g, (m, base) => (gp === 'h' ? base + 'x' : base + 'se'));
    text = text.replace(/([A-Za-zÀ-ÿ]+)·e\b/g, (m, base) => (gp === 'h' ? base : base + 'e'));
  }
  return text;
}
const accord = (g, masc, fem, incl) => (g === 'h' ? masc : g === 'f' ? fem : incl);

// Remplace {p} et {o} par les prénoms, en gras.
function fillText(text, card) {
  const g = G();
  text = genderize(text, card);
  return text.split(/(\{p\}|\{o\})/).map((part) => {
    if (part === '{p}') return h('strong', null, g.players[card.cur].name);
    if (part === '{o}') return h('strong', null, g.players[card.o].name);
    return part;
  });
}
function fillPlain(text, card) {
  const g = G();
  text = genderize(text, card);
  return text.replace(/\{p\}/g, g.players[card.cur].name).replace(/\{o\}/g, g.players[card.o].name);
}

/* ----- Écran d'accueil ----- */
let newPlayer = { name: '', g: '' }; // saisie en cours (survit aux re-rendus)

function viewSetup() {
  const st = S.settings;
  const flirt = st.mode === 'flirt';
  const n = S.players.length;
  const levels = flirt ? LEVELS_FLIRT : LEVELS;
  const playable = flirt
    ? ['question', 'action', 'vote', 'de'].some((c) => st.cats[c])
    : ['question', 'action', 'debat'].some((c) => st.cats[c]) || (st.cats.vote && n >= 3);
  const canStart = (flirt || n >= 2) && playable;
  const myCount = S.custom.filter((c) => c.mode === st.mode).length;
  const fresh = unseenCount(st.mode, st.level);

  // Mode flirt : les deux prénoms sont vérifiés au clic (les champs ne re-rendent pas l'écran pour garder le clavier ouvert)
  function duoReady() {
    const [a, b] = S.duo.map((x) => x.trim());
    if (!a || !b) { toast('Entrez vos deux prénoms'); return false; }
    if (a.toLowerCase() === b.toLowerCase()) { toast('Deux prénoms différents, svp'); return false; }
    if (!S.duoG[0] || !S.duoG[1]) { toast('Choisissez homme ou femme pour chacun'); return false; }
    return true;
  }
  const genderSeg = (value, set) => h('div', { class: 'seg gender' },
    [['h', 'Homme'], ['f', 'Femme']].map(([v, l]) =>
      h('button', { type: 'button', 'aria-pressed': String(value === v), onclick: () => { set(v); go(); } }, l)));
  const duoCol = (i, ph) => h('div', { class: 'duo-col' },
    h('input', {
      id: `duo-${i}`, class: 'name-field', type: 'text', placeholder: ph, maxlength: '20',
      autocomplete: 'off', autocapitalize: 'words', enterkeyhint: i ? 'done' : 'next', value: S.duo[i],
      oninput: (e) => { S.duo[i] = e.target.value.replace(/\s+/g, ' ').slice(0, 20); save(); },
    }),
    genderSeg(S.duoG[i], (v) => { S.duoG[i] = v; }));

  // Joueurs sans genre (ajoutés avant cette version) : à compléter avant de jouer
  const missing = S.players.filter((p) => !S.genders[p.toLowerCase()]);

  function addPlayer(ev) {
    ev.preventDefault();
    const input = document.getElementById('name-input');
    const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 20);
    if (!name) return;
    if (!newPlayer.g) { toast('Homme ou femme ?'); return; }
    if (S.players.some((p) => p.toLowerCase() === name.toLowerCase())) { toast('Ce prénom est déjà pris'); return; }
    if (S.players.length >= MAX_PLAYERS) { toast(`${MAX_PLAYERS} joueurs maximum`); return; }
    S.players.push(name);
    S.genders[name.toLowerCase()] = newPlayer.g;
    newPlayer.name = '';
    newPlayer.g = '';   // on redemande pour le joueur suivant
    go();
    document.getElementById('name-input').focus();
  }

  const resume = S.game && S.game.active
    ? h('div', { class: 'resume' },
        h('div', null, h('div', { class: 'eyebrow' }, 'Partie en cours'),
          h('div', { class: 'muted' }, `${S.game.players.length} joueurs · tour de table ${Math.floor(S.game.turn / S.game.players.length) + 1}`)),
        h('button', { class: 'btn small primary', onclick: () => { S.screen = 'game'; go(); } }, 'Reprendre'))
    : null;

  const switchMode = (m) => {
    if (st.mode === m) return;
    st.mode = m;
    if (m === 'soiree' && st.level > 3) st.level = 1;
    go();
  };

  return h('main', { class: `setup${flirt ? ' flirt' : ''}` },
    h('header', { class: 'brand' },
      h('h1', null, 'Cartes', h('br'), 'sur table'),
      h('p', null, flirt
        ? 'Rien que vous deux. Questions, gestes et confidences, du plus doux au plus brûlant.'
        : 'Questions, actions, débats et votes. Le jeu de soirée qui va plus loin qu\'un action ou vérité.')),
    resume,

    h('div', { class: 'seg mode' },
      h('button', { 'aria-pressed': String(!flirt), onclick: () => switchMode('soiree') }, 'Soirée'),
      h('button', { 'aria-pressed': String(flirt), onclick: () => switchMode('flirt') }, 'À deux · Flirt')),

    flirt ? h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Vous deux')),
      h('div', { class: 'duo' }, duoCol(0, 'Ton prénom'), h('span', { class: 'amp' }, '&'), duoCol(1, 'Son prénom')),
      h('p', { class: 'hint' }, 'Passer une carte est toujours gratuit. On ne fait que ce dont on a envie tous les deux.'))
    : h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Joueurs'), h('span', { class: 'count' }, `${n}`)),
      h('form', { onsubmit: addPlayer },
        h('div', { class: 'row' },
          h('input', { id: 'name-input', class: 'name-field', type: 'text', placeholder: 'Prénom', maxlength: '20', autocomplete: 'off',
            autocapitalize: 'words', enterkeyhint: 'done', value: newPlayer.name,
            oninput: (e) => { newPlayer.name = e.target.value; } }),
          h('button', { class: 'btn add', type: 'submit' }, 'Ajouter')),
        genderSeg(newPlayer.g, (v) => { newPlayer.g = v; })),
      n ? h('div', { class: 'chips' }, S.players.map((p, i) => {
            const gg = S.genders[p.toLowerCase()];
            return h('span', { class: `chip${gg ? '' : ' warn'}` },
              h('button', { class: 'gtag', 'aria-label': `Changer le genre de ${p}`,
                onclick: () => { S.genders[p.toLowerCase()] = gg === 'h' ? 'f' : 'h'; go(); } }, gg === 'h' ? 'H' : gg === 'f' ? 'F' : '?'),
              p,
              h('button', { 'aria-label': `Retirer ${p}`, onclick: () => { S.players.splice(i, 1); go(); } }, '×'));
          }))
        : h('p', { class: 'hint' }, 'Ajoutez au moins deux joueurs. Passez le téléphone à chaque tour.')),

    h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Cartes')),
      Object.entries(flirt ? FLIRT_CAT : CAT).map(([k, c]) =>
        h('button', { class: 'toggle', style: `--cat: var(--c-${k})`, 'aria-pressed': String(!!st.cats[k]),
            onclick: () => { st.cats[k] = !st.cats[k]; go(); } },
          h('span', { class: 'bar' }),
          h('span', { class: 'tt' }, h('b', null, c.label), h('small', null, c.desc)),
          h('span', { class: 'box' })))),

    h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Mes cartes'), h('span', { class: 'count' }, String(myCount))),
      h('button', { class: 'btn', onclick: () => { S.screen = 'custom'; go(); } },
        myCount ? 'Gérer mes cartes' : '+ Écrire mes propres cartes'),
      h('p', { class: 'hint' }, myCount
        ? `${myCount} carte${myCount > 1 ? 's' : ''} perso mélangée${myCount > 1 ? 's' : ''} au paquet ${flirt ? 'À deux' : 'Soirée'}.`
        : 'Vos questions, vos défis, vos private jokes. Ils restent sur ce téléphone.')),

    h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Intensité')),
      h('div', { class: 'seg' }, levels.map((l, i) =>
        h('button', { 'aria-pressed': String(st.level === i + 1), onclick: () => { st.level = i + 1; go(); } }, l.label))),
      h('p', { class: 'hint' }, levels[st.level - 1].desc),
      h('p', { class: 'hint fresh' },
        h('b', null, String(fresh)), ` carte${fresh > 1 ? 's' : ''} jamais vue${fresh > 1 ? 's' : ''} à ce niveau. `,
        S.seen && Object.keys(S.seen).some((k) => k.startsWith(st.mode + ':') && S.seen[k].length)
          ? h('button', { class: 'link', onclick: () => {
              if (!confirm('Remettre toutes les cartes de ce mode comme jamais vues ?')) return;
              for (const k of Object.keys(S.seen)) if (k.startsWith(st.mode + ':')) delete S.seen[k];
              go();
            } }, 'Tout revoir')
          : null)),

    h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Partie')),
      flirt ? null : h('div', { class: 'opt' }, h('span', null, 'Jokers par joueur'),
        h('div', { class: 'seg small' }, [0, 1, 2, 3].map((v) =>
          h('button', { 'aria-pressed': String(st.jokers === v), onclick: () => { st.jokers = v; go(); } }, String(v))))),
      h('div', { class: 'opt' }, h('span', null, 'Tours de table'),
        h('div', { class: 'seg small' }, [[5, '5'], [10, '10'], [0, '∞']].map(([v, l]) =>
          h('button', { 'aria-pressed': String(st.rounds === v), onclick: () => { st.rounds = v; go(); } }, l)))),
      h('div', { class: 'opt' }, h('span', null, 'Gages'),
        h('div', { class: 'seg small' }, [[true, 'Oui'], [false, 'Non']].map(([v, l]) =>
          h('button', { 'aria-pressed': String(st.gages === v), onclick: () => { st.gages = v; go(); } }, l)))),
      !flirt && st.gages ? h('div', { class: 'opt' }, h('span', null, 'Gage refusé'),
        h('div', { class: 'seg small wide' },
          h('button', { 'aria-pressed': String(!!st.penalites.verre), onclick: () => { st.penalites.verre = !st.penalites.verre; go(); } }, '+ verre'),
          h('button', { 'aria-pressed': String(!!st.penalites.sauce), onclick: () => { st.penalites.sauce = !st.penalites.sauce; go(); } }, '+ piment'))) : null,
      flirt && st.gages ? h('div', { class: 'opt' }, h('span', null, 'Sanctions'),
        h('div', { class: 'seg small' }, [[true, 'Oui'], [false, 'Non']].map(([v, l]) =>
          h('button', { 'aria-pressed': String(st.sanctions === v), onclick: () => {
            if (v && !st.sanctions && !confirm('Sanctions coquines (fessée sensuelle, mains attachées…) si un gage est refusé.\n\nÀ activer seulement si vous êtes d\'accord tous les deux. « Stop, on passe » restera toujours possible.')) return;
            st.sanctions = v; go();
          } }, l)))) : null,
      flirt && st.gages && st.sanctions ? h('div', { class: 'opt' }, h('span', null, 'Sanction qui monte'),
        h('div', { class: 'seg small' }, [[true, 'Oui'], [false, 'Non']].map(([v, l]) =>
          h('button', { 'aria-pressed': String(st.escalade === v), onclick: () => { st.escalade = v; go(); } }, l)))) : null,
      h('p', { class: 'hint' }, flirt
        ? (!st.gages ? 'Passer une carte est gratuit.'
          : st.sanctions ? 'Carte passée = un gage (+1). Gage refusé = une sanction coquine'
            + (st.escalade ? ', de plus en plus forte à chaque refus (1er Doux, 2e Complice, 3e Brûlant, sans dépasser l\'intensité choisie)' : '')
            + '. « Stop, on passe » reste toujours possible.'
          : 'Après une carte passée, un gage est proposé : +1 si tu le fais, et tu peux toujours le passer aussi.')
        : (st.gages
          ? 'Un joker permet de passer tranquille. Sans joker, passer = un gage. Le refuser coûte 2 points'
            + (st.penalites.verre ? ', un verre (alcool ou pas)' : '')
            + (st.penalites.sauce ? ', une cuillère de sauce pimentée' : '') + '.'
          : 'Un joker permet de passer sans perdre de point. Sans joker, passer coûte 1 point.'))),

    h('footer', { class: 'footer' },
      h('button', { class: 'btn primary big', disabled: !canStart,
        onclick: () => {
          if (flirt && !duoReady()) return;
          if (!flirt && missing.length) { toast(`Homme ou femme ? Touchez le « ? » de ${missing[0]}`); return; }
          if (S.game && S.game.active && !confirm('Une partie est en cours. En lancer une nouvelle ?')) return;
          startGame();
        } }, 'Distribuer les cartes'),
      !canStart ? h('p', { class: 'hint center' }, !flirt && n < 2 ? 'Il faut au moins 2 joueurs.' : 'Activez au moins une catégorie jouable.') : null));
}

/* ----- Écran de jeu ----- */
function viewGame() {
  const g = G();
  const card = g.card;
  const c = cur();
  const me = g.players[c];
  const n = g.players.length;
  const flirt = isFlirt(g);
  const found = card.cat === 'de' ? null : cardById(g.settings.mode, card.cat, card.id);
  const data = found ? [found.lvl, found.text, found.turns, found.fx] : null;
  const round = Math.floor(g.turn / n) + 1;

  const top = h('div', { class: 'top' },
    h('div', { class: 'who' },
      h('small', null, `Tour de table ${round}${g.settings.rounds ? ' / ' + g.settings.rounds : ''}`),
      'À toi, ', h('span', { class: 'name' }, me.name)),
    h('div', { class: 'top-btns' },
      h('button', { class: 'iconbtn', onclick: () => { overlay = 'scores'; render(); } }, 'Scores'),
      h('button', { class: 'iconbtn', 'aria-label': 'Accueil', onclick: () => { S.screen = 'setup'; go(); } }, 'Menu')));

  const rules = g.rules.length
    ? h('div', { class: 'rules' }, g.rules.map((r) =>
        h('div', { class: 'rule-item' }, h('b', null, 'Règle · '), r.text,
          h('span', { class: 'left' }, ` (encore ${Math.ceil(r.left / n)} tour${Math.ceil(r.left / n) > 1 ? 's' : ''})`))))
    : null;

  const dealKey = `${card.seq}${card.rerolled ? 'r' : ''}${{ gage: 'g', penalty: 'p', sanction: 's' }[g.step] || ''}`;
  const redCard = g.step === 'gage' || g.step === 'penalty' || g.step === 'sanction';
  const animate = dealKey !== lastDealt;
  lastDealt = dealKey;

  let body, actions;
  const pass = () => {
    if (flirt) return h('button', { class: 'btn', onclick: passTurn }, 'Passer');
    if (hasFx('frozen')) return h('button', { class: 'btn', disabled: true }, 'Jokers gelés');
    let label;
    if (hasFx('invert')) label = 'Passer (+1)';
    else if (me.jokers > 0) label = `Joker (${me.jokers})`;
    else label = g.settings.gages ? 'Passer (gage)' : 'Passer (−1)';
    return h('button', { class: 'btn', onclick: passTurn }, label);
  };

  if (g.step === 'gage') {
    const gc = cardById(g.settings.mode, 'gage', g.gage);
    body = [
      h('p', { class: 'kicker' }, flirt ? 'Carte passée… un gage, seulement si tu en as envie' : `${me.name} passe sans joker : gage !`),
      h('p', { class: 'text' }, gc ? fillText(gc.text, card) : 'Gage introuvable.'),
    ];
    actions = flirt
      ? h('div', { class: 'split' },
          h('button', { class: 'btn', onclick: () => {
            if (g.settings.sanctions) {
              me.refus = (me.refus || 0) + 1;
              // Sanction qui monte : 1er refus = Doux, 2e = Complice, 3e et + = Brûlant, sans dépasser l'intensité choisie
              g.sanctionLvl = g.settings.escalade ? Math.min(g.settings.level, me.refus) : null;
              g.sanction = takeFromDeck('sanction', g.sanctionLvl);
              g.step = 'sanction';
              go();
            }
            else { toast('Gage passé, sans souci'); endTurn(); }
          } }, g.settings.sanctions ? 'Refuser' : 'Passer aussi'),
          h('button', { class: 'btn primary', onclick: () => { addPoints(c, 1); toast(`+1 pour ${me.name}`); endTurn(); } }, 'Gage fait  +1'))
      : h('div', { class: 'split' },
          h('button', { class: 'btn', onclick: () => {
            addPoints(c, -2);
            const pen = g.settings.penalites || {};
            if (pen.verre || pen.sauce) { g.step = 'penalty'; go(); }
            else { toast(`${me.name} refuse : −2 points`); endTurn(); }
          } }, 'Refuser  −2'),
          h('button', { class: 'btn primary', onclick: () => { toast('Gage relevé, respect'); endTurn(); } }, 'Gage fait'));
  }

  else if (g.step === 'sanction') {
    const sc = cardById(g.settings.mode, 'sanction', g.sanction);
    const raw = sc && sc.raw ? sc.raw : [];
    const kind = raw[2];
    const nth = me.refus || 1;
    const extra = kind === 'dette' ? 'Dette : elle sera rappelée en fin de partie.'
      : kind === 'regle' ? `Règle active pendant ${raw[3]} tour${raw[3] > 1 ? 's' : ''}.` : null;
    body = [
      h('p', { class: 'kicker' }, `${me.name} refuse le gage : sanction !`,
        g.sanctionLvl ? h('small', { class: 'nth' }, `${nth}${nth === 1 ? 'er' : 'e'} refus · niveau ${LEVELS_FLIRT[g.sanctionLvl - 1].label}`) : null),
      h('p', { class: 'text' + (sc && sc.text.length > 110 ? ' long' : '') }, sc ? fillText(sc.text, card) : 'Sanction introuvable.'),
      h('p', { class: 'kicker bottom' }, extra ? extra + ' ' : '', 'Un « stop » de l\'un de vous deux, et on passe sans discuter.'),
    ];
    actions = h('div', { class: 'split' },
      h('button', { class: 'btn', onclick: () => { toast('On passe, sans souci'); endTurn(); } }, 'Stop, on passe'),
      h('button', { class: 'btn primary', onclick: () => {
        const other = g.players[card.o];
        if (kind === 'dette') {
          (g.dettes = g.dettes || []).push({ de: me.name, a: other.name, quoi: raw[3] });
          toast(`Dette notée : ${me.name} → ${other.name}`);
        } else if (kind === 'regle') {
          g.rules.push({ text: fillPlain(raw[4], card), left: raw[3] * n + 1, fx: null, pair: [card.cur, card.o] });
          toast('Privation active');
        } else toast('Sanction reçue');
        endTurn();
      } }, 'Sanction reçue'));
  }

  else if (g.step === 'penalty') {
    const pen = g.settings.penalites || {};
    body = [
      h('p', { class: 'kicker' }, `${me.name} refuse le gage`),
      h('ul', { class: 'penalty' },
        h('li', null, '−2 points'),
        pen.verre ? h('li', null, 'Un verre à boire', h('small', null, 'alcool ou pas, c\'est toi qui choisis')) : null,
        pen.sauce ? h('li', null, 'Une cuillère à café de sauce pimentée') : null),
    ];
    actions = h('button', { class: 'btn primary', onclick: () => { toast('Pénalité payée'); endTurn(); } }, 'C\'est fait');
  }

  else if (card.cat !== 'de' && !data) {
    // Carte perso supprimée pendant la partie
    body = [h('p', { class: 'text' }, 'Cette carte a été supprimée.')];
    actions = h('button', { class: 'btn primary', onclick: () => { drawCard(true); go(); } }, 'Autre carte');
  }

  else if (card.cat === 'question') {
    const pts = hasFx('doubleq') ? 2 : 1;
    body = [h('p', { class: 'text' }, fillText(data[1], card))];
    actions = h('div', { class: 'split' },
      pass(),
      h('button', { class: 'btn primary', onclick: () => { addPoints(c, pts); toast(`+${pts} pour ${me.name}`); endTurn(); } }, `Répondu  +${pts}`));
  }

  else if (card.cat === 'de') {
    const other = g.players[card.o];
    const faces = [['Geste', DICE.geste], ['Où', DICE.endroit], ['Combien', DICE.duree]];
    const tiles = faces.map(([label, list], k) => {
      const v = h('b', null, list[card.dice[k]][1]);
      return { el: h('div', { class: 'die' }, h('small', null, label), v), v, list, k };
    });
    const sentence = h('p', { class: 'dice-sentence' },
      `${DICE.geste[card.dice[0]][1]} ${DICE.endroit[card.dice[1]][1]} de `, h('strong', null, other.name),
      ` pendant ${DICE.duree[card.dice[2]][1]}.`);
    body = [h('p', { class: 'kicker' }, 'Le hasard décide'), h('div', { class: 'dice' }, tiles.map((t) => t.el)), sentence];
    // Petite animation de lancer : les faces défilent puis se posent sur le vrai tirage
    if (animate) {
      sentence.style.opacity = '0';
      let ticks = 0;
      timerId = setInterval(() => {
        ticks++;
        for (const t of tiles) {
          const ok = t.list.filter((x) => x[0] <= g.settings.level);
          t.v.textContent = ticks >= 9 + t.k * 3 ? t.list[card.dice[t.k]][1] : ok[rand(ok.length)][1];
        }
        if (ticks >= 15) { clearInterval(timerId); timerId = null; sentence.style.opacity = '1'; }
      }, 70);
    }
    const pts = hasFx('double') ? 4 : 2;
    actions = h('div', null,
      h('div', { class: 'split' },
        pass(),
        h('button', { class: 'btn primary', onclick: () => { addPoints(c, pts); toast(`+${pts} pour ${me.name}`); endTurn(); } }, `Fait  +${pts}`)),
      card.rerolled ? null : h('button', { class: 'btn ghost', onclick: () => {
        card.dice = rollDice(g.settings.level); card.rerolled = true; go();
      } }, 'Relancer les dés (une fois)'));
  }

  else if (card.cat === 'action') {
    const pts = hasFx('double') ? 4 : 2;
    body = [h('p', { class: 'text' }, fillText(data[1], card))];
    actions = h('div', { class: 'split' },
      pass(),
      h('button', { class: 'btn primary', onclick: () => { addPoints(c, pts); toast(`+${pts} pour ${me.name}`); endTurn(); } }, `Fait  +${pts}`));
  }

  else if (card.cat === 'debat') {
    const pro = g.players[card.cur], con = g.players[card.o];
    body = [
      h('p', { class: 'kicker' }, 'Pour ou contre ?'),
      h('p', { class: 'text' }, fillText(data[1], card)),
      h('div', { class: 'sides' },
        h('div', null, h('small', null, 'Pour'), h('b', null, pro.name)),
        h('div', null, h('small', null, 'Contre'), h('b', null, con.name))),
    ];
    const timerBtn = h('button', { class: 'btn' }, 'Chrono 1 min');
    timerBtn.addEventListener('click', () => {
      if (timerId) clearInterval(timerId);
      let left = 60;
      timerBtn.textContent = '1:00';
      timerId = setInterval(() => {
        left--;
        timerBtn.textContent = left > 0 ? `0:${String(left).padStart(2, '0')}` : 'Temps écoulé !';
        if (left <= 0) { clearInterval(timerId); timerId = null; }
      }, 1000);
    });
    const win = (i) => { addPoints(i, 2); toast(`+2 pour ${g.players[i].name}`); endTurn(); };
    actions = h('div', null,
      timerBtn,
      h('p', { class: 'ask' }, 'Le groupe vote : qui a gagné ?'),
      h('div', { class: 'split' },
        h('button', { class: 'btn primary', onclick: () => win(card.cur) }, pro.name),
        h('button', { class: 'btn primary', onclick: () => win(card.o) }, con.name)),
      h('button', { class: 'btn ghost', onclick: () => { addPoints(card.cur, 1); addPoints(card.o, 1); toast('Égalité : +1 chacun'); endTurn(); } }, 'Égalité  +1 chacun'));
  }

  else if (card.cat === 'vote') {
    body = [h('p', { class: 'text' }, fillText(data[1], card))];
    if (g.step === 'voted') {
      const chosen = g.players[g.pick];
      const other = g.players[g.pick === 0 ? 1 : 0];
      body.push(h('p', { class: 'verdict' }, h('strong', null, chosen.name),
        ` est ${accord(chosen.g, 'désigné', 'désignée', 'désigné·e')}. `
        + (flirt ? `${other.name} peut réclamer un baiser en gage.` : '30 secondes pour se justifier !')));
      actions = h('button', { class: 'btn primary', onclick: endTurn }, 'Carte suivante');
    } else {
      body.push(h('p', { class: 'kicker bottom' }, flirt ? 'Au 3, pointez l\'un de vous deux.' : 'Au 3, tout le monde pointe quelqu\'un du doigt.'));
      actions = h('div', null,
        h('p', { class: 'ask' }, flirt ? 'Qui a été désigné ?' : 'Qui a reçu le plus de votes ?'),
        h('div', { class: 'grid' }, g.players.map((p, i) =>
          h('button', { class: 'btn', onclick: () => { g.step = 'voted'; g.pick = i; go(); } }, p.name))));
    }
  }

  else if (card.cat === 'twist') {
    const [, text, turns, fx] = data;
    body = [
      h('p', { class: 'text' }, fillText(text, card)),
      h('p', { class: 'kicker bottom' }, `Pendant ${turns} tour${turns > 1 ? 's' : ''} de table`),
    ];
    actions = h('button', { class: 'btn primary', onclick: () => {
      g.rules.push({ text: fillPlain(text, card), left: turns * n, fx: fx || null, pair: [card.cur, card.o] });
      toast('Nouvelle règle active');
      drawCard(true); // même joueur : le twist ne consomme pas son tour
      go();
    } }, 'Compris, on joue');
  }

  return h('main', { class: `game${flirt ? ' flirt' : ''}` },
    top, rules,
    h('article', { class: `card${animate ? ' deal' : ''}`, style: `--cat: var(--c-${g.step === 'sanction' ? 'sanction' : redCard ? 'gage' : card.cat})` },
      h('div', { class: 'kind' }, h('span', null, g.step === 'penalty' ? 'Pénalité' : g.step === 'sanction' ? 'Sanction' : catInfo(redCard ? 'gage' : card.cat, flirt).label), h('span', null, `n° ${String(card.seq).padStart(2, '0')}`)),
      body),
    h('div', { class: 'actions' }, actions));
}

/* ----- Mes cartes (cartes perso) ----- */
let draft = { cat: 'question', lvl: 1, text: '' };

function viewCustom() {
  const mode = S.settings.mode, flirt = mode === 'flirt';
  const cats = CUSTOM_CATS[mode];
  if (!cats.includes(draft.cat)) draft.cat = 'question';
  const levels = flirt ? LEVELS_FLIRT : LEVELS;
  const mine = S.custom.filter((c) => c.mode === mode);
  const examples = {
    question: flirt ? 'Ex. : Quel est ton plus beau souvenir de vacances avec {autre} ?' : 'Ex. : Quel est le pire cadeau que {autre} t\'a fait ?',
    action: flirt ? 'Ex. : Fais un câlin de 20 secondes à {autre}.' : 'Ex. : Imite {autre} au réveil.',
    debat: 'Ex. : Le ketchup va avec tout.',
    vote: flirt ? 'Ex. : Qui de nous deux ronfle le plus ?' : 'Ex. : Qui finira prof ?',
    gage: flirt ? 'Ex. : Prépare le petit-déjeuner de {autre} demain.' : 'Ex. : Fais la vaisselle de toute la soirée.',
    sanction: 'Ex. : {autre} choisit le film de demain soir, sans discussion.',
  };
  // Dans le champ, on écrit {joueur} et {autre} (lisible) ; on stocke {p} et {o}.
  const show = (t) => t.replace(/\{p\}/g, '{joueur}').replace(/\{o\}/g, '{autre}');

  const area = h('textarea', { id: 'custom-text', class: 'name-field area', maxlength: '200', rows: '3',
    placeholder: examples[draft.cat], oninput: (e) => { draft.text = e.target.value; } });
  area.value = draft.text;

  const insert = (tok) => {
    const a = document.getElementById('custom-text');
    const s = a.selectionStart ?? a.value.length, e = a.selectionEnd ?? s;
    a.value = (a.value.slice(0, s) + tok + a.value.slice(e)).slice(0, 200);
    draft.text = a.value;
    a.focus();
    a.setSelectionRange(s + tok.length, s + tok.length);
  };

  function add() {
    const text = draft.text.trim().replace(/\s+/g, ' ')
      .replace(/\{joueur\}/gi, '{p}').replace(/\{autre\}/gi, '{o}').slice(0, 200);
    if (text.length < 5) { toast('Carte trop courte'); return; }
    if (mine.length >= MAX_CUSTOM) { toast(`${MAX_CUSTOM} cartes perso maximum`); return; }
    if (mine.some((c) => c.cat === draft.cat && c.text.toLowerCase() === text.toLowerCase())) { toast('Cette carte existe déjà'); return; }
    S.custom.push({ id: 'c' + Date.now().toString(36) + rand(1e6).toString(36), mode, cat: draft.cat, lvl: draft.lvl, text });
    draft.text = '';
    toast('Carte ajoutée au paquet');
    go();
  }

  return h('main', { class: `custom${flirt ? ' flirt' : ''}` },
    h('div', { class: 'top' },
      h('div', { class: 'who' }, h('small', null, flirt ? 'Mode À deux · Flirt' : 'Mode Soirée'), 'Mes cartes'),
      h('button', { class: 'iconbtn', onclick: () => { S.screen = 'setup'; go(); } }, 'Retour')),

    h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Nouvelle carte')),
      h('div', { class: 'seg cats' }, cats.map((c) =>
        h('button', { 'aria-pressed': String(draft.cat === c), onclick: () => { draft.cat = c; go(); } }, catInfo(c, flirt).label))),
      area,
      h('div', { class: 'tokens' },
        h('button', { class: 'btn small', onclick: () => insert('{joueur}') }, '+ joueur qui joue'),
        h('button', { class: 'btn small', onclick: () => insert('{autre}') }, '+ autre joueur')),
      h('p', { class: 'hint' }, '{joueur} et {autre} seront remplacés par les prénoms pendant la partie.'),
      h('p', { class: 'label' }, 'Intensité'),
      h('div', { class: 'seg' }, levels.map((l, i) =>
        h('button', { 'aria-pressed': String(draft.lvl === i + 1), onclick: () => { draft.lvl = i + 1; go(); } }, l.label))),
      h('p', { class: 'hint' }, 'La carte sort aux parties de cette intensité et au-dessus.'),
      h('button', { class: 'btn primary', style: 'margin-top:14px', onclick: add }, 'Ajouter au paquet')),

    h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Déjà écrites'), h('span', { class: 'count' }, String(mine.length))),
      mine.length
        ? cats.map((c) => {
            const items = mine.filter((x) => x.cat === c);
            if (!items.length) return null;
            return h('div', { class: 'mine-group' },
              h('div', { class: 'mine-cat' }, catInfo(c, flirt).label),
              items.map((x) => h('div', { class: 'mine', style: `--cat: var(--c-${c})` },
                h('span', { class: 't' }, show(x.text), h('small', null, levels[x.lvl - 1].label)),
                h('button', { 'aria-label': 'Supprimer cette carte', onclick: () => {
                  if (!confirm('Supprimer cette carte ?')) return;
                  S.custom = S.custom.filter((y) => y.id !== x.id);
                  go();
                } }, '×'))));
          })
        : h('p', { class: 'hint' }, 'Aucune carte pour l\'instant. Elles sont enregistrées sur ce téléphone uniquement.')));
}

/* ----- Panneau des scores ----- */
function viewScores() {
  const g = G();
  const order = g.players.map((p, i) => i).sort((a, b) => g.players[b].score - g.players[a].score);
  const close = () => { overlay = null; render(); };
  return h('div', { class: 'sheet', onclick: (e) => { if (e.target.classList.contains('sheet')) close(); } },
    h('div', { class: 'panel' },
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Scores'), h('button', { class: 'iconbtn', onclick: close }, 'Fermer')),
      order.map((i) => {
        const p = g.players[i];
        return h('div', { class: 'score-row' },
          h('div', { class: 'n' }, p.name, isFlirt(g) ? null : h('small', null, `${p.jokers} joker${p.jokers > 1 ? 's' : ''}`)),
          h('button', { class: 'mini', 'aria-label': `Retirer un point à ${p.name}`, onclick: () => { p.score--; go(); } }, '−'),
          h('span', { class: 'pts' }, String(p.score)),
          h('button', { class: 'mini', 'aria-label': `Ajouter un point à ${p.name}`, onclick: () => { p.score++; go(); } }, '+'));
      }),
      h('p', { class: 'hint' }, 'Les − et + servent aux pénalités des twists.'),
      h('button', { class: 'btn primary', style: 'margin-top:14px', onclick: () => { if (confirm('Terminer la partie maintenant ?')) finish(); } }, 'Terminer la partie')));
}

/* ----- Fin de partie ----- */
function viewEnd() {
  const g = G();
  const ranked = [...g.players].sort((a, b) => b.score - a.score);
  const top = ranked[0].score;
  const winners = ranked.filter((p) => p.score === top).map((p) => p.name);
  return h('main', { class: `end${isFlirt(g) ? ' flirt' : ''}` },
    h('div', { class: 'eyebrow' }, 'Fin de partie'),
    h('h1', null, winners.length > 1 ? 'Égalité !' : winners[0]),
    h('p', { class: 'muted' }, winners.length > 1 ? winners.join(' et ') + ` à ${top} points` : `remporte la partie avec ${top} point${Math.abs(top) > 1 ? 's' : ''}`),
    h('ol', { class: 'ranking' }, ranked.map((p) =>
      h('li', null, h('span', null, p.name), h('b', null, String(p.score))))),
    g.dettes && g.dettes.length ? h('section', { class: 'dettes' },
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Ce que vous vous devez'), h('span', { class: 'count' }, String(g.dettes.length))),
      g.dettes.map((d) => h('div', { class: 'dette' },
        h('small', null, `${d.de} doit à ${d.a}`), d.quoi)),
      h('p', { class: 'hint' }, 'Faites une capture d\'écran pour ne rien oublier.')) : null,
    h('div', { class: 'footer' },
      h('button', { class: 'btn primary big', onclick: () => { S.settings.mode = g.settings.mode; startGame(); } }, 'Rejouer'),
      h('button', { class: 'btn', style: 'margin-top:10px', onclick: () => { S.screen = 'setup'; go(); } }, 'Accueil')));
}

/* ---------- Démarrage ---------- */
// Mode démo pour les tests visuels : ?demo[&cat=debat][&scores]
(function demo() {
  const q = new URLSearchParams(location.search);
  if (!q.has('demo')) return;
  S = freshState();
  S.players = ['Mathys', 'Clara', 'Lucas', 'Inès'];
  S.duo = ['Mathys', 'Clara'];
  S.genders = { mathys: 'h', clara: 'f', lucas: 'h', 'inès': 'f' };
  S.duoG = ['h', 'f'];
  S.settings.level = Number(q.get('level')) || 2;
  if (q.get('mode') === 'flirt') S.settings.mode = 'flirt';
  if (q.has('mine')) {
    S.custom = [
      { id: 'c1', mode: S.settings.mode, cat: 'question', lvl: 1, text: 'Quel est le pire cadeau que {o} t\'a fait ?' },
      { id: 'c2', mode: S.settings.mode, cat: 'action', lvl: 2, text: 'Imite {o} au réveil.' },
    ];
  }
  if (q.has('pen')) S.settings.penalites = { verre: true, sauce: true };
  if (q.has('setup')) return;
  if (q.has('custom')) { S.screen = 'custom'; return; }
  startGame();
  const cat = q.get('cat');
  if (cat === 'de' && S.settings.mode === 'flirt') {
    S.game.card = { cat: 'de', id: null, cur: 0, o: 1, seq: 1, dice: rollDice(S.settings.level), rerolled: false };
  } else if (cat && (S.settings.mode === 'flirt' ? FLIRT : CARDS)[cat]) {
    const all = pool(S.settings.mode, cat, S.settings.level).filter((c) => c.lvl === S.settings.level);
    const pick = all.find((c) => /\{o\}|\{p\}/.test(c.text) && cat !== 'debat') || all[0];
    S.game.card.cat = cat;
    S.game.card.id = pick.id;
  }
  if (q.has('gage')) {
    const all = pool(S.settings.mode, 'gage', S.settings.level).filter((c) => c.lvl === S.settings.level);
    S.game.gage = (all.find((c) => /\{o\}/.test(c.text)) || all[0]).id;
    S.game.step = 'gage';
  }
  if (q.has('sanction')) {
    S.game.settings.sanctions = true;
    const all = pool(S.settings.mode, 'sanction', S.settings.level).filter((c) => c.lvl === S.settings.level);
    const want = q.get('sanction');
    S.game.sanction = ((want && all.find((c) => c.raw && c.raw[2] === want)) || all[all.length - 1]).id;
    S.game.sanctionLvl = S.settings.level;
    S.game.players[0].refus = S.settings.level;
    S.game.step = 'sanction';
  }
  if (q.has('penalty')) {
    S.game.settings.penalites = { verre: true, sauce: true };
    S.game.step = 'penalty';
  }
  if (q.has('rule')) S.game.rules.push({ text: 'Les actions rapportent double.', left: 8, fx: 'double', pair: [0, 1] });
  if (q.has('scores')) { S.game.players.forEach((p, i) => (p.score = [5, 3, 7, 2][i])); overlay = 'scores'; }
  if (q.has('dettes')) S.game.dettes = [
    { de: 'Mathys', a: 'Clara', quoi: 'Un massage de 10 minutes, à réclamer d\'ici dimanche soir' },
    { de: 'Clara', a: 'Mathys', quoi: 'Le petit-déjeuner au lit demain matin' },
  ];
  if (q.has('privation')) S.game.rules.push({ text: 'Mathys n\'a pas le droit de toucher Clara (chaque contact = un bisou)', left: 3, fx: null, pair: [0, 1] });
  if (q.has('end')) { S.game.players.forEach((p, i) => (p.score = [5, 3, 7, 2][i])); S.game.active = false; S.screen = 'end'; }
})();

render();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
