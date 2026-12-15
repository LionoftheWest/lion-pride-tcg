/**
 * Lion Pride TCG — Discord Activity front-end.
 *
 * The v2 UI (docs/design.md): the top bar, the main pane (Home / Collection / Hunt /
 * Community / Shop / Leaderboard), and the dock. ui-v2*.js paint the screens; this file
 * keeps the session, the pack reveal, the Hunt and the card viewer. The pulls stream
 * (SSE) and the room socket (presence, shared pack-opens, reactions) stay open the
 * whole session. The old v1 screens were removed on 2026-10-03.
 */
import { DiscordSDK } from '@discord/embedded-app-sdk';
import { openSlots, squadDown, hasAttacker, noAction } from './squad-pick.js';
import { huntV2Step, v2Waiter } from './hunt-v2-wait.js';
import { setRewardsFrom } from './achievements.js';
import { thumb, revealThumb, installImgFallback } from './thumb.js';
import { mtToday, nextMtMidnightISO } from './mt-time.js';
installImgFallback();
import { mountBoss, preloadBoss } from './boss-lazy.js';
import { setFlair, flairHTML } from './flair.js';
import { modelFor } from './boss-models.js';
import { elIcon } from './element-icons.js';
import { cardElement, ELEMENTS, ELEMENT_ORDER } from './elements.js';
import { releaseEffects, initEffects, fillViewerEffect, nameBadge, playOnMember, effectsEnabled, packPrank, runPackPrank, breakable, badgeOf } from './effects-ui.js';
import { openChooser, showMultiReveal } from './ui-v2-open.js';
import { makeOpenGate } from './open-gate.js';
import { initV2, closeMemberOnShell, renderHomeV2, renderCollectionV2, disposeHomeV2, paintVoice, paintPulls, homeTick, openMember, refreshCollectionBadge, avatarHTML, toast } from './ui-v2.js';
import { openNotifsV2, openLeaderboardV2, renderLeaderboardV2, renderTradingV2, tradeActions, openTradeWith, liveTrades } from './ui-v2-social.js';
import { initDailies } from './ui-v2-dailies.js';
import { initShop, renderShopV2, disposeShop, repaintShards } from './ui-v2-shop.js';
import { initDungeon, renderDungeonV2, disposeDungeon, advTabs, dg, showHuntV2, huntV2Active, huntLive } from './ui-v2-dungeon.js';
import { gateHTML, wireGate } from './ui-v2-gate.js';
import { initSubtabs } from './subtabs.js';
import { initTutorial } from './ui-v2-tutorial.js';
import { every, isIdle } from './poll.js';
import { watchSizeClass } from './ui3/size-class.js';
import { createLoader, paintLoader, writeHint } from './ui3/loader.js';
import { startShell } from './ui3/shell.js';
import { openCardPicker, repaintCardPicker } from './ui3/card-picker.js';
import { fitViewer, watchViewerFit } from './ui3/viewer-fit.js';
import { styleViewerButtons, spendClasses } from './ui3/viewer.js';
import { fmtFor } from './ui3/number.js';
import { TOKENS } from './tokens.js';
import { icon as ui3Icon } from './ui3/icons.js';
import { button as ui3Button, iconButton as ui3IconButton, pager as ui3Pager } from './ui3/components.js';
import { button as u3Button, iconButton as u3IconButton } from './ui3/components.js';
import { initSettingsWindow, reduceEffects } from './ui3/settings.js';
import { startAvatarFx } from './ui3/avatarfx.js';
import { initLeaderboardWindow, openLeaderboardWindow } from './ui3/leaderboard.js';
import { initEventsWindow } from './ui3/events.js';
import { openOpenWindow, prefetchSets, knownLastSet, openErrorAction } from './ui3/open-window.js';
import { bestLast, bestIndex, revealOrder, clipUrl, clipSource, clipBlob, packSet, releaseClips, fitCards, rarePacks, newMark, PACK_RATIO, PACK_GAP_MS, STACK_LAYERS, stackTimeline, stackDepth } from './ui3/pack-reveal.js';
import { counter as u3Counter } from './ui3/components.js';
import { initExplain, explainBtn, maybeExplain, placeExplain } from './ui-v2-explain.js';
import { initHelp } from './ui-v2-help.js';
import { initReport } from './ui-v2-report.js';
import { initMobile, isPhone } from './mobile.js';
import { mergeFightRows } from './hunt-merge.js';
import { setStatBalance } from './stat-labels.js';

const el = (id) => document.getElementById(id);
const setStatus = (t) => { el('status').textContent = t; };
const loaderMsg = (t) => { const m = el('loaderMsg'); if (m) m.textContent = t; };
// UI-56: the v3 loader. index.html draws it when the last session stored the hint (body.ui3-boot); the flag itself comes
// only after the sign-in. Flag off or no hint: ldr3 is null and the loader is exactly the old one.
const ldr3 = document.body.classList.contains('ui3-boot')
  ? createLoader({ paint: (v) => paintLoader(document, v) }) : null;
const ldr3Stop = ldr3 ? watchSizeClass(window) : null; // body[data-size] for the loader CSS (tiny); startV3 replaces this watcher
ldr3 && el('ldr3Retry')?.addEventListener('click', () => location.reload());
// Escape for HTML. Includes the double and single quote so a value placed inside
// a quoted attribute (for example data-name="${esc(...)}") cannot break out of the
// attribute and inject a handler. A display name is player-controlled, so this
// matters for every name on screen.
const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const RARITY_LABEL = {
  normal: 'Normal',
  illustrated_rare: 'Illustrated Rare',
  secret_rare: 'Secret Rare',
  full_art: 'Full Art',
  gold: 'Gold',
  promo: 'Promo',
  event: 'Event',
};
const REACTIONS = ['🔥', '😮', '👏', '🎉', '❤️'];
// Rank tiers so we can detect a "rare pull" (Secret Rare or better) for the
// celebration. Event/Promo count as special too.
const RARITY_RANK = { normal: 0, illustrated_rare: 1, secret_rare: 2, full_art: 3, gold: 4, event: 3, promo: 2 };
const isRarePull = (cards) => cards.some((c) => (RARITY_RANK[c.rarity] ?? 0) >= 2);
// view -> cached dataset (key + endpoint) for the card views
const DATA = { collection: { key: 'collection', ep: '/api/collection' } };

// ---- Sound effects — synthesized in-browser (Web Audio), no asset files ------
// Each entry is a named "slot" so a real recording can replace it later. Sounds
// play locally per user (never into the voice call). Audio needs a user gesture
// to start, so we unlock the context on the first click.
const SFX = (() => {
  let ctx = null;
  let master = null;
  let noise = null;
  let muted = (typeof localStorage !== 'undefined' && localStorage.getItem('lp_muted') === '1');

  function ensure() {
    if (ctx) return ctx;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.55;
      master.connect(ctx.destination);
      const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
      noise = buf;
      loadSamples();
    } catch { ctx = null; }
    return ctx;
  }
  // Real recorded attack sounds (public/sfx/<element>.mp3). Fall back to the
  // synthesized slot below until a sample finishes decoding.
  const ELEMENT_SFX = ['fire', 'water', 'lightning', 'ice', 'nature', 'earth', 'air', 'shadow', 'light', 'arcane', 'psychic', 'toxic', 'metal', 'physical'];
  const BOSS_SFX = ['curse', 'defeat', 'enrage', 'slam', 'strike', 'stunned'];
  const MON_SFX = ['roar1', 'roar2', 'roar3', 'roar4', 'growl1', 'growl2', 'growl3'];
  const UI_SFX = ['tear', 'flip', 'page', 'rare', 'reveal', 'click'];
  const samples = {};
  let samplesLoading = false;
  function decodeInto(url, key) {
    fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
      .then((buf) => ctx.decodeAudioData(buf))
      .then((audio) => { samples[key] = audio; })
      .catch(() => {});
  }
  function loadSamples() {
    if (samplesLoading || !ctx) return;
    samplesLoading = true;
    for (const n of ELEMENT_SFX) decodeInto(`sfx/${n}.mp3`, n);
    for (const n of BOSS_SFX) decodeInto(`sfx/boss/${n}.mp3`, `boss:${n}`);
    for (const n of MON_SFX) decodeInto(`sfx/monster/${n}.mp3`, `mon:${n}`);
    // UI sounds override the synthesized slots of the same name (tear/flip/page/rare),
    // plus 'reveal' (cards spill out) and 'click' (open a card).
    for (const n of UI_SFX) decodeInto(`sfx/ui/${n}.mp3`, n);
  }
  const active = new Set(); // playing sample sources, so we can cut them when leaving battle
  function playSample(name, peak = 0.9, maxDur = 2.5) {
    if (!samples[name]) return false;
    const src = ctx.createBufferSource();
    src.buffer = samples[name];
    const g = ctx.createGain();
    g.gain.value = peak;
    src.connect(g).connect(master);
    active.add(src);
    src.onended = () => active.delete(src);
    src.start();
    if (maxDur) { try { src.stop(ctx.currentTime + maxDur); } catch {} } // cap length so long clips can't overrun
    return true;
  }
  function stopAllSamples() { for (const s of active) { try { s.stop(); } catch {} } active.clear(); }
  function envelope(gain, t0, dur, peak) {
    gain.setValueAtTime(0.0001, t0);
    gain.exponentialRampToValueAtTime(peak, t0 + Math.min(0.02, dur * 0.25));
    gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  }
  function swish({ dur = 0.35, f0 = 400, f1 = 2600, q = 0.9, peak = 0.5 } = {}) {
    if (!ensure()) return;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = q;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    envelope(g.gain, t, dur, peak);
    src.connect(bp).connect(g).connect(master);
    src.start(t);
    src.stop(t + dur + 0.03);
  }
  function tone({ freq = 440, type = 'sine', dur = 0.25, peak = 0.3, glide = 0 } = {}) {
    if (!ensure()) return;
    const o = ctx.createOscillator();
    o.type = type;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    o.frequency.setValueAtTime(freq, t);
    if (glide) o.frequency.exponentialRampToValueAtTime(glide, t + dur);
    envelope(g.gain, t, dur, peak);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + dur + 0.03);
  }
  const slots = {
    tear: () => { swish({ dur: 0.42, f0: 280, f1: 3200, peak: 0.55 }); tone({ freq: 130, type: 'sine', dur: 0.26, peak: 0.35, glide: 55 }); },
    flip: () => swish({ dur: 0.2, f0: 900, f1: 2200, q: 1.3, peak: 0.4 }),
    page: () => swish({ dur: 0.17, f0: 650, f1: 1700, q: 1.1, peak: 0.26 }),
    rare: () => {
      [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone({ freq: f, type: 'triangle', dur: 0.5, peak: 0.32 }), i * 120));
      setTimeout(() => tone({ freq: 1568, type: 'sine', dur: 0.8, peak: 0.22 }), 520);
    },
    // Per-element attack sounds, synthesized to match each 3D effect.
    fire: () => { swish({ dur: 0.6, f0: 180, f1: 900, q: 0.7, peak: 0.5 }); tone({ freq: 90, type: 'sawtooth', dur: 0.5, peak: 0.25, glide: 60 }); },
    water: () => { swish({ dur: 0.5, f0: 300, f1: 1500, q: 0.8, peak: 0.45 }); tone({ freq: 420, type: 'sine', dur: 0.4, peak: 0.2, glide: 160 }); },
    lightning: () => { swish({ dur: 0.12, f0: 2000, f1: 5000, q: 1.4, peak: 0.5 }); tone({ freq: 1800, type: 'square', dur: 0.08, peak: 0.3, glide: 400 }); setTimeout(() => swish({ dur: 0.25, f0: 800, f1: 3000, q: 1, peak: 0.3 }), 40); },
    ice: () => { [1400, 1900, 2500].forEach((f, i) => setTimeout(() => tone({ freq: f, type: 'triangle', dur: 0.3, peak: 0.22 }), i * 60)); swish({ dur: 0.3, f0: 1200, f1: 3400, q: 1.2, peak: 0.3 }); },
    nature: () => { swish({ dur: 0.5, f0: 400, f1: 1400, q: 0.7, peak: 0.35 }); tone({ freq: 260, type: 'sine', dur: 0.4, peak: 0.18, glide: 380 }); },
    earth: () => { tone({ freq: 70, type: 'sine', dur: 0.6, peak: 0.5, glide: 40 }); swish({ dur: 0.5, f0: 120, f1: 500, q: 0.6, peak: 0.4 }); },
    air: () => swish({ dur: 0.6, f0: 500, f1: 2600, q: 0.5, peak: 0.4 }),
    shadow: () => { swish({ dur: 0.6, f0: 200, f1: 700, q: 0.8, peak: 0.4 }); tone({ freq: 300, type: 'sine', dur: 0.6, peak: 0.22, glide: 90 }); },
    light: () => { [784, 1047, 1319, 1568].forEach((f, i) => setTimeout(() => tone({ freq: f, type: 'sine', dur: 0.5, peak: 0.24 }), i * 70)); swish({ dur: 0.35, f0: 1500, f1: 3800, q: 0.9, peak: 0.28 }); },
    arcane: () => { [880, 1175, 1397].forEach((f, i) => setTimeout(() => tone({ freq: f, type: 'triangle', dur: 0.45, peak: 0.22 }), i * 80)); swish({ dur: 0.3, f0: 1000, f1: 2600, q: 1, peak: 0.24 }); },
    psychic: () => { tone({ freq: 600, type: 'sine', dur: 0.5, peak: 0.26, glide: 900 }); tone({ freq: 520, type: 'sine', dur: 0.5, peak: 0.2, glide: 300 }); },
    toxic: () => { swish({ dur: 0.45, f0: 150, f1: 800, q: 0.9, peak: 0.4 }); tone({ freq: 140, type: 'square', dur: 0.3, peak: 0.2, glide: 70 }); },
    metal: () => { tone({ freq: 2400, type: 'square', dur: 0.18, peak: 0.3, glide: 1600 }); tone({ freq: 3200, type: 'sine', dur: 0.5, peak: 0.18 }); swish({ dur: 0.2, f0: 1800, f1: 4200, q: 1.4, peak: 0.3 }); },
    physical: () => { tone({ freq: 80, type: 'sine', dur: 0.22, peak: 0.5, glide: 45 }); swish({ dur: 0.18, f0: 200, f1: 900, q: 0.8, peak: 0.35 }); },
  };
  const api = {
    play(name) { if (muted || !ensure()) return; if (ctx.state === 'suspended') ctx.resume(); try { if (playSample(name)) return; slots[name] && slots[name](); } catch {} },
    // Load one more sample on demand (the Dungeon monster voices): sample(key) plays it once decoded.
    load(key, url) { if (!ensure() || samples[key]) return; decodeInto(url, key); },
    sample(key, peak) { if (muted || !ensure()) return false; if (ctx.state === 'suspended') ctx.resume(); try { return playSample(key, peak); } catch { return false; } },
    playBoss(kind) { return api.sample(`boss:${kind}`, 0.85); },
    stopAll() { stopAllSamples(); },
    unlock() { if (ensure() && ctx.state === 'suspended') ctx.resume(); },
    toggle() { muted = !muted; try { localStorage.setItem('lp_muted', muted ? '1' : '0'); } catch {} if (master) master.gain.value = muted ? 0 : 0.55; Music.syncMute(); return muted; },
    muted: () => muted,
  };
  return api;
})();

// Battle background music — cycles the 4 tracks while the player is in a fight.
// All tracks are preloaded so the hand-off between songs is instant (no load gap).
const Music = (() => {
  const TRACKS = ['sfx/music/battle1.mp3', 'sfx/music/battle2.mp3', 'sfx/music/battle3.mp3', 'sfx/music/battle4.mp3'];
  let els = null, i = 0, on = false;
  function ensure() {
    if (!els) {
      els = TRACKS.map((src) => { const a = new Audio(src); a.volume = 0.24; a.preload = 'auto'; try { a.load(); } catch {} return a; });
      els.forEach((a, idx) => a.addEventListener('ended', () => { if (!on) return; i = (idx + 1) % els.length; playCurrent(); }));
    }
    return els;
  }
  function playCurrent() { ensure(); const a = els[i]; try { a.currentTime = 0; } catch {} if (on && !SFX.muted()) a.play().catch(() => {}); }
  return {
    start() { if (on) return; on = true; ensure(); i = Math.floor(Math.random() * els.length); playCurrent(); },
    stop() { on = false; if (els) els.forEach((a) => a.pause()); },
    syncMute() { if (!els) return; if (SFX.muted() || !on) els.forEach((a) => a.pause()); else playCurrent(); },
  };
})();

let token = null;
let instanceId = null;
let currentView = 'collection';
let cardBack = '';
let features = {}; // server feature flags (e.g., ascension), from /api/config
let packsAvailable = 0;
let sdkRef = null; // the Discord SDK (the orientation lock)
let dungeon = false; // the Dungeon Run (dungeon.sql), from /api/flags (DUNGEON_USERS first)
let shards = false;  // Shards + the Shop (shards_shop.sql), from /api/flags (SHARDS_USERS first)
let hall = false;    // wishlists + the Trading Hall + auctions, from /api/flags (HALL_USERS first)
let trade2 = false;   // two-step trades, from /api/flags (flag OFF = the sender picks both cards)
let tradeRequest = false; // trade requests + full proposals (trade_request.sql, FEATURE_TRADE_REQUEST), from /api/flags (OFF = no change)
let eventsFlag = false; // the player Events flag (FEATURE_EVENTS / EVENTS_USERS, default OFF), from /api/flags: the Home Events slide (UI-05) reads it
let finishFlag = false; // Finish Room (FEATURE_FINISH / FINISH_USERS, default OFF), from /api/flags: the Dungeon and Gauntlet fight show the button only then
let uiV3 = false;     // the v3 screens (settings.ui_v3, Nathan only), from /api/flags (flag OFF = the v2 screens)
let mobileUi = false; // the phone layouts (designs 24 + 25), from /api/flags (flag OFF = the desktop layout everywhere)
let meUser = null;  // { id, name } of the signed-in member
let revealItems = []; // the cards in the current pack reveal (for click → viewer)
let huntState = null; // the active hunt + roster (Phase 2), for live attack updates
let bossHandle = null; // the live WebGL boss creature on the battle screen (Phase 2)

const live = { pulls: [], presence: [], attacks: [] };
const ATTACKER_TYPES = ['Character', 'Creature']; // only these can attack; others are support
const squad = { page: 0, q: '', locked: false, ko: false, sort: 'power', el: null }; // the battle picker
let usedIds = new Set(); // card ids already sent at the boss today (client mirror of the cap)
let feedTopId = 0; // newest boss-feed event id shown (so polls only animate in newer ones)
let huntDay = ''; // MT date of the current hunt render; a change means the daily reset hit
const utcToday = () => mtToday(); // the MT game day (the name kept: several callers)
window.addEventListener('resize', () => { if (currentView !== 'battling') return; if (squad.phase !== 'battle') { if (huntV3()) fitHuntV3(el('main')); else paintHuntPage(); } else sizeSquadGrid(); });
const cache = {};

// Discord mobile sometimes fails the first authorize with "OAuth2 Authorize Error: Unknown
// Error", and the next try works (Nathan, launch day 2026-10-01). Try 3 times before giving up.
async function authorizeWithRetry(discordSdk, clientId) {
  for (let i = 0; ; i++) {
    try {
      return await discordSdk.commands.authorize({ client_id: clientId, response_type: 'code', state: '', prompt: 'none', scope: ['identify'] });
    } catch (e) {
      if (i >= 2) throw e;
      console.warn('authorize failed, retrying', e);
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
  }
}

async function main() {
  loaderMsg('Connecting to Discord…');
  ldr3?.send({ type: 'phase', phase: 'connecting' });
  const cfgRes = await fetch('/api/config');
  if (ldr3 && !cfgRes.ok) throw new Error(`/api/config ${cfgRes.status}`); // UI-56 (7.1): a failed config is the error state (v3 loader only)
  const { clientId, backUrl, features: feat } = await cfgRes.json();
  cardBack = backUrl || '';
  features = feat || {};

  const discordSdk = new DiscordSDK(clientId);
  await discordSdk.ready();
  sdkRef = discordSdk;
  instanceId = discordSdk.instanceId;

  loaderMsg('Shuffling the deck…');
  ldr3?.send({ type: 'phase', phase: 'shuffling' });
  const { code } = await authorizeWithRetry(discordSdk, clientId);
  const { access_token } = await (await fetch('/api/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  })).json();
  const auth = await discordSdk.commands.authenticate({ access_token });
  token = access_token;
  if (auth?.user) meUser = { id: auth.user.id, name: auth.user.global_name || auth.user.username };

  setStatus('');
  document.body.classList.add('ui-v2'); // the body class switches the CSS (before the body shows: no old layout flash)
  el('bossModalClose')?.addEventListener('click', closeBossModal);
  el('bossModal')?.addEventListener('click', (e) => { if (e.target === el('bossModal')) closeBossModal(); });
  el('body').classList.remove('hidden');
  ldr3?.send({ type: 'done' });
  el('loader').classList.add('gone'); // fade the loading screen away

  // Sound: unlock the audio context on the first interaction, and wire mute.
  document.addEventListener('pointerdown', () => SFX.unlock(), { passive: true });
  const mute = el('mute');
  mute.classList.remove('hidden');
  mute.textContent = SFX.muted() ? '🔇' : '🔊';
  mute.addEventListener('click', () => { mute.textContent = SFX.toggle() ? '🔇' : '🔊'; });

  const bell = el('bellBtn');
  bell.classList.remove('hidden');
  bell.addEventListener('click', openNotifsV2);

  if (features.ascension) {
    const boardBtn = el('boardBtn');
    boardBtn.classList.remove('hidden');
    boardBtn.addEventListener('click', openLeaderboardV2);
  }
  refreshNotifBadge();
  // The background refreshes pause while the window is hidden and slow down when the member is idle (poll.js).
  every(45000, refreshNotifBadge);
  setTimeout(() => preloadBoss().catch(() => {}), 3000); // the 3D code, in the background (boss-lazy.js)

  connectStreams();
  renderFeedSidebar();
  refreshOwned();
  refreshPackStatus();
  every(45000, refreshPackStatus); // packs can be earned while the app is open
  refreshTradeBadge();
  every(45000, refreshTradeBadge); // show a badge when a trade offer arrives
  // The trade screen open: every 8 s, so an answered offer leaves the list at once.
  every(15000, () => { if (currentView === 'trading') refreshTradeBadge(); });
  initEffects({ api, apiPost, el, esc, SFX, status: sendStatus, user: () => meUser, ownedCards: () => cache.collection?.cards || [], statsOn: () => !!cache.collection?.stats?.on, lookup: (id) => (cache.collection?.cards || []).find((c) => c.id === id) || (cache.catalog?.cards || []).find((c) => c.id === id) }); // card boons/pranks (does nothing when the flag is off)
  let flags = null;
  // 3 tries. If all 3 fail, the session still gets the v2 UI, with every other flag off.
  for (let i = 0; i < 3 && !flags; i++) {
    try { flags = await api('/api/flags'); } catch { flags = null; }
    if (flags?.error) flags = null; // an error answer is not the flags
    if (!flags && i < 2) await new Promise((r) => setTimeout(r, 1500));
  }
  flags = flags || {};
  setStatBalance(flags.balance); // the stat names + explainers (balance stat_labels, f3_stat_labels.sql)
  mobileUi = !!flags?.mobile;
  trade2 = !!flags?.trade2;
  tradeRequest = !!flags?.tradeRequest;
  hall = !!flags?.hall;
  shards = !!flags?.shards;
  dungeon = !!flags?.dungeon;
  uiV3 = !!flags?.uiV3;
  eventsFlag = !!flags?.events;
  finishFlag = !!flags?.finish;
  if (flags?.uiV3 !== undefined) writeHint(localStorage, uiV3); // UI-56: the next start draws the v3 loader. No answer (3 failed tries) keeps the old hint.
  if (uiV3) startV3();
  releaseEffects();   // the incoming banners of the effects (v2 or v3 kind, UI-28)
  // A new member's first login gave them the welcome packs: show them now.
  if (flags.welcomed) { refreshPackStatus(); refreshNotifBadge(); }
  startV2();
  refreshCollectionBadge({ profile: true }).catch(() => {});
  show('home');
  initHelp();
  if (flags.reports) initReport({ balance: flags.balance, sdkPlatform: () => sdkRef?.platform || '', upload: apiUpload }); // UI-40: the device facts and the screenshots
  if (flags.tutorial) initTutorial(flags.tutorial); // no flags: no walkthrough (the member may have finished it)
  initExplain(flags.tutorial);
  if (flags?.uiV3) { startShell(); initSettingsWindow({ api, apiPost }); startAvatarFx({ badgeOf, reduce: reduceEffects }); initLeaderboardWindow({ api, user: () => meUser, avatarHTML, nameBadge, openMember }); } // the v3 shell (src/ui3/shell.js): after the v2 wiring above, which it keeps; the Settings window (UI-61)
  if (flags?.uiV3 && flags?.events) initEventsWindow({ api }); // UI-62 the Events page: the flag FEATURE_EVENTS / EVENTS_USERS (default OFF) adds the hidden #eventsBtn that the Menu Events tile clicks
}

// The v3 foundation (UI-00): only for the members in settings.ui_v3 (flags.uiV3). It loads the component CSS and writes
// the size class on <body> (design.md 2.1). No v3 screen exists yet, so nothing else changes.
function startV3() {
  document.body.classList.add('ui-v3');
  // index.html has the link with its content version (?v=, server.js): a plain /ui3.css was a stale copy in Discord's
  // proxy after the shell deploy (2026-10-07), as ui-v2-open.css was on 2026-09-27.
  const link = document.querySelector('link[data-ui3]');
  if (link) link.media = 'all';
  else { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/ui3.css'; l.dataset.ui3 = '1'; document.head.appendChild(l); }
  ldr3Stop?.(); // the loader's own size watcher (one watcher only)
  let sizeWas = document.body.dataset.size;
  watchSizeClass(window, (cls) => {
    repaintShards();
    // UI-59: the tiny window shows the small live view of Home; entering or leaving it repaints Home
    const tinyChange = (cls === 'tiny') !== (sizeWas === 'tiny');
    sizeWas = cls;
    if (tinyChange && document.body.classList.contains('ui-v3')) show(cls === 'tiny' ? 'home' : currentView);   // flag off: unchanged
  });
  prefetchSets(api); // the Open window (UI-33) shows the sets at once
}

// The v2 shell: the dock, the top bar pills, the phone layouts.
function startV2() {
  // Without the phone layouts, a phone stays in landscape (the old layout breaks in portrait).
  // Nathan set the Developer Portal to unlocked on 2026-10-01, so the app sets the lock.
  // D-136: in v3 the Developer Portal setting decides the orientation, so neither lock call below runs (flag OFF: both run as before).
  if (!mobileUi && !uiV3) { try { sdkRef?.commands?.setOrientationLockState?.({ lock_state: 3, picture_in_picture_lock_state: 3, grid_lock_state: 3 })?.catch?.(() => {}); } catch { /* an old Discord client */ } }
  if (mobileUi) {
    initMobile(() => show(currentView)); // a phone turned: paint the screen in its new layout
    // The phone layouts handle both directions: let the member turn the phone (Nathan, 2026-10-01).
    const mlog = (ev, d) => apiPost('/api/mobile-log', { ev, ...d, w: innerWidth, h: innerHeight, body: document.body.className.split(' ').filter((c) => c.startsWith('m-')).join(' '),
      sa: ['top', 'right', 'bottom', 'left'].map((k) => getComputedStyle(document.documentElement).getPropertyValue(`--discord-safe-area-inset-${k}`).trim() || '-').join(' ') }).catch(() => {});
    if (!uiV3) try {
      const p = sdkRef?.commands?.setOrientationLockState?.({ lock_state: 1, picture_in_picture_lock_state: 1, grid_lock_state: 1 });
      if (p?.then) p.then((r) => mlog('unlock-ok', { r: r ?? null }), (e) => mlog('unlock-err', { e: String(e?.message || e) })); else mlog('unlock-none', {});
    } catch (e) { mlog('unlock-throw', { e: String(e?.message || e) }); }
    try { sdkRef?.subscribe?.('ORIENTATION_UPDATE', (d) => mlog('orientation', { o: d?.screen_orientation })); } catch (e) { mlog('sub-throw', { e: String(e?.message || e) }); }
    // One log per 2 s at most (the last size): /api/mobile-log shares the rate limit with the game
    // actions, so dragging a window made the next pack open or attack answer 429.
    let resizeT = null;
    addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => mlog('resize', {}), 2000); });
  }
  initV2({
    api, apiPost, apiData, el, esc, cache, live, show, openViewer, openPacks, RARITY_LABEL, ago, refreshOwned, celebrateAscend, status: sendStatus,
    playOnMember, effectsEnabled, trade2: () => trade2, tradeRequest: () => tradeRequest, hallOn: () => hall, openTrade: openTradeWith,
    updateNotifBadge, updateTradeBadge, packs: () => packsAvailable, refreshPacks: refreshPackStatus,
    features: () => features, eventsOn: () => eventsFlag, finishOn: () => finishFlag, user: () => meUser, currentView: () => currentView,
    watchable: (id) => Boolean(watchableOpen(id)), watchOpen, sfx: (n) => SFX.play(n),
    sfxSample: (k, peak) => SFX.sample(k, peak),
    sfxLoad: (k, url) => SFX.load(k, url),   // the Raid samples (element, boss move, monster voice) for the Dungeon
  });
  // Design 19: my picture in the top bar opens my profile (the Home profile tile is gone).
  el('v2Avatar').innerHTML = `<span>${esc((meUser?.name || '?').charAt(0).toUpperCase())}</span>${meUser?.id ? `<img src="/api/avatar/${esc(meUser.id)}" alt="" data-err="remove">` : ''}`;
  el('v2Avatar').addEventListener('click', () => { if (meUser?.id) openMember(meUser.id); });
  const bell = el('bellBtn'); const board = el('boardBtn');
  if (bell) { const b = bell.querySelector('.navbadge'); bell.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>'; if (b) bell.appendChild(b); }
  if (board) board.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/></svg>';
  el('v2Avatar').title = meUser?.name || '';
  initDailies(); // the Dailies window button (hidden while settings.dailies.enabled is off)
  initSubtabs(); // every sub-tab bar in one place (src/subtabs.js)
  initDungeon(dungeon); // the Adventure tabs (Hunt | Dungeon) and the Dungeon view (design 30)
  initShop(shards); // the Shards balance + the Shop button (design 29; hidden while the flag is off)
  document.querySelectorAll('#dock .dk').forEach((b) => b.addEventListener('click', () => { SFX.play('click'); show(b.dataset.view); }));
  // 5+ packs: the chooser (x1 / x5 / x10); fewer: open one, as before.
  el('dockOpen').addEventListener('click', () => {
    // v3 (UI-33): the Open window, from 1 pack (D-87): the set, then the count. It opens the packs from that set.
    if (uiV3) { if (packsAvailable >= 1) openOpenWindow(openWindowDeps); return; }
    if (packsAvailable >= 5) openChooser(openDeps(), packsAvailable, (n) => openPacks(n));
    else openPacks(1);
  });
  apiData('/api/catalog').then((d) => {
    cache.catalog = d; setRewardsFrom(d.sets);
    const seasons = [...new Set((d.cards || []).map((c) => c.season || 'Season 1'))];
    el('v2Season').textContent = seasons[seasons.length - 1] || 'Season 1';
  }).catch(() => {});
  every(30000, () => { if (currentView === 'home') homeTick(); });
  // The red dot on the Hunt button while a boss is live.
  const huntDot = () => { if (!features.hunt) return; api('/api/hunt?light=1').then((d) => {
    document.querySelector('#dock .dk[data-view="battling"]')?.classList.toggle('live', !!(d?.hunt && d.hunt.status !== 'defeated'));
  }).catch(() => {}); };
  huntDot();
  every(300000, huntDot);
  updateOpenButton();
}

// Tell the room what this member does now (v2 Home "Live in voice").
// `d` is the tile detail (server.js cleanDetail): a new kind without one clears it.
let myStatus = 'home';
let myDetail = null;
function sendStatus(kind, d) {
  if (kind && (kind !== myStatus || d !== undefined)) myDetail = d || null;
  myStatus = kind || myStatus;
  if (roomWs && roomWs.readyState === 1) { try { roomWs.send(JSON.stringify({ type: 'status', kind: myStatus, d: myDetail })); } catch { /* dropped */ } }
}
// The status of a view. The Dungeon and Gauntlet views report as 'hunt' with s = the mode: the bot's "is playing" picture
// shows the run (tcg-bot dungeon-card.ts). Leaving them clears that detail (the same kind keeps its detail otherwise).
const inRunView = () => myDetail?.s === 'dungeon' || myDetail?.s === 'gauntlet';
function sendViewStatus(view) {
  sendStatus(VIEW_STATUS[view], view === 'dungeon' ? { s: dg.mode === 'gauntlet' ? 'gauntlet' : 'dungeon' } : (inRunView() ? null : undefined));
}
const VIEW_STATUS = { home: 'home', collection: 'collection', battling: 'hunt', trading: 'trading', leaderboard: 'home', shop: 'home', dungeon: 'hunt' };

// Warm the collection cache. Refreshed whenever the collection can have changed.
async function refreshOwned() {
  try {
    cache.collection = await apiData('/api/collection');
  } catch { /* keep the previous data */ }
  refreshCollectionBadge({ profile: true }).catch(() => {}); // the Collection dock number
}

// The dock OPEN button and the packs pill show how many packs wait.
async function refreshPackStatus() {
  try {
    const d = await api('/api/pack-status');
    packsAvailable = Number(d?.packs) || 0;
  } catch { packsAvailable = 0; }
  updateOpenButton();
}

function updateOpenButton() {
  const badge = el('dockBadge');
  if (badge) badge.textContent = packsAvailable > 0 ? String(packsAvailable) : '';
  const open = el('dockOpen');
  if (open) open.disabled = packsAvailable <= 0;
  const pill = el('v2Packs');
  if (pill) pill.innerHTML = `🎴 <b>${packsAvailable}</b> pack${packsAvailable === 1 ? '' : 's'}`;
}

const api = (path) => fetch(path, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
// For the data the app keeps in `cache`: an error answer (a 401, a 429, a 500) throws, so it is never
// kept as the data (a cached {error} showed every card locked for the session). api() still returns
// an error body as data, because many callers read r.error.
const apiData = (path) => fetch(path, { headers: { authorization: `Bearer ${token}` } }).then(async (r) => {
  const d = await r.json().catch(() => null);
  if (!r.ok || !d || d.error) throw new Error(d?.error || `HTTP ${r.status}`);
  return d;
});
const apiPost = (path, body) =>
  fetch(path, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());

// One raw upload (UI-40 screenshots: POST /api/feedback/:id/shot takes the image as the body). XHR, for the upload progress.
// Resolves { status, body } (status 0 = no answer); it never rejects.
const apiUpload = (path, blob, type, onProgress) => new Promise((resolve) => {
  const x = new XMLHttpRequest();
  x.open('POST', path);
  x.setRequestHeader('authorization', `Bearer ${token}`);
  x.setRequestHeader('content-type', type);
  x.timeout = 60000;
  if (onProgress) x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
  x.onload = () => { let body = null; try { body = JSON.parse(x.responseText); } catch { /* not JSON */ } resolve({ status: x.status, body }); };
  x.onerror = x.ontimeout = x.onabort = () => resolve({ status: 0, body: null });
  x.send(blob);
});

// ---- Live streams (stay open for the whole session) ------------------------

// While the member opens packs, the live feed holds its updates: the member's own new
// pulls reach the feed before the reveal is on screen and spoiled it (Nathan,
// 2026-09-27). The held list is shown when the reveal closes.
let feedHold = false;
let heldPulls = null;
function setPulls(pulls) {
  if (feedHold) { heldPulls = pulls; return; }
  live.pulls = pulls;
  if (currentView !== 'battling') renderFeedSidebar();
}
function holdFeed() { feedHold = true; }
function releaseFeed() {
  feedHold = false;
  if (heldPulls) { const p = heldPulls; heldPulls = null; setPulls(p); }
}

let pullsStream = null;
let roomWs = null;

function connectStreams() {
  // A closed stream (a 401, the server restarted with a non-200) never reconnects by itself:
  // drop it so the 15 s poll below runs, and open a new stream after a backoff (30 s, doubling to 5 min).
  let sseBackoff = 30000;
  const openPulls = () => {
    try {
      const es = new EventSource(`/api/pulls/stream?token=${encodeURIComponent(token)}`);
      pullsStream = es;
      es.onopen = () => { sseBackoff = 30000; };
      es.onmessage = (ev) => {
        try { const d = JSON.parse(ev.data); if (d.pulls) setPulls(d.pulls); } catch { /* bad frame */ }
      };
      es.onerror = () => {
        if (es.readyState !== EventSource.CLOSED || pullsStream !== es) return; // CONNECTING: the browser retries
        pullsStream = null;
        setTimeout(openPulls, sseBackoff);
        sseBackoff = Math.min(sseBackoff * 2, 300000);
      };
    } catch { pullsStream = null; /* no EventSource; poll below */ }
  };
  openPulls();
  setInterval(async () => {
    if (document.hidden || pullsStream) return;
    try { const d = await api('/api/pulls'); if (d.pulls) setPulls(d.pulls); } catch { /* retry */ }
  }, 15000);

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const openWs = () => {
    roomWs = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}&instanceId=${encodeURIComponent(instanceId)}`);
    roomWs.onopen = () => sendStatus();
    roomWs.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'presence') { live.presence = msg.users; if (currentView === 'home') paintVoice(); }
      else if (msg.type === 'open') noteRoomOpen(msg);
      else if (msg.type === 'react') floatReact(msg);
    };
    roomWs.onclose = () => setTimeout(openWs, 4000);
  };
  openWs();
}

// ---- Live feeds ------------------------------------------------------------
// Home paints the community pulls (ui-v2.js). #feed shows only on the Hunt arena
// (the CSS hides it elsewhere): there it is the Raid Boss feed.

const feedListEl = () => (huntV3() && el('u3FtFeed')) || el('feedList');   // v3 (UI-18): the feed sits in the boss stage
function renderFeedSidebar() {
  if (currentView === 'home') paintPulls();
  const list = feedListEl();
  if (!list || currentView !== 'battling') return;
  const head = document.querySelector('.feed-head');
  if (head) head.textContent = 'Raid Boss Live Feed';
  list.classList.add('attacks');
  const atk = live.attacks || [];
  list.innerHTML = atk.length
    ? atk.map(bossFeedRow).join('')
    : '<p class="empty small">No attacks yet — be the first to strike.</p>';
  feedTopId = (atk[0] && atk[0].id) || 0; // remember the newest so polls only add newer
  if (list.id === 'u3FtFeed') fitFightV3(); else fitFeedRows(list);
}

// One boss-attack row (text only — no card art, so many fit without scrolling).
// One log event becomes up to TWO feed rows: the player's hit, and — if the boss counters
// — the boss's own strike as a separate event. Newest sits on top, so the boss strike
// (which happens after the hit) is emitted first.
function bossFeedRow(e) {
  const bossName = (huntState && huntState.hunt && huntState.hunt.name) || 'The boss';
  const who = `<span class="ap">${esc(e.player)}</span>'s ${esc(e.card)}`; // the attacking card, by owner
  let playerRow;
  if (e.outcome === 'miss') {
    playerRow = `<div class="afrow ${esc(e.rarity)}">${who} <span class="amiss">missed</span>.</div>`;
  } else {
    const tags = `${e.bonus ? ' <span class="ax2">×1.5 weak</span>' : ''}${e.crit ? ' <span class="atag">💥 CRIT</span>' : ''}`;
    playerRow = `<div class="afrow ${esc(e.rarity)}">${who} hit for <b>${Number(e.damage).toLocaleString()}</b>${tags}</div>`;
  }
  const bossRow = e.countered
    ? `<div class="afrow bhit"><span class="bn">🩸 ${esc(bossName)}</span> hit <span class="acard">${esc(e.card)}</span> for <b>${Number(e.counterDmg || 0).toLocaleString()}</b>${e.downed ? ' <span class="adown">— downed!</span>' : ''}</div>`
    : '';
  return bossRow + playerRow;
}

function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// ---- Main pane -------------------------------------------------------------

async function show(view) {
  closeBossWindowV3();   // UI-20: the boss window belongs to the Hunt view; a view change (dock, sub-tab, menu, a turned phone) closes it
  currentView = view;
  closeMemberOnShell();   // v3: the Profile is a layer, a new screen closes it
  if (view !== 'dungeon') disposeDungeon(); // the 3D room stage
  document.querySelectorAll('#dock .dk').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.body.dataset.view = view;
  sendViewStatus(view);
  if (DATA[view] && !cache[DATA[view].key]) {
    el('main').innerHTML = '<div class="loading">Loading…</div>';
    let d;
    try { d = await apiData(DATA[view].ep); } catch { d = null; }
    if (currentView !== view) return;
    if (!d) { // not cached: the Retry (or the next visit) asks again
      el('main').innerHTML = '<div class="loading">Could not load this. <button class="v2-btn" id="viewRetry">Retry</button></div>';
      el('viewRetry')?.addEventListener('click', () => show(view));
      return;
    }
    cache[DATA[view].key] = d;
  }
  renderMain(view);
  renderFeedSidebar(); // the Home pulls, or the boss feed on the Hunt
}

// Tear down the live boss when we leave the battle screen (frees the WebGL context).
function disposeBoss() {
  if (bossHandle) { try { bossHandle.dispose(); } catch (e) { /* ignore */ } bossHandle = null; }
  stopMonsterIdle();
  Music.stop();
  SFX.stopAll(); // cut any attack/boss sound still playing when the battle screen closes
}

// Each monster gets its own randomized "voice" (roars + growls) from the shared
// ambient pool, seeded by name so the same boss sounds consistent across the week.
let bossVoice = null;
let monsterIdle = null;
const _ROARS = ['roar1', 'roar2', 'roar3', 'roar4'];
const _GROWLS = ['growl1', 'growl2', 'growl3'];
function hashStr(s) { s = String(s || 'boss'); let h = 0; for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
function pickBossVoice(name) { const h = hashStr(name); return { roar: _ROARS[h % _ROARS.length], growls: [_GROWLS[h % _GROWLS.length], _GROWLS[(h >> 4) % _GROWLS.length]] }; }
function bossGrowl(peak) { if (!bossVoice) return; const g = bossVoice.growls[Math.floor(Math.random() * bossVoice.growls.length)]; SFX.sample(`mon:${g}`, peak == null ? 0.45 : peak); }
function startMonsterIdle() { stopMonsterIdle(); monsterIdle = setInterval(() => { if (currentView === 'battling' && squad.phase === 'battle') bossGrowl(0.24); }, 8000 + Math.random() * 4000); }
function stopMonsterIdle() { if (monsterIdle) { clearInterval(monsterIdle); monsterIdle = null; } }

// Build the seeded creature into the battle-screen canvas (WebGL). Fails silently
// if the webview has no WebGL — the rest of the screen still works.
function mountBossFor(hunt) {
  const cv = el('bossCanvas');
  if (!cv || !hunt) return;
  try {
    // v2 squad select: the live boss head as the squad box background (Nathan 2026-09-29:
    // live models, not thumbnails). The fight view mounts the full arena boss.
    const mini = squad.phase !== 'battle' && !!cv.closest('.sq-boss');
    const stage = (squad.phase !== 'battle' && !!cv.closest('.u3-hs-stage')) || !!cv.closest('.u3-ft');   // v3 fight (UI-18): the same camera   // v3 (UI-17): the Home slide camera (UI-04)
    bossHandle = mountBoss(cv, hunt.name || 'boss', hunt.tier,
      stage ? { portrait: true } : mini ? { portrait: true, portraitOpts: { at: 0.8, fit: 0.7, faceAt: 0.3, bust: false, showcase: false } } : undefined);
    bossVoice = pickBossVoice(hunt.name || hunt.id);
    if (hunt.status === 'defeated' || hunt.hp_remaining <= 0) {
      bossHandle.defeat();
    } else if (squad.phase === 'battle') {
      // Boss ambient + music only during the ACTIVE fight (post Lock In), never in squad select.
      setTimeout(() => { if (squad.phase === 'battle') SFX.sample(`mon:${bossVoice.roar}`, 0.7); }, 320); // spawn roar
      Music.start();
      startMonsterIdle();
    }
  } catch (e) { bossHandle = null; }
}

function renderMain(view) {
  disposeBoss(); // any view change tears the boss down; renderHunt re-mounts it
  disposeHomeV2();
  disposeShop();
  stopHuntTicker(); // stop the boss/cooldown countdown; renderHunt restarts it
  if (view === 'home') { renderHomeV2(); return; }
  if (view === 'collection') { renderCollectionV2(); return; }
  if (view === 'leaderboard') { renderLeaderboardV2(); return; }
  if (view === 'trading') { renderTradingV2(); return; }
  if (view === 'shop') { renderShopV2(); return; }
  if (view === 'dungeon') { renderDungeonV2(); return; }
  if (view === 'battling' && features.hunt) { v2Wait.reset(); renderHunt(); return; } // review r2 N1: a new open of the Hunt starts a fresh wait
  el('main').innerHTML = '<div class="main-body"><div class="soon">⚔️<b>Battling is coming soon.</b><span>Put your cards head to head with the server.</span></div></div>';
}

// ---- Opening + reveal ------------------------------------------------------

const openDeps = () => ({
  el, esc, SFX, RARITY_LABEL, cardBack: () => cardBack, openViewer,
  onClose: () => { if (uiV3) { releaseClips(); multiRun = null; } sendViewStatus(currentView); releaseFeed(); refreshOwned(); refreshPackStatus(); show(currentView); },
});
// The Open window deps (UI-33): the dock OPEN and the set_required fallback of openPacks use this one object.
const openWindowDeps = { api, packs: () => packsAvailable, onPick: (n, set) => openPacks(n, set) };
// One open at a time: a tap while an open runs or a reveal shows does nothing (open-gate.js).
const openGate = makeOpenGate(() => !el('stage')?.classList.contains('hidden'));
async function openPacks(count, set) {
  if (!openGate.tryStart()) return;
  const n = [1, 5, 10].includes(count) ? count : 1; // a click handler passes an event
  // The set of the v3 Open window (UI-33). The v2 callers pass none: the request stays { instanceId, count }.
  const s = typeof set === 'string' && set ? set : undefined;
  holdFeed();
  let revealed = false;
  try {
    sendStatus('opening');
    const data = await apiPost('/api/open', s ? { instanceId, count: n, set: s } : { instanceId, count: n });
    // PACK-SET-B INV-B6: 2 or more sets and no set named (a notification "Open"): a v3 member chooses in the Open window.
    if (data.error && openErrorAction(data.error, uiV3) === 'window') openOpenWindow(openWindowDeps);
    else if (data.error) note('Could not open right now.');
    else if (!data.cards || !data.cards.length)
      note('No unopened packs. Post in the server to earn one — 25 messages gets a bonus pack. Resets at midnight MT.');
    else {
      // The collection + ownership changed — drop caches so the views refetch.
      cache.collection = null; cache.catalog = null;
      // Always show MY reveal locally. The room broadcast echoes back to me too,
      // so suppress that echo briefly to avoid opening the takeover twice.
      suppressOpenUntil = Date.now() + 3000;
      revealed = true;
      const prank = effectsEnabled() ? packPrank() : null; // a jinx / fake gold / photobomb / slow motion on me
      if ((data.packs || []).length > 1) { if (uiV3) showPacksV3(data.packs, s); else showMultiReveal(openDeps(), data.packs); }
      else showReveal({ user: 'You', cards: data.cards, set: s });
      if (prank) runPackPrank(prank, el('stage'));
    }
  } catch {
    note('Could not open right now.');
  } finally {
    openGate.done();
    if (!revealed) releaseFeed();
    refreshPackStatus(); // packs were consumed — hides the button when none remain
  }
}

function note(text) {
  const head = el('topbar');
  if (!head) return;
  const n = document.createElement('div');
  n.className = 'open-note';
  n.textContent = text;
  head.insertAdjacentElement('afterend', n);
  setTimeout(() => n.remove(), 4500);
}

let revealTimer = null;
let suppressOpenUntil = 0; // ignore the room 'open' echo of my own pull
// Nathan: a member never sees another member's pack open unless they choose to
// watch it, with a tap on that member's Live in voice tile while it says "Opening".
const roomOpens = new Map(); // member id -> { msg, at }
const WATCH_MS = 5 * 60 * 1000;
function noteRoomOpen(msg) {
  if (Date.now() < suppressOpenUntil || !msg.id || String(msg.id) === String(meUser?.id)) return;
  roomOpens.set(String(msg.id), { msg, at: Date.now() });
  if (currentView === 'home') paintVoice(); // the tile becomes tappable
}
function watchableOpen(id) {
  const o = roomOpens.get(String(id));
  return o && Date.now() - o.at < WATCH_MS ? o.msg : null;
}
function watchOpen(id) {
  const msg = watchableOpen(id);
  if (!msg) return false;
  if ((msg.packs || []).length > 1) { if (uiV3) showPacksV3(msg.packs, msg.set); else showMultiReveal(openDeps(), msg.packs); }
  else showReveal({ user: msg.user, cards: msg.cards, set: msg.set });
  return true;
}

// Full-screen takeover. Dims the whole Activity, plays the pack burst, then the
// cards flip out ONE BY ONE (staggered). A Secret-Rare+ pull adds a celebration.
// The reusable Blender pack-open WebP will later sit behind the cards as the
// wrapper; this CSS version works today and sets the card timing.
// Interactive reveal: the cards rise out of the pack FACE-DOWN together, and the
// player taps each one to flip it. A Secret-Rare+ card flips with a burst of
// sparkles + a fanfare — the surprise lands at the flip, not up front.
let flippedCount = 0;
let tearing = false;
let revealMine = false; // my own reveal (not a room member's): it feeds my Live in voice tile
let revealFlipped = [];
// The rip animation (tear_open.webp, about 1 MB) is fetched ONCE into a Blob. Each open gets a
// fresh object URL of that Blob: a new URL starts the animation from its first frame, with no
// network fetch (the old ?t= cache-bust downloaded the file again on every open).
let tearBlob = null;
let tearUrl = null;
function tearSource() {
  if (!tearBlob) {
    tearBlob = fetch('/tear_open.webp')
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .catch((e) => { tearBlob = null; throw e; }); // the next open tries again
  }
  return tearBlob.then((b) => {
    if (tearUrl) URL.revokeObjectURL(tearUrl); // the last reveal is gone (the stage is repainted)
    tearUrl = URL.createObjectURL(b);
    return tearUrl;
  });
}

// A glossy holographic pack (Pokémon-Pocket style): it floats on screen, you TAP
// to rip the top off with a light-line, then the cards rise for you to flip.
function showReveal(msg) {
  if (uiV3) { showRevealV3(msg); return; } // UI-34 (src/ui3/pack-reveal.js); the code below is the flag-OFF reveal
  const cards = msg.cards || [];
  if (!cards.length) return;
  clearTimeout(revealTimer);
  revealItems = cards;
  flippedCount = 0;
  tearing = false;
  revealMine = msg.user === 'You';
  revealFlipped = [];
  if (revealMine) sendStatus('opening', { n: 0, of: cards.length });
  const rare = isRarePull(cards);
  const tiles = cards.map((c, i) => {
    const hot = (RARITY_RANK[c.rarity] ?? 0) >= 2 ? ' hot' : '';
    return `<div class="fc c ${c.rarity}${hot}" data-idx="${i}" style="--i:${i}">
      <div class="pf">
        <div class="pf-face pf-back"><img src="${cardBack}" alt=""></div>
        <div class="pf-face pf-front">${c.image_url ? `<img src="${revealThumb(c.image_url)}" data-full="${c.image_url || ''}" alt="${esc(c.name)}">` : ''}</div>
      </div>
      <div class="fc-cap">${esc(c.name)}</div>
    </div>`;
  }).join('');
  const stage = el('stage');
  stage.className = `open packstage${rare ? ' rarepack' : ''}`;
  stage.innerHTML =
    `<div class="packwrap" id="packOpen">
       <div class="pack-shell" id="packShell">
         <img class="pack-img" id="packImg" src="/pack_still.png?v=2" alt="Lion Pride booster pack" draggable="false">
         <span class="pack-shine"></span>
         <span class="pack-rainbow"></span>
       </div>
     </div>
     <div class="tap-prompt" id="tapPrompt">Tap the pack to rip it open</div>
     <div class="reveal-grid hidden" id="revealGrid">${tiles}</div>
     <div class="reveal-prompt hidden" id="revealPrompt">Tap each card to reveal it</div>
     <div class="reacts" id="reactBar">${REACTIONS.map((e) => `<button class="react" data-emoji="${e}">${e}</button>`).join('')}
       <button class="reveal-close hidden" id="revealDone">Done</button>
     </div>`;
  el('reactBar').addEventListener('click', (e) => {
    const emoji = e.target?.dataset?.emoji;
    if (emoji && roomWs && roomWs.readyState === 1) roomWs.send(JSON.stringify({ type: 'react', emoji }));
  });
  el('revealDone').addEventListener('click', endReveal); // only shown once every card is revealed
  el('packOpen').addEventListener('click', () => tearPack(rare));
  setupPackTilt(el('packOpen'));
  // Preload the tear animation NOW (while the player reads "tap the pack") so the
  // swap on tap is instant. Without this the webp fetches on tap and the pack
  // blanks out for a beat on mobile — the "weird" flash.
  const pack = el('packOpen');
  tearSource().then((url) => {
    if (!pack.isConnected) return;
    pack.dataset.tear = url;
    const pre = new Image(); pre.src = url;
  }).catch(() => {});
  SFX.play('page');
  revealTimer = setTimeout(endReveal, 120000); // safety only; no auto-dismiss
}

// The pack (a 3D-rendered foil pouch) leans toward the pointer — the "real foil
// in your hand" feel. The baked-in holo shimmer does the rest. Clears on leave.
function setupPackTilt(pack) {
  const shell = pack.querySelector('.pack-shell') || pack.querySelector('.pack-img');
  if (!shell) return;
  pack.addEventListener('pointermove', (e) => {
    if (tearing) return;
    const r = pack.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    shell.style.transform = `rotateY(${px * 20}deg) rotateX(${-py * 20}deg)`;
  });
  pack.addEventListener('pointerleave', () => { shell.style.transform = ''; });
}

// Rip the pack open on tap: swap the still foil pouch for the rendered tear
// animation (the top seal rips off), then the cards rise from the opening
// partway through. A Secret-Rare+ pack bursts with sun-rays + sparkles.
function tearPack(rare) {
  if (tearing) return;
  tearing = true;
  const pack = el('packOpen');
  const img = el('packImg');
  const tp = el('tapPrompt');
  if (tp) tp.remove();
  SFX.play('tear');
  pack.classList.add('tearing');
  // play the rip once (a fresh object URL, so it restarts on every open: tearSource)
  const shell = el('packShell'); if (shell) shell.style.transform = '';
  if (img) { img.src = pack.dataset.tear || '/tear_open.webp'; }
  const stage = el('stage');
  if (rare) setTimeout(() => { sunRays(stage); packSparkles(); }, 900); // rare sound waits for the actual rare flip
  // Once the rip has played, the cards EJECT from inside the pack and the pack
  // sinks away beneath them. The pack is PINNED (position:fixed) and taken OUT OF
  // FLOW first, so the reveal grid settles in the CENTRE immediately. Otherwise the
  // pack occupies the flex column, the cards land low, and removing the pack later
  // reflows the column so the cards jump from the bottom up to the middle.
  setTimeout(() => {
    const grid = el('revealGrid');
    let ox = window.innerWidth / 2;
    let oy = window.innerHeight * 0.4;
    if (pack) {
      const pr = pack.getBoundingClientRect();
      ox = pr.left + pr.width / 2;      // the pack opening, near its top
      oy = pr.top + pr.height * 0.18;
      pack.style.position = 'fixed';    // pin it exactly where it is, out of flow
      pack.style.top = `${pr.top}px`;
      pack.style.left = `${pr.left}px`;
      pack.style.width = `${pr.width}px`;
      pack.style.margin = '0';
      pack.classList.add('dropping');   // and let it sink away
    }
    grid.classList.remove('hidden');    // the grid now lays out CENTERED
    grid.querySelectorAll('.fc').forEach((fc) => {
      const r = fc.getBoundingClientRect();
      fc.style.setProperty('--fromX', `${(ox - (r.left + r.width / 2)).toFixed(0)}px`);
      fc.style.setProperty('--fromY', `${(oy - (r.top + r.height / 2)).toFixed(0)}px`);
      fc.style.setProperty('--fromR', `${(Math.random() * 34 - 17).toFixed(1)}deg`);
    });
    SFX.play('reveal'); // cards spill out of the opened pack
    requestAnimationFrame(() => grid.classList.add('go')); // eject the cards
    const rp = el('revealPrompt');
    if (rp) rp.classList.remove('hidden');
  }, 1400);
  // remove the pinned pack once it has dropped out of view (no reflow — it is fixed)
  setTimeout(() => { if (pack) pack.remove(); }, 2400);
}

// ---- UI-34 the single pack reveal, v3 (lion-pride-tcg-design UI-34/approved, review-3; D-73, D-91 to D-101) ----
// The waiting pack is the idle loop of the set the member opened (D-93, D-101), with today's prompt and no close
// button (D-73). One tap plays open.webp, or open_rare.webp when the pack holds an SR+ card (D-96), with the rare sound
// at the burst (~1400 ms, D-97). A second tap does not skip (D-94). The cards rise face down at the burst, the best
// card last (D-92); then Reveal all (the best card still last, D-109) and the close button show; Reveal all becomes
// Done when every card is turned.
const RARE_SFX_MS = 1400;   // D-97: the burst of the open clip (frame 24 of 39 at 60 ms)
const rankOf = (c) => RARITY_RANK[c?.rarity] ?? 0;
function showRevealV3(msg) {
  const cards = bestLast(msg.cards || [], rankOf);
  if (!cards.length) return;
  clearTimeout(revealTimer);
  releaseClips();
  revealItems = cards;
  flippedCount = 0;
  tearing = false;
  revealMine = msg.user === 'You';
  revealFlipped = [];
  if (revealMine) sendStatus('opening', { n: 0, of: cards.length });
  const rare = isRarePull(cards);
  const set = packSet(msg.set, knownLastSet());
  const tiles = cards.map((c, i) => `<div class="fc c ${c.rarity}${rankOf(c) >= 2 ? ' hot' : ''}" data-idx="${i}" style="--i:${i}">
      <div class="pf">
        <div class="pf-face pf-back"><img src="${cardBack}" alt=""></div>
        <div class="pf-face pf-front">${c.image_url ? `<img src="${revealThumb(c.image_url)}" data-full="${c.image_url || ''}" alt="${esc(`${c.name}, ${RARITY_LABEL[c.rarity] || c.rarity}`)}">` : ''}</div>
      </div></div>`).join('');
  const stage = el('stage');
  stage.className = 'open packstage u3-reveal';
  // The pack box is the pack body of the clip (x 205-594, y 261-964 of the 800 x 1120 frame). The clip is an SVG
  // image: it paints past the box (rays, stars, the torn strip) and the stage clips it, with no layout overflow.
  stage.innerHTML =
    `<div class="u3-reveal__box" role="dialog" aria-modal="true" aria-label="Pack reveal">
     <button type="button" class="u3-pack" id="packOpen" aria-label="Tap the pack to rip it open">
       <svg class="u3-pack__clip" viewBox="0 0 389 703" overflow="visible" aria-hidden="true" focusable="false"><image id="packImg" href="${clipUrl(set, 'idle_loop')}" x="-205" y="-261" width="800" height="1120"/></svg>
     </button>
     <div class="tap-prompt" id="tapPrompt">Tap the pack to rip it open</div>
     <div class="reveal-grid hidden" id="revealGrid">${tiles}</div>
     <div class="reacts u3-reacts" id="reactBar">${REACTIONS.map((e) => `<button type="button" class="react" data-emoji="${e}" aria-label="React ${e}">${e}</button>`).join('')}
       <span class="u3-reveal__ctl">${u3Button({ label: 'Reveal all', variant: 'primary', data: { reveal: 'all' } })}${u3IconButton({ icon: 'x', label: 'Close', data: { reveal: 'close' } })}</span>
     </div></div>`;
  el('reactBar').addEventListener('click', (e) => {
    const emoji = e.target?.closest?.('[data-emoji]')?.dataset.emoji;
    if (emoji && roomWs && roomWs.readyState === 1) roomWs.send(JSON.stringify({ type: 'react', emoji }));
    const act = e.target?.closest?.('[data-reveal]')?.dataset.reveal;
    if (act === 'close' || act === 'done') endReveal();
    else if (act === 'all') revealAllV3();
  });
  const pack = el('packOpen');
  pack.addEventListener('click', () => tearPackV3(rare, set));
  // Preload the open clip of this pack NOW (while the member reads the prompt), so the swap on the tap is instant.
  clipSource(clipUrl(set, rare ? 'open_rare' : 'open')).then((url) => {
    if (!pack.isConnected) return;
    pack.dataset.clip = url;
    const pre = new Image(); pre.src = url;
  }).catch(() => {});
  SFX.play('page');
  revealTimer = setTimeout(endReveal, 120000); // safety only; no auto-dismiss
}

function tearPackV3(rare, set) {
  if (tearing) return; // D-94: no skip
  tearing = true;
  const pack = el('packOpen');
  const img = el('packImg');
  const tp = el('tapPrompt');
  if (tp) tp.classList.add('is-gone'); // its place stays while the clip plays (3.3)
  SFX.play('tear');
  pack.classList.add('tearing');
  pack.disabled = true;
  if (img) img.setAttribute('href', pack.dataset.clip || clipUrl(set, rare ? 'open_rare' : 'open'));
  if (rare) setTimeout(() => SFX.play('rare'), RARE_SFX_MS); // D-97: today's rare sound at the burst
  setTimeout(() => {
    const stage = el('stage');
    const grid = el('revealGrid');
    if (!grid || !stage || !stage.classList.contains('u3-reveal')) return;
    // the one number (3.5): the card width that shows every card in the stage, above the bar
    const cs = getComputedStyle(stage);
    const gap = parseFloat(getComputedStyle(grid.parentElement).rowGap) || 0;
    const w = stage.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const h = stage.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0) - (el('reactBar')?.offsetHeight || 0) - gap;
    const fit = fitCards(revealItems.length, w, h, parseFloat(getComputedStyle(grid).columnGap) || gap);
    grid.style.setProperty('--u3-fc-w', `${fit.cw}px`);
    let ox = window.innerWidth / 2;
    let oy = window.innerHeight * 0.4;
    if (pack) {
      const pr = pack.getBoundingClientRect();
      ox = pr.left + pr.width / 2;
      oy = pr.top + pr.height * 0.18;
      pack.style.position = 'fixed';    // pin it where it is, out of flow (as today's reveal)
      pack.style.top = `${pr.top}px`;
      pack.style.left = `${pr.left}px`;
      pack.style.width = `${pr.width}px`;
      pack.style.height = `${pr.height}px`;
      pack.style.margin = '0';
      pack.classList.add('dropping');
    }
    tp?.remove();
    grid.classList.remove('hidden');
    grid.querySelectorAll('.fc').forEach((fc) => {
      const r = fc.getBoundingClientRect();
      fc.style.setProperty('--fromX', `${(ox - (r.left + r.width / 2)).toFixed(0)}px`);
      fc.style.setProperty('--fromY', `${(oy - (r.top + r.height / 2)).toFixed(0)}px`);
      fc.style.setProperty('--fromR', `${(Math.random() * 34 - 17).toFixed(1)}deg`);
    });
    if (rare) sunRays(stage); // the gold rays behind the cards of a rare pack (approved)
    SFX.play('reveal');
    requestAnimationFrame(() => grid.classList.add('go'));
    stage.classList.add('is-out'); // Reveal all and the close button show now (D-73)
  }, RARE_SFX_MS);
  setTimeout(() => { if (pack) pack.remove(); }, RARE_SFX_MS + 1000);
}

// D-109: Reveal all turns the cards still face down, the best card last (with its own burst, in flipCard).
function revealAllV3() {
  const grid = el('revealGrid');
  if (!grid) return;
  const down = [...grid.querySelectorAll('.fc[data-idx]:not(.flipped)')].map((fc) => Number(fc.dataset.idx));
  const order = revealOrder(down, bestIndex(revealItems, rankOf));
  order.forEach((i, k) => setTimeout(() => {
    const fc = grid.querySelector(`.fc[data-idx="${i}"]`);
    if (fc && revealItems[i]) flipCard(fc, revealItems[i]);
  }, k * 180));
}
// The last turn: Reveal all becomes Done (v3).
function revealDoneV3() {
  const b = document.querySelector('#reactBar [data-reveal="all"]');
  if (!b) return;
  b.dataset.reveal = 'done';
  const label = b.querySelector('.u3-btn__label');
  if (label) label.textContent = 'Done';
}

// ---- UI-35 the multi-pack reveal, v3 (lion-pride-tcg-design UI-35/approved, review-3; D-72, D-99, D-100, D-106 to D-109) ----
// The 5 or 10 packs wait together, each in the idle loop of the set (D-98, D-100, D-101), with "Swipe to open" (D-106).
// One swipe (or a tap on a pack: the single-tap alternative, 9.1) opens them one after the other, about 0.4 s apart;
// only the pack that holds an SR+ card plays the rare clip, with the rare sound at its burst (D-96, D-97, D-107). Then
// every card on one screen, face down (D-72, D-99): the best card last (D-92), Reveal all keeps it last (D-109).
let multiRun = null;   // { packs, set, started }
function showPacksV3(packs, set) {
  if (!packs?.length) return;
  clearTimeout(revealTimer);
  releaseClips();
  const s = packSet(set, knownLastSet());
  multiRun = { packs, set: s, started: false };
  const rare = new Set(rarePacks(packs, rankOf));
  const stage = el('stage');
  stage.className = 'open v2-multi u3-multi';
  stage.innerHTML = `<div class="mr-wrap full"><section class="mr-main u3-mwait" role="dialog" aria-modal="true" aria-label="Pack reveal">
      <div class="u3-mpacks" id="u3Packs">${packs.map((_, i) => `<${i ? 'div aria-hidden="true"' : 'button type="button" aria-label="Open the packs"'} class="u3-mpack" data-p="${i}">`   // D-135: one control for the stack (the front pack); the packs behind are not controls
        + `<svg class="u3-pack__clip" viewBox="0 0 389 703" overflow="visible" aria-hidden="true" focusable="false"><image href="${clipUrl(s, 'idle_loop')}" x="-205" y="-261" width="800" height="1120"/></svg></${i ? 'div' : 'button'}>`).join('')}<p class="u3-mhint" id="u3Hint">Swipe to open</p></div></section></div>`;
  fitPacksV3();
  window.addEventListener('resize', fitPacksV3);
  const area = el('u3Packs');
  // one swipe (40 px, as the Pager) or a tap on a pack starts the sequence
  let x0 = null, y0 = null;
  area.addEventListener('pointerdown', (e) => { x0 = e.clientX; y0 = e.clientY; });
  area.addEventListener('pointermove', (e) => { if (x0 != null && Math.hypot(e.clientX - x0, e.clientY - y0) >= 40) { x0 = null; openPacksV3(rare); } });
  area.addEventListener('pointerup', () => { x0 = null; });
  area.addEventListener('click', (e) => { if (e.target.closest('.u3-mpack')) openPacksV3(rare); });
  // preload both clips while the member reads the hint
  for (const k of rare.size ? ['open', 'open_rare'] : ['open']) clipBlob(clipUrl(s, k)).catch(() => {});
  SFX.play('page');
  revealTimer = setTimeout(() => { if (!multiRun?.started) endReveal(); }, 120000); // safety only
}

// The one number of the pack row (3.5): the pack width that shows every pack, the rows balanced (10 = 4, 3, 3).
function fitPacksV3() {
  const area = el('u3Packs');
  if (!area) { window.removeEventListener('resize', fitPacksV3); return; }
  const cs = getComputedStyle(area);
  const gap = parseFloat(cs.rowGap) || 0;
  const btns = [...area.querySelectorAll('.u3-mpack')].sort((a, b) => a.dataset.p - b.dataset.p);
  const hint = el('u3Hint');   // the hint is the last line of the pack area: the packs and the hint are centered together
  // D-135: one stack. The front pack is the UI-34 single pack size (90-ui-34.css: height min(60vh, 102vw)), smaller only
  // when the view is short. Each pack behind rises one sp-2 (the depth of the stack is above the front pack).
  const step = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sp-2')) || 8;
  const depth = Math.min(btns.length - 1, STACK_LAYERS) * step;
  const single = Math.min(innerHeight * 0.6, innerWidth * 1.02) * PACK_RATIO;
  const byHeight = (area.clientHeight - (hint?.offsetHeight || 0) - gap - depth) * PACK_RATIO;
  // D-181: a portrait tablet: the single pack size leaves more than a quarter of the width empty on each side (the 3.4 limit), so the stack grows (to 0.56 of the width) as far as the height lets it
  const wide = document.body.dataset.size === 'compact-port' && single < area.clientWidth * 0.5 ? Math.min(area.clientWidth * 0.56, byHeight) : 0;
  const pw = Math.floor(Math.max(Math.min(single, area.clientWidth, byHeight), wide));
  area.style.setProperty('--u3-pw', `${pw}px`);
  area.style.setProperty('--u3-depth', `${depth}px`);
  if (area.querySelector('.u3-mstack')) return;
  const stack = document.createElement('div');
  stack.className = 'u3-mstack';
  // the DOM paints the last child on top: pack 0 (the front pack) is the last child. The rare packs keep their place (D-140).
  btns.forEach((b) => { b.style.setProperty("--d", stackDepth(+b.dataset.p, 0)); b.classList.toggle("is-front", +b.dataset.p === 0); });
  stack.append(...[...btns].reverse());
  stack.insertAdjacentHTML('beforeend', `<span class="u3-mcount" id="u3Count" aria-hidden="true">${u3Counter(btns.length, { neutral: true })}</span>`);   // D-141
  area.insertBefore(stack, hint);
}

function openPacksV3(rare) {
  if (!multiRun || multiRun.started) return; // one swipe opens all (D-100); no skip (D-94)
  multiRun.started = true;
  const { packs, set } = multiRun;
  // D-135, D-140: the stack opens from the front. A pack is in front 0.4 s, a rare pack 1.4 s (its burst), in its real place.
  const tl = stackTimeline(packs.length, rare, PACK_GAP_MS, RARE_SFX_MS);
  // The hint place stays (3.3). Its fade runs for the whole sequence, so the page states that it is busy (the G3 ready check).
  const hint = el('u3Hint');
  hint?.style.setProperty('--u3-seq', `${tl.end}ms`);
  hint?.classList.add('is-gone');
  const btns = [...document.querySelectorAll('#u3Packs .u3-mpack')].sort((a, b) => a.dataset.p - b.dataset.p);
  btns.forEach((b) => { b.disabled = true; });
  tl.steps.forEach(({ pack: i, start: t, left }) => setTimeout(() => {
    if (i) {   // the pack in front leaves, every pack behind comes one layer forward (D-135)
      btns[i - 1]?.classList.add('is-gone');
      btns.forEach((b, j) => { b.style.setProperty("--d", stackDepth(j, i)); b.classList.toggle("is-front", j === i); });
    }
    const num = document.querySelector('#u3Count .u3-counter');
    if (num) num.textContent = String(left);   // D-141
    const img = btns[i]?.querySelector('image');
    if (!img || !img.isConnected) return;
    const kind = rare.has(i) ? 'open_rare' : 'open';
    clipSource(clipUrl(set, kind)).then((u) => { if (img.isConnected) img.setAttribute('href', u); }).catch(() => img.setAttribute('href', clipUrl(set, kind)));
    btns[i].classList.add('is-open', ...(rare.has(i) ? ['is-rare'] : []));
    SFX.play('tear');
    if (rare.has(i)) setTimeout(() => SFX.play('rare'), RARE_SFX_MS); // D-97
  }, t));
  // the cards come after the burst of the last pack
  setTimeout(() => {
    if (!multiRun || multiRun.packs !== packs) return;
    window.removeEventListener('resize', fitPacksV3);
    showMultiReveal(openDeps(), packs, {
      order: (items) => bestLast(items, rankOf),   // D-92: the best card last (D-109: Reveal all turns the cards in this order)
      newTag: '<i class="mr-newtag u3-newmark"><span aria-hidden="true">✦</span><span class="u3-newmark__t">New</span></i>',
      onFit: (grid, cw) => { grid.dataset.newmark = newMark(cw); },
      stageClass: 'u3-multi',
      cardLabel: (c, i, n) => `Card ${i + 1} of ${n}`,
    });
  }, tl.end);
}

// Radiating sun-rays behind the cards (rare packs).
function sunRays(stage) {
  const rays = document.createElement('div');
  rays.className = 'sunrays';
  stage.insertBefore(rays, stage.firstChild);
}
// A shower of sparkles from the pack opening (rare packs).
function packSparkles() {
  const cx = window.innerWidth / 2;
  const cy = window.innerHeight * 0.42;
  for (let i = 0; i < 26; i += 1) {
    const s = document.createElement('div');
    s.className = 'spark';
    const ang = Math.random() * Math.PI * 2;
    const dist = 80 + Math.random() * 160;
    s.style.left = `${cx}px`;
    s.style.top = `${cy}px`;
    s.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
    s.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
    s.style.animationDelay = `${Math.random() * 0.3}s`;
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 1300);
  }
}

// Flip one face-down card. Special cards get a delayed celebration on the turn.
function flipCard(fc, card) {
  if (fc.classList.contains('flipped')) return;
  fc.classList.add('flipped');
  SFX.play('flip');
  flippedCount += 1;
  if (revealMine) {
    revealFlipped.push(card);
    const best = revealFlipped.reduce((b, c) => ((RARITY_RANK[c.rarity] ?? 0) > (RARITY_RANK[b?.rarity] ?? -1) ? c : b), null);
    sendStatus('opening', { c: revealFlipped.map((c) => Number(c.id)).filter(Boolean).slice(0, 5), n: flippedCount, of: revealItems.length,
      t: best && (RARITY_RANK[best.rarity] ?? 0) >= 2 ? best.rarity : undefined });
  }
  const special = (RARITY_RANK[card.rarity] ?? 0) >= 2;
  if (special) {
    setTimeout(() => {
      fc.classList.add('celebrate');
      sparkleBurst(fc);
      SFX.play('rare');
      rareBanner(RARITY_LABEL[card.rarity] || 'RARE');
    }, 320); // after the flip turns to the front
  }
  if (flippedCount >= revealItems.length && uiV3) revealDoneV3();
  if (flippedCount >= revealItems.length) {
    const p = el('revealPrompt');
    if (p) p.textContent = ''; // no subtitle once everything is revealed
    const done = el('revealDone');
    if (done) done.classList.remove('hidden'); // now they may leave
  }
}

// A little shower of sparkles bursting from a card.
function sparkleBurst(fc) {
  const r = fc.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  for (let i = 0; i < 14; i += 1) {
    const s = document.createElement('div');
    s.className = 'spark';
    const ang = Math.random() * Math.PI * 2;
    const dist = 60 + Math.random() * 90;
    s.style.left = `${cx}px`;
    s.style.top = `${cy}px`;
    s.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
    s.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 900);
  }
}

function rareBanner(text) {
  const stage = el('stage');
  if (!stage || stage.classList.contains('hidden')) return;
  const b = document.createElement('div');
  b.className = 'rare-banner';
  b.textContent = `✨ ${text} ✨`;
  stage.appendChild(b);
  setTimeout(() => b.remove(), 2200);
}

function endReveal() {
  if (uiV3) releaseClips();
  sendViewStatus(currentView);
  releaseFeed();
  clearTimeout(revealTimer);
  const stage = el('stage');
  stage.classList.add('closing');
  setTimeout(() => { stage.className = 'hidden'; stage.innerHTML = ''; }, 260);
  refreshOwned(); // new cards landed — update owned-card set for the feed viewer
  show(currentView); // the pane may be stale (new cards landed) — refresh it
}

function floatReact(msg) {
  const node = document.createElement('div');
  node.className = 'float-react';
  node.textContent = msg.emoji;
  node.style.left = `${10 + Math.random() * 80}%`;
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 2200);
}

function closeBoard() { el('board').className = 'hidden'; el('board').innerHTML = ''; }

// ---- The Pride Hunt (Phase 2) ----------------------------------------------
// A live countdown: precise remaining-time text, plus a ticker that refreshes every
// second and re-fetches the hunt when a deadline passes (active -> cooldown -> spawn).
function fmtLeft(ms) {
  if (ms <= 0) return 'now';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${String(sec).padStart(2, '0')}s`;
  return `${m}m ${String(sec).padStart(2, '0')}s`;
}
// A countdown span the ticker updates in place. prefix stays fixed, the time recomputes.
function cdSpan(iso, prefix, cls) {
  return `<span class="${cls}" data-until="${iso}" data-prefix="${esc(prefix)}">${esc(prefix)} ${fmtLeft(new Date(iso) - Date.now())}</span>`;
}
// Next midnight MT — when the daily squad resets (one squad per day).
function nextUtcResetISO() { return nextMtMidnightISO(); }
let huntTicker = null;
let huntTick = 0;
function stopHuntTicker() { if (huntTicker) { clearInterval(huntTicker); huntTicker = null; } }
function startHuntTicker() {
  stopHuntTicker();
  huntTick = 0;
  huntTicker = setInterval(() => {
    huntTick += 1;
    let expired = false;
    document.querySelectorAll('[data-until]').forEach((n) => {
      const ms = new Date(n.dataset.until) - Date.now();
      n.textContent = `${n.dataset.prefix} ${fmtLeft(ms)}`;
      if (ms <= 0) expired = true;
    });
    // Poll the boss feed every 3 s; not while hidden, every 30 s when the member is idle (poll.js).
    if (huntTick % 3 === 0 && currentView === 'battling' && !document.hidden && (!isIdle() || huntTick % 30 === 0)) refreshHuntFeed();
    // The MT day rolled over: the daily reset happened. Re-fetch so downed cards reset
    // and the locked squad expires (back to squad selection).
    if (huntDay && utcToday() !== huntDay) { huntDay = utcToday(); stopHuntTicker(); if (currentView === 'battling') renderHunt(); return; }
    // A deadline passed: the server state changed. Refresh after a short delay so the
    // cron has spawned/closed, then re-render (boss appears, or cooldown begins).
    if (expired) { stopHuntTicker(); setTimeout(() => { if (currentView === 'battling') renderHunt(); }, 5000); }
  }, 1000);
}

let huntCache = null; // last /api/hunt response — lets the Battle tab open instantly

async function renderHunt() {
  disposeBoss(); // renderHunt can be called directly (e.g. hunt_over) — reset the boss
  // Instant open: paint the last known state right away, then refresh in the background.
  if (huntCache) { paintHuntView(huntCache); backgroundRefreshHunt(); return; }
  el('main').innerHTML = '<div class="main-body"><div class="loading">Summoning the hunt…</div></div>';
  let d;
  const v2q = loadHuntV2();
  try { d = await api('/api/hunt'); } catch { d = null; }
  await v2q;
  huntCache = d;
  paintHuntView(d);
}
// R3b / ON-UI: the Hunt v2 answer (/api/hunt/v2/view). A tester (practice) or, with the flag ON, every member (live). A member who is not
// a tester while the flag is OFF gets 403 not_tester: huntV2 stays null and the v1 Hunt is unchanged.
let huntV2 = null;
async function loadHuntV2() {
  // HUNT-FALSE-DOWN: keep why the answer failed (a 403 is permanent: the v1 rules; a network error or a 500 is transient: wait)
  try {
    const r = await fetch('/api/hunt/v2/view', { headers: { authorization: `Bearer ${token}` } });
    const v = await r.json().catch(() => null);
    huntV2 = v?.ok ? v : null; huntV2Err = huntV2 ? null : { status: r.status, error: v?.error || null };
  } catch { huntV2 = null; huntV2Err = { status: 0, error: 'network' }; }
  return huntV2;
}
const huntV2Owns = (v) => !!(v?.ok && v.run && v.run.status === 'active' && v.fight);
// The v2 day of today is over: the Hunt view shows the approved "squad down" state (UI-17 ko, the UI-19 hunt-down path) with the v2 squad;
// the member's damage is in the approved "Your hunt · Damage" tile (live: day.credited, to confirm against the R3-ON SQL).
const huntV2Over = (v) => !!(v?.ok && (v.run?.status === 'over' || v.day?.status === 'over'));
const huntV2CanStart = (v) => !!(v?.ok && (v.tester === true || v.live === true) && v.can_start === true);
// UI-18 FIX: the lobby member mode reads the view flag live (every member while combat v2 is ON). The day row (huntLive) is null before the
// first start of the day, so huntLive kept the v1 Enter battle (v1 hunt_attack refuses with v2_on) and showed Practice v2 to every member.
const huntV2Member = (v) => !!(v?.ok && v.live === true);
async function startHuntV2(btn) {
  if (btn.disabled) return;
  btn.disabled = true; btn.setAttribute('aria-busy', 'true');
  const ids = [...squad.sel].map(Number).filter(Boolean);
  let r = null;
  try { r = await apiPost('/api/hunt/v2/start', ids.length ? { cards: ids } : {}); } catch (e) { r = e?.body || null; }
  if (!r?.ok) { btn.disabled = false; btn.removeAttribute('aria-busy'); toast(r?.message || 'The fight did not start.'); return; }
  SFX?.play?.('reveal'); huntV2 = r; paintHuntV2();
}
function paintHuntV2() {
  disposeBoss();
  showHuntV2(huntV2, () => { renderHunt(); });
}

// Render the whole battle view from a data object (boss + phase + boss canvas + feed).
// HUNT-FALSE-DOWN: the re-reads of a view that waits for the v2 answer (hunt-v2-wait.js: 3 s, 6 s, 12 s, then the Retry state).
// Each re-read asks /api/hunt too, so a screen left open across the MT midnight gets the new day (review r1 L1).
let huntV2Err = null;
const v2Wait = v2Waiter({
  load: async () => {
    if (currentView !== 'battling') return;
    const v2q = loadHuntV2(); let d = null;
    try { d = await api('/api/hunt'); } catch { d = null; }
    await v2q;
    if (d && !d.error) huntCache = d;
  },
  paint: () => { if (currentView === 'battling' && huntCache) paintHuntView(huntCache); },
});
let huntResting = false; // the resting scene shows the last hunt's feed; do not poll it away
let layoutSent = false;
function sendLayoutDiag() {
  if (layoutSent) return;
  layoutSent = true;
  setTimeout(() => {
    const r = (id) => { const n = typeof id === 'string' ? el(id) : id; if (!n) return null; const b = n.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
    const vv = window.visualViewport;
    const d = {
      inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight], dpr: devicePixelRatio,
      vv: vv ? [Math.round(vv.width), Math.round(vv.height), Math.round(vv.offsetTop), Math.round(vv.pageTop), +vv.scale.toFixed(2)] : null,
      scroll: [scrollX, scrollY, document.documentElement.scrollWidth, document.documentElement.scrollHeight],
      topbar: r('topbar'), body: r('body'), main: r('main'), dock: r('dock'), arena: r(document.querySelector('.hunt-arena')),
      scrolled: [...document.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft).slice(0, 5).map((e) => `${e.tagName}#${e.id}.${e.className}`.slice(0, 60) + ` ${e.scrollLeft},${e.scrollTop}`),
    };
    apiPost('/api/diag/layout', d).catch(() => {});
  }, 6000);
}
function paintHuntView(d) {
  sendLayoutDiag();
  huntResting = !d || !d.hunt;
  if (huntResting) {
    live.attacks = (d && d.lastFeed) || [];
    if (huntV3()) { el('main').innerHTML = `<div class="main-body hunt u3-hunt-view">${restingV3HTML(d)}</div>`; mountRestBossV3(d); }   // v3 (UI-19)
    else el('main').innerHTML = `<div class="main-body hunt arena-mode resting">${restingHTML(d)}</div>`;
    renderFeedSidebar();
    startHuntTicker(); // count down to the next spawn
    maybeExplain('hunt');
    advTabs(); // the Adventure tabs (ui-v2-dungeon.js; only with the Dungeon flag)
    return;
  }
  // The unlock gate (adventure_gate.sql): the starter gifts + 8 attackers. The server refuses too.
  if (d.gate && !d.gate.ok) {
    el('main').innerHTML = `<div class="main-body">${gateHTML(d.gate, 'the Hunt')}</div>`;
    wireGate(el('main'));
    advTabs();
    return;
  }
  // R3b / ON-UI: a v2 fight of today (practice or live) takes the Hunt view; a repaint of the poll keeps the fight that is on screen
  if (huntV2Owns(huntV2)) { v2Wait.reset(); if (!(huntV2Active() && el('main').querySelector('.dg-fight'))) paintHuntV2(); return; }
  // HUNT-FALSE-DOWN: a live v2 day exists, but the v2 answer did not load. The v1 roster holds only the bridge rows (every squad card
  // downed at full HP): the v1 rule below showed "Your squad is down for today." Keep the v2 fight on screen, or wait, and ask again.
  const v2step = huntV2Step(d, huntV2, huntV2Err);
  if (v2step === 'wait' || v2step === 'reload') {
    const keep = huntV2Active() && el('main').querySelector('.dg-fight');
    if (v2Wait.stopped) {
      // the existing "Could not load" state (show(), line ~678): no more automatic calls until the member taps Retry
      if (!keep) {
        el('main').innerHTML = '<div class="loading">Could not load this. <button class="v2-btn" id="viewRetry">Retry</button></div>';
        el('viewRetry')?.addEventListener('click', () => { v2Wait.reset(); el('main').innerHTML = '<div class="main-body"><div class="loading">Summoning the hunt…</div></div>'; v2Wait.wait(); });
      }
    } else {
      if (!keep) el('main').innerHTML = '<div class="main-body"><div class="loading">Summoning the hunt…</div></div>';
      v2Wait.wait();
    }
    return;
  }
  v2Wait.reset();
  const v2over = huntV2Over(huntV2);
  if (v2over && huntLive(huntV2)) d = { ...d, myDamage: Number(huntV2.day?.credited) || 0 };
  huntState = d;
  huntDay = utcToday(); // remember the day so the ticker can detect the daily reset
  // The squad locked on the server (hunt_squads.sql) is the truth; this device's copy is the fallback.
  const saved = d.squad?.length ? d.squad.map(Number) : loadTeam(d.hunt.id);
  if (d.squad?.length) saveTeam(d.hunt.id, saved);
  // A saved squad only holds while the server still shows committed cards. If the day's
  // squad was reset server-side (usedToday === 0), the device lock is stale — drop it and
  // return to squad selection so the player re-picks.
  // The day's run is over only when EVERY card of the squad is down (squad-pick.js). The old check
  // looked only at the cards that had fought: one card downed first ended a squad of 8 (2026-10-02).
  // A member it stopped early (no squad on the server, fewer than 8 cards used, no squad still up on
  // this device) FINISHES the squad: the used cards stay in it, fresh cards fill it to 8.
  const usedIds = (d.roster || []).filter((c) => c.used).map((c) => Number(c.id));
  const finish = !d.squad?.length && usedIds.length > 0 && usedIds.length < (d.dailyCap || 8)
    && (!saved?.length || squadDown(d.roster || [], saved));
  const koForDay = !finish && squadDown(d.roster || [], saved || []);
  if (finish) {
    if (saved) clearTeam(d.hunt.id);
    squad.phase = 'select'; squad.ko = false; squad.locked = false; squad.page = 0; squad.sel = new Set(usedIds);
  } else if (koForDay) {
    squad.phase = 'select'; squad.ko = true; squad.locked = false; squad.page = 0;
    squad.sel = new Set(saved?.length ? saved : (d.roster || []).filter((c) => c.used).map((c) => c.id));
  } else if (saved && saved.length && (d.usedToday || 0) > 0) {
    squad.phase = 'battle'; squad.ko = false; squad.sel = new Set(saved);
  } else if (saved && saved.length) {
    // Locked in today, no attack yet: a repaint (the phone turned) dropped the lock and cleared
    // the squad (Prophet Warden, 2026-10-01). It stays locked, in the battle if it was there.
    squad.ko = false; squad.locked = true; squad.sel = new Set(saved);
    if (squad.phase !== 'battle') squad.phase = 'select';
  } else {
    if (saved) clearTeam(d.hunt.id);
    squad.phase = 'select'; squad.ko = false; squad.locked = false; squad.page = 0;
    squad.sel = new Set((d.roster || []).filter((c) => c.used).map((c) => c.id));
  }
  if (v2over) { squad.phase = 'select'; squad.ko = true; squad.locked = false; squad.page = 0; squad.sel = new Set((huntV2.day?.squad || []).map(Number)); }
  el('main').innerHTML = huntHTML(d); // no "Battling" head — more room for the picker/arena
  wireHunt();
  mountBossFor(d.hunt); // spawn the live creature into the boss canvas (squad box or arena)
  refreshHuntFeed();    // load the live attack feed
  startHuntTicker(); // count down to the Monday deadline + poll the feed
  maybeExplain('hunt');
  advTabs();
}

// Background refresh after an instant open: full repaint only if the boss/cooldown state
// changed; otherwise a light in-place update (HP, roster) with no boss re-mount flash.
async function backgroundRefreshHunt() {
  let d; const v2q = loadHuntV2(); try { d = await api('/api/hunt'); } catch { return; }
  const had = huntV2Owns(huntV2); await v2q;
  if (currentView !== 'battling') return;
  if (huntV2Owns(huntV2) || had) { huntCache = d; paintHuntView(d); return; }   // R3b / ON-UI: the v2 answer decides the screen
  const prev = huntCache; huntCache = d;
  const bossChanged = !d || !d.hunt || !prev || !prev.hunt || d.hunt.id !== prev.hunt.id || (d.gate?.ok !== prev.gate?.ok);
  if (bossChanged) { disposeBoss(); paintHuntView(d); return; }
  applyHuntState(d);
}

// Apply fresh hunt data to the already-rendered view (HP bar, tally, cards) without a
// full re-render or boss re-mount.
function applyHuntState(d) {
  if (!d || !d.hunt) return;
  huntState = { ...huntState, roster: d.roster, round: d.round, usedToday: d.usedToday, hunt: d.hunt };
  const h = d.hunt;
  const fill = document.querySelector('.hpfill');
  if (fill) fill.style.width = `${Math.max(0, Math.round((100 * h.hp_remaining) / h.hp_max))}%`;
  const hpText = el('hpText');
  if (hpText) hpText.textContent = h.status === 'defeated' ? 'DEFEATED!' : hpLabel(h.hp_remaining, h.hp_max);
  const slot = el('usedSlot');
  if (slot) slot.innerHTML = `Cards <b>${d.usedToday || 0}</b>/${d.dailyCap || 8}`;
  if (currentView === 'battling' && myStatus !== 'battle') sendStatus('hunt', { c: [...usedIds].slice(0, 5), n: d.usedToday || 0, of: d.dailyCap || 8, v: Math.round(huntState.myDamage || 0) || undefined });
  if (h.status === 'defeated') { (document.querySelector('.boss') || document.querySelector('.hunt-arena, .u3-ft'))?.classList.add('down'); bossHandle?.defeat(); }
  if (squad.phase === 'battle') paintTeam(); else paintHuntPage();
}

// v2 resting scene: the last boss's title, final HP and result, the countdown where the
// boss stands, your damage + standings on the right, the top hunters along the bottom.
function restingHTML(d) {
  const h = d && d.lastResult;
  const next = d && d.nextSpawnAt;
  const pct = h && h.hp_max ? Math.max(0, Math.round((100 * h.hp_remaining) / h.hp_max)) : 0;
  const won = h && h.status === 'defeated';
  const board = (d && d.lastBoard) || [];
  const top = board.length
    ? board.map((r, i) => `<div class="rest-hunter${i === 0 ? ' first' : ''}"><span class="rh-i">${i + 1}</span><b>${esc(r.username)}</b><span class="rh-d">${Number(r.damage).toLocaleString()}</span></div>`).join('')
    : '<p class="empty small">No hunters last time.</p>';
  return `<div class="hunt-arena resting${won ? ' won' : ' lost'}">
    <div class="arena-stage rest-stage">
      <div class="rest-count">
        <span class="rest-k">Next boss in</span>
        ${next ? cdSpan(next, '', 'rest-timer') : '<span class="rest-timer">soon</span>'}
      </div>
    </div>
    <div class="arena-top">
      ${h ? `<div class="arena-titlerow">
        <span class="boss-name">${esc(h.name)}</span>
        <span class="boss-tier tier-${esc(String(h.tier || '').toLowerCase())}">${esc(h.tier || '')}</span>
        <span class="spacer"></span>${explainBtn('hunt')}
        <span class="closes rest-result">${won ? '🏆 Defeated' : '💀 Escaped'}</span>
      </div>
      <div class="arena-traits">${weakResistHTML(h)}</div>
      <div class="hpbar"><div class="hpfill" style="width:${pct}%"></div><span class="hptext">${won ? 'DEFEATED' : `${Number(h.hp_remaining).toLocaleString()} / ${Number(h.hp_max).toLocaleString()} HP left`}</span></div>
      <div class="arena-subrow">
        <span>Your damage <b>${Number((d && d.myLast) || 0).toLocaleString()}</b></span>
      </div>` : '<div class="arena-titlerow"><span class="boss-name">The hunt is resting</span></div>'}
    </div>
    <div class="rest-board">${top}</div>
  </div>`;
}

// Every boss passive as a chip (hunts.passive.list; an older hunt has only passive.kind).
function passiveChips(h) {
  const p = h && h.passive;
  const list = Array.isArray(p?.list) && p.list.length ? p.list : (p?.kind ? [{ kind: p.kind, label: p.label }] : []);
  return list.map((x) => `<span class="passive-chip" title="${esc(x.label || '')}">☠ ${esc(String(x.kind).charAt(0).toUpperCase() + String(x.kind).slice(1))}</span>`).join('');
}

// Strip the facet prefix from a tag slug for display (trait:water -> water).
function tagLabel(v) { return String(v || '').split(':').pop(); }
// The boss's weak + resist tags as chips ("Weak to fire · Resists water").
function weakResistHTML(h) {
  const chips = (arr, cls) => (arr || []).map((w) => `<span class="${cls}">${esc(tagLabel(w.value))}</span>`).join(' ');
  const w = chips(h.weak_points, 'weak-chip');
  const r = chips(h.resist_points, 'resist-chip');
  const parts = [];
  if (w) parts.push(`Weak to ${w}`);
  if (r) parts.push(`Resists ${r}`);
  const base = `<span class="weaks">${parts.join(' · ') || 'No weakness'}</span>`;
  // The boss ATK (hunts.stats, hunt_boss_attack.sql): every hit is ATK x the move.
  const atk = Number(h.stats?.atk) > 0 ? `<span class="atk-chip">⚔ ATK ${Number(h.stats.atk)}</span>` : '';
  return atk + base + passiveChips(h);
}

function huntHTML(d) {
  const h = d.hunt;
  usedIds = new Set((d.roster || []).filter((c) => c.used).map((c) => c.id));
  // Battle phase = a full-bleed arena (boss fills the pane, squad overlays the bottom).
  if (squad.phase === 'battle') return huntV3() ? `<div class="main-body hunt u3-hunt-view">${battleV3HTML(d)}</div>` : `<div class="main-body hunt arena-mode">${battlePhaseHTML(d)}</div>`;
  // v3 (UI-17): the boss stage and the squad strip; the Card picker is a window (UI-64).
  if (huntV3()) return `<div class="main-body hunt u3-hunt-view${squad.ko ? ' ko' : ''}">${huntSelectV3HTML(d)}</div>`;
  // Squad select: the squad column (with the live boss) and the card picker.
  return `<div class="main-body hunt select-mode${squad.ko ? ' ko' : ''}">${selectPhaseHTML(d)}</div>`;
}


// Boss detail popup: a big 3D view + full stats + move pool (generic for now).
let bossModalHandle = null;
// The boss moves (hunt_boss_attack.sql): damage = ATK x the value below.
const BOSS_MOVES = [
  ['Strike', 'One card, 1× ATK'],
  ['Drain', 'One card, 0.8× ATK, the boss heals'],
  ['Stun', 'One card, 0.45× ATK, the card skips a turn'],
  ['Slam', 'Every card, 0.35× ATK'],
  ['Cataclysm', 'Every card, 0.75× ATK, every 8th round after Charging'],
  ['Enrage', '1.4× harder hits for 2 rounds'],
  ['Curse', 'The card hits 30% softer'],
  ['Regenerate', 'The boss heals'],
];
function openBossModal() {
  if (huntV3()) { openBossWindowV3(); return; }   // v3: the boss detail window (UI-20)
  const h = huntState && huntState.hunt;
  if (!h) return;
  const pct = Math.max(0, Math.round((100 * h.hp_remaining) / h.hp_max));
  const defeated = h.status === 'defeated' || h.hp_remaining <= 0;
  const chipList = (arr, cls) => (arr || []).map((w) => `<span class="${cls}">${esc(tagLabel(w.value))}</span>`).join(' ');
  const wk = chipList(h.weak_points, 'weak-chip');
  const rs = chipList(h.resist_points, 'resist-chip');
  const passive = passiveChips(h);
  el('bossModalInfo').innerHTML =
    `<div class="mb-live"><span class="live-dot"></span>RAID BOSS LIVE</div>
     <h2 class="bm-name"><span class="boss-name">${esc(h.name)}</span><span class="boss-tier tier-${esc(h.tier.toLowerCase())}">${esc(h.tier)}</span></h2>
     <div class="hpbar"><div class="hpfill" style="width:${pct}%"></div><span class="hptext">${defeated ? 'DEFEATED!' : `${h.hp_remaining.toLocaleString()} / ${h.hp_max.toLocaleString()} HP`}</span></div>
     <div class="bm-sec">
       ${Number(h.stats?.atk) > 0 ? `<div class="bm-stat"><span class="bm-k">Attack</span><span class="bm-v"><span class="atk-chip">⚔ ATK ${Number(h.stats.atk)}</span></span></div>` : ''}
       <div class="bm-stat"><span class="bm-k">Weakness</span><span class="bm-v">${wk || '<span class="bm-none">None</span>'}</span></div>
       <div class="bm-stat"><span class="bm-k">Resistance</span><span class="bm-v">${rs || '<span class="bm-none">None</span>'}</span></div>
       ${passive ? `<div class="bm-stat"><span class="bm-k">Passive</span><span class="bm-v">${passive}</span></div>` : ''}
     </div>
     <div class="bm-sec"><div class="bm-sec-h">Move Pool</div><ul class="bm-moves">${BOSS_MOVES.map(([n, d]) => `<li><b>${n}</b> — ${d}</li>`).join('')}</ul></div>`;
  el('bossModal').classList.remove('hidden');
  try { bossModalHandle = mountBoss(el('bossModalCanvas'), h.name || 'boss', h.tier); if (defeated) bossModalHandle.defeat(); } catch (e) { bossModalHandle = null; }
}
// ---- v3: the boss detail window (UI-20), behind ui_v3 --------------------------------------------------------------
// Design repo UI-20/approved (review-1, review-2 with the move pool, D-71): a dialog on medium and expanded, a full sheet on the compact classes; the scrim
// covers the shell. The live boss, "The Hunt · Live now", the name with the Tier chip, the HP bar, Attack, Weakness,
// Resistance, Passive, and the move pool: this boss's own moves (hunt_boss_moves.sql) first, then the common moves.
let bossWin = null;
function openBossWindowV3() {
  const d = huntState;
  const h = d?.hunt;
  if (!h) return;
  closeBossWindowV3();
  const defeated = h.status === 'defeated' || h.hp_remaining <= 0;
  const pct = Math.max(0, Math.min(100, Math.round((100 * h.hp_remaining) / h.hp_max)));
  const tier = HUNT_TIER_NUM[h.tier] ? `Tier ${HUNT_TIER_NUM[h.tier]}` : h.tier;
  const chips = (arr, cls) => (arr || []).map((w) => `<span class="${cls}">${esc(tagLabel(w.value))}</span>`).join('');
  const p = h.passive;
  const passives = (Array.isArray(p?.list) && p.list.length ? p.list : p?.kind ? [{ kind: p.kind, label: p.label }] : [])
    .map((x) => `<span class="u3-bw-passive">${ui3Icon('skull', { size: 'sm' })}${esc(x.label || String(x.kind).charAt(0).toUpperCase() + String(x.kind).slice(1))}</span>`).join('');
  const none = '<span class="u3-bw-none">None</span>';
  const fact = (k, v) => `<div><dt>${k}</dt><dd>${v || none}</dd></div>`;
  // HUNT-HEADER-V2 (Nathan 2026-11-06 "Yes"): with the v2 Hunt (scale 'v2') the v1 Attack, Weakness, Resistance, Passive and Move pool are
  // hidden; the v2 fight shows none of them
  const v2 = h.scale === 'v2';
  const moves = v2 ? [] : [...(d.bossMoves || []).map((m) => [m.name, m.text]), ...BOSS_MOVES];
  const host = document.createElement('div');
  host.id = 'u3BossWin';
  host.innerHTML = `<div class="u3-scrim u3-bw-scrim" data-u3-scrim><section class="u3-bw" role="dialog" aria-modal="true" aria-labelledby="u3BwT" tabindex="-1">
    <header class="u3-bw__head"><span class="u3-bw__live${defeated ? ' is-down' : ''}">${defeated ? 'The Hunt · Defeated' : 'The Hunt · Live now'}</span>
      <h2 class="u3-bw__name" id="u3BwT">${esc(h.name)} <span class="u3-bw__tier">${esc(tier)}</span></h2></header>
    <div class="u3-bw__close">${ui3IconButton({ icon: 'x', label: 'Close', data: { bwclose: '1' } })}</div>
    <div class="u3-bw__art"><canvas id="u3BwCanvas"></canvas></div>
    <div class="u3-bw__hp" role="img" aria-label="${pct}% HP"><i style="--hp:${pct}%"></i><span>${defeated ? 'Defeated' : `${huntNum(h.hp_remaining)} / ${huntNum(h.hp_max)} HP`}</span></div>
    ${v2 ? '' : `<dl class="u3-bw__facts">${fact('Attack', Number(h.stats?.atk) > 0 ? `<span class="u3-hs-atk">${ui3Icon('swords', { size: 'sm' })}ATK ${Number(h.stats.atk)}</span>` : '')}
      ${fact('Weakness', chips(h.weak_points, 'u3-hs-weak'))}${fact('Resistance', chips(h.resist_points, 'u3-bw-resist'))}${fact('Passive', passives)}</dl>
    <span class="u3-label u3-bw__mlabel">Move pool</span>`}
    <ul class="u3-bw__moves"${v2 ? ' hidden' : ''}>${moves.map(([n, t]) => `<li><b>${esc(n)}</b><span>${esc(t)}</span></li>`).join('')}</ul>
    <div class="u3-bw__mpager"></div>
  </section></div>`;
  document.body.appendChild(host);
  const close = () => closeBossWindowV3();
  host.addEventListener('click', (e) => { if (e.target.closest('[data-bwclose]') || e.target.matches('[data-u3-scrim]')) close(); });
  bossWin = { host, onKey: (e) => { if (e.key === 'Escape') close(); }, back: document.activeElement };
  document.addEventListener('keydown', bossWin.onKey);
  host.querySelector('.u3-bw').focus({ preventScroll: true });
  // No scroll: the move pool gets denser when it does not fit (one line per move), then pages (the render keeps its room)
  const win = host.querySelector('.u3-bw'), mv = host.querySelector('.u3-bw__moves');
  // the pool fills column by column, as drawn (Fade, Veil, Demotion down the first column): rows = half the moves
  const rows = (n) => mv.style.setProperty('--bw-rows', String(Math.max(1, Math.ceil(n / 2))));
  rows(moves.length);
  const over = () => mv.scrollHeight > mv.clientHeight + 1 || win.scrollHeight > win.clientHeight + 1;
  if (over()) win.classList.add('is-dense');
  // still too many: pages of the moves that fit, the pager under the list (D-36); the render keeps its room
  if (over()) {
    win.classList.add('is-paged');
    const box = host.querySelector('.u3-bw__mpager');
    box.innerHTML = ui3Pager({ page: 1, pages: 2 });   // the pager takes its row before the page size is measured
    const fits = () => { const bottom = mv.getBoundingClientRect().bottom; return Math.max(2, [...mv.children].filter((li) => li.getBoundingClientRect().bottom <= bottom + 1).length & ~1); };
    let per = fits();
    if (per < 4 && !win.classList.contains('is-dense')) { win.classList.add('is-dense'); per = fits(); }   // a page of one row: one line per move
    let pages = Math.ceil(moves.length / per);
    let page = 0;
    const paintMoves = () => {
      rows(Math.min(per, moves.length - page * per));
      mv.innerHTML = moves.slice(page * per, page * per + per).map(([n, t]) => `<li><b>${esc(n)}</b><span>${esc(t)}</span></li>`).join('');
      box.innerHTML = ui3Pager({ page: page + 1, pages });
    };
    // a page of long texts can be taller than the rows measured above: fewer moves a page until every page fits whole
    const everyPageFits = () => { for (page = 0; page < pages; page++) { paintMoves(); if (mv.scrollHeight > mv.clientHeight + 1) { page = 0; return false; } } page = 0; return true; };
    while (per > 2 && !everyPageFits()) { per -= 2; pages = Math.ceil(moves.length / per); }
    box.addEventListener('click', (e) => { const b = e.target.closest('[data-page]'); if (!b || b.disabled) return; page = Math.max(0, Math.min(pages - 1, page + (b.dataset.page === 'next' ? 1 : -1))); paintMoves(); });
    paintMoves();
  }
  try { bossModalHandle = mountBoss(el('u3BwCanvas'), h.name || 'boss', h.tier); if (defeated) bossModalHandle.defeat(); } catch { bossModalHandle = null; }
}
function closeBossWindowV3() {
  if (!bossWin) return;
  if (bossModalHandle) { try { bossModalHandle.dispose(); } catch { /* ignore */ } bossModalHandle = null; }
  document.removeEventListener('keydown', bossWin.onKey);
  bossWin.host.remove();
  bossWin.back?.focus?.();
  bossWin = null;
}

function closeBossModal() {
  if (bossModalHandle) { try { bossModalHandle.dispose(); } catch (e) { /* ignore */ } bossModalHandle = null; }
  el('bossModal').classList.add('hidden');
}

// No scrolling: chips that do not fit fold into one "+N" chip (the names are in its tooltip).
function foldChips(box) {
  const bottom = box.getBoundingClientRect().bottom;
  const fits = (n) => n.getBoundingClientRect().bottom <= bottom + 1;
  const hidden = [...box.children].filter((n) => !fits(n));
  if (!hidden.length) return;
  hidden.forEach((n) => { n.style.display = 'none'; });
  const more = document.createElement('span');
  more.className = 'syn-chip more';
  box.appendChild(more);
  const label = () => { more.textContent = `+${hidden.length}`; more.title = hidden.map((n) => n.textContent.trim()).join(', '); };
  label();
  while (!fits(more)) {
    const last = [...box.children].filter((n) => n !== more && n.style.display !== 'none').pop();
    if (!last) break;
    last.style.display = 'none'; hidden.unshift(last); label();
  }
}

// Phase 1, squad select (design/09-hunt-select-screen.png): the squad column on the left,
// the card grid fills the rest.
function selectPhaseHTML(d) {
  const h = d.hunt;
  const cap = d.dailyCap || 8;
  const key = modelFor(h.name || '');
  const chips = (arr) => (arr || []).map((w) => {
    const t = tagLabel(w.value); const e = ELEMENTS[t];
    return e ? `<span class="sq-tag" title="${esc(e.name)}" style="--el:${e.color}">${e.glyph}</span>` : `<span class="sq-tag txt">${esc(t)}</span>`;
  }).join('');
  const weak = chips(h.weak_points), resist = chips(h.resist_points);
  const roster = d.roster || [];
  const elems = ELEMENT_ORDER.filter((e) => roster.some((c) => cardElement(c.tags) === e));
  const elBtns = elems.map((e) => `<button class="el-btn${squad.el === e ? ' on' : ''}" data-el="${e}" title="${ELEMENTS[e].name}">${elIcon(e)}</button>`).join('');
  const sorts = [['power', 'Power'], ['rarity', 'Rarity'], ['new', 'New']]
    .map(([v, l]) => `<button data-sort="${v}" class="${squad.sort === v ? 'on' : ''}">${l}</button>`).join('');
  const foot = squad.ko
    ? `<div class="ko-note">💀 Your squad is down for today.</div><span class="enter-btn ko-cd">🔒 ${cdSpan(nextUtcResetISO(), 'Next battle in', 'countdown kores')}</span>`
    : `<button class="v2-btn" id="autoPickBtn">✨ Auto-pick</button>
       <button class="v2-btn gold lockin-btn" id="lockInBtn" disabled>🔒 Lock in</button>
       <button class="v2-btn gold enter-btn" id="enterBattleBtn" disabled>Enter battle ▶</button>`;
  return `<div class="v2sq">
    <aside class="sq-side">
      <div class="sq-h"><b>Squad</b><span class="sq-n"><b id="selCount">${squad.sel.size}</b> / ${cap}</span></div>
      <button class="sq-boss" id="sqBoss" title="Boss details">
        ${key ? '<span class="sq-boss-live"><canvas id="bossCanvas"></canvas></span>' : '<span class="sq-boss-ph">🦁</span>'}
        <span class="sq-boss-t"><b>${esc(h.name)}</b>
          <span class="sq-wr">${Number(h.stats?.atk) > 0 ? `<i>ATK</i><b class="sq-atk">${Number(h.stats.atk)}</b>` : ''}${weak ? `<i>WEAK</i>${weak}` : ''}${resist ? `<i>RESISTS</i>${resist}` : ''}</span></span>
      </button>
      <div class="cp-big" id="cpBig"></div>
      <div class="sq-list" id="squadTray"></div>
      <div class="side-h">Synergies</div>
      <div class="squad-synergy" id="squadSynergy"></div>
      <div class="sq-foot">${foot}</div>
    </aside>
    <section class="sq-main">
      <div class="sq-top">
        <input id="hsearch" class="v2-search" placeholder="Search cards, tags…" value="${esc(squad.q)}">
        <div class="el-row">${elBtns}</div>
        <span class="grow"></span>
        <div class="seg" id="sqSort">${sorts}</div>
        <div class="v2-pager" id="huntPager"></div>
        <button class="v2-icon" id="huntLbBtn" title="Standings">🏆</button>${explainBtn('hunt')}
      </div>
      <div class="squad-grid" id="huntGrid"></div>
    </section>
  </div>`;
}

// The live synergy readout + the 8 squad slots, recomputed as the player picks.
// F-3 (docs/foundations.md, 2026-10-11): Team CP and the synergy groups come from the server (GET /api/hunt/squad-value =
// hunt_squad_value, the fight's own calculation): the Activity does no combat math. One call for each squad shown (debounced),
// cached by the hunt and the card ids; the last numbers stay on screen while the next ones load.
const titleCase = (s) => String(s || '').replace(/[-_]/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
const squadValues = new Map();   // "hunt:ids" -> the hunt_squad_value answer
let squadValueLast = null, squadValueWant = '', squadValueTimer = 0;
function squadValueOf(ids, onReady) {
  const key = ids.length ? `${huntState?.hunt?.id || 0}:${ids.map(Number).sort((x, y) => x - y).join(',')}` : '';
  if (!key) return null;
  const hit = squadValues.get(key);
  if (hit) { squadValueLast = hit; return hit; }
  squadValueWant = key;
  clearTimeout(squadValueTimer);
  squadValueTimer = setTimeout(async () => {
    const v = await api(`/api/hunt/squad-value?cards=${key.split(':')[1]}`).catch(() => null);
    if (!v || v.team_cp == null) return;   // keep the last numbers
    squadValues.set(key, v);
    if (squadValueWant === key) { squadValueLast = v; onReady?.(); }
  }, 120);
  return squadValueLast;
}
const synLabel = (g) => (g.kind === 'element' ? `${ELEMENTS[g.key]?.glyph || ''} ${titleCase(g.key)}`.trim()
  : g.kind === 'origin' ? (GAME_LABELS[g.key.replace(/^origin:/, '')] || titleCase(g.key.replace(/^origin:/, ''))) : titleCase(g.key.replace(/^trait:/, '')));
// onReady: called when the server answer for this squad arrives (repaint the numbers).
function computeSquadStats(onReady) {
  const roster = huntState?.roster || [];
  const sel = [...squad.sel].map((id) => roster.find((c) => c.id === id)).filter(Boolean);
  const v = squadValueOf(sel.map((c) => c.id), onReady);
  // Before the first answer: the sum of the attackers' power (no synergy).
  const cp = v ? Number(v.cp) : sel.filter((c) => ATTACKER_TYPES.includes(c.type)).reduce((t, c) => t + (c.power || 0), 0);
  const syn = (v?.groups || []).map((g) => ({ key: g.kind, label: synLabel(g), n: g.n, on: g.on, max: g.max }));
  const weakHits = sel.filter((c) => c.matches).length;
  return { sel, cp, effCp: v ? Number(v.team_cp) : cp, syn, weakHits };
}
function paintSquadPanel(cap) {
  cap = cap || huntState?.dailyCap || 8;
  const st = computeSquadStats(() => paintSquadPanel(cap));
  const cpEl = el('cpBig');
  if (cpEl) {
    const boost = st.effCp > st.cp ? ` <span class="cp-boost">+${(st.effCp - st.cp).toLocaleString()}</span>` : '';
    cpEl.innerHTML = `<span class="cp-num">⚡ ${st.effCp.toLocaleString()}</span><span class="cp-lbl">TEAM CP${boost}</span>`;
  }
  const synEl = el('squadSynergy');
  if (synEl) {
    const shown = st.syn.filter((s) => s.n >= 2);
    shown.sort((a, b) => (b.on - a.on) || (b.n - a.n)); // active first: the first row is the one that fits
    const chips = shown.map((s) => {
      return `<span class="syn-chip syn-${s.key}${s.on ? ' on' : ''}">${s.label} <b>${Math.min(s.n, s.max)}/${s.max}</b></span>`;
    }).join('');
    const weak = st.weakHits ? `<span class="syn-chip weakhit">×1.5 weakness · ${st.weakHits}</span>` : '';
    synEl.innerHTML = `${chips || '<span class="syn-none">Group cards by element, game, or trait for a synergy</span>'}${weak}`;
  }
  const tray = el('squadTray');
  if (tray) {
    let html = '';
    for (let i = 0; i < cap; i++) {
      const c = st.sel[i];
      if (c) {
        const supp = !ATTACKER_TYPES.includes(c.type);
        const eln = supp ? null : cardElement(c.tags);
        const look = eln ? ELEMENTS[eln] : null;
        html += `<div class="slot filled sq-row r-${c.rarity}" data-id="${c.id}"><span class="sq-i">${i + 1}</span>
          ${c.image_url ? `<img src="${thumb(c.image_url)}" data-full="${c.image_url || ''}" alt="">` : '<i class="sq-noimg"></i>'}<span class="sq-name">${esc(c.name)}</span>
          ${c.matches && !supp ? '<span class="sq-x2">×1.5</span>' : ''}${look ? `<span class="sq-el">${look.glyph}</span>` : ''}
          <span class="sq-pow">${supp ? '🛡' : `⚡ ${c.power}`}</span><span class="slot-x">✕</span></div>`;
      } else {
        html += `<div class="slot empty sq-row${i === st.sel.length ? ' next' : ''}"><span class="sq-i">${i + 1}</span><span class="sq-plus">+</span><span class="sq-name">Empty</span></div>`;
      }
    }
    tray.innerHTML = html;
  }
  if (synEl) foldChips(synEl); // after the tray: the tray height sets the room left
  // The synergy chips + tray change the panel height as you pick, which changes how much
  // room the gallery has — re-size the grid so both card rows always fit (no clipping).
  sizeSquadGrid();
}

// --- Phase 2: a full-bleed arena. Boss fills the pane; squad overlays the bottom. ---
function battlePhaseHTML(d) {
  const h = d.hunt;
  const pct = Math.max(0, Math.round((100 * h.hp_remaining) / h.hp_max));
  // weak + resist chips are rendered by weakResistHTML(h)
  const defeated = h.status === 'defeated' || h.hp_remaining <= 0;
  return `<div class="hunt-arena${defeated ? ' down' : ''}">
    <div class="arena-stage"><canvas id="bossCanvas"></canvas></div>
    <div class="arena-top">
      <div class="arena-titlerow">
        <span class="boss-name">${esc(h.name)}</span>
        <span class="boss-tier tier-${esc(h.tier.toLowerCase())}">${esc(h.tier)}</span>
        <span class="spacer"></span>
        ${defeated ? '<span class="closes">DEFEATED</span>' : cdSpan(h.closes_at, 'Beat in', 'closes countdown')}
      </div>
      <div class="arena-traits">${weakResistHTML(h)}</div>
      <div class="hpbar"><div class="hpfill" style="width:${pct}%"></div><span class="hptext" id="hpText">${defeated ? 'DEFEATED!' : `${h.hp_remaining.toLocaleString()} / ${h.hp_max.toLocaleString()} HP`}</span></div>
      <div class="arena-subrow">
        <span id="myDmg">Your damage: <b>${(d.myDamage || 0).toLocaleString()}</b></span>
        <span class="fighters-now" id="fighterCount"></span>
        <button class="hunt-lb" id="huntLbBtn">🏆<span class="lb-t"> Standings</span></button>${explainBtn('hunt')}
      </div>
    </div>
    <div class="squad-grid hand" id="huntGrid"></div>
  </div>`;
}

// ---- v3: the Hunt fight (UI-18), behind ui_v3 ------------------------------------------------------------------------
// Design repo UI-18/approved (review-4): the boss stage (Tier, name, ATK, Weak to, passives, the HP bar, Your damage,
// hunting now, ?, the boss, the boss live feed) and the hand panel (the turn line, the squad cards on role plates).
// No Top hunter, Top 3 or countdown on the fight (D-65). The element IDs are the v2 ones, so the fight code is shared.
function battleV3HTML(d) {
  const h = d.hunt;
  const pct = Math.max(0, Math.min(100, Math.round((100 * h.hp_remaining) / h.hp_max)));
  const defeated = h.status === 'defeated' || h.hp_remaining <= 0;
  const tier = HUNT_TIER_NUM[h.tier] ? `Tier ${HUNT_TIER_NUM[h.tier]}` : h.tier;
  const atk = Number(h.stats?.atk) > 0 ? `<span class="u3-hs-atk">${ui3Icon('swords', { size: 'sm' })}ATK ${Number(h.stats.atk)}</span>` : '';
  const weak = (h.weak_points || []).map((w) => `<span class="u3-hs-weak">${esc(tagLabel(w.value))}</span>`).join('');
  const p = h.passive;
  const passives = (Array.isArray(p?.list) && p.list.length ? p.list : p?.kind ? [{ kind: p.kind, label: p.label }] : [])
    .map((x) => `<span class="u3-bw-passive">${ui3Icon('skull', { size: 'sm' })}${esc(x.label || String(x.kind).charAt(0).toUpperCase() + String(x.kind).slice(1))}</span>`).join('');
  return `<div class="u3-ft${defeated ? ' down' : ''}">
    <section class="u3-ft-stage">
      <div class="u3-ft-text">
        <div class="u3-hs-title"><span class="u3-hs-tier">${esc(tier)}</span><h1 class="u3-hs-name">${esc(h.name)}</h1></div>
        <div class="u3-hs-facts">${atk}${weak ? `<span class="u3-label">Weak to</span>${weak}` : ''}${passives}</div>
        <div class="u3-ft-hp" role="img" aria-label="Boss HP"><i class="hpfill" style="width:${pct}%"></i><span id="hpText">${defeated ? 'DEFEATED!' : hpLabel(h.hp_remaining, h.hp_max)}</span></div>
      </div>
      <div class="u3-ft-me"><div class="u3-ft-dmg" id="myDmg">Your damage: <b>${(d.myDamage || 0).toLocaleString()}</b></div><div class="u3-ft-now" id="fighterCount"></div>${explainBtn('hunt')}</div>
      <div class="u3-hs-boss u3-ft-boss"><canvas id="bossCanvas"></canvas></div>
      <aside class="u3-ft-feed"><span class="u3-label">Boss live feed</span><div class="u3-ft-feedlist" id="u3FtFeed"></div></aside>
    </section>
    <section class="u3-ft-hand"><p class="u3-ft-turn" id="u3FtTurn">${FT_TURN}</p><div class="u3-ft-cards"><ul class="squad-grid u3-ft-grid" id="huntGrid" aria-label="Your squad"></ul></div></section>
  </div>`;
}
// The fight HP line: the compact form on the compact classes in v3 (10.5), the full number in v2
const hpLabel = (rem, max) => (huntV3() ? `${huntNum(rem)} / ${huntNum(max)} HP` : `${rem.toLocaleString()} / ${max.toLocaleString()} HP`);
const FT_TURN = 'Play supports, then attack · an attack ends your turn';
// No scroll: a stage too short for the boss column takes the short form (the boss beside the facts, as the approved
// 375x667 frame), then the tight form (the feed gives way; fitFeedRows drops its rows first).
function fitFightV3() {
  const ft = document.querySelector('.u3-ft'), stage = ft?.querySelector('.u3-ft-stage'), hand = ft?.querySelector('.u3-ft-hand'), grid = el('huntGrid');
  if (!stage || !hand || !grid) return;
  // measure again when the fight area changes size (the safe area, the fonts, the shell rows settle after the paint)
  if (!ft._ro && window.ResizeObserver) { let last = ''; ft._ro = new ResizeObserver(() => { const k = `${ft.clientWidth}x${ft.clientHeight}`; if (k !== last) { last = k; requestAnimationFrame(fitFightV3); } }); ft._ro.observe(ft); document.fonts?.ready.then(() => requestAnimationFrame(fitFightV3)); }
  ft.classList.remove('is-short', 'is-tight', 'is-min');
  ft.classList.toggle('is-tall', document.body.dataset.size === 'medium' && ft.clientHeight > ft.clientWidth);   // a tablet held upright: the portrait form (D-136), measured on the fight box
  grid.style.removeProperty('--ft-cap'); hand.style.removeProperty('flex-basis');
  // the feed list is trimmed by fitFeedRows; every other part must fit whole
  const over = () => stage.scrollHeight > stage.clientHeight + 1 || [...stage.children].some((n) => !n.classList.contains('u3-ft-feed') && n.scrollHeight > n.clientHeight + 1);
  const boss = stage.querySelector('.u3-ft-boss');
  if (over() || (boss && boss.getBoundingClientRect().height < TOKENS['card-tile'])) ft.classList.add('is-short');
  if (over()) ft.classList.add('is-tight');
  // still too short: the cards give way (portrait: a smaller card; the other classes: a lower hand panel), as the
  // approved frames (EXC-1, the cards below 80 px), down to the mini size
  if (document.body.dataset.size === 'compact-port') {
    // the cards get smaller first, to the mini size and one step; then the boss render gives way; then the mini size
    const shrink = (floor) => { for (let cap = parseFloat(grid.style.getPropertyValue('--ft-cap')) || TOKENS['card-tile']; over() && cap > floor; cap -= 4) grid.style.setProperty('--ft-cap', `${cap - 4}px`); };
    shrink(TOKENS['card-mini'] + TOKENS['sp-2']);
    if (over()) ft.classList.add('is-min');
    shrink(TOKENS['card-mini']);
  } else if (!ft.classList.contains('is-tall')) {
    const ah = ft.clientHeight || 1;
    // the last step (a short landscape phone with the safe area): the boss render gives way, the facts and the HP bar share a line
    if (over() && document.body.dataset.size === 'compact-land') ft.classList.add('is-min');
    // the hand panel gets lower while the stage overflows; a step that makes the cards smaller than the mini size is undone
    const cardW = () => grid.querySelector('.c')?.getBoundingClientRect().width || 0;
    for (let h = hand.getBoundingClientRect().height; over() && h > TOKENS['card-mini']; ) {
      const before = hand.style.flexBasis, w0 = cardW();
      h -= 8; hand.style.flexBasis = `${Math.round((100 * h) / ah)}%`;
      if (cardW() < w0 && cardW() < TOKENS['card-mini']) { hand.style.flexBasis = before; break; }
    }
  }
  // a card under the touch size has no magnifier, so the tap target is the card (9.1, as the Card picker)
  const art = grid.querySelector('.c .art');
  grid.classList.toggle('is-small', !!art && art.getBoundingClientRect().width < TOKENS.hit + TOKENS['sp-2']);
  const list = el('u3FtFeed'); if (list) fitFeedRows(list);
}
const ftTurn = (t) => { const n = el('u3FtTurn'); if (n) n.textContent = t || FT_TURN; };

// A card tile in the picker. mode 'select' shows a selection check; 'battle' shows the
// card HP bar (it attacks until the boss downs it) and a DOWNED state.
function huntTile(c, mode) {
  const support = !ATTACKER_TYPES.includes(c.type);
  const selected = squad.sel.has(c.id);
  const downed = !!c.downed;
  const max = c.max_hp || 1;
  const hppct = Math.max(0, Math.round((100 * (c.hp ?? max)) / max));
  const round = huntState?.round || 0;
  const cdLeft = support && (c.cdReady || 0) > round ? (c.cdReady - round) : 0; // rounds until ready
  const stunned = !support && (c.cdReady || 0) >= round + 1; // the boss stunned it: it waits a round
  const cls = `c ${c.rarity}${c.matches && !support ? ' match' : ''}${support ? ' support' : ''}`
    + `${mode === 'select' && selected ? ' selected' : ''}${mode === 'battle' && downed ? ' downed' : ''}${mode === 'battle' && cdLeft ? ' cooldown' : ''}${mode === 'battle' && stunned && !downed ? ' stunned' : ''}`;
  const overlay = mode === 'select'
    ? (selected ? `<span class="sel-num">${[...squad.sel].indexOf(c.id) + 1}</span>` : '')
    : (downed ? `<span class="downed-x">${huntV3() ? 'Down' : 'DOWNED'}</span>` : (cdLeft ? `<span class="cd-x">${cdLeft}</span>` : ''));
  const hpbar = (mode === 'battle' && (!support || huntV3())) ? `<div class="thp"><i style="width:${hppct}%"></i></div>` : '';
  const shield = (mode === 'battle' && c.shield > 0) ? `<span class="shield-b">🛡${c.shield}</span>` : '';
  const ab = c.ability;
  const abLine = ab ? `<div class="cability" title="${esc(ab.desc || '')}">${esc(ab.name)}</div>` : '';
  // The card type (Creature/Character/...) is intentionally NOT shown on the roster
  // tile — it covered the card name. It still shows in the Card Information view.
  // The card's ELEMENT (attackers only) tints the card + drives its attack visual.
  const elem = !support ? cardElement(c.tags) : null;
  const look = elem ? ELEMENTS[elem] : null;
  const elBadge = look ? `<span class="celem" title="${look.name}">${look.glyph}</span>` : '';
  const elStyle = look ? ` style="--el:${look.color};--el2:${look.color2}"` : '';
  return `<div class="${cls}${elem ? ` el-${elem}` : ''}" data-id="${c.id}" data-el="${elem || ''}" data-type="${esc(c.type || '')}" data-used="${usedIds.has(c.id) ? 1 : 0}" data-max="${max}"${elStyle} title="${ab ? esc(ab.name + ' — ' + (ab.desc || '')) : ''}">
    <div class="art">${c.image_url ? `<img src="${thumb(c.image_url)}" data-full="${c.image_url || ''}" alt="${esc(c.name)}" loading="lazy">` : ''}${elBadge}${c.matches && !support ? '<span class="x2">×1.5</span>' : ''}${shield}${overlay}${flairHTML(c.ascension)}<span class="tpow">${support ? '🛡' : `⚡${c.power}`}</span><button class="card-info" data-info="1" aria-label="Details">${huntV3() ? ui3Icon('search', { size: 'sm' }) : '🔍'}</button></div>
    ${hpbar}
    <div class="cap">${isPhone() ? breakable(esc(c.name)) : esc(c.name)}${abLine}</div>
  </div>`;
}

// localStorage keeps the locked squad for the day, so re-entry restores the battle view.
const teamKey = (huntId) => `lpt_team_${huntId}`;
function loadTeam(huntId) {
  try { const t = JSON.parse(localStorage.getItem(teamKey(huntId)) || 'null');
    if (t && t.date === utcToday()) return t.ids || null;
    if (t) localStorage.removeItem(teamKey(huntId)); // expired (a new day) — drop it
  } catch { /* ignore */ }
  return null;
}
function saveTeam(huntId, ids) {
  try { localStorage.setItem(teamKey(huntId), JSON.stringify({ date: utcToday(), ids })); } catch { /* ignore */ }
}
function clearTeam(huntId) { try { localStorage.removeItem(teamKey(huntId)); } catch { /* ignore */ } }

function huntFiltered() {
  const q = squad.q.trim().toLowerCase();
  return (huntState?.roster || []).filter((c) => {
    if (squad.el && cardElement(c.tags) !== squad.el) return false;
    if (q) {
      const t = c.tags || {};
      const hay = [c.name, t.type, t.class, t.origin, ...(t.traits || []), ...(t.genre || [])].flat().filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort(SQUAD_SORT[squad.sort] || SQUAD_SORT.power);
}
const SQUAD_SORT = {
  power: (a, b) => (a.downed - b.downed) || (b.power - a.power),
  rarity: (a, b) => (a.downed - b.downed) || ((RARITY_RANK[b.rarity] ?? 0) - (RARITY_RANK[a.rarity] ?? 0)) || (b.power - a.power),
  new: (a, b) => String(b.got || '').localeCompare(String(a.got || '')) || (b.power - a.power),
};
// Size the fight hand: a single row across the arena width, capped to ~31% of the arena
// height (a phone: sizePhoneHand). The select phase is sized by fitSquadGrid.
function sizeSquadGrid() {
  const grid = el('huntGrid');
  if (huntV3()) { fitFightV3(); return; }
  if (!grid || squad.phase !== 'battle') return;
  if (isPhone()) { sizePhoneHand(grid); return; }
  const gap = 8, capH = 30;
  const arena = grid.closest('.hunt-arena') || grid;
  const aw = arena.clientWidth || 600, ah = arena.clientHeight || 400;
  const n = Math.max(1, (huntState?.roster || []).filter((c) => squad.sel.has(c.id)).length);
  const cols = Math.min(8, n);
  const byWidth = (aw - (cols + 1) * gap) / cols;
  // Give the boss + the attack stage most of the pane — the hand is a compact bottom strip.
  const byHeight = (ah * 0.31 - capH) * 5 / 7;
  const sw = Math.max(52, Math.min(150, Math.floor(Math.min(byWidth, byHeight))));
  grid.style.setProperty('--sw', `${sw}px`);
}
// The fight on a phone (Nathan, 2026-10-02, IMG_2862/2863). Every squad card is on screen (the
// portrait row was wider than the screen and cut the first and last card off), and the boss gets
// its own space: under the top panel in portrait (2 rows of 4 cards), a column on the left in
// landscape (1 row of cards on the right).
function sizePhoneHand(grid) {
  const port = document.body.classList.contains('m-port');
  const arena = grid.closest('.hunt-arena') || grid;
  const n = Math.max(1, (huntState?.roster || []).filter((c) => squad.sel.has(c.id)).length);
  const rows = port && n > 4 ? 2 : 1, cols = Math.ceil(n / rows);
  // capH: the name (2 lines in a portrait column, up to 3 under a landscape card) + the card HP bar.
  const gap = 6, capH = port ? 34 : 40, hintH = 30, FEED = 56;
  const cs = getComputedStyle(grid), padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  let gw = grid.clientWidth - padX;
  if (!port) {
    // The boss column gives way first, so 8 cards of the floor size always fit beside it.
    const aw = arena.clientWidth || 600, need = cols * 56 + (cols - 1) * gap + padX;
    const bossW = Math.round(Math.max(110, Math.min(aw * 0.26, 260, aw - need)));
    arena.style.setProperty('--boss-w', `${bossW}px`);
    gw = aw - bossW - padX;
  }
  // The hand leaves room for the boss (portrait) or for the live feed above it (landscape).
  const ah = arena.clientHeight || 400, topH = arena.querySelector('.arena-top')?.getBoundingClientRect().height || 0;
  const budget = port ? Math.min(ah * 0.44, ah - topH - 180 - FEED) : Math.min(ah * 0.62, ah - topH - 40);
  const byWidth = (gw - (cols - 1) * gap) / cols;
  const byHeight = ((budget - hintH - (rows - 1) * gap) / rows - capH) * 5 / 7;
  // The floor keeps the power chip readable; in landscape the feed gives way first (fitFeedRows).
  const sw = Math.floor(port ? Math.max(52, Math.min(byWidth - 4, byHeight, 120)) : Math.min(byWidth, Math.max(56, Math.min(byHeight, 120))));
  grid.style.setProperty('--sw', `${sw}px`);
  grid.style.setProperty('--hcols', cols);
  grid.classList.toggle('pgrid', port);
  requestAnimationFrame(fitPhoneArena);
}
// The boss stage and the live feed fill the space between the top panel and the hand (both
// change height: a boss name can wrap, the card names wrap).
function fitPhoneArena() {
  const arena = document.querySelector('.hunt-arena'), top = arena?.querySelector('.arena-top'), grid = el('huntGrid');
  if (!arena || !top || !grid || !isPhone()) return;
  // Measure again whenever the top panel or the hand changes size (the first measure can come
  // before the phone layout applies).
  if (window.ResizeObserver && !arena._fitObs) { arena._fitObs = new ResizeObserver(() => requestAnimationFrame(() => { if (squad.phase === 'battle') sizeSquadGrid(); })); arena._fitObs.observe(top); arena._fitObs.observe(grid); }
  const a = arena.getBoundingClientRect(), t = top.getBoundingClientRect(), g = grid.getBoundingClientRect();
  const key = [a.top, a.bottom, t.bottom, g.top, g.left, g.right, innerHeight, innerWidth].map(Math.round).join();
  if (arena._fitKey === key) return;
  arena._fitKey = key;
  arena.style.setProperty('--top-h', `${Math.round(t.bottom - a.top)}px`);
  arena.style.setProperty('--hand-h', `${Math.round(a.bottom - g.top)}px`);
  // #feed is position: fixed, so it takes screen positions.
  document.body.style.setProperty('--arena-top-b', `${Math.round(t.bottom)}px`);
  document.body.style.setProperty('--hand-b', `${Math.round(innerHeight - g.top)}px`);
  // Portrait: the boss keeps at least 100 px; on a short phone the live feed gives way (52 px = 2
  // rows, down to 26 px = the newest hit). At 393x700 the cards are at their floor size and the
  // boss had 90 px (2026-10-02).
  if (document.body.classList.contains('m-port')) {
    const room = Math.round(g.top - t.bottom - 4);
    document.body.style.setProperty('--feed-h', `${Math.max(26, Math.min(52, room - 100))}px`);
  }
  document.body.style.setProperty('--hand-l', `${Math.round(g.left)}px`);
  document.body.style.setProperty('--hand-r', `${Math.round(innerWidth - g.right)}px`);
  if (currentView === 'battling') renderFeedSidebar(); // drop the feed rows that no longer fit
}
function paintHuntPage(dir) {
  const grid = el('huntGrid');
  if (!grid) return;
  const items = huntFiltered();
  const perPage = fitSquadGrid(grid);
  const pages = Math.max(1, Math.ceil(items.length / perPage));
  squad.page = Math.min(Math.max(0, squad.page), pages - 1);
  const slice = items.slice(squad.page * perPage, squad.page * perPage + perPage);
  grid.innerHTML = slice.length ? slice.map((c) => huntTile(c, 'select')).join('') : '<p class="empty">No cards match.</p>';
  sizeSquadGrid();
  huntPager(pages);
}
// v2: fill the picker with as many cards as fit (min 96px wide, 5:7 art + the caption).
function fitSquadGrid(grid) {
  const gap = 10, cap = 0; // v2: the name sits on the card art
  const w = grid.clientWidth || 600, h = grid.clientHeight || 360;
  let best = { n: 0, sw: 96, cols: 4 };
  for (let rows = 1; rows <= 5; rows++) {
    for (let cols = 2; cols <= 12; cols++) {
      const sw = Math.floor(Math.min((w - (cols - 1) * gap) / cols, ((h - (rows - 1) * gap) / rows - cap) * 5 / 7, 150));
      if (sw < 96) continue;
      const n = cols * rows;
      if (n > best.n || (n === best.n && sw > best.sw)) best = { n, sw, cols };
    }
  }
  grid.style.setProperty('--sw', `${best.sw}px`);
  grid.style.setProperty('--scols', best.cols);
  // The squad panel below can grow after this paint (synergy chips wrap): re-fit then.
  if (!grid._fitObs && window.ResizeObserver) {
    let last = `${w}x${h}`;
    grid._fitObs = new ResizeObserver(() => {
      const now = `${grid.clientWidth}x${grid.clientHeight}`;
      if (now === last || !grid.isConnected || squad.phase === 'battle') return;
      last = now;
      requestAnimationFrame(() => paintHuntPage());
    });
    grid._fitObs.observe(grid);
  }
  return Math.max(1, best.n);
}
function huntPager(pages) {
  const pager = el('huntPager');
  if (!pager) return;
  if (pages <= 1) { pager.innerHTML = ''; return; }
  const p = squad.page;
  pager.innerHTML = `<button class="parrow" id="hprev" ${p === 0 ? 'disabled' : ''}>‹</button><span class="pcount">${p + 1} of ${pages}</span><button class="parrow" id="hnext" ${p >= pages - 1 ? 'disabled' : ''}>›</button>`;
  el('hprev')?.addEventListener('click', () => { squad.page -= 1; paintHuntPage('prev'); });
  el('hnext')?.addEventListener('click', () => { squad.page += 1; paintHuntPage('next'); });
}
function paintTeam() {
  const grid = el('huntGrid');
  if (!grid) return;
  const team = (huntState?.roster || []).filter((c) => squad.sel.has(c.id));
  grid.innerHTML = team.length ? team.map((c) => (huntV3() ? `<li>${huntTile(c, 'battle')}</li>` : huntTile(c, 'battle'))).join('') : '<p class="empty">No squad chosen.</p>';
  sizeSquadGrid();
  if (squad.phase === 'battle') setTimeout(passTurnIfNoAction, 0);   // D-173: no action possible -> the boss acts
}
// The lock-in warning (Nathan, 2026-10-02): Continue locks the short squad; Auto-Fill my Squad keeps
// the member's picks and fills the rest with Auto-pick, then locks. ✕ (or a tap outside) keeps picking.
// Resolves 'go', 'fill' or null.
// ---- v3: Hunt squad select (UI-17), behind ui_v3 -----------------------------------------------------------------
// Design repo UI-17/approved (review-2, D-61): the boss stage fills the content area like the Home Hunt slide (the boss
// render, the Tier chip, the name, ATK and WEAK, the HP bar, "Beat in", the Top 3 board), and the squad is one strip
// at the bottom (count, Squad Power, Synergies, the main button, the 8 slots). Select your squad / Edit open the Card
// picker (UI-64, D-40); its Confirm locks the squad on the server as Lock in did (hunt_squads.sql).
const huntV3 = () => document.body.classList.contains('ui-v3');
const HUNT_TIER_NUM = { Normal: 1, Heroic: 2, Mythic: 3 };
const huntNum = (n) => fmtFor(n, document.body.dataset.size);   // 10.5: the compact form on the compact classes   // spawn_hunt.sql (E5: "Normal" -> "Tier 1")
let huntTop = null;   // the Top 3 (GET /api/hunt/leaderboard), loaded once per paint
function huntSelectV3HTML(d) {
  const h = d.hunt;
  const cap = d.dailyCap || 8;
  const stats = computeSquadStats(paintHuntV3Stats);
  const roster = d.roster || [];
  const picks = [...squad.sel].map((id) => roster.find((c) => Number(c.id) === Number(id))).filter(Boolean);
  const pct = Math.max(0, Math.min(100, Math.round((100 * h.hp_remaining) / h.hp_max)));
  // HUNT-HEADER-V2: the server sends the v2 fight scale (scale 'v2', hunt-v2-scale.js); the v2 fight shows no ATK and no Weak to
  const v2 = h.scale === 'v2';
  const weak = v2 ? '' : (h.weak_points || []).map((w) => `<span class="u3-hs-weak">${esc(tagLabel(w.value))}</span>`).join('');
  const atk = !v2 && Number(h.stats?.atk) > 0 ? `<span class="u3-hs-atk">${ui3Icon('swords', { size: 'sm' })}ATK ${Number(h.stats.atk)}</span>` : '';
  const tier = HUNT_TIER_NUM[h.tier] ? `Tier ${HUNT_TIER_NUM[h.tier]}` : h.tier;
  const stage = `<section class="u3-hs-stage" role="button" tabindex="0" data-boss aria-label="Boss details: ${esc(h.name)}">
    <div class="u3-hs-text">
      <div class="u3-hs-title"><span class="u3-hs-tier">${esc(tier)}</span>${huntNameRow(h.name)}</div>
      <div class="u3-hs-facts${v2 ? ' is-v2' : ''}">${atk}${weak ? `<span class="u3-label">Weak to</span>${weak}` : ''}</div>
      <div class="u3-hs-hp" role="img" aria-label="${pct}% HP"><i style="--hp:${pct}%"></i><span>${huntNum(h.hp_remaining)} / ${huntNum(h.hp_max)} HP</span></div>
      <div class="u3-hs-left">${cdSpan(h.closes_at, 'Beat in', 'closes countdown')}</div>
      <div class="u3-hs-top" id="u3HsTop">${huntTopHTML()}</div>
      <div class="u3-hs-extra" id="u3HsExtra">${huntExtraHTML(d)}</div>
    </div>
    <div class="u3-hs-boss"><canvas id="bossCanvas"></canvas></div>
  </section>`;
  const slots = Array.from({ length: cap }, (_, i) => {
    const c = picks[i];
    return `<li class="u3-hs-slot${c ? ` is-full u3-r-${esc(c.rarity || 'normal')}${c.downed ? ' is-down' : ''}` : i === picks.length ? ' is-next' : ''}">${c
      ? `${c.image_url ? `<img src="${thumb(c.image_url)}" alt="${esc(c.name || '')}${c.downed ? ' (down)' : ''}" draggable="false">` : ''}${c.downed ? '<span class="u3-hs-down" aria-hidden="true">Down</span>' : ''}`
      : `<span aria-hidden="true">${i + 1}</span>`}</li>`;
  }).join('');
  let act;
  if (squad.ko) act = `<button type="button" class="u3-btn u3-btn--secondary u3-btn--md" disabled aria-describedby="u3HsKo">${ui3Icon('lock', { size: 'sm' })}<span class="u3-btn__label">Edit</span></button>`
    + `<p class="u3-hs-ko" id="u3HsKo"><span>Squad locked until tomorrow</span><span>${ui3Icon('skull', { size: 'sm' })}Your squad is down for today.</span></p>`;
  else if (squad.locked && picks.length) act = `${ui3Button({ label: 'Edit', data: { hpick: '1' } })}${ui3Button({ label: 'Enter battle', icon: 'swords', variant: 'primary', data: { henter: '1' } })}`;
  else act = ui3Button({ label: 'Select your squad', variant: 'primary', data: { hpick: '1' } });
  // R3b: the tester "Practice v2" button; ON-UI member mode (live): the v2 fight is THE Hunt fight of the day, so Start replaces Enter battle
  // (the same two states as v1: Select your squad, then Edit + Enter battle; only the Enter battle target changes)
  if (huntV2Member(huntV2) && !squad.ko && squad.locked && picks.length) act = `${ui3Button({ label: 'Edit', data: { hpick: '1' } })}${ui3Button({ label: 'Enter battle', icon: 'swords', variant: 'primary', disabled: !huntV2CanStart(huntV2), data: { h2start: '1' } })}`;
  else if (huntV2CanStart(huntV2) && !huntV2Member(huntV2)) act += ui3IconButton({ icon: 'swords', label: 'Practice v2', data: { h2start: '1' } });   // tester only: an icon button keeps the approved row width
  return `<div class="u3-hunt">${stage}
    <section class="u3-hs-squad">
      <div class="u3-hs-info">
        <div class="u3-hs-head"><div class="u3-hs-count"><h2>Squad</h2><b>${picks.length}</b><span>/ ${cap}</span></div>
        <div class="u3-hs-power">${hsPowerHTML(stats)}</div></div>
        <div class="u3-hs-syn"><span class="u3-label">Synergies</span><div class="u3-hs-chips" id="u3HsChips">${hsChipsHTML(stats)}</div></div>
        <div class="u3-hs-act">${act}</div>
      </div>
      <div class="u3-hs-slotbox"><ol class="u3-hs-slots" aria-label="Your squad">${slots}</ol></div>
    </section></div>`;
}
// The Squad Power and the synergy chips of the v3 strip (F-3: the numbers of hunt_squad_value), and their repaint when the answer arrives.
function hsPowerHTML(stats) {
  const bonus = stats.effCp - stats.cp;
  return `${ui3Icon('zap', { size: 'lg' })}<b>${stats.effCp.toLocaleString('en-US')}</b><span class="u3-label">Squad Power</span>${bonus > 0 ? `<em>+${bonus.toLocaleString('en-US')}</em>` : ''}`;
}
const hsChipsHTML = (stats) => stats.syn.filter((s) => s.n >= 2).map((s) => `<span class="u3-hs-chip">${esc(s.label)} <b>${s.n}/${s.max}</b></span>`).join('');
function paintHuntV3Stats() {
  const pw = document.querySelector('.u3-hs-power'), chips = el('u3HsChips');
  if (!pw && !chips) return;
  const stats = computeSquadStats();
  if (pw) pw.innerHTML = hsPowerHTML(stats);
  if (chips) chips.innerHTML = hsChipsHTML(stats);
  // the chips change the strip height: fit the stage again (else the passives row stays cut when the answer arrives late)
  const main = el('main');
  if (main?.querySelector('.u3-hs-stage')) fitHuntV3(main);
}
// D-166 + D-172: the trophy icon button of the Menu grid sits beside the boss title (UI-17 squad select, UI-19 resting) and opens the
// Leaderboard window on the Hunt tab. The Top 3 box keeps only its label.
function huntNameRow(name) {
  return `<div class="u3-hs-namerow"><h1 class="u3-hs-name">${esc(name)}</h1>${ui3IconButton({ icon: 'trophy', label: 'Leaderboard', size: 'md', data: { hboard: '1' } })}</div>`;
}
function huntTopHead() { return '<span class="u3-label">Top 3</span>'; }
function wireHuntTopBtn(box) {
  // the squad stage is itself a button (boss details): the trophy button must not reach it
  box?.addEventListener('click', (e) => { if (e.target.closest('[data-hboard]')) { e.stopPropagation(); openLeaderboardWindow('hunt'); } });
  box?.addEventListener('keydown', (e) => { if (e.target.closest('[data-hboard]')) e.stopPropagation(); });
}
// D-172, desktop only (CSS shows it on medium and expanded): "Your hunt" and the boss passives under the Top 3.
// Data: huntState (GET /api/hunt: myDamage, usedToday, dailyCap, hunt.passive) and huntTop (GET /api/hunt/leaderboard: the top 20 and "me").
// The passive text is the label that the server sends ("Armored: melee attackers deal less"); an older label with no text gets HUNT_PASSIVE_TEXT.
const HUNT_PASSIVE_TEXT = { armored: 'Melee attackers deal less', shrouded: 'Attacks miss more often', flaming: 'Burns the attacking card', volatile: 'Counterattacks hit harder', regenerating: 'Heals a little every turn', thorns: 'Part of your damage comes back to your card', frenzied: 'Hits harder as it loses HP', plague: 'Heals and cleanse barely work', shatterer: 'Shields and smite barely work', dispeller: 'Empower and expose barely work', juggernaut: 'Weaken and stun barely work' };
let huntTopMe = null;   // the member id that /api/hunt/leaderboard answers with
function huntPassiveRows(h) {
  const p = h && h.passive;
  const list = Array.isArray(p?.list) && p.list.length ? p.list : p?.kind ? [{ kind: p.kind, label: p.label }] : [];
  return list.map((x) => {
    const kind = String(x.kind || '');
    const m = /^([^:]+):\s*(.+)$/.exec(String(x.label || ''));
    const name = m ? m[1] : (x.label || kind.charAt(0).toUpperCase() + kind.slice(1));
    return { name, text: m ? m[2].charAt(0).toUpperCase() + m[2].slice(1) : (HUNT_PASSIVE_TEXT[kind] || '') };
  });
}
function huntExtraHTML(d) {
  const h = d && d.hunt;
  if (!h) return '';
  const mine = Number(d.myDamage) || 0;
  const leaders = huntTop || [];
  const idx = leaders.findIndex((x) => String(x.player_id) === String(huntTopMe));
  let rank = '—', to = '—', toLabel = 'To next rank';
  if (idx >= 0) {
    rank = `#${idx + 1}`;
    if (idx === 0) { to = 'You lead'; toLabel = 'Rank 1'; } else { to = huntNum(Math.max(0, (leaders[idx - 1].damage || 0) - mine)); toLabel = `To #${idx}`; }
  } else if (leaders.length && mine > 0) { rank = `#${leaders.length + 1}+`; to = huntNum(Math.max(0, (leaders[leaders.length - 1].damage || 0) - mine)); toLabel = `To #${leaders.length}`; }
  const tile = (k, v) => `<div class="u3-hs-stat"><dt class="u3-label">${k}</dt><dd>${v}</dd></div>`;
  const pass = huntPassiveRows(h);
  return `<section class="u3-hs-mine" aria-label="Your hunt"><span class="u3-label">Your hunt</span><dl class="u3-hs-stats">${tile('Rank', rank)}${tile('Damage', huntNum(mine))}${tile(toLabel, to)}${tile('Hits today', `${Number(d.usedToday) || 0} / ${d.dailyCap || 8}`)}</dl></section>`
    + (pass.length ? `<section class="u3-hs-pass" aria-label="Boss passives"><span class="u3-label">Boss passives</span><ul>${pass.map((x) => `<li>${ui3Icon('skull', { size: 'sm' })}<b>${esc(x.name)}</b>${x.text ? `<span>${esc(x.text)}</span>` : ''}</li>`).join('')}</ul></section>` : '');
}
function huntTopHTML() {
  if (!huntTop) return '';
  const rows = huntTop.slice(0, 3);
  if (!rows.length) return `${huntTopHead()}<p class="u3-hs-none">No damage dealt yet.</p>`;
  return `${huntTopHead()}<ol class="u3-hs-board">${rows.map((p, i) => `<li><span class="u3-hs-rk">${i + 1}</span>${avatarHTML(p.player_id, p.username, 'xs')}<b>${esc(p.username || 'Member')}</b><em>${huntNum(p.damage)}</em></li>`).join('')}</ol>`
    + `<p class="u3-hs-line">Top hunter: <b>${esc(rows[0].username || 'Member')}</b> · ${huntNum(rows[0].damage)}</p>`;
}
function wireHuntV3() {
  const main = el('main');
  main.querySelector('[data-boss]')?.addEventListener('click', openBossModal);
  main.querySelector('[data-boss]')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBossModal(); } });
  main.querySelectorAll('[data-hpick]').forEach((b) => b.addEventListener('click', () => openHuntPicker(b)));
  main.querySelector('[data-h2start]')?.addEventListener('click', (e) => startHuntV2(e.currentTarget));   // R3b / ON-UI
  main.querySelector('[data-henter]')?.addEventListener('click', () => {
    if (!squad.locked || squad.sel.size < 1) return;
    disposeBoss(); squadDownShown = false; squad.phase = 'battle'; SFX?.play?.('reveal');
    el('main').innerHTML = huntHTML(huntState);
    wireHunt(); mountBossFor(huntState.hunt); paintTeam(); startHuntTicker();
  });
  wireHuntTopBtn(main.querySelector('.u3-hs-title'));
  fitHuntV3(main);
  const repaintTop = () => { const box = el('u3HsTop'); if (box) { box.innerHTML = huntTopHTML(); const ex = el('u3HsExtra'); if (ex) ex.innerHTML = huntExtraHTML(huntState); fitHuntV3(el('main')); } };
  api('/api/hunt/leaderboard').then((r) => { huntTop = r?.leaders || []; huntTopMe = r?.me ?? null; repaintTop(); })
    .catch(() => { huntTop = []; repaintTop(); });
}
// No scroll: chips that do not fit fold into "+N"; a stage too short for the Top 3 board shows the one-line form (E7).
function fitHuntV3(main) {
  const chips = main.querySelector('#u3HsChips');
  if (chips && chips.children.length) foldChips(chips);
  const stage = main.querySelector('.u3-hs-stage');
  const hunt = main.querySelector('.u3-hunt');
  hunt?.classList.remove('is-tight');
  if (stage) {
    stage.classList.remove('is-line');
    const slot = main.querySelector('.u3-hs-slot');
    const short = slot && slot.getBoundingClientRect().width < TOKENS['card-mini'];   // the strip needs the height (portrait)
    const over = () => stage.scrollHeight > stage.clientHeight + 1 || [...stage.querySelectorAll('.u3-hs-text, .u3-hs-top')].some((n) => n.scrollHeight > n.clientHeight + 1);
    hunt?.classList.toggle('is-mini', !!short);
    if (short || over()) stage.classList.add('is-line');
    // still too short (a small landscape phone, long names): the tight mode; the Top 3 is one tap away (Menu > Leaderboard, P1)
    if (over()) hunt?.classList.add('is-tight');
  }
  fitHuntExtra(main);
}
// D-172: the desktop blocks fill the room under the Top 3 and shrink; when the room is too small the passives go first, then "Your hunt".
function fitHuntExtra(main) {
  const ex = main.querySelector('.u3-hs-extra');
  const stage = main.querySelector('.u3-hs-stage');
  if (!ex || !stage) return;
  stage.classList.remove('is-stack', 'is-nopass', 'is-nomine');
  if (!ex.offsetParent) return;   // compact sizes: CSS hides the blocks
  const cut = () => ex.scrollHeight > ex.clientHeight + 1 || [...ex.querySelectorAll('.u3-hs-mine, .u3-hs-pass, .u3-hs-stat > *, .u3-hs-pass li')].some((n) => n.offsetParent && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1));
  // the first state that fits: all; the label above the content (too narrow for one row); the passives go (too short; stacking
  // is not tried first, it makes "Your hunt" taller); the passives go and stack; then "Your hunt" goes too
  for (const st of [[], ['is-stack'], ['is-nopass'], ['is-nopass', 'is-stack'], ['is-nopass', 'is-nomine']]) {
    stage.classList.remove('is-stack', 'is-nopass', 'is-nomine');
    stage.classList.add(...st);
    if (!cut()) return;
  }
}
// ---- v3: the Hunt with no live boss (UI-19 resting), behind ui_v3 --------------------------------------------------
// Design repo UI-19/approved (review-2 + review-3, D-61): the boss stage with the last boss, its result directly under the title
// (FEEDBACK UI-19), weak and passives, the result bar, "Next boss in", your damage, the last Top 3, the boss render and
// the boss live feed.
function restingV3HTML(d) {
  const h = d && d.lastResult;
  const next = d && d.nextSpawnAt;
  if (!h) return `<div class="u3-hunt"><section class="u3-hs-stage u3-rest"><div class="u3-hs-text"><h1 class="u3-hs-name">The hunt is resting</h1>
    <div class="u3-rest-next"><span class="u3-label">Next boss in</span>${next ? cdSpan(next, '', 'u3-rest-timer') : '<b class="u3-rest-timer">Soon</b>'}</div></div></section></div>`;
  const won = h.status === 'defeated';
  const tier = HUNT_TIER_NUM[h.tier] ? `Tier ${HUNT_TIER_NUM[h.tier]}` : h.tier;
  const pct = h.hp_max ? Math.max(0, Math.round((100 * h.hp_remaining) / h.hp_max)) : 0;
  const weak = (h.weak_points || []).map((w) => `<span class="u3-hs-weak">${esc(tagLabel(w.value))}</span>`).join('');
  const p = h.passive;
  const passives = (Array.isArray(p?.list) && p.list.length ? p.list : p?.kind ? [{ kind: p.kind, label: p.label }] : [])
    .map((x) => `<span class="u3-bw-passive">${ui3Icon('skull', { size: 'sm' })}${esc(x.label || String(x.kind).charAt(0).toUpperCase() + String(x.kind).slice(1))}</span>`).join('');
  const board = (d.lastBoard || []).slice(0, 3);
  const top = board.length ? `${huntTopHead()}<ol class="u3-hs-board">${board.map((r, i) => `<li><span class="u3-hs-rk">${i + 1}</span>${avatarHTML(r.player_id, r.username, 'xs')}<b>${esc(r.username || 'Member')}</b><em>${huntNum(r.damage)}</em></li>`).join('')}</ol>`
    + `<p class="u3-hs-line">Top hunter: <b>${esc(board[0].username || 'Member')}</b> · ${huntNum(board[0].damage)}</p>` : `${huntTopHead()}<p class="u3-hs-none">No damage dealt yet.</p>`;
  const feed = (live.attacks || []).slice(0, 6);
  return `<div class="u3-hunt"><section class="u3-hs-stage u3-rest">
    <div class="u3-hs-text">
      <div class="u3-hs-title"><span class="u3-hs-tier">${esc(tier)}</span>${huntNameRow(h.name)}</div>
      <span class="u3-rest-result${won ? ' is-won' : ''}">${ui3Icon(won ? 'trophy' : 'skull', { size: 'sm' })}${won ? 'Defeated' : 'Escaped'}</span>
      <div class="u3-hs-facts">${weak ? `<span class="u3-label">Weak to</span>${weak}` : ''}${passives}</div>
      <div class="u3-hs-hp u3-rest-bar" role="img" aria-label="${won ? 'Defeated' : `${pct}% HP left`}"><i style="--hp:${won ? 0 : pct}%"></i><span>${won ? 'Defeated' : `${huntNum(h.hp_remaining)} / ${huntNum(h.hp_max)} HP left`}</span></div>
      <div class="u3-rest-row"><div class="u3-rest-next"><span class="u3-label">Next boss in</span>${next ? cdSpan(next, '', 'u3-rest-timer') : '<b class="u3-rest-timer">Soon</b>'}</div>
        <div class="u3-rest-dmg"><span class="u3-label">Your damage</span><b>${huntNum((d && d.myLast) || 0)}</b></div></div>
      <div class="u3-hs-top">${top}</div>
    </div>
    <div class="u3-hs-boss"><canvas id="bossCanvas"></canvas></div>
    ${feed.length ? `<aside class="u3-rest-feed"><span class="u3-label">Boss live feed</span><ol class="u3-rest-feedlist">${feed.map((e) => `<li>${bossFeedRow(e)}</li>`).join('')}</ol></aside>` : ''}
  </section></div>`;
}
function mountRestBossV3(d) {
  const h = d && d.lastResult;
  const cv = el('bossCanvas');
  if (!h || !cv) return;
  wireHuntTopBtn(el('main').querySelector('.u3-rest .u3-hs-title'));
  try { bossHandle = mountBoss(cv, h.name || 'boss', h.tier, { portrait: true }); if (h.status === 'defeated') bossHandle.defeat(); } catch { bossHandle = null; }
  // No scroll: the oldest feed rows go first (as fitFeedRows), then the board takes the one-line form
  const stage = el('main').querySelector('.u3-rest');
  const over = () => stage && (stage.scrollHeight > stage.clientHeight + 1 || [...stage.querySelectorAll('.u3-hs-text')].some((n) => n.scrollHeight > n.clientHeight + 1));
  stage?.classList.remove('is-tight');
  if (over()) stage.classList.add('is-tight');
  fitHuntV3(el('main'));
  // the feed box has its own height: the rows that do not fit whole go (the newest stay); no row left = no feed
  const feed = stage?.querySelector('.u3-rest-feed'), list = feed?.querySelector('.u3-rest-feedlist');
  if (feed && list) {
    const bottom = () => feed.getBoundingClientRect().bottom + 1;
    while (list.lastElementChild && list.lastElementChild.getBoundingClientRect().bottom > bottom()) list.lastElementChild.remove();
    if (!list.children.length) feed.remove();
  }
}

function openHuntPicker(from) {
  const d = huntState;
  if (!d) return;
  const cap = d.dailyCap || 8;
  const roster = d.roster || [];
  const byId = new Map(roster.map((c) => [Number(c.id), c]));
  const used = roster.filter((c) => c.used).map((c) => Number(c.id));
  const statsOf = (sel) => { const keep = squad.sel; squad.sel = new Set(sel); const s = computeSquadStats(repaintCardPicker); squad.sel = keep; return s; };
  const fill = async (sel) => {
    let ids = [];
    try { ids = (await api('/api/hunt/autopick')).ids || []; } catch { ids = []; }
    const out = [...sel];
    for (const x of ids.map(Number)) { if (out.length >= cap) break; if (!out.includes(x)) out.push(x); }
    return out;
  };
  const text = (c) => { const t = c.tags || {}; return [c.name, c.type, c.class, t.origin, ...(Array.isArray(t.traits) ? t.traits : []), t.genre].filter(Boolean).join(' ').toLowerCase(); };
  const els = ELEMENT_ORDER.filter((e) => roster.some((c) => cardElement(c.tags) === e));
  openCardPicker({
    title: 'Squad', cap, cards: roster, selected: [...squad.sel].map(Number), returnFocus: from,
    locked: (c) => used.includes(Number(c.id)),
    blocked: (c, sel) => (c.downed ? 'Down for today' : sel.length >= cap ? 'Squad full' : ''),
    filters: [
      { key: 'show', label: 'Show', value: 'all', clear: 'all', options: [{ id: 'all', label: 'All cards' }, { id: 'atk', label: 'Attackers' }, { id: 'sup', label: 'Supports' }] },
      ...(els.length ? [{ key: 'el', label: 'Element', value: 'all', clear: 'all', options: [{ id: 'all', label: 'All' }, ...els.map((e) => ({ id: e, label: ELEMENTS[e]?.name || e }))] }] : []),
      { key: 'sort', label: 'Sort', value: 'power', clear: 'power', options: [{ id: 'power', label: 'Power' }, { id: 'rarity', label: 'Rarity' }, { id: 'new', label: 'New' }] },
    ],
    filterCount: (v) => (v.show !== 'all' ? 1 : 0) + (v.el && v.el !== 'all' ? 1 : 0),
    apply: (cards, v, q) => {
      const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
      return cards.filter((c) => (v.show === 'atk' ? ATTACKER_TYPES.includes(c.type) : v.show === 'sup' ? !ATTACKER_TYPES.includes(c.type) : true)
        && (!v.el || v.el === 'all' || cardElement(c.tags) === v.el)
        && (!words.length || words.every((w) => text(c).includes(w)))).sort(SQUAD_SORT[v.sort] || SQUAD_SORT.power);
    },
    status: (sel) => {
      const s = statsOf(sel);
      const atkOk = hasAttacker(roster, sel);
      return { checks: [{ ok: sel.length === cap, label: `${sel.length} / ${cap} cards` }, { stat: s.effCp.toLocaleString('en-US'), label: 'Squad Power' }, { ok: atkOk, label: 'An attacker' }],
        ready: sel.length > 0 && atkOk, reason: sel.length && !atkOk ? 'Add a Character or a Creature' : null };
    },
    autoPick: async () => {
      let ids = [];
      try { ids = (await api('/api/hunt/autopick')).ids || []; } catch { ids = []; }
      return [...used, ...ids.map(Number).filter((x) => !used.includes(x))].slice(0, cap);
    },
    confirmCheck: (sel) => (openSlots(roster, sel, { cap }) > 0 ? { title: 'Your squad is not fully filled', line: `${sel.length} of ${cap} cards. Do you want to continue or fill the rest in?`, cancel: 'Continue', primary: 'Auto-fill my squad', fill } : null),
    detail: (c) => openViewer(byId.get(Number(c.id)) || c, { raid: true }),
    onConfirm: async (sel) => {
      const lr = await apiPost('/api/hunt/squad', { cards: sel }).catch((e) => e?.body || null);
      if (!lr?.ok) {
        if (lr?.error === 'squad_fixed' && Array.isArray(lr.squad)) squad.sel = new Set(lr.squad.map(Number));
        toast(lr?.error === 'no_attacker' ? 'Add a Character or a Creature.' : lr?.error === 'squad_fixed' ? 'Your squad is locked for today.' : 'The squad was not saved. Try again.');
        return lr?.error === 'squad_fixed';
      }
      squad.sel = new Set(sel.map(Number)); squad.locked = true; squad.page = 0;
      saveTeam(huntState.hunt.id, [...squad.sel]);
      SFX?.play?.('flip');
      el('main').innerHTML = huntHTML(huntState); wireHunt(); mountBossFor(huntState.hunt); advTabs();
      return true;
    },
  });
}

function confirmShortSquad(have, cap) {
  return new Promise((done) => {
    document.getElementById('sqWarn')?.remove();
    document.body.insertAdjacentHTML('beforeend', `<div class="sq-warn" id="sqWarn" role="dialog" aria-modal="true">
      <div class="sq-warn-box"><button class="v2-icon sq-warn-x" id="sqWarnX" aria-label="Close">✕</button><h3>Your squad is not fully filled</h3>
        <p><b>${have} of ${cap}</b> cards. Do you want to continue or fill the rest in?</p>
        <div class="sq-warn-btns"><button class="v2-btn" id="sqWarnGo">Continue</button><button class="v2-btn gold" id="sqWarnFill">Auto-Fill my Squad</button></div></div></div>`);
    const close = (v) => { document.getElementById('sqWarn')?.remove(); done(v); };
    el('sqWarnX').addEventListener('click', () => close(null));
    el('sqWarnGo').addEventListener('click', () => close('go'));
    el('sqWarnFill').addEventListener('click', () => close('fill'));
    el('sqWarn').addEventListener('click', (e) => { if (e.target.id === 'sqWarn') close(null); });
  });
}
// Supports alone deal no damage (Nathan, 2026-10-03): Lock In needs at least 1 attacker.
function noAttackerNotice() {
  document.getElementById('sqWarn')?.remove();
  document.body.insertAdjacentHTML('beforeend', `<div class="sq-warn" id="sqWarn" role="dialog" aria-modal="true">
    <div class="sq-warn-box"><button class="v2-icon sq-warn-x" id="sqWarnX" aria-label="Close">✕</button><h3>You have no attackers</h3>
      <p>You will not be able to do any damage. Please have at least 1 attacker (a Character or a Creature) in your squad.</p>
      <div class="sq-warn-btns"><button class="v2-btn gold" id="sqWarnGo">OK</button></div></div></div>`);
  const close = () => document.getElementById('sqWarn')?.remove();
  el('sqWarnX').addEventListener('click', close);
  el('sqWarnGo').addEventListener('click', close);
  el('sqWarn').addEventListener('click', (e) => { if (e.target.id === 'sqWarn') close(); });
}
function updateLockBtn() {
  const btn = el('lockInBtn'); const cnt = el('selCount');
  if (cnt) cnt.textContent = squad.sel.size;
  if (btn) btn.disabled = squad.sel.size < 1;
}

// The live boss-attack feed (shown in the right sidebar on the battle page). Polled
// while the battle screen is open. Newest first, capped.
async function refreshHuntFeed() {
  if (huntResting) return; // no live boss: keep the last hunt's feed on screen
  let d; try { d = await api('/api/hunt/feed'); } catch { return; }
  const feed = d?.feed || [];
  live.attacks = feed.slice(0, 20);
  if (d && d.hp_max != null) applySharedHp(d.hp_remaining, d.hp_max, d.status, d.fighters);
  if (currentView !== 'battling') return;
  const list = feedListEl();
  if (!list || !list.classList.contains('attacks')) { renderFeedSidebar(); return; }
  // Incremental: only ANIMATE IN events newer than the top one already shown. Existing
  // rows are left untouched, so the feed no longer blinks on every poll.
  const fresh = feed.filter((e) => (e.id || 0) > feedTopId);
  if (!fresh.length) return;
  list.querySelector('.empty')?.remove();
  fresh.slice().reverse().forEach((e) => list.insertAdjacentHTML('afterbegin', bossFeedRow(e))); // oldest first -> newest ends on top
  feedTopId = feed[0].id || feedTopId;
  while (list.children.length > 20) list.lastElementChild.remove();
  fitFeedRows(list);
}

// No scrolling in the Activity: drop the oldest rows that do not FULLY fit, so no row
// shows cut in half (Nathan, 2026-09-27). live.attacks keeps them; a resize re-renders.
function fitFeedRows(list) {
  const box = list.getBoundingClientRect();
  // A phone drops even the last row when it does not fit (no cut text on a phone).
  const keep = isPhone() || list.id === 'u3FtFeed' ? 0 : 1;   // v3 (UI-18): no cut row on any class
  if (!box.height) { if (!keep && currentView === 'battling') list.innerHTML = ''; return; }
  let last = list.lastElementChild;
  while (last && list.children.length > keep && last.getBoundingClientRect().bottom > box.bottom + 1) {
    last.remove();
    last = list.lastElementChild;
  }
}
let feedResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(feedResizeTimer);
  feedResizeTimer = setTimeout(() => { if (currentView === 'battling') renderFeedSidebar(); }, 150);
});

// Apply the SHARED boss health from the feed poll, so a player who is only watching
// still sees the bar drop as others attack — and sees the defeat the moment it lands.
function applySharedHp(hp, max, status, fighters) {
  if (!huntState || !huntState.hunt || hp == null) return;
  const h = huntState.hunt;
  // Never raise the bar past what this client already knows (its own attack may be
  // ahead of the 2s-cached feed) — only reflect further damage.
  if (typeof h.hp_remaining === 'number' && hp > h.hp_remaining && status !== 'defeated') hp = h.hp_remaining;
  h.hp_remaining = hp; h.status = status;
  const fill = document.querySelector('.hpfill');
  if (fill) fill.style.width = `${Math.max(0, Math.round((100 * hp) / max))}%`;
  const hpText = el('hpText');
  if (hpText) hpText.textContent = status === 'defeated' ? 'DEFEATED!' : hpLabel(hp, max);
  const fc = el('fighterCount');
  if (fc) { if (huntV3()) { const t = fighters > 0 ? `${ui3Icon('swords', { size: 'sm' })}${fighters} hunting now` : ''; if (fc.innerHTML !== t) { fc.innerHTML = t; fitFightV3(); } } else fc.textContent = fighters > 0 ? `🗡 ${fighters} hunting now` : ''; }
  if (status === 'defeated' && !document.querySelector('.hunt-arena.down, .u3-ft.down, .boss.down')) {
    (document.querySelector('.boss') || document.querySelector('.hunt-arena, .u3-ft'))?.classList.add('down');
    bossHandle?.defeat();
    onBossDefeated(); // guarded by the .down check above so it runs once
  }
}

// First time a card engages the boss today, it counts toward the daily squad tally.
function markCardEngaged(node) {
  if (node.dataset.used === '1') return;
  node.dataset.used = '1';
  usedIds.add(Number(node.dataset.id));
  huntState.usedToday = (huntState.usedToday || 0) + 1;
  const slot = el('usedSlot');
  if (slot) slot.innerHTML = `Cards <b>${huntState.usedToday}</b>/${huntState.dailyCap || 8}`;
}

function wireHunt() {
  // A portrait phone: the ? circle would wrap to its own row and push the boss down; the second
  // line of the boss traits has room (every hunt paint calls wireHunt).
  placeExplain(el('main'), '.hunt-arena .arena-traits');
  el('huntLbBtn')?.addEventListener('click', openHuntBoard);
  if (squad.phase === 'battle') { wireBattlePhase(); return; }
  if (huntV3()) { wireHuntV3(); return; }
  wireSelectPhase();
}

// Phase 1: pick up to the daily cap; Lock In switches to the battle view.
function wireSelectPhase() {
  const cap = huntState?.dailyCap || 8;
  el('sqSort')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sort]'); if (!b) return;
    squad.sort = b.dataset.sort; squad.page = 0;
    el('sqSort').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    paintHuntPage();
  });
  document.querySelectorAll('.sq-top .el-btn').forEach((b) => b.addEventListener('click', () => {
    squad.el = squad.el === b.dataset.el ? null : b.dataset.el; squad.page = 0;
    document.querySelectorAll('.sq-top .el-btn').forEach((x) => x.classList.toggle('on', x.dataset.el === squad.el));
    paintHuntPage();
  }));
  el('sqBoss')?.addEventListener('click', openBossModal);
  el('hsearch')?.addEventListener('input', (e) => { squad.q = e.target.value; squad.page = 0; paintHuntPage(); });
  el('huntGrid')?.addEventListener('click', (e) => {
    const node = e.target.closest?.('.c');
    if (!node) return;
    const id = Number(node.dataset.id);
    if (e.target.closest?.('.card-info')) { const cc = (huntState?.roster || []).find((x) => x.id === id); if (cc) openViewer(cc, { raid: true }); return; } // inspect, don't select
    if (squad.ko) return; // squad down for the day — inspect only, no re-pick
    if (squad.sel.has(id) && (huntState?.roster || []).find((x) => x.id === id)?.used) { const b = node.getBoundingClientRect(); calloutAt(b.left + b.width / 2, b.top + 18, 'ALREADY FOUGHT', '#ff8f5c'); return; }
    if (squad.sel.has(id)) { squad.sel.delete(id); node.classList.remove('selected'); }
    else {
      if (squad.sel.size >= cap) { const b = node.getBoundingClientRect(); calloutAt(b.left + b.width / 2, b.top + 18, `MAX ${cap}`, '#ff8f5c'); return; }
      squad.sel.add(id); node.classList.add('selected');
    }
    paintHuntPage(); // the slot numbers shift: repaint
    onSquadChanged();
  });
  // Remove a card by tapping its slot in the squad tray.
  el('squadTray')?.addEventListener('click', (e) => {
    if (squad.ko) return; // squad locked for the day
    const slot = e.target.closest?.('.slot.filled'); if (!slot) return;
    const id = Number(slot.dataset.id);
    if ((huntState?.roster || []).find((x) => x.id === id)?.used) return; // it already fought today: it stays
    squad.sel.delete(id);
    paintHuntPage();
    onSquadChanged();
  });
  // Lock In commits the squad and UNLOCKS "Enter Battle" — it does not enter yet.
  el('lockInBtn')?.addEventListener('click', async () => {
    if (squad.sel.size < 1) return;
    if (!hasAttacker(huntState?.roster || [], [...squad.sel])) { noAttackerNotice(); return; }
    // A squad with open slots asks first (Nathan, 2026-10-01: members fought with short squads).
    const open = openSlots(huntState?.roster || [], [...squad.sel], { cap });
    if (open > 0) {
      const pick = await confirmShortSquad(squad.sel.size, cap);
      if (!pick) return;
      if (pick === 'fill') {
        // Keep my picks; Auto-pick's best cards fill the empty slots (in its order).
        let ids = [];
        try { ids = (await api('/api/hunt/autopick')).ids || []; } catch { ids = []; }
        for (const x of ids) { if (squad.sel.size >= cap) break; squad.sel.add(Number(x)); }
        paintHuntPage(); onSquadChanged();
      }
    }
    // The server keeps the squad (hunt_squads.sql): one squad per day, fixed after the first fight.
    const lr = await apiPost('/api/hunt/squad', { cards: [...squad.sel] }).catch(() => null);
    if (!lr?.ok) {
      if (lr?.error === 'no_attacker') { noAttackerNotice(); return; }
      if (lr?.error === 'squad_fixed' && Array.isArray(lr.squad)) { squad.sel = new Set(lr.squad.map(Number)); paintHuntPage(); onSquadChanged(); }
      const b = el('lockInBtn')?.getBoundingClientRect();
      calloutAt(b ? b.left + b.width / 2 : innerWidth / 2, b ? b.top - 10 : 120, lr?.error === 'squad_fixed' ? 'SQUAD LOCKED FOR TODAY' : 'TRY AGAIN', '#ff8f5c');
      return;
    }
    saveTeam(huntState.hunt.id, [...squad.sel]);
    squad.locked = true;
    const eb = el('enterBattleBtn'); if (eb) { eb.disabled = false; eb.classList.add('ready'); }
    el('lockInBtn')?.classList.add('locked');
    SFX?.play?.('flip');
  });
  // Enter Battle switches to the full arena scene (the boss + attacking).
  el('enterBattleBtn')?.addEventListener('click', () => {
    if (!squad.locked || squad.sel.size < 1) return;
    disposeBoss();
    squadDownShown = false;
    squad.phase = 'battle';
    SFX?.play?.('reveal');
    el('main').innerHTML = huntHTML(huntState);
    wireHunt(); mountBossFor(huntState.hunt); paintTeam(); startHuntTicker();
  });
  // Auto-pick: the server scores the player's cards against today's boss and
  // returns the best squad. It replaces the current selection; the player can edit.
  el('autoPickBtn')?.addEventListener('click', async () => {
    const btn = el('autoPickBtn');
    btn.disabled = true; btn.classList.add('busy');
    let ids = [];
    try { ids = (await api('/api/hunt/autopick')).ids || []; } catch { ids = []; }
    btn.disabled = false; btn.classList.remove('busy');
    if (!ids.length) { calloutAt(window.innerWidth / 2, 120, 'NO PICKS', '#ff8f5c'); return; }
    // The cards that already fought today stay; Auto-pick fills the rest (it skips downed cards).
    const keep = (huntState?.roster || []).filter((c) => c.used).map((c) => Number(c.id));
    squad.sel = new Set([...keep, ...ids.filter((x) => !keep.includes(Number(x)))].slice(0, cap));
    squad.page = 0;
    SFX?.play?.('page');
    paintHuntPage();
    onSquadChanged();
  });
  function onSquadChanged() {
    squad.locked = false;
    const eb = el('enterBattleBtn'); if (eb) { eb.disabled = true; eb.classList.remove('ready'); }
    el('lockInBtn')?.classList.remove('locked');
    updateLockBtn();
    paintSquadPanel(cap);
  }
  paintHuntPage();
  // A repaint keeps a locked squad locked (onSquadChanged unlocks: only a real change does that).
  if (squad.locked) {
    const eb = el('enterBattleBtn'); if (eb) { eb.disabled = false; eb.classList.add('ready'); }
    el('lockInBtn')?.classList.add('locked');
    updateLockBtn(); paintSquadPanel(cap);
  } else onSquadChanged();
}

// Phase 2: tap an attacker to attack; tap a support to fire its ability (ally effects then
// prompt for a target). pendingSupport holds an ability waiting for a target ally.
let pendingSupport = null;
function clearTargeting() {
  pendingSupport = null;
  el('huntGrid')?.classList.remove('targeting');
  document.querySelectorAll('.squad-grid .c.casting').forEach((n) => n.classList.remove('casting'));
  ftTurn();
}
function wireBattlePhase() {
  el('huntGrid')?.addEventListener('click', (e) => {
    const node = e.target.closest?.('.c');
    if (!node) return;
    const b = node.getBoundingClientRect();
    const cx = b.left + b.width / 2;
    const id = Number(node.dataset.id);
    const card = (huntState.roster || []).find((c) => c.id === id);
    if (e.target.closest?.('.card-info')) { if (card) openViewer(card, { raid: true }); return; } // inspect, don't attack/cast
    const support = card && !ATTACKER_TYPES.includes(card.type);
    // Completing a support that needed a target: this attacker is the target.
    // v3 (D-70): a support can target any squad card that is not down, supports too (hunt_support takes any owned card)
    if (pendingSupport && (!support || (huntV3() && id !== pendingSupport)) && !node.classList.contains('downed')) {
      const sup = pendingSupport; clearTargeting(); fireSupport(sup, id); return;
    }
    if (support) {
      if (pendingSupport) { clearTargeting(); return; } // tapping a support cancels targeting
      if (node.classList.contains('downed')) { calloutAt(cx, b.top + 18, 'DOWNED', '#8b94a7'); return; } // a downed support does nothing (hunt_loop_caps.sql)
      if (node.classList.contains('cooldown')) { calloutAt(cx, b.top + 18, 'COOLDOWN', '#8b94a7'); return; }
      const tgt = card.ability && card.ability.target;
      if (tgt === 'ally' || tgt === 'self') { // needs a target ally
        pendingSupport = card.id; node.classList.add('casting'); el('huntGrid')?.classList.add('targeting'); ftTurn('Pick a card');
        calloutAt(cx, b.top + 18, 'PICK ALLY', '#7fe3ff');
      } else { fireSupport(card.id, null); }
      return;
    }
    if (pendingSupport) { clearTargeting(); return; }
    if (node.classList.contains('downed')) { calloutAt(cx, b.top + 18, 'DOWNED', '#8b94a7'); return; }
    if (huntState?.hunt?.status === 'defeated') return;
    huntAttack(node.dataset.id, node);
  });
  paintTeam();
}

// Fire a support ability, then refresh the battle state from the server.
async function fireSupport(cardId, targetId) {
  let r; try { r = await apiPost('/api/hunt/support', { cardId, targetId }); } catch { r = null; }
  const node = document.querySelector(`.squad-grid .c[data-id="${cardId}"]`);
  const b = node ? node.getBoundingClientRect() : null;
  const at = (txt, col) => calloutAt(b ? b.left + b.width / 2 : window.innerWidth / 2, b ? b.top : 120, txt, col);
  if (!r || !r.ok) {
    // hunt_loop_caps.sql: a downed support, stun immunity, the round limit.
    const why = { cooldown: 'COOLDOWN', day_limit: 'LIMIT', support_downed: 'DOWNED', boss_stun_immune: 'IMMUNE', round_cap: 'ROUND LIMIT' };
    at((r && why[r.error]) || 'X', '#ff8f5c');
    if (r?.error === 'support_downed' && node) node.classList.add('downed');
    return;
  }
  const label = { empower: 'EMPOWER!', shield: 'SHIELD!', heal: 'HEAL!', weaken: 'WEAKEN!', expose: 'EXPOSE!', smite: 'SMITE!', stun: 'STUN!', cleanse: 'CLEANSE!' }[r.effect] || r.effect;
  const tgt = squadNode(r.target);
  switch (r.effect) {
    case 'empower': at(label, '#ffd23e'); auraOn(tgt, '#ffd23e'); break;          // ally gains an attack aura
    case 'shield': at(label, '#7fb0ff'); shieldPop(tgt); break;                   // a guard bubble
    case 'heal': at(label, '#37e0a0'); auraOn(tgt, '#37e0a0', 'fx-aura heal'); break; // green mend (exact hp unknown → aura, no number)
    case 'cleanse': at(label, '#dfe9ff'); auraOn(tgt, '#dfe9ff', 'fx-aura'); break;
    case 'weaken': at(label, '#5aa0ff'); markToBoss(node, '▼', '#5aa0ff'); bossHandle?.flinch(); break;   // sap the boss
    case 'expose': at(label, '#ff7a3f'); markToBoss(node, '◎', '#ff7a3f'); bossGlyph('◎', '#ff7a3f'); break; // crack its guard
    case 'stun': at(label, '#ffe23e'); bossHandle?.stun(); bossGlyph('✦', '#ffe23e'); screenShake(); break;   // stagger it
    case 'smite': at(label, '#ff6a5a'); { const bp = bossPoint(); impactBurst(bp.x, bp.y, '#ff6a5a', true); } bossHandle?.flinch(); screenShake(); break;
    default: at(label, '#7fe3ff');
  }
  SFX?.play?.(r.effect === 'smite' ? 'reveal' : 'flip');
  await refreshHuntState();
}

// Re-fetch the hunt state (roster shields/cooldowns/hp, round, boss hp) and repaint the team.
async function refreshHuntState() {
  let d; try { d = await api('/api/hunt?fight=1'); } catch { return; }
  if (d?.fight && d.hunt && Array.isArray(huntState?.roster)) {
    // The light answer (the boss, the HP rows, the round): merge it into the roster we hold, in the order the server gives (downed last).
    d = { hunt: d.hunt, roster: mergeFightRows(huntState.roster, d.hp), round: d.round, usedToday: d.usedToday };
  } else if (d?.fight) { try { d = await api('/api/hunt'); } catch { return; } }   // no roster held yet: the full answer
  if (!d || !d.hunt) { huntCache = d; if (currentView === 'battling') renderHunt(); return; }
  huntState = { ...huntState, roster: d.roster, round: d.round, usedToday: d.usedToday, hunt: d.hunt };
  huntCache = { ...huntCache, ...d }; // keep the instant-open cache warm after each action
  const h = d.hunt; const fill = document.querySelector('.hpfill');
  if (fill) fill.style.width = `${Math.max(0, Math.round((100 * h.hp_remaining) / h.hp_max))}%`;
  const hpText = el('hpText'); if (hpText) hpText.textContent = h.status === 'defeated' ? 'DEFEATED!' : hpLabel(h.hp_remaining, h.hp_max);
  const slot = el('usedSlot'); if (slot) slot.innerHTML = `Cards <b>${d.usedToday || 0}</b>/${d.dailyCap || 8}`;
  if (h.status === 'defeated') { (document.querySelector('.boss') || document.querySelector('.hunt-arena, .u3-ft'))?.classList.add('down'); bossHandle?.defeat(); }
  paintTeam();
  // D-173: the squad is down when EVERY card of it is down (supports too; a card that has not fought is alive).
  if (squad.phase === 'battle' && h.status !== 'defeated' && squadDown(huntState.roster || [], [...squad.sel])) squadDownSequence();
}

// The whole squad is down. Show a wipe overlay, then swing back to the picker view
// (locked for the day) with a countdown to the daily reset on the Enter Battle button.
let squadDownShown = false;
function squadDownSequence() {
  if (squadDownShown) return;
  squadDownShown = true;
  lockArena(true);
  const host = el('main') || document.body;
  const ov = document.createElement('div');
  ov.className = 'squad-down-ov';
  ov.innerHTML = '<div class="sd-text">SQUAD DOWN</div>';
  host.appendChild(ov);
  SFX?.play?.('page');
  setTimeout(async () => {
    let d; try { d = await api('/api/hunt'); } catch { d = huntCache; }
    squadDownShown = false;
    if (currentView === 'battling' && d) { huntCache = d; paintHuntView(d); }
  }, 2600);
}


// Each rarity fires its own energy color, so attacks read at a glance.
const RARITY_ATK = {
  normal: '#9fd0ff', illustrated_rare: '#5aa0ff', secret_rare: '#b06aff',
  full_art: '#ff6ad0', gold: '#ffd23e', event: '#37e0a0', promo: '#ff6a5a',
};

// A glowing bolt flies from the tapped card up to the boss, then bursts. When the
// card has an ELEMENT, the bolt carries that element's colors + glyph. Returns
// { impact, cancel }.
function launchAttack(node, color, elem) {
  const ac = color || '#7fe3ff';
  const look = elem ? ELEMENTS[elem] : null;
  const target = document.querySelector('.arena-stage, .u3-ft-boss') || document.querySelector('.boss-stage') || document.querySelector('.boss');
  if (!target) return { impact() {}, cancel() {} };
  const cr = node.getBoundingClientRect(), br = target.getBoundingClientRect();
  const sx = cr.left + cr.width / 2, sy = cr.top + cr.height / 2;
  const bx = br.left + br.width / 2, by = br.top + br.height * 0.55;
  const bolt = document.createElement('div');
  bolt.className = `atk-bolt${elem ? ` el ${elem}` : ''}`;
  bolt.style.setProperty('--ac', ac);
  if (look) bolt.style.setProperty('--ac2', look.color2);
  bolt.style.setProperty('--dur', `${PACE.hit}ms`);
  bolt.style.left = `${sx}px`; bolt.style.top = `${sy}px`;
  bolt.style.transform = 'translate(0,0) scale(.6)';
  if (look) bolt.innerHTML = `<span class="bolt-glyph">${look.glyph}</span>`; // the element rides the bolt
  document.body.appendChild(bolt);
  requestAnimationFrame(() => { bolt.style.transform = `translate(${bx - sx}px, ${by - sy}px) scale(1)`; });
  SFX?.play?.('page');
  let done = false;
  setTimeout(() => { if (!done) bolt.remove(); }, 1400);
  return {
    impact(bonus) {
      if (done) return; done = true;
      bolt.remove();
      impactBurst(bx, by, bonus ? '#ffd23e' : ac, bonus, elem);
    },
    cancel() { done = true; bolt.remove(); },
  };
}

// A flash + shockwave ring + spark shower at the boss on impact. With an element,
// its glyph also scatters outward so the hit reads as fire / water / shock / etc.
function impactBurst(x, y, color, big, elem) {
  const mk = (cls) => { const d = document.createElement('div'); d.className = cls; d.style.left = `${x}px`; d.style.top = `${y}px`; d.style.setProperty('--ac', color); document.body.appendChild(d); return d; };
  const flash = mk('atk-flash'); setTimeout(() => flash.remove(), 520);
  const ring = mk('atk-ring'); setTimeout(() => ring.remove(), 620);
  for (let i = 0; i < (big ? 20 : 13); i += 1) {
    const s = mk('atk-spark'); const ang = Math.random() * Math.PI * 2, d = 40 + Math.random() * (big ? 95 : 62);
    s.style.setProperty('--dx', `${Math.cos(ang) * d}px`); s.style.setProperty('--dy', `${Math.sin(ang) * d}px`);
    setTimeout(() => s.remove(), 720);
  }
  const look = elem ? ELEMENTS[elem] : null;
  if (look) {
    for (let i = 0; i < (big ? 8 : 5); i += 1) {
      const g = document.createElement('div'); g.className = 'atk-el'; g.textContent = look.glyph;
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.4, d = 34 + Math.random() * (big ? 78 : 52);
      g.style.left = `${x}px`; g.style.top = `${y}px`;
      g.style.setProperty('--dx', `${Math.cos(ang) * d}px`); g.style.setProperty('--dy', `${Math.sin(ang) * d}px`);
      document.body.appendChild(g); setTimeout(() => g.remove(), 760);
    }
  }
}

// Floating combat text (MISS / BLOCK / CRIT! / WEAK!) at a screen point.
function calloutAt(x, y, text, color) {
  const s = document.createElement('div');
  s.className = 'atk-callout';
  s.textContent = text;
  s.style.left = `${x}px`; s.style.top = `${y}px`; s.style.setProperty('--ac', color);
  document.body.appendChild(s);
  setTimeout(() => s.remove(), 900);
}
function setCardHp(node, hp, max) {
  const m = max || Number(node.dataset.max) || 1;
  const fill = node.querySelector('.thp i') || node.querySelector('.chpfill');
  if (fill) fill.style.width = `${Math.max(0, Math.round((100 * (hp ?? m)) / m))}%`;
}
function markDowned(node) {
  node.classList.add('downed');
  setCardHp(node, 0, Number(node.dataset.max) || 1);
  if (!node.querySelector('.downed-x')) { const d = document.createElement('span'); d.className = 'downed-x'; d.textContent = huntV3() ? 'Down' : 'DOWNED'; (node.querySelector('.art') || node.querySelector('.hart'))?.appendChild(d); }
}
function recoilCard(node, dmg) {
  node.classList.remove('hit'); void node.offsetWidth; node.classList.add('hit');
  setTimeout(() => node.classList.remove('hit'), 500);
  const r = node.getBoundingClientRect(); // the number sits ABOVE the card, not on it
  bigDamage(r.left + r.width / 2, r.top - 8, dmg, 'from-boss');
}
// A big damage number in its own layer (never inside a card): 'hit' / 'crit' over the
// boss for the player's damage, 'from-boss' in red above a squad card for the boss's damage.
function bigDamage(x, y, dmg, kind) {
  const s = document.createElement('div');
  s.className = `dmg-big ${kind}`;
  s.textContent = `-${Number(dmg || 0).toLocaleString()}`;
  s.style.left = `${x}px`; s.style.top = `${y}px`;
  document.body.appendChild(s);
  setTimeout(() => s.remove(), 1400);
}
function screenShake() {
  const b = document.querySelector('.main-body.hunt') || el('main');
  if (!b) return;
  b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake');
  setTimeout(() => b.classList.remove('shake'), 450);
}

// ===== Ability effect visuals =====
// A squad card node by its card id (both phases render into .squad-grid).
function squadNode(id) { return id ? document.querySelector(`.squad-grid .c[data-id="${id}"]`) : null; }
function bossPoint() {
  const boss = document.querySelector('.arena-stage, .u3-ft-boss') || document.querySelector('.boss-stage') || document.querySelector('.boss');
  const br = boss?.getBoundingClientRect();
  return { x: br ? br.left + br.width / 2 : window.innerWidth / 2, y: br ? br.top + br.height * 0.45 : 120, br };
}
// An expanding colored ring centered on a card (empower / cleanse buffs). Appended to the
// card node (not .art, which is overflow:hidden) so the ring can bloom past the frame.
function auraOn(node, color, cls) {
  if (!node) return;
  const a = document.createElement('span');
  a.className = cls || 'fx-aura';
  a.style.setProperty('--ac', color);
  node.appendChild(a);
  setTimeout(() => a.remove(), 820);
}
// A shield bubble that pops in over a card (guard/shield support).
function shieldPop(node) {
  if (!node) return;
  const s = document.createElement('span');
  s.className = 'fx-shield';
  node.appendChild(s);
  setTimeout(() => s.remove(), 900);
}
// A green heal number that floats up off a card (lifesteal / heal).
function healPop(node, amount) {
  if (!node) return;
  auraOn(node, '#37e0a0', 'fx-aura heal');
  const s = document.createElement('span');
  s.className = 'heal-pop';
  s.textContent = `+${amount}`;
  node.appendChild(s);
  setTimeout(() => s.remove(), 950);
}
// A small glyph flung from a card up to the boss, bursting on arrival (weaken/expose/smite).
function markToBoss(fromNode, glyph, color) {
  const bp = bossPoint();
  const cr = fromNode ? fromNode.getBoundingClientRect() : null;
  const sx = cr ? cr.left + cr.width / 2 : window.innerWidth / 2, sy = cr ? cr.top : window.innerHeight * 0.7;
  const m = document.createElement('div');
  m.className = 'fx-mark';
  m.textContent = glyph;
  m.style.setProperty('--ac', color);
  m.style.left = `${sx}px`; m.style.top = `${sy}px`;
  document.body.appendChild(m);
  requestAnimationFrame(() => { m.style.transform = `translate(${bp.x - sx}px, ${bp.y - sy}px) scale(1.4)`; m.style.opacity = '0.1'; });
  setTimeout(() => { m.remove(); calloutAt(bp.x, bp.y - 20, glyph, color); }, 460);
}
// A transient overlay glyph pinned on the boss (expose crosshair / stun stars / cleanse).
function bossGlyph(glyph, color) {
  const bp = bossPoint();
  const g = document.createElement('div');
  g.className = 'fx-bossglyph';
  g.textContent = glyph;
  g.style.setProperty('--ac', color);
  g.style.left = `${bp.x}px`; g.style.top = `${bp.y - 26}px`;
  document.body.appendChild(g);
  setTimeout(() => g.remove(), 1100);
}
// A dark hex mark that sinks onto a card (boss curse debuff).
function curseMark(node) {
  if (!node) return;
  auraOn(node, '#b060ff', 'fx-aura curse');
  const s = document.createElement('span');
  s.className = 'fx-curse';
  s.textContent = '✖';
  node.appendChild(s);
  setTimeout(() => s.remove(), 1000);
}

// ===== Turn pacing =====
// Deliberate beats so the exchange reads: your hit lands, a pause, the boss's
// turn banner, the boss acts, then control returns. All values are tunable.
// Tempo: let the player's attack animation fully play out before the boss reacts.
const PACE = { hit: 440, afterHit: 1600, bossHold: 1700 };
let bossActing = false; // true while the boss takes its turn — taps are ignored
function lockArena(on) {
  const a = document.querySelector('.hunt-arena') || document.querySelector('.main-body.hunt');
  if (a) a.classList.toggle('turn-locked', !!on);
}

async function huntAttack(cardId, node) {
  if (bossActing) return; // the boss is mid-turn — wait for it to finish
  if (node.classList.contains('busy')) return;
  node.classList.add('busy');
  const rarity = ['gold', 'full_art', 'secret_rare', 'illustrated_rare', 'event', 'promo'].find((rr) => node.classList.contains(rr)) || 'normal';
  // The attack color/look comes from the card's ELEMENT when it has one, else its rarity.
  const elem = node.dataset.el || null;
  const look = elem ? ELEMENTS[elem] : null;
  const color = look ? look.color : (RARITY_ATK[rarity] || '#7fe3ff');
  node.style.setProperty('--ac', color);
  node.classList.add('attacking'); // the card lunges + charges as it fires
  if (elem) auraOn(node, color, `fx-aura el-charge ${elem}`); // an element aura blooms as it casts
  setTimeout(() => node.classList.remove('attacking'), 520);
  const atk = { impact() {}, cancel() {} }; // no DOM bolt — the boss's 3D effect is the whole show
  const t0 = performance.now();
  let r;
  const wasNew = node.dataset.used !== '1';
  try { r = await apiPost('/api/hunt/attack', { cardId: Number(cardId) }); } catch { r = null; }
  node.classList.remove('busy');
  if (!r || !r.ok) {
    atk.cancel();
    if (r?.error === 'downed') markDowned(node);
    else if (r?.error === 'hunt_over' || r?.error === 'no active hunt') renderHunt(); // the RPC says hunt_over, server.js says 'no active hunt'
    else if (r?.error === 'day_limit') { const b = node.getBoundingClientRect(); calloutAt(b.left + 30, b.top, `LIMIT ${r.cap || 8}`, '#ff8f5c'); }
    else if (r?.error === 'round_cap') { const b = node.getBoundingClientRect(); calloutAt(b.left + 30, b.top, `ROUND LIMIT ${r.cap || 40}`, '#ff8f5c'); } // hunt_loop_caps.sql
    else if (r?.error === 'stunned') { const b = node.getBoundingClientRect(); node.classList.add('stunned'); calloutAt(b.left + 30, b.top, 'STUNNED', '#ffe23e'); }
    else { const b = node.getBoundingClientRect(); calloutAt(b.left + 30, b.top, r?.error === 'slow down' ? 'SLOW DOWN' : 'TRY AGAIN', '#ff8f5c'); } // a network error, a 429, a 500: never a silent tap
    return;
  }
  if (wasNew) markCardEngaged(node); // first engage counts toward the daily squad tally
  const wait = Math.max(0, PACE.hit - (performance.now() - t0));
  setTimeout(() => resolveHit(node, r, atk), wait);
}

// Land the resolved hit (synced to the bolt's arrival): outcome call-out, boss HP,
// this card's HP, then a possible boss counterattack.
function resolveHit(node, r, atk) {
  const boss = document.querySelector('.arena-stage, .u3-ft-boss') || document.querySelector('.boss-stage') || document.querySelector('.boss');
  const br = boss?.getBoundingClientRect();
  const bx = br ? br.left + br.width / 2 : window.innerWidth / 2;
  const by = br ? br.top + br.height * 0.42 : 120;
  const big = !!(r.bonus || r.crit);
  if (r.outcome === 'miss') {
    atk.cancel();
    calloutAt(bx, by, 'MISS', '#9aa4b6');
  } else {
    atk.impact(big);
    bossHandle?.flinch();
    bossHandle?.attack?.(node.dataset.el || 'physical'); // the element's 3D attack effect plays on the boss
    SFX?.play?.(node.dataset.el || 'physical'); // ...with its matching synthesized sound
    if (r.crit) calloutAt(bx, by - 26, 'CRIT!', '#ffd23e');
    else if (r.outcome === 'blocked') calloutAt(bx, by - 26, 'BLOCK', '#7fb0ff');
    if (r.bonus) calloutAt(bx, by - 52, 'WEAK!', '#ff7a3f');
    else if (r.resisted) calloutAt(bx, by - 52, 'RESIST', '#7fb0ff');
    // effects_cleanup.sql: a rampage second strike, a Rally boon, a Mend boon.
    if (r.double) { setTimeout(() => { bossHandle?.flinch(); bossHandle?.attack?.(node.dataset.el || 'physical'); }, 260); calloutAt(bx + 44, by - 26, 'DOUBLE!', '#ffb14a'); }
    if (r.rally) calloutAt(bx - 44, by - 26, `RALLY +${Math.round(r.rally)}%`, '#5be38a');
    if (r.party) calloutAt(bx + 44, by - 26, `LAUNCH PARTY +${Math.round(r.party)}%`, '#10b981');
    if (r.crashed) calloutAt(bx, by - 52, `CRASHED +${r.crashed}`, '#ff5ca8');
    if (r.mend) calloutAt(bx, by - 104, `MEND +${Math.round(r.mend)}`, '#5be38a');
    bigDamage(bx, by + 18, r.damage, big ? 'crit' : 'hit'); // over the boss, not on the card (Nathan)
    if (r.synergy && r.synergy.element) { // themed-squad element synergy bonus
      const sc = (ELEMENTS[r.synergy.element] || {}).color || '#9fe3ff';
      calloutAt(bx, by - 78, `${String(r.synergy.element).toUpperCase()} SYNERGY`, sc);
    }
    if (r.burned) { const b = node.getBoundingClientRect(); calloutAt(b.left + b.width / 2, b.top + 14, 'BURN', '#ff7a3f'); } // flaming boss singed this card
  }
  const h = huntState.hunt;
  h.hp_remaining = r.hp_remaining; h.status = r.status;
  const fill = document.querySelector('.hpfill');
  if (fill) fill.style.width = `${Math.max(0, Math.round((100 * r.hp_remaining) / h.hp_max))}%`;
  const hpText = el('hpText');
  if (hpText) hpText.textContent = r.defeated ? 'DEFEATED!' : hpLabel(r.hp_remaining, h.hp_max);
  huntState.myDamage = (huntState.myDamage || 0) + (r.damage || 0);
  sendStatus('battle', { c: [Number(node.dataset.id)].filter(Boolean), v: Math.max(0, Math.round(r.damage || 0)), x: !!(r.crit || r.bonus),
    n: huntState.usedToday || 0, of: huntState.dailyCap || 8 }); // my Live in voice tile
  const md = el('myDmg');
  if (md) md.innerHTML = `Your damage: <b>${huntState.myDamage.toLocaleString()}</b>`;
  // The server returns the card HP AFTER the boss's answer. Show it only when the boss's
  // attack lands (resolveBossTurn, or refreshHuntState after the turn), not at the hit.
  if (!r.boss_action) setCardHp(node, r.card_hp, r.card_max_hp);
  if (r.heal > 0 && r.ability === 'lifesteal') healPop(node, r.heal); // vampiric attacker mends itself
  if (r.boss_heal > 0) setTimeout(() => calloutAt(bx, by - 104, `+${Number(r.boss_heal).toLocaleString()} HP`, '#5be38a'), PACE.afterHit + 420);
  if (r.phase) setTimeout(() => { calloutAt(bx, by - 130, r.phase === 'rage' ? 'RAGE PHASE!' : `NEW PASSIVE: ${String(r.phase).toUpperCase()}`, '#ff3a3a'); screenShake(); }, PACE.afterHit + 700);
  if (Array.isArray(r.passives) && huntState?.hunt) huntState.hunt.passive = { ...(huntState.hunt.passive || {}), list: r.passives.map((k) => ({ kind: k, label: k })) };
  if (r.defeated) { (document.querySelector('.boss') || document.querySelector('.hunt-arena, .u3-ft'))?.classList.add('down'); bossHandle?.defeat(); SFX.playBoss('defeat'); if (bossVoice) setTimeout(() => SFX.sample(`mon:${bossVoice.roar}`, 0.85), 220); onBossDefeated(); return; }
  if (r.outcome === 'miss') SFX?.play?.('page'); // hits already played their element sound
  // The attack ended the round. Now the boss takes its hidden turn (a surprise from its
  // pool). Pace it: a beat to read your hit, then the banner, then the boss acts, then
  // control returns. The roster is locked while the boss is acting so turns read clearly.
  if (r.boss_action) {
    bossActing = true;
    lockArena(true);
    setTimeout(() => showBossTurn(), PACE.afterHit);
    setTimeout(() => resolveBossTurn(r.boss_action), PACE.afterHit + 320);
    // The attack advanced the round server-side. Refresh so support cooldowns tick down
    // (and card HP / shields reconcile to the server truth) once the boss turn ends.
    setTimeout(() => { bossActing = false; lockArena(false); refreshHuntState(); }, PACE.afterHit + PACE.bossHold);
  } else if (r.card_downed) {
    markDowned(node);
  }
}

// The boss just died on this player's hit. Freeze the "Beat in" deadline at once, then —
// after the death animation — swing the view to the cooldown screen, whose countdown now
// runs to the NEXT spawn. The server already flipped the hunt to 'defeated', so the next
// /api/hunt returns no active boss (cooldown + nextSpawnAt). Fetch during the animation so
// the swap lands with no loading flash.
function onBossDefeated() {
  document.querySelectorAll('.closes.countdown[data-until]').forEach((n) => {
    n.removeAttribute('data-until'); // stop the ticker updating this deadline
    n.textContent = 'DEFEATED';
    n.classList.add('done');
  });
  const pending = api('/api/hunt').catch(() => null);
  setTimeout(async () => {
    if (currentView !== 'battling') return;
    const d = await pending;
    huntCache = d;
    disposeBoss();
    paintHuntView(d); // d.hunt is null -> the resting scene: "Next boss in …"
  }, 2600);
}

// D-173: every attacker is down and every standing support is on cooldown: nothing can be played. Say it, then the server
// advances the round and the boss acts once (POST /api/hunt/pass -> hunt_pass_turn). The arena is locked while it runs. If the
// server refuses (it still sees an action), the same round is not asked again, so a stale roster cannot loop.
const NO_ACTION = 'No action can be taken';
let passingTurn = false, passFailRound = -1;
async function passTurnIfNoAction() {
  if (passingTurn || bossActing || squad.phase !== 'battle' || huntState?.hunt?.status !== 'active') return;
  const round = huntState.round || 0;
  if (round === passFailRound || !noAction(huntState.roster || [], [...squad.sel], round)) return;
  passingTurn = true; bossActing = true; lockArena(true);
  ftTurn(NO_ACTION); showBossTurn(NO_ACTION);
  await new Promise((done) => setTimeout(done, PACE.afterHit));
  let r; try { r = await apiPost('/api/hunt/pass', {}); } catch { r = null; }
  if (!r || !r.ok || !r.boss_action) {
    passFailRound = round; passingTurn = false; bossActing = false; lockArena(false); ftTurn();
    if (r?.error === 'squad_down' || r?.error === 'hunt_over' || r?.error === 'no active hunt') refreshHuntState();
    return;
  }
  showBossTurn();
  setTimeout(() => resolveBossTurn(r.boss_action), 320);
  setTimeout(() => { passingTurn = false; bossActing = false; lockArena(false); ftTurn(); refreshHuntState(); }, PACE.bossHold);
}

// A brief "Boss's turn" banner — the player learns the boss is acting, never what is coming.
function showBossTurn(text) {
  const arena = document.querySelector('.hunt-arena') || document.querySelector('.main-body.hunt');
  if (!arena) return;
  const b = document.createElement('div');
  b.className = 'boss-turn-banner';
  b.textContent = text || "⚔ Boss's Turn";
  arena.appendChild(b);
  setTimeout(() => b.remove(), 1250);
}

// Resolve the boss action drawn on the server (a surprise from its pool). Each kind reads
// distinctly: Strike/Slam deal damage, Enrage buffs the boss, Curse debuffs the attacker,
// Stunned means a support locked the boss out of its turn.
function resolveBossTurn(act) {
  const bp = bossPoint();
  const bx = bp.x, by = bp.br ? bp.br.top + bp.br.height * 0.5 : 120;
  // Sync any card hp/downed changes the server reported, without a false damage pop.
  const syncTargets = (recoil, stagger) => (act.targets || []).forEach((tg, i) => {
    const cnode = squadNode(tg.card_id);
    if (!cnode) return;
    setTimeout(() => {
      if (recoil && tg.dmg > 0) recoilCard(cnode, tg.dmg);
      setCardHp(cnode, tg.hp, tg.max_hp);
      if (tg.downed) markDowned(cnode);
    }, stagger ? i * 80 : 0);
  });
  if (act.kind === 'stunned') { // a support stun robbed the boss of its turn
    bossHandle?.stun();
    bossHandle?.bossAct?.('stunned');
    calloutAt(bx, by - 18, 'STUNNED', '#ffe23e');
    bossGlyph('✦', '#ffe23e');
    SFX.playBoss('stunned');
    return;
  }
  if (act.kind === 'enrage') { // the boss roars — harder hits for the next rounds
    bossHandle?.enrage();
    bossHandle?.bossAct?.('enrage');
    screenShake();
    calloutAt(bx, by - 18, 'ENRAGE!', '#ff5a3c');
    bossGlyph('🔥', '#ff3a10');
    SFX.playBoss('enrage'); bossGrowl(0.6);
    return;
  }
  if (act.kind === 'charging') { // the Cataclysm is coming next round
    bossHandle?.bossAct?.('charging');
    calloutAt(bx, by - 18, 'CHARGING…', '#ff9a3c');
    bossGlyph('⚠', '#ff9a3c');
    SFX.playBoss('enrage'); bossGrowl(0.5);
    return;
  }
  if (act.kind === 'regenerate') { // the boss heals
    bossHandle?.bossAct?.('regenerate');
    calloutAt(bx, by - 18, 'REGENERATE', '#5be38a');
    bossGlyph('✚', '#5be38a');
    SFX.playBoss('curse');
    return;
  }
  if (act.kind === 'curse') { // a hex sinks onto the attacker — it hits softer
    bossHandle?.bossAct?.('curse');
    calloutAt(bx, by - 18, 'CURSE!', '#b060ff');
    curseMark(squadNode((act.targets || [])[0]?.card_id));
    SFX.playBoss('curse'); bossGrowl(0.5);
    return;
  }
  // strike / slam / cataclysm / drain / stun — real damage.
  const aoe = act.kind === 'slam' || act.kind === 'cataclysm';
  bossHandle?.counter();
  bossHandle?.bossAct?.(act.kind);
  screenShake();
  const WORD = { slam: 'SLAM!', cataclysm: 'CATACLYSM!', drain: 'DRAIN!', stun: 'STUN!' };
  calloutAt(bx, by - 18, WORD[act.kind] || 'STRIKE!', act.kind === 'drain' ? '#5be38a' : act.kind === 'stun' ? '#ffe23e' : '#ff6a5a');
  if (aoe) setTimeout(() => screenShake(), 120);
  if (act.kind === 'cataclysm') setTimeout(() => screenShake(), 260);
  if (act.kind === 'stun') { const n = squadNode((act.targets || [])[0]?.card_id); if (n) n.classList.add('stunned'); }
  syncTargets(true, aoe);
  SFX.playBoss(act.kind === 'cataclysm' ? 'slam' : (act.kind === 'drain' || act.kind === 'stun') ? 'strike' : act.kind); bossGrowl(0.6);
}

async function openHuntBoard() {
  if (huntV3()) { openLeaderboardWindow('hunt'); return; }   // v3 (UI-66, D-44): the Hunt tab of the one Leaderboard window
  const b = el('board');
  b.className = 'open';
  b.innerHTML =
    `<div class="board-card">
      <div class="board-head"><span>🏆 Hunt Standings</span><button class="board-close" id="boardClose">✕</button></div>
      <div class="board-list" id="boardList"><div class="loading">Loading…</div></div>
    </div>`;
  el('boardClose').addEventListener('click', closeBoard);
  b.onclick = (e) => { if (e.target === b) closeBoard(); }; // #board stays in the page: one handler, not one more per open
  try {
    const d = await api('/api/hunt/leaderboard');
    const rows = (d.leaders || []).map((p, i) => {
      const meCls = p.player_id === d.me ? ' me' : '';
      const rank = ['🥇', '🥈', '🥉'][i] || `${i + 1}`;
      return `<div class="board-row${meCls}"><span class="board-rank">${rank}</span><span class="board-name">${nameBadge(p.player_id, p.username)}</span><span class="board-cp">⚔️ ${p.damage}</span></div>`;
    }).join('');
    el('boardList').innerHTML = rows || '<p class="empty">No damage dealt yet.</p>';
  } catch {
    el('boardList').innerHTML = '<p class="empty">Could not load standings.</p>';
  }
}

// ---- In-app notifications (the bell) ---------------------------------------
function updateNotifBadge(n) {
  const btn = el('bellBtn');
  if (!btn) return;
  let b = btn.querySelector('.navbadge');
  if (n > 0) { if (!b) { b = document.createElement('span'); b.className = 'navbadge'; btn.appendChild(b); } b.textContent = n; }
  else if (b) b.remove();
}
// The poll asks only for the number (/api/notifications/count); the bell loads the full list when it opens.
// An error answer keeps the badge as it is (it reset the badge to 0).
async function refreshNotifBadge() { try { const d = await api('/api/notifications/count'); if (Number.isFinite(d?.unread)) updateNotifBadge(d.unread); } catch { /* ignore */ } }

function updateTradeBadge(n) {
  document.querySelector('#dock .dk[data-view="trading"]')?.classList.toggle('live', n > 0);
}
async function refreshTradeBadge() { try { const d = await api('/api/trades'); updateTradeBadge(tradeActions(d)); if (currentView === 'trading') liveTrades(d); } catch { /* ignore */ } } // the first call runs before the v2 shell exists

// ---- 3D card viewer (ported from the public gallery) -----------------------
// DRAG to pivot, CLICK to flip, and the foil SHINES as you tilt it.
let rx = 0, ry = 0, hoverX = 0, hoverY = 0;
let dragging = false, lx = 0, ly = 0, moved = false;
const LEAN = 16;

function applyView() {
  const card3d = el('card3d');
  const ex = rx + hoverX;
  const ey = ry + hoverY;
  card3d.style.transform = `rotateX(${ex}deg) rotateY(${ey}deg)`;
  const y = (((ey % 360) + 360) % 360);
  const showingBack = y > 90 && y < 270;
  document.querySelector('.card3d .front').style.opacity = showingBack ? '0' : '1';
  document.querySelector('.card3d .back').style.opacity = showingBack ? '1' : '0';
  const dev = y > 180 ? y - 360 : y;
  const nx = Math.max(-1, Math.min(1, dev / 45));
  const ny = Math.max(-1, Math.min(1, ex / 45));
  card3d.style.setProperty('--hx', (50 + nx * 55) + '%');
  card3d.style.setProperty('--hy', (50 + ny * 55) + '%');
  card3d.style.setProperty('--gx', (50 + nx * 45) + '%');
  card3d.style.setProperty('--gy', (50 - ny * 45) + '%');
  const mag = Math.min(1, Math.hypot(nx, ny));
  card3d.style.setProperty('--holo-opacity', (0.16 + mag * 0.6).toFixed(3));
}

// You only see full art of cards you OWN. Unowned cards (gallery-locked, or any
// card opened from the community feed) show a blurred, greyed front with the
// flavor text hidden — you can tell the art is cool, but not make it out.
// Cards from the Hunt squad, the feed, or a pack reveal come from other endpoints
// and miss fields (next_cost, quantity, ...). Fill ONLY the missing ones from the
// member's collection, so the Ascend line never shows "undefined".
const VIEWER_FILL = ['next_cost', 'can_ascend', 'quantity', 'ascension', 'power', 'lore', 'artist', 'season', 'event', 'subject', 'subject_id', 'effect', 'tags', 'ability'];
function withOwned(card) {
  const own = (cache.collection?.cards || []).find((c) => c.id === card?.id);
  if (!own) return card;
  const out = { ...card };
  for (const k of VIEWER_FILL) if (out[k] === undefined && own[k] !== undefined) out[k] = own[k];
  return out;
}

// The viewer arrows (Nathan, 2026-10-01): opts.list = the cards to step through in order,
// opts.onStep(card) keeps the screen behind in step. No list = no arrows.
let viewerNav = null;
function stepViewer(d) {
  if (!viewerNav) return;
  const n = viewerNav.list[viewerNav.i + d];
  if (!n) return;
  openViewer(n, viewerNav.opts);
  viewerNav?.opts.onStep?.(n);
}
function openViewer(card, opts = {}) {
  // v3: the viewer opens above the window that asked for it (the Card picker, the boss window): same layer, last in
  // the page (Nathan 2026-10-08: the card details opened under the squad picker)
  if (document.body.classList.contains('ui-v3') && el('viewer') && el('viewer') !== document.body.lastElementChild) document.body.appendChild(el('viewer'));
  if (document.body.classList.contains('ui-v3')) styleViewerButtons(el('viewer'));   // UI-09: the library IconButton look (src/ui3/viewer.js)
  const list = Array.isArray(opts.list) ? opts.list : [];
  const i = list.findIndex((x) => String(x.id) === String(card.id));
  viewerNav = list.length > 1 && i >= 0 ? { list, i, opts } : null;
  el('viewer-prev').classList.toggle('hidden', !viewerNav);
  el('viewer-next').classList.toggle('hidden', !viewerNav);
  el('viewer-prev').disabled = !viewerNav || i <= 0;
  el('viewer-next').disabled = !viewerNav || i >= list.length - 1;
  card = withOwned(card);
  // opts.raid = the Hunt numbers; opts.squad = any other squad picker (the Dungeon, later the Arena).
  // Both show the ability, the effect, and the tags next to the card (Nathan, 2026-10-03).
  const info = !!(opts.raid || opts.squad);
  el('viewer').classList.toggle('card-only', !info);
  el('viewer').classList.toggle('raid-info', info);
  if (opts.raid) fillRaidInfo(card); else fillSquadInfo(opts.squad ? card : null);
  SFX.play('click'); // opening a card
  const locked = !!card.locked;
  el('v-front').src = card.image_url || '';
  el('v-back').src = cardBack;
  el('v-subject').textContent = card.subject || '';
  el('v-name').textContent = card.name || '';
  const badge = el('v-badge');
  badge.textContent = RARITY_LABEL[card.rarity] || card.rarity;
  badge.className = 'badge ' + card.rarity;
  el('v-season').textContent = card.season || 'Season 1';
  el('v-event').textContent = card.event || '';
  el('v-event-row').classList.toggle('hidden', !card.event);
  el('v-rarity').textContent = RARITY_LABEL[card.rarity] || card.rarity;
  el('v-lore').textContent = locked ? '' : (card.lore ? `“${card.lore}”` : '');
  el('v-artist').textContent = locked ? 'Not in your collection yet' : (card.artist ? `Art by ${card.artist}` : '');
  fillViewerAbility(card.ability);
  fillViewerTags(card.tags);
  fillViewerEffect(card);
  if (opts.v2) fillViewerV2(opts.v2);   // combat v2 (UI-08, D-212b): the role and the active of a v2 fight card
  el('card3d').classList.toggle('locked', locked);
  el('card3d').classList.toggle('holo-on', !locked && card.rarity !== 'normal'); // normal = no foil; locked = hidden
  renderAscension(card);
  rx = 0; ry = 0; hoverX = 0; hoverY = 0; applyView();
  el('viewer').classList.remove('hidden');
  fitViewer(el('viewer'));   // v3: the card and its info fit the safe frame (viewer-fit.js)
  watchViewerFit();
  enableGyro();
}

// The squad numbers of a card outside the Hunt: role, power, HP, squad points, element.
function fillSquadInfo(c) {
  const box = el('v-raid');
  if (!box) return;
  if (!c) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const support = !ATTACKER_TYPES.includes(c.type);
  const elem = cardElement(c.tags);
  const look = elem ? ELEMENTS[elem] : null;
  const stat = (v, k) => `<div class="vr-stat"><b>${v}</b><span>${k}</span></div>`;
  box.innerHTML = `<div class="vr-head"><span class="vr-role ${support ? 'sup' : 'atk'}">${support ? '🛡 Support' : '⚔ Attacker'}</span></div>
    <div class="vr-stats">
      ${stat(support || c.cp == null ? '—' : `⚡ ${c.cp}`, 'Power')}
      ${stat(c.hp ?? '—', 'HP')}
      ${stat(c.cost != null ? `${c.cost} pt${c.cost === 1 ? '' : 's'}` : '—', 'Squad cost')}
      ${stat(look ? `${look.glyph} ${look.name}` : '—', 'Element')}
    </div>`;
  box.classList.remove('hidden');
}

// The raid numbers of a squad card: the same values the fight uses (the crit chance and the HP from /api/hunt: SQL
// combat_crit_chance and card_combat; F-3: no crit number in the Activity).
function fillRaidInfo(c) {
  const box = el('v-raid');
  if (!box) return;
  if (!c) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const support = !ATTACKER_TYPES.includes(c.type);
  const elem = cardElement(c.tags);
  const look = elem ? ELEMENTS[elem] : null;
  const max = c.max_hp || 0;
  const hp = c.hp ?? max;
  const round = huntState?.round || 0;
  const cd = support && (c.cdReady || 0) > round ? c.cdReady - round : 0;
  const stat = (v, k, cls = '') => `<div class="vr-stat ${cls}"><b>${v}</b><span>${k}</span></div>`;
  box.innerHTML = `<div class="vr-head"><span class="vr-role ${support ? 'sup' : 'atk'}">${support ? '🛡 Support' : '⚔ Attacker'}</span>
      ${c.matches && !support ? '<span class="vr-weak">×1.5 WEAKNESS</span>' : ''}${c.downed ? '<span class="vr-down">DOWNED</span>' : ''}</div>
    <div class="vr-stats">
      ${stat(support ? '—' : `⚡ ${c.power ?? 0}`, 'Power')}
      ${stat(max ? `${hp}/${max}` : '—', 'HP', max && hp / max < 0.35 ? 'low' : '')}
      ${stat(support || c.crit == null ? '—' : `${Math.round(c.crit * 100)}%`, 'Crit')}
      ${stat(look ? `${look.glyph} ${look.name}` : '—', 'Element')}
    </div>
    ${max ? `<i class="vr-hpbar"><i style="width:${Math.max(0, Math.round((100 * hp) / max))}%"></i></i>` : ''}
    ${c.shield > 0 ? `<div class="vr-note">🛡 Shield ${c.shield}</div>` : ''}
    ${cd ? `<div class="vr-note">⏳ Ready in ${cd} round${cd === 1 ? '' : 's'}</div>` : ''}`;
  box.classList.remove('hidden');
}

// UI-08 combat v2 (D-212b, Nathan 2026-11-04): the card info of a v2 fight card shows its role (icon, name, what it does) and its v2 active
// (name, charge, the text when the server sends it) in place of the v1 ability. v2 = ui-v2-gauntlet2.js v2InfoOf.
function fillViewerV2(v2) {
  fillViewerAbility(v2.ability);
  el('v-ability').classList.add('is-v2');   // sentence case: "Finisher · Attacker active · Charge 1 of 2"
  const box = el('v-raid');
  if (!box) return;
  box.querySelector('.g2-vrole')?.remove();
  if (v2.roleLabel) box.insertAdjacentHTML('afterbegin', `<div class="g2-vrole"><span class="g2-role ${v2.cls === 'support' ? 'is-sup' : 'is-att'}">${v2.roleIcon || ''}</span><span><b>${esc(v2.roleLabel)}</b><small>${esc(v2.purpose || '')}</small></span></div>`);
  // the fight numbers of the v2 card (its v2 max HP and power), not the v1 card numbers
  box.querySelectorAll('.vr-stat').forEach((st) => { const k = st.querySelector('span')?.textContent, b = st.querySelector('b'); if (!b) return; if (k === 'HP' && v2.maxHp != null) b.textContent = String(v2.maxHp); });
  box.classList.remove('hidden');
}

// The Ability section of the card viewer (name, plain-words effect, meta).
function fillViewerAbility(ab) {
  const box = el('v-ability');
  box.classList.remove('is-v2');   // the v1 meta words are capitalized (style.css); a v2 card sets is-v2 (sentence case)
  if (!ab || !ab.name) { box.classList.add('hidden'); return; }
  el('v-ability-name').textContent = ab.name;
  el('v-ability-desc').textContent = ab.desc || '';
  const meta = [];
  if (ab.kind) meta.push(ab.kind);
  if (ab.effect) meta.push(ab.effect);
  if (ab.target) meta.push(`target: ${ab.target}`);
  if (ab.cooldown != null && ab.cooldown !== '') meta.push(`cooldown: ${ab.cooldown}`);
  el('v-ability-meta').textContent = meta.join(' · ');
  box.classList.remove('hidden');
}

// The Tags section of the card viewer. Element shows first as a highlighted chip,
// then the facets (Game, Type, Class, Kinds). The dominant element word is hidden
// from Kinds so it is not shown twice.
const GAME_LABELS = { smash: 'Super Smash Bros', pokemon: 'Pokemon', minecraft: 'Minecraft', party: 'Party Games', meme: 'Memes', community: 'Community' };
const V_TAG_FACETS = [['origin', 'Game'], ['type', 'Type'], ['class', 'Class'], ['traits', 'Kinds']];
function fillViewerTags(tags) {
  const box = el('v-tags');
  if (!tags) { box.classList.add('hidden'); return; }
  const elem = cardElement(tags);
  const rows = [];
  if (elem) {
    const lk = ELEMENTS[elem];
    rows.push(`<div class="v-tag-row"><span class="v-tag-facet">Element</span><span class="v-tag-chips"><span class="v-chip elem" style="--el:${lk.color}">${lk.glyph} ${lk.name}</span></span></div>`);
  }
  for (const [f, label] of V_TAG_FACETS) {
    let vals = Array.isArray(tags[f]) ? tags[f] : (tags[f] ? [tags[f]] : []);
    if (f === 'traits' && elem) vals = vals.filter((v) => String(v).toLowerCase() !== elem);
    if (f === 'origin') vals = vals.map((v) => GAME_LABELS[v] || v);
    if (!vals.length) continue;
    rows.push(`<div class="v-tag-row"><span class="v-tag-facet">${label}</span><span class="v-tag-chips">${vals.map((v) => `<span class="v-chip">${esc(v)}</span>`).join('')}</span></div>`);
  }
  if (!rows.length) { box.classList.add('hidden'); return; }
  el('v-tag-rows').innerHTML = rows.join('');
  box.classList.remove('hidden');
}

function closeViewer() { el('viewer').classList.add('hidden'); el('viewer').querySelector('.asc-spend')?.remove(); }

// Ascension panel in the viewer — only for owned collection cards with the flag on.
function renderAscension(card) {
  const box = el('v-asc');
  const show = features.ascension && !card.locked && typeof card.ascension === 'number';
  box.classList.toggle('hidden', !show);
  const c3 = el('card3d');
  c3.className = c3.className.replace(/\b(asc-\d|atier-\d|asc-pop)\b/g, '').replace(/\s+/g, ' ').trim();
  setFlair(c3.querySelector('.front'), show ? card.ascension : 0); // the border, the star-gems, the crown
  if (!show) return;
  const a = card.ascension || 0;
  el('v-stars').textContent = '★'.repeat(a) + '☆'.repeat(5 - a);
  el('v-power').textContent = `Power ${card.power}`;
  if (a > 0) c3.classList.add(`atier-${a}`); // the viewer card wears its tier ring + glow
  const btn = el('v-ascend');
  const note = el('v-asc-note');
  if (a >= 5) {
    btn.classList.add('hidden');
    note.textContent = 'Max ascension ★5';
    return;
  }
  if (card.next_cost == null) { btn.classList.add('hidden'); note.textContent = 'Event cards do not ascend.'; return; }
  btn.classList.remove('hidden');
  btn.textContent = `Ascend to ★${a + 1} · uses ${card.next_cost}`;
  btn.disabled = !card.can_ascend;
  const spare = Math.max(0, (card.quantity || 0) - 1);
  note.textContent = card.can_ascend
    ? `${spare} spare duplicate${spare === 1 ? '' : 's'} — ${spare - card.next_cost} left after`
    : spare >= card.next_cost ? 'A copy is in a trade, an auction or a bid. Ascending keeps 1 free copy.'
    : `Need ${card.next_cost} spare duplicate${card.next_cost === 1 ? '' : 's'} (you have ${spare})`;
  btn.onclick = () => ascendCard(card);
}

async function ascendCard(card) {
  const btn = el('v-ascend');
  const note = el('v-asc-note');
  btn.disabled = true;
  try {
    const r = await apiPost('/api/ascend', { cardId: card.id });
    if (!r || !r.ok) {
      note.textContent = r?.error === 'need_more' ? `Need ${r.need - r.have} more duplicate(s)` : r?.error === 'held' ? 'A copy is in a trade, an auction or a bid. Ascending keeps 1 free copy.' : r?.error === 'no_ascend' ? 'Event cards do not ascend.' : (r?.error || 'Could not ascend');
      btn.disabled = false;
      return;
    }
    card.ascension = r.ascension; card.quantity = r.quantity; card.power = r.power; card.next_cost = r.next_cost;
    card.can_ascend = r.next_cost != null && r.quantity >= 1 + r.next_cost;
    await refreshOwned();
    renderAscension(card);
    playAscend(r.ascension); // celebrate reaching the new tier on the card viewer
  } catch {
    note.textContent = 'Could not ascend';
    btn.disabled = false;
  }
}

// The five ascension tiers and their celebration colors (match the baked flair).
const ASC_TIERS = {
  1: { name: 'Normal', c1: '#e6edf6', c2: '#aab6c4' },
  2: { name: 'Bronze', c1: '#ffbe6e', c2: '#b5642a' },
  3: { name: 'Silver', c1: '#eef4fb', c2: '#93a1af' },
  4: { name: 'Gold', c1: '#ffe08a', c2: '#d9a016' },
  5: { name: 'Prestige', c1: '#ffd23e', c2: '#b45ad8' },
};

// Celebration on the Card Viewer when a card ascends to a new tier: a tier-colored
// flash + expanding rings + a shower of particles + the tier name, and a bright
// power-up pulse on the card. The card also takes on its persistent tier ring.
function playAscend(tier) {
  const stage = el('viewer-stage');
  if (!stage) return;
  const info = ASC_TIERS[tier] || ASC_TIERS[1];
  stage.style.setProperty('--c1', info.c1);
  stage.style.setProperty('--c2', info.c2);
  const card = el('card3d');
  card.classList.remove('asc-pop'); void card.offsetWidth; card.classList.add('asc-pop');
  const fx = document.createElement('div');
  fx.className = 'asc-fx';
  fx.innerHTML = `<div class="asc-flash"></div><div class="asc-ring"></div><div class="asc-ring d2"></div><div class="asc-label">${document.body.classList.contains('ui-v3') ? `★${tier}` : `${'★'.repeat(tier)} ${info.name}`}</div>`;   // D-157: v3 shows the star level, not a tier name
  stage.appendChild(fx);
  const r = stage.getBoundingClientRect();
  const cx = r.width / 2, cy = r.height / 2;
  for (let i = 0; i < 22; i += 1) {
    const p = document.createElement('div');
    p.className = 'asc-particle';
    const ang = Math.random() * Math.PI * 2;
    const dist = 70 + Math.random() * 140;
    p.style.left = `${cx}px`; p.style.top = `${cy}px`;
    p.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
    p.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
    p.style.animationDelay = `${(Math.random() * 0.25).toFixed(2)}s`;
    stage.appendChild(p);
    setTimeout(() => p.remove(), 1300);
  }
  SFX?.play?.('rare');
  setTimeout(() => { card.classList.remove('asc-pop'); fx.remove(); }, 1900);
}

// v2: the card opens in the viewer as it was, then it ascends there: the celebration plays
// and the card takes its new tier frame at the flash.
// With the stat points on, the new points are offered after the celebration: the button
// closes the viewer, and the card panel shows the points to spend.
function celebrateAscend(before, after, points) {
  openViewer(before);
  setTimeout(() => {
    if (el('viewer').classList.contains('hidden')) return;
    renderAscension(withOwned(after));
    playAscend(after.ascension);
    if (!points) return;
    setTimeout(() => {
      if (el('viewer').classList.contains('hidden')) return;
      const b = document.createElement('button');
      b.className = document.body.classList.contains('ui-v3') ? spendClasses : 'v2-btn gold asc-spend';   // UI-10: the primary Button in v3
      b.textContent = 'Spend points';
      b.addEventListener('click', closeViewer);
      el('viewer').appendChild(b);
    }, 1700);
  }, 450);
}

function initViewer() {
  const stage = el('viewer-stage');
  stage.addEventListener('dragstart', (e) => e.preventDefault());
  stage.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    dragging = true; moved = false; lx = e.clientX; ly = e.clientY;
    hoverX = 0; hoverY = 0;
    el('card3d').classList.add('dragging');
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (dragging) {
      const dx = e.clientX - lx, dy = e.clientY - ly;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      ry += dx * 0.6;
      rx = Math.max(-80, Math.min(80, rx - dy * 0.6));
      lx = e.clientX; ly = e.clientY;
      applyView();
    } else {
      const r = stage.getBoundingClientRect();
      hoverX = -(((e.clientY - r.top) / r.height) - 0.5) * 2 * LEAN;
      hoverY = (((e.clientX - r.left) / r.width) - 0.5) * 2 * LEAN;
      applyView();
    }
  });
  stage.addEventListener('pointerup', () => {
    dragging = false;
    el('card3d').classList.remove('dragging');
    if (!moved) { ry += 180; applyView(); SFX.play('flip'); } // a click (no drag) flips the card
  });
  stage.addEventListener('pointerleave', () => { hoverX = 0; hoverY = 0; applyView(); });

  el('viewer-close').onclick = closeViewer;
  el('viewer-prev').onclick = () => stepViewer(-1);
  el('viewer-next').onclick = () => stepViewer(1);
  el('viewer').addEventListener('click', (e) => { if (e.target === el('viewer')) closeViewer(); });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !el('viewer').classList.contains('hidden')) { stepViewer(e.key === 'ArrowLeft' ? -1 : 1); return; }
    if (e.key !== 'Escape') return;
    if (!el('bossModal').classList.contains('hidden')) closeBossModal();
    else if (!el('viewer').classList.contains('hidden')) { closeViewer(); e.u3Done = true; }   // a v3 window under it keeps open (card-picker.js)
    else if (!el('stage').classList.contains('hidden')) { if ((revealItems.length && flippedCount >= revealItems.length) || el('stage').classList.contains('is-out')) endReveal(); } // locked until all revealed (v3: until the cards are out, when the close button shows)
    else if (!el('board').classList.contains('hidden')) closeBoard();
  });

  // Reveal cards: a face-down card flips on tap; a revealed card opens the viewer.
  // NOTE: the reveal is LOCKED until every card is flipped — no backdrop close, no
  // Back button; the Done button (and Escape) only work once all are revealed.
  el('stage').addEventListener('click', (e) => {
    const fc = e.target.closest?.('.fc[data-idx]');
    if (!fc) return;
    const it = revealItems[Number(fc.dataset.idx)];
    if (!it) return;
    if (fc.classList.contains('flipped')) openViewer(it);
    else flipCard(fc, it);
  });
}

// Phone gyroscope: tilt the device to lean the card (the "hold a real foil" feel).
let gyroOn = false;
function onOrient(e) {
  if (e.gamma == null && e.beta == null) return;
  if (dragging) return;
  hoverY = Math.max(-LEAN, Math.min(LEAN, e.gamma || 0));
  hoverX = Math.max(-LEAN, Math.min(LEAN, (e.beta || 0) - 40));
  applyView();
}
function enableGyro() {
  if (gyroOn) return;
  const DOE = window.DeviceOrientationEvent;
  if (!DOE) return;
  if (typeof DOE.requestPermission === 'function') {
    DOE.requestPermission().then((s) => { if (s === 'granted') { window.addEventListener('deviceorientation', onOrient); gyroOn = true; } }).catch(() => {});
  } else {
    window.addEventListener('deviceorientation', onOrient); gyroOn = true;
  }
}

initViewer();
main().catch((e) => {
  console.error(e);
  if (ldr3) { ldr3.send({ type: 'fail' }); setStatus('Something went wrong'); return; } // UI-56: no raw error text (10.6); the button is in the loader block
  loaderMsg('Something went wrong: ' + (e?.message || e));
  // A dead end is worse than a retry: the button reloads the Activity (the URL keeps the SDK params).
  const m = el('loaderMsg');
  if (m && !el('ldrRetry')) {
    m.insertAdjacentHTML('afterend', '<button id="ldrRetry" class="ldr-retry">Try again</button>');
    el('ldrRetry').addEventListener('click', () => location.reload());
  }
  setStatus('Something went wrong: ' + (e?.message || e));
});
