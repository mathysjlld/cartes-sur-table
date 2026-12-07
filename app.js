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
  twist:    { label: 'Twist',    desc: 'Des règles douces… ou pas' },
};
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
    settings: {
      mode: 'soiree',
      cats: { question: true, action: true, debat: true, vote: true, twist: true },
      level: 1, jokers: 2, rounds: 10,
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
const deckOf = (g) => (isFlirt(g) ? FLIRT : CARDS);
const catInfo = (cat, flirt) => (flirt ? FLIRT_CAT[cat] : CAT[cat]);

function addPoints(i, n) { G().players[i].score += n; }

function availableCats(noTwist) {
  const g = G();
  const flirt = isFlirt(g);
  return Object.keys(CAT).filter((c) =>
    g.settings.cats[c] &&
    (!flirt || FLIRT_CAT[c]) &&
    (c !== 'vote' || flirt || g.players.length >= 3) &&
    (c !== 'twist' || (!noTwist && g.turn > 0 && g.rules.length < 2))
  );
}

function takeFromDeck(cat) {
  const g = G();
  if (!g.decks[cat] || g.decks[cat].length === 0) {
    const idx = deckOf(g)[cat].map((c, i) => [c[0], i]).filter(([lvl]) => lvl <= g.settings.level).map(([, i]) => i);
    g.decks[cat] = shuffle(idx);
  }
  return g.decks[cat].pop();
}

function drawCard(noTwist) {
  const g = G();
  const cats = availableCats(noTwist);
  const cat = weighted(cats.map((c) => [c, CAT[c].weight * (c === g.lastCat ? 0.5 : 1)]));
  const c = cur();
  const others = g.players.map((_, i) => i).filter((i) => i !== c);
  g.card = { cat, idx: takeFromDeck(cat), cur: c, o: others[rand(others.length)], seq: (g.card ? g.card.seq : 0) + 1 };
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
  const names = S.settings.mode === 'flirt' ? S.duo.map((n) => n.trim()) : S.players;
  S.game = {
    active: true,
    settings: JSON.parse(JSON.stringify(S.settings)),
    players: names.map((name) => ({ name, score: 0, jokers: S.settings.jokers })),
    turn: 0, rules: [], decks: {}, card: null, lastCat: null,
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
  // En flirt, dire non ne coûte jamais rien : le consentement n'est pas un enjeu de points.
  if (isFlirt(g)) { toast('Carte passée, sans souci'); return endTurn(); }
  if (hasFx('frozen')) return;
  if (hasFx('invert')) { addPoints(c, 1); toast(`${p.name} passe… et gagne 1 point`); }
  else if (p.jokers > 0) { p.jokers--; toast(`Joker utilisé — reste ${p.jokers}`); }
  else { addPoints(c, -1); toast(`${p.name} passe : −1 point`); }
  for (const r of g.rules) {
    if (r.fx === 'link' && r.pair.includes(c)) {
      const other = r.pair[0] === c ? r.pair[1] : r.pair[0];
      addPoints(other, -1);
      toast(`Liés : ${g.players[other].name} perd aussi 1 point`);
    }
  }
  endTurn();
}

/* ---------- Rendu ---------- */
function go() { save(); render(); }

function render() {
  if (timerId) { clearInterval(timerId); timerId = null; }
  const app = document.getElementById('app');
  let view;
  if (S.screen === 'game' && S.game && S.game.active) view = viewGame();
  else if (S.screen === 'end' && S.game) view = viewEnd();
  else { S.screen = 'setup'; view = viewSetup(); }
  app.replaceChildren(view);
  if (overlay === 'scores' && S.screen === 'game') app.append(viewScores());
}

// Remplace {p} et {o} par les prénoms, en gras.
function fillText(text, card) {
  const g = G();
  return text.split(/(\{p\}|\{o\})/).map((part) => {
    if (part === '{p}') return h('strong', null, g.players[card.cur].name);
    if (part === '{o}') return h('strong', null, g.players[card.o].name);
    return part;
  });
}
function fillPlain(text, card) {
  const g = G();
  return text.replace(/\{p\}/g, g.players[card.cur].name).replace(/\{o\}/g, g.players[card.o].name);
}

/* ----- Écran d'accueil ----- */
function viewSetup() {
  const st = S.settings;
  const flirt = st.mode === 'flirt';
  const n = S.players.length;
  const levels = flirt ? LEVELS_FLIRT : LEVELS;
  const playable = flirt
    ? ['question', 'action', 'vote'].some((c) => st.cats[c])
    : ['question', 'action', 'debat'].some((c) => st.cats[c]) || (st.cats.vote && n >= 3);
  const canStart = (flirt || n >= 2) && playable;

  // Mode flirt : les deux prénoms sont vérifiés au clic (les champs ne re-rendent pas l'écran pour garder le clavier ouvert)
  function duoReady() {
    const [a, b] = S.duo.map((x) => x.trim());
    if (!a || !b) { toast('Entrez vos deux prénoms'); return false; }
    if (a.toLowerCase() === b.toLowerCase()) { toast('Deux prénoms différents, svp'); return false; }
    return true;
  }
  const duoField = (i, ph) => h('input', {
    id: `duo-${i}`, class: 'name-field', type: 'text', placeholder: ph, maxlength: '20',
    autocomplete: 'off', autocapitalize: 'words', enterkeyhint: i ? 'done' : 'next', value: S.duo[i],
    oninput: (e) => { S.duo[i] = e.target.value.replace(/\s+/g, ' ').slice(0, 20); save(); },
  });

  function addPlayer(ev) {
    ev.preventDefault();
    const input = document.getElementById('name-input');
    const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 20);
    if (!name) return;
    if (S.players.some((p) => p.toLowerCase() === name.toLowerCase())) { toast('Ce prénom est déjà pris'); return; }
    if (S.players.length >= MAX_PLAYERS) { toast(`${MAX_PLAYERS} joueurs maximum`); return; }
    S.players.push(name);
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
      h('div', { class: 'duo' }, duoField(0, 'Ton prénom'), h('span', { class: 'amp' }, '&'), duoField(1, 'Son prénom')),
      h('p', { class: 'hint' }, 'Passer une carte est toujours gratuit. On ne fait que ce dont on a envie tous les deux.'))
    : h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Joueurs'), h('span', { class: 'count' }, `${n}`)),
      h('form', { class: 'row', onsubmit: addPlayer },
        h('input', { id: 'name-input', class: 'name-field', type: 'text', placeholder: 'Prénom', maxlength: '20', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'done' }),
        h('button', { class: 'btn add', type: 'submit' }, 'Ajouter')),
      n ? h('div', { class: 'chips' }, S.players.map((p, i) =>
            h('span', { class: 'chip' }, p,
              h('button', { 'aria-label': `Retirer ${p}`, onclick: () => { S.players.splice(i, 1); go(); } }, '×'))))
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
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Intensité')),
      h('div', { class: 'seg' }, levels.map((l, i) =>
        h('button', { 'aria-pressed': String(st.level === i + 1), onclick: () => { st.level = i + 1; go(); } }, l.label))),
      h('p', { class: 'hint' }, levels[st.level - 1].desc)),

    h('section', null,
      h('div', { class: 'section-title' }, h('span', { class: 'eyebrow' }, 'Partie')),
      flirt ? null : h('div', { class: 'opt' }, h('span', null, 'Jokers par joueur'),
        h('div', { class: 'seg small' }, [0, 1, 2, 3].map((v) =>
          h('button', { 'aria-pressed': String(st.jokers === v), onclick: () => { st.jokers = v; go(); } }, String(v))))),
      h('div', { class: 'opt' }, h('span', null, 'Tours de table'),
        h('div', { class: 'seg small' }, [[5, '5'], [10, '10'], [0, '∞']].map(([v, l]) =>
          h('button', { 'aria-pressed': String(st.rounds === v), onclick: () => { st.rounds = v; go(); } }, l)))),
      flirt ? null : h('p', { class: 'hint' }, 'Un joker permet de passer sans perdre de point. Sans joker, passer coûte 1 point.')),

    h('footer', { class: 'footer' },
      h('button', { class: 'btn primary big', disabled: !canStart,
        onclick: () => {
          if (flirt && !duoReady()) return;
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
  const data = deckOf(g)[card.cat][card.idx];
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

  const animate = card.seq !== lastDealt;
  lastDealt = card.seq;

  let body, actions;
  const pass = () => {
    if (flirt) return h('button', { class: 'btn', onclick: passTurn }, 'Passer');
    if (hasFx('frozen')) return h('button', { class: 'btn', disabled: true }, 'Jokers gelés');
    let label;
    if (hasFx('invert')) label = 'Passer (+1)';
    else if (me.jokers > 0) label = `Joker (${me.jokers})`;
    else label = 'Passer (−1)';
    return h('button', { class: 'btn', onclick: passTurn }, label);
  };

  if (card.cat === 'question') {
    body = [h('p', { class: 'text' }, fillText(data[1], card))];
    actions = h('div', { class: 'split' },
      pass(),
      h('button', { class: 'btn primary', onclick: () => { addPoints(c, 1); toast(`+1 pour ${me.name}`); endTurn(); } }, 'Répondu  +1'));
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
      h('p', { class: 'text' }, data[1]),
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
    body = [h('p', { class: 'text' }, data[1])];
    if (g.step === 'voted') {
      const chosen = g.players[g.pick];
      const other = g.players[g.pick === 0 ? 1 : 0];
      body.push(h('p', { class: 'verdict' }, h('strong', null, chosen.name),
        flirt ? ` est désigné·e. ${other.name} peut réclamer un baiser en gage.` : ' est désigné·e. 30 secondes pour se justifier !'));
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
    h('article', { class: `card${animate ? ' deal' : ''}`, style: `--cat: var(--c-${card.cat})` },
      h('div', { class: 'kind' }, h('span', null, catInfo(card.cat, flirt).label), h('span', null, `n° ${String(card.seq).padStart(2, '0')}`)),
      body),
    h('div', { class: 'actions' }, actions));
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
  S.settings.level = Number(q.get('level')) || 2;
  if (q.get('mode') === 'flirt') S.settings.mode = 'flirt';
  if (q.has('setup')) return;
  startGame();
  const deck = deckOf(S.game);
  const cat = q.get('cat');
  if (cat && deck[cat]) {
    const lvl = S.settings.level;
    const withName = deck[cat].findIndex((c) => c[0] === lvl && /\{o\}|\{p\}/.test(c[1]));
    S.game.card.cat = cat;
    S.game.card.idx = withName >= 0 && cat !== 'debat' ? withName : Math.max(0, deck[cat].findIndex((c) => c[0] === lvl));
  }
  if (q.has('rule')) S.game.rules.push({ text: 'Les actions rapportent double.', left: 8, fx: 'double', pair: [0, 1] });
  if (q.has('scores')) { S.game.players.forEach((p, i) => (p.score = [5, 3, 7, 2][i])); overlay = 'scores'; }
  if (q.has('end')) { S.game.players.forEach((p, i) => (p.score = [5, 3, 7, 2][i])); S.game.active = false; S.screen = 'end'; }
})();

render();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
