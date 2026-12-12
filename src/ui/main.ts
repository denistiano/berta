import "./styles.css";
import menuJson from "../../menu/menu.json";
import modelJson from "../../model/nlu.json";
import { createBerta, toOrderJSON, renderTicket as ticketText, type Lang, type Line, type Menu, type MenuItem } from "../nlu/index";
import type { ModelFile } from "../nlu/model";
import type { Parse } from "../nlu/parser";
import { t, EXAMPLES } from "./i18n";
import { VoiceController, type VoiceState, type EnginePref, type Engine } from "../voice/controller";
import { AsrFixer, isHallucination } from "../voice/asrFix";
import { WHISPER_MODELS, type WhisperModelId } from "../voice/whisperModels";
import { WhisperClient } from "../voice/whisper";

const menu = menuJson as unknown as Menu;
const model = modelJson as unknown as ModelFile;
const berta = createBerta(menu, model);
const cat = berta.catalog;
const session = berta.session();
const asrFix = new AsrFixer(menu);

interface Msg { role: "user" | "bot"; text: string; reply?: { bg: string; en: string }; chips?: string[]; act?: string }
const state = {
  lang: (localStorage.getItem("berta.lang") as Lang) || "bg",
  tab: "talk" as "menu" | "talk" | "order",
  category: "all",
  query: "",
  messages: [] as Msg[],
  interim: "",
  settingsOpen: false,
  modelCached: false,
  editing: null as string | null,
  ticketOpen: false,
  ticketView: "ticket" as "ticket" | "json",
  ticketNo: Number(localStorage.getItem("berta.ticketNo") || "1"),
  table: localStorage.getItem("berta.table") || "4",
};

// restore an unfinished order
try {
  const saved = JSON.parse(localStorage.getItem("berta.order") || "null");
  if (saved && Array.isArray(saved.lines)) session.order = saved;
} catch { /* ignore */ }
const persist = () => { localStorage.setItem("berta.order", JSON.stringify(session.order)); localStorage.setItem("berta.lang", state.lang); };

const voice = new VoiceController({
  onState: (v) => onVoiceState(v),
  onText: (alts, engine) => onVoiceText(alts, engine),
}, {
  engine: (localStorage.getItem("berta.engine") as EnginePref) || "auto",
  model: (localStorage.getItem("berta.whisperModel") as WhisperModelId) || "small",
});
(window as any).__bertaVoice = voice; // handy for debugging / e2e tests

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (x: number) => x.toFixed(2).replace(".", state.lang === "bg" ? "," : ".") + " €";
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

function itemName(it: MenuItem) { return it[state.lang]; }
function otherName(it: MenuItem) { return it[state.lang === "bg" ? "en" : "bg"]; }

// ---------------- shell ----------------
function shell() {
  const L = state.lang;
  document.documentElement.lang = L;
  document.title = "Berta — " + t("tagline", L);
  $("#app").innerHTML =
    '<header class="top">' +
      '<div class="brand"><div class="logo" aria-hidden="true">' + logoSvg() + '</div><div><div class="brand-name">Berta</div><div class="brand-sub">' + esc(L === "bg" ? menu.restaurant.name : menu.restaurant.nameEn) + ' · ' + t("tagline", L) + '</div></div></div>' +
      '<div class="top-right">' +
        '<label class="table-pill">' + t("table", L) + ' <input id="table" inputmode="numeric" maxlength="3" value="' + esc(state.table) + '" aria-label="' + t("table", L) + '"></label>' +
        '<span class="model-pill" title="' + esc(JSON.stringify(model.metrics)) + '">● ' + t("model", L) + ' · ' + Math.round(JSON.stringify(model).length / 1024) + ' KB</span>' +
        '<div class="lang" role="group" aria-label="Language"><button data-action="lang" data-lang="bg" class="' + (L === "bg" ? "on" : "") + '">БГ</button><button data-action="lang" data-lang="en" class="' + (L === "en" ? "on" : "") + '">EN</button></div>' +
      '</div>' +
    '</header>' +
    '<main class="grid" data-tab="' + state.tab + '">' +
      '<section class="pane pane-menu" aria-label="' + t("menu", L) + '"><div id="menu"></div></section>' +
      '<section class="pane pane-talk" aria-label="' + t("talk", L) + '"><div id="talk"></div></section>' +
      '<section class="pane pane-order" aria-label="' + t("order", L) + '"><div id="order"></div></section>' +
    '</main>' +
    '<nav class="tabs" id="tabs"></nav>' +
    '<div id="ticket" class="modal" hidden></div>' +
    '<div id="toast" class="toast" hidden></div>';
  renderMenu(); renderTalk(); renderOrder(); renderTabs(); renderTicket();
}

function logoSvg() {
  return '<svg viewBox="0 0 40 40" width="40" height="40"><rect width="40" height="40" rx="12" fill="#c8442b"/><path d="M11 22c0-6 4-10 9-10s9 4 9 10" stroke="#fff6ea" stroke-width="3" fill="none" stroke-linecap="round"/><rect x="9" y="24" width="22" height="4" rx="2" fill="#fff6ea"/><path d="M14 31h12" stroke="#fff6ea" stroke-width="3" stroke-linecap="round"/><circle cx="20" cy="9" r="2" fill="#fff6ea"/></svg>';
}

// ---------------- menu ----------------
function renderMenu() {
  const L = state.lang;
  const q = state.query.trim().toLowerCase();
  const items = menu.items.filter((it) => (state.category === "all" || it.cat === state.category) && (!q || [it.bg, it.en, ...it.aliases.bg, ...it.aliases.en].some((n) => n.toLowerCase().includes(q))));
  let html = '<div class="pane-head"><h2>' + t("menu", L) + '</h2></div>' +
    '<div class="search"><input id="q" type="search" placeholder="' + t("search", L) + '" value="' + esc(state.query) + '"></div>' +
    '<div class="cats">' + [["all", "✦", t("all", L)], ...menu.categories.map((c) => [c.id, c.icon, c[L]])].map(([id, icon, name]) => '<button class="cat ' + (state.category === id ? "on" : "") + '" data-action="cat" data-cat="' + id + '"><span>' + icon + '</span>' + esc(name) + '</button>').join("") + '</div>' +
    '<div class="menu-list">';
  let lastCat = "";
  for (const it of items) {
    if (it.cat !== lastCat) { const c = menu.categories.find((x) => x.id === it.cat)!; html += '<h3 class="menu-cat">' + c.icon + " " + esc(c[L]) + '</h3>'; lastCat = it.cat; }
    const tags = (it.tags.includes("vegetarian") ? '<span class="tag veg" title="' + t("veg", L) + '">🌱</span>' : "") + (it.tags.includes("nuts") ? '<span class="tag nut" title="' + t("nuts", L) + '">🥜</span>' : "");
    const sizes = it.sizes?.length ? it.sizes.map((s) => s.label[L]).join(" / ") : it.variants?.length ? it.variants.map((v) => v[L]).join(" · ") : it.components.slice(0, 4).map((c) => cat.ingName(c, L).toLowerCase()).join(", ");
    html += '<button class="dish" data-action="add" data-item="' + it.id + '">' +
      '<div class="dish-main"><div class="dish-name">' + esc(itemName(it)) + tags + '</div><div class="dish-sub">' + esc(otherName(it)) + (sizes ? ' · ' + esc(sizes) : '') + '</div></div>' +
      '<div class="dish-price">' + money(it.price) + '</div><span class="dish-add" aria-hidden="true">+</span></button>';
  }
  html += '</div>';
  $("#menu").innerHTML = html;
}

// ---------------- conversation ----------------
function renderTalk() {
  const L = state.lang;
  const v = voice.state;
  const supported = !!navigator.mediaDevices?.getUserMedia || VoiceController.webSpeechAvailable();
  const listening = v.phase === "listening";
  const msgs = [{ role: "bot", text: t("welcome", L) } as Msg, ...state.messages];
  let log = msgs.map((m) => {
    if (m.role === "user") return '<div class="msg user"><div class="bubble">' + esc(m.text) + '</div>' + (m.chips?.length ? '<div class="parsed">' + m.chips.join("") + '</div>' : '') + '</div>';
    const txt = m.reply ? m.reply[L] : m.text;
    return '<div class="msg bot"><div class="avatar">B</div><div class="bubble">' + esc(txt) + '</div></div>';
  }).join("");
  if (v.phase === "transcribing") log += '<div class="msg user interim"><div class="bubble">' + t("transcribing", L) + '<span class="dots"><i></i><i></i><i></i></span></div></div>';
  else if (state.interim) log += '<div class="msg user interim"><div class="bubble">' + esc(state.interim) + '<span class="dots"><i></i><i></i><i></i></span></div></div>';
  $("#talk").innerHTML =
    '<div class="pane-head"><h2>' + t("talk", L) + '</h2><span class="hint">' + (L === "bg" ? "bg-BG" : "en-US") + '</span></div>' +
    '<div class="log" id="log">' + log + '</div>' +
    '<div class="composer">' +
      '<div class="examples"><span>' + t("tryThese", L) + ':</span>' + EXAMPLES[L].map((e) => '<button class="ex" data-action="say" data-text="' + esc(e) + '">' + esc(e) + '</button>').join("") + '</div>' +
      '<div class="mic-row">' +
        '<button id="mic" class="mic ' + (listening ? "live " : "") + (v.phase === "transcribing" ? "busy" : "") + '" data-action="mic" ' + (supported ? "" : "disabled") + ' aria-label="' + t(listening ? "tapToStop" : "tapToTalk", L) + '" style="--lvl:' + levelScale(v.level) + '">' + micSvg() + '</button>' +
        '<div class="mic-label" id="mic-label">' + micLabel(supported) + '</div>' +
        '<button class="gear" data-action="settings" aria-expanded="' + state.settingsOpen + '" title="' + t("voiceSettings", L) + '" aria-label="' + t("voiceSettings", L) + '">⚙</button>' +
      '</div>' +
      (state.settingsOpen ? settingsPanel() : '') +
      '<form id="form" class="input-row"><input id="text" autocomplete="off" placeholder="' + t("placeholder", L) + '"><button class="send" type="submit">' + t("send", L) + ' ↵</button></form>' +
    '</div>';
  const el = $("#log"); el.scrollTop = el.scrollHeight;
}
function levelScale(l: number) { return Math.min(1, Math.sqrt(l) * 4).toFixed(2); }

function engineName(e: Engine) {
  const L = state.lang;
  if (e === "webspeech") return t("engineWeb", L);
  const d = voice.state.device ? " · " + (voice.state.device === "webgpu" ? "WebGPU" : "CPU") : "";
  return "Whisper " + voice.settings.model + d;
}

function micLabel(supported: boolean): string {
  const L = state.lang, v = voice.state;
  let main: string;
  if (!supported) main = '<span class="warn">' + t("noMicApi", L) + '</span>';
  else if (v.phase === "listening") main = '<b>' + t("listening", L) + '</b> <span class="meter"><i style="transform:scaleX(' + levelScale(v.level) + ')"></i></span>';
  else if (v.phase === "transcribing") main = '<b>' + t("transcribing", L) + '</b>';
  else if (v.phase === "starting") main = '<b>' + t("micStarting", L) + '</b>';
  else main = t("tapToTalk", L);
  let sub = '<div class="engine">' + t("engine", L) + ': ' + esc(engineName(v.engine)) + '</div>';
  if (v.modelProgress != null) {
    const mb = v.modelBytes && v.modelBytes.total ? ' · ' + Math.round(v.modelBytes.loaded / 1e6) + ' / ' + Math.round(v.modelBytes.total / 1e6) + ' MB' : '';
    sub += '<div class="dl"><span>' + t(v.modelBytes && v.modelBytes.total && v.modelBytes.loaded >= v.modelBytes.total ? "modelInit" : "modelDownloading", L) + mb + '</span><div class="bar"><i style="width:' + Math.round((v.modelProgress || 0) * 100) + '%"></i></div></div>';
  }
  if (v.notice === "fallback") sub += '<div class="note-ok">' + t("fallbackNotice", L) + '</div>';
  if (v.error) sub += '<div class="warn" role="alert">' + esc(errorText(v.error.code, v.error.detail)) + '</div>';
  return main + sub;
}

function errorText(code: string, detail?: string) {
  const L = state.lang;
  const k = ("err_" + code.replace(/-/g, "_")) as any;
  try { const s = t(k, L); if (s) return s + (code === "engine-failed" || code === "model-failed" ? (detail ? " (" + detail.slice(0, 120) + ")" : "") : ""); } catch { /* fallthrough */ }
  return t("speechError", L) + (detail ? " (" + detail + ")" : "");
}

function settingsPanel() {
  const L = state.lang, s = voice.settings;
  const webOk = VoiceController.webSpeechAvailable();
  const opt = (name: string, val: string, cur: string, label: string, dis = false) =>
    '<label class="opt ' + (dis ? "dis" : "") + '"><input type="radio" name="' + name + '" value="' + val + '" ' + (cur === val ? "checked" : "") + (dis ? " disabled" : "") + '> ' + label + '</label>';
  return '<div class="voice-settings" id="voice-settings">' +
    '<div class="vs-row"><b>' + t("engine", L) + '</b>' +
      opt("engine", "auto", s.engine, t("engineAuto", L)) +
      opt("engine", "whisper", s.engine, t("engineWhisper", L)) +
      opt("engine", "webspeech", s.engine, t("engineWeb", L) + (webOk ? "" : " — " + t("notInBrowser", L)), !webOk) +
    '</div>' +
    '<div class="vs-row"><b>' + t("whisperModel", L) + '</b>' +
      (Object.keys(WHISPER_MODELS) as WhisperModelId[]).map((id) => opt("wmodel", id, s.model, esc(WHISPER_MODELS[id].label[L]))).join("") +
    '</div>' +
    '<div class="vs-row small">' + (voice.state.modelReady ? '✓ ' + t("modelReady", L) + ' (' + esc(engineName("whisper")) + ')' : state.modelCached ? '✓ ' + t("modelCached", L) : t("modelNotYet", L)) +
      (voice.state.modelReady || voice.state.modelProgress != null ? '' : ' <button class="link" data-action="preload">' + t("downloadNow", L) + '</button>') + '</div>' +
    '<div class="vs-row small muted">' + t("voicePrivacy", L) + '</div>' +
  '</div>';
}

function onVoiceState(v: VoiceState) {
  state.interim = v.interim;
  // level-only updates: patch the meter instead of re-rendering the whole pane
  const meter = document.querySelector(".meter i") as HTMLElement | null;
  const btn = document.getElementById("mic");
  const sig = v.phase + "|" + v.engine + "|" + (v.modelProgress == null ? "" : Math.round(v.modelProgress * 200)) + "|" + v.modelReady + "|" + (v.error?.code ?? "") + "|" + v.notice + "|" + v.interim + "|" + v.device;
  if (sig === lastVoiceSig && meter) {
    meter.style.transform = "scaleX(" + levelScale(v.level) + ")";
    btn?.style.setProperty("--lvl", levelScale(v.level));
    return;
  }
  lastVoiceSig = sig;
  renderTalk();
}
let lastVoiceSig = "";

function onVoiceText(alts: string[], engine: Engine) {
  const cleaned = alts.map((a) => asrFix.fix(a)).filter((a) => !isHallucination(a));
  if (!cleaned.length) { voice.state = { ...voice.state, error: { code: "no-speech" } }; renderTalk(); return; }
  if (engine === "whisper") console.info("[berta] whisper:", alts[0], "→", cleaned[0], voice.state.lastMs + " ms");
  submit(bestAlternative(cleaned));
}

function micSvg() {
  return '<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M6 11a6 6 0 0 0 12 0M12 17v4M8.5 21h7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>';
}

function chipsFor(p: Parse): string[] {
  const L = state.lang;
  const out: string[] = ['<span class="chip act">' + esc(p.act) + '</span>'];
  for (const l of p.lines) out.push('<span class="chip item">' + l.qty + "× " + esc(cat.itemName(l.itemId, L)) + (l.variant && cat.item(l.itemId).variants ? " " + esc(cat.variantName(l.itemId, l.variant, L)) : "") + '</span>');
  for (const l of p.removeRefs) out.push('<span class="chip rm">− ' + esc(cat.itemName(l.itemId, L)) + '</span>');
  for (const r of p.replaces) out.push('<span class="chip sub">' + esc(cat.itemName(r.from.itemId, L)) + " → " + esc(cat.itemName(r.to.itemId, L)) + '</span>');
  for (const u of p.unknown) out.push('<span class="chip unk">? ' + esc(u.text) + '</span>');
  for (const n of p.orderNotes) out.push('<span class="chip note">' + esc(cat.noteName(n, L)) + '</span>');
  return out;
}

function submit(text: string) {
  text = text.trim();
  if (!text) return;
  const p = berta.parser.parse(text);
  const reply = session.apply(p);
  state.messages.push({ role: "user", text, chips: chipsFor(p), act: p.act });
  state.messages.push({ role: "bot", text: reply[state.lang], reply });
  if (state.messages.length > 80) state.messages.splice(0, state.messages.length - 80);
  if (reply.changed && session.order.status === "confirmed") { openTicket(); }
  persist();
  renderTalk(); renderOrder(); renderTabs();
  if (reply.changed && window.matchMedia("(max-width: 760px)").matches) pulseTab("order");
}

/** Pick the recognizer alternative that the parser understands best. */
function bestAlternative(alts: string[]): string {
  let best = alts[0], bestScore = -Infinity;
  alts.forEach((a, i) => {
    const p = berta.parser.parse(a);
    const score = p.lines.length * 2 + p.removeRefs.length + p.replaces.length * 2 - p.unknown.length * 1.5 + p.intentP - i * 0.3;
    if (score > bestScore) { bestScore = score; best = a; }
  });
  return best;
}

function toggleMic() {
  voice.toggle(state.lang);
}

// ---------------- order ----------------
function lineCard(l: Line): string {
  const L = state.lang;
  const it = cat.item(l.itemId);
  const j = toOrderJSON(cat, { ...session.order, lines: [l] }, (x) => session.lineAllergens(x));
  const tl = j.lines[0];
  const editing = state.editing === l.uid;
  const mods: string[] = [];
  for (const r of l.removals) mods.push('<span class="mod rm">' + (L === "bg" ? "без " : "no ") + esc(cat.ingName(r, L).toLowerCase()) + '</span>');
  for (const e of l.extras) mods.push('<span class="mod ex">+ ' + (e.qty > 1 ? e.qty + "× " : "") + esc(cat.ingName(e.id, L).toLowerCase()) + '</span>');
  for (const s of l.subs) mods.push('<span class="mod sub">' + esc(cat.ingName(s.to, L)) + (L === "bg" ? " вместо " : " instead of ") + esc(cat.ingName(s.from, L).toLowerCase()) + '</span>');
  for (const n of l.notes) mods.push('<span class="mod note">' + esc(cat.noteName(n, L)) + '</span>');
  const allergyIds = session.order.notes.filter((n) => n.startsWith("allergy_")).map((n) => cat.notes.get(n)?.allergen);
  const clash = tl.allergens.filter((a) => allergyIds.includes(a));
  if (clash.length) mods.push('<span class="mod warn">⚠ ' + clash.join(", ") + '</span>');
  let html = '<article class="line ' + (l.needsVariant ? "needs" : "") + '" data-uid="' + l.uid + '">' +
    '<div class="line-top">' +
      '<div class="qty"><button data-action="dec" data-uid="' + l.uid + '" aria-label="−">−</button><b>' + l.qty + (l.approx ? "~" : "") + '</b><button data-action="inc" data-uid="' + l.uid + '" aria-label="+">+</button></div>' +
      '<div class="line-name"><div>' + esc(it[L]) + (l.variant && it.variants && (it.requiresVariant || l.variant !== it.defaultVariant) ? ' <span class="variant">' + esc(cat.variantName(it.id, l.variant, L)) + '</span>' : '') + (l.size && it.sizes ? ' <span class="size">' + esc(cat.sizeLabel(it.id, l.size, L)) + '</span>' : '') + '</div>' +
      (mods.length ? '<div class="mods">' + mods.join("") + '</div>' : '') + '</div>' +
      '<div class="line-price">' + money(tl.total) + '<button class="link" data-action="edit" data-uid="' + l.uid + '">' + t(editing ? "done" : "edit", L) + '</button></div>' +
    '</div>';
  if (l.needsVariant && it.variants) html += '<div class="choose"><span>' + t("which", L) + '</span>' + it.variants.map((v) => '<button data-action="variant" data-uid="' + l.uid + '" data-v="' + v.id + '">' + esc(v[L]) + '</button>').join("") + '</div>';
  if (editing) {
    html += '<div class="editor">';
    if (it.variants?.length && !l.needsVariant) html += '<div class="erow"><span>' + t("variant", L) + '</span>' + it.variants.map((v) => '<button class="tog ' + (l.variant === v.id ? "on" : "") + '" data-action="variant" data-uid="' + l.uid + '" data-v="' + v.id + '">' + esc(v[L]) + '</button>').join("") + '</div>';
    if (it.sizes?.length) html += '<div class="erow"><span>' + t("size", L) + '</span>' + it.sizes.map((s) => '<button class="tog ' + (l.size === s.id ? "on" : "") + '" data-action="size" data-uid="' + l.uid + '" data-s="' + s.id + '">' + esc(s.label[L]) + ' · ' + money(s.price) + '</button>').join("") + '</div>';
    if (it.components.length) html += '<div class="erow"><span>' + t("removable", L) + '</span>' + it.components.map((c) => '<button class="tog rm ' + (l.removals.includes(c) ? "on" : "") + '" data-action="rm" data-uid="' + l.uid + '" data-ing="' + c + '">' + esc(cat.ingName(c, L)) + '</button>').join("") + '</div>';
    if (it.extras.length) html += '<div class="erow"><span>' + t("extras", L) + '</span>' + it.extras.map((e) => '<button class="tog ex ' + (l.extras.some((x) => x.id === e.id) ? "on" : "") + '" data-action="ex" data-uid="' + l.uid + '" data-ing="' + e.id + '">+ ' + esc(cat.ingName(e.id, L)) + (e.price ? ' · ' + money(e.price) : '') + '</button>').join("") + '</div>';
    html += '<div class="erow"><button class="link danger" data-action="del" data-uid="' + l.uid + '">' + t("remove", L) + '</button></div></div>';
  }
  return html + '</article>';
}

function renderOrder() {
  const L = state.lang;
  const o = session.order;
  const j = toOrderJSON(cat, o, (l) => session.lineAllergens(l));
  const status = o.status === "confirmed" ? t("statusConfirmed", L) : o.status === "cancelled" ? t("statusCancelled", L) : t("statusOpen", L);
  let html = '<div class="pane-head"><h2>' + t("order", L) + ' · ' + t("table", L) + ' ' + esc(state.table) + '</h2><span class="status ' + o.status + '">' + status + '</span></div><div class="lines">';
  if (!o.lines.length && !o.unknown.length) html += '<div class="empty"><div class="plate">🍽️</div>' + t("emptyOrder", L) + '</div>';
  html += o.lines.map(lineCard).join("");
  for (const u of o.unknown) {
    html += '<article class="line unknown"><div class="line-top"><div class="qty"><b>' + u.qty + '</b></div><div class="line-name"><div>„' + esc(u.text) + '“</div><div class="mods"><span class="mod warn">' + t("notOnMenu", L) + '</span></div></div>' +
      '<div class="line-price"><button class="link danger" data-action="dismiss" data-uid="' + u.uid + '">' + t("dismiss", L) + '</button></div></div>' +
      (u.suggestions.length ? '<div class="choose"><span>' + t("maybe", L) + '</span>' + u.suggestions.map((s) => '<button data-action="resolve" data-uid="' + u.uid + '" data-item="' + s + '">' + esc(cat.itemName(s, L)) + '</button>').join("") + '</div>' : '') + '</article>';
  }
  html += '</div>';
  if (o.notes.length) html += '<div class="order-notes"><span>' + t("orderNotes", L) + ':</span>' + o.notes.map((n) => '<span class="mod note">' + esc(cat.noteName(n, L)) + '</span>').join("") + '</div>';
  html += '<footer class="order-foot"><div class="total"><span>' + t("total", L) + ' · ' + j.itemsCount + ' ' + t("items", L) + '</span><b>' + money(j.total) + '</b></div>' +
    '<div class="actions"><button class="ghost" data-action="clear" ' + (o.lines.length || o.unknown.length ? "" : "disabled") + '>' + t("clear", L) + '</button>' +
    '<button class="ghost" data-action="ticket" ' + (o.lines.length ? "" : "disabled") + '>' + t("showTicket", L) + '</button>' +
    '<button class="primary" data-action="confirm" ' + (o.lines.length && o.status !== "confirmed" ? "" : "disabled") + '>' + t("confirm", L) + '</button></div></footer>';
  $("#order").innerHTML = html;
}

function renderTabs() {
  const L = state.lang;
  const n = session.order.lines.reduce((s, l) => s + l.qty, 0);
  $("#tabs").innerHTML = (["menu", "talk", "order"] as const).map((k) => '<button class="tab ' + (state.tab === k ? "on" : "") + '" data-action="tab" data-tab="' + k + '"><span class="ti">' + ({ menu: "📖", talk: "🎙️", order: "🧾" })[k] + '</span>' + t(k, L) + (k === "order" && n ? '<span class="badge">' + n + '</span>' : '') + '</button>').join("");
  ($(".grid") as HTMLElement).dataset.tab = state.tab;
}
function pulseTab(k: string) { const b = document.querySelector('.tab[data-tab="' + k + '"]'); b?.classList.add("pulse"); setTimeout(() => b?.classList.remove("pulse"), 900); }

// ---------------- ticket ----------------
function openTicket() { state.ticketOpen = true; renderTicket(); }
function renderTicket() {
  const L = state.lang;
  const m = $("#ticket");
  if (!state.ticketOpen) { m.hidden = true; m.innerHTML = ""; return; }
  const j = toOrderJSON(cat, session.order, (l) => session.lineAllergens(l));
  const text = renderTicket_(j, L);
  m.hidden = false;
  m.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + t("ticketTitle", L) + '">' +
    '<div class="sheet-head"><h2>' + t("ticketTitle", L) + '</h2><div class="seg"><button class="' + (state.ticketView === "ticket" ? "on" : "") + '" data-action="tview" data-v="ticket">' + t("ticketTab", L) + '</button><button class="' + (state.ticketView === "json" ? "on" : "") + '" data-action="tview" data-v="json">' + t("jsonTab", L) + '</button></div></div>' +
    (state.ticketView === "ticket" ? '<pre class="paper" id="paper">' + esc(text) + '</pre>' : '<pre class="json">' + esc(JSON.stringify({ table: state.table, ticket: state.ticketNo, ...j }, null, 2)) + '</pre>') +
    '<div class="sheet-actions"><button class="ghost" data-action="copy">' + t("copyJson", L) + '</button><button class="ghost" data-action="close">' + t("close", L) + '</button><button class="primary" data-action="print">🖨 ' + t("print", L) + '</button></div></div>';
}
function renderTicket_(j: ReturnType<typeof toOrderJSON>, L: Lang) {
  return ticketText(j, L, state.ticketNo, cat) + "\n" + (L === "bg" ? "Маса " : "Table ") + state.table;
}

function toast(s: string) { const el = $("#toast"); el.textContent = s; el.hidden = false; setTimeout(() => (el.hidden = true), 1600); }

// ---------------- events ----------------
document.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("[data-action]") as HTMLElement | null;
  if (!b) { if ((e.target as HTMLElement).classList.contains("modal")) { state.ticketOpen = false; renderTicket(); } return; }
  const a = b.dataset.action!, uid = b.dataset.uid!;
  switch (a) {
    case "lang": state.lang = b.dataset.lang as Lang; if (voice.state.phase === "listening") voice.stop(); persist(); shell(); return;
    case "tab": state.tab = b.dataset.tab as typeof state.tab; renderTabs(); return;
    case "cat": state.category = b.dataset.cat!; renderMenu(); return;
    case "add": {
      const l = session.addItem(b.dataset.item!);
      state.messages.push({ role: "bot", text: "", reply: { bg: "Добавих: " + session.describe(l, "bg") + ".", en: "Added: " + session.describe(l, "en") + "." } });
      persist(); renderOrder(); renderTabs(); renderTalk(); toast("+ " + cat.itemName(b.dataset.item!, state.lang)); return;
    }
    case "say": submit(b.dataset.text!); return;
    case "mic": toggleMic(); return;
    case "settings": state.settingsOpen = !state.settingsOpen; if (state.settingsOpen) WhisperClient.isCached(voice.settings.model).then((c) => { state.modelCached = c; renderTalk(); }); renderTalk(); return;
    case "preload": voice.preload().catch(() => {}); return;
    case "inc": session.edit(uid, (l) => l.qty++); break;
    case "dec": session.edit(uid, (l) => l.qty--); break;
    case "del": session.edit(uid, (l) => (l.qty = 0)); break;
    case "edit": state.editing = state.editing === uid ? null : uid; break;
    case "variant": session.setVariant(uid, b.dataset.v!); break;
    case "size": session.setSize(uid, b.dataset.s!); break;
    case "rm": session.toggleRemoval(uid, b.dataset.ing!); break;
    case "ex": session.toggleExtra(uid, b.dataset.ing!); break;
    case "dismiss": session.dismissUnknown(uid); break;
    case "resolve": session.resolveUnknown(uid, b.dataset.item!); break;
    case "clear": session.reset(); state.messages = []; state.editing = null; persist(); renderTalk(); break;
    case "confirm": {
      const r = session.confirm();
      state.messages.push({ role: "bot", text: r[state.lang], reply: r });
      if (r.changed) { localStorage.setItem("berta.ticketNo", String(state.ticketNo)); openTicket(); }
      renderTalk(); break;
    }
    case "ticket": openTicket(); return;
    case "tview": state.ticketView = b.dataset.v as "ticket" | "json"; renderTicket(); return;
    case "close": state.ticketOpen = false; if (session.order.status === "confirmed") { state.ticketNo++; localStorage.setItem("berta.ticketNo", String(state.ticketNo)); } renderTicket(); return;
    case "print": window.print(); return;
    case "copy": {
      const j = toOrderJSON(cat, session.order, (l) => session.lineAllergens(l));
      navigator.clipboard?.writeText(JSON.stringify({ table: state.table, ticket: state.ticketNo, ...j }, null, 2)).then(() => toast(t("copied", state.lang)));
      return;
    }
  }
  persist(); renderOrder(); renderTabs();
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const inp = $("#text") as HTMLInputElement;
  const v = inp.value; inp.value = "";
  submit(v);
  ($("#text") as HTMLInputElement)?.focus();
});
document.addEventListener("change", (e) => {
  const el = e.target as HTMLInputElement;
  if (el.name === "engine") { localStorage.setItem("berta.engine", el.value); voice.configure({ engine: el.value as EnginePref }); }
  if (el.name === "wmodel") { localStorage.setItem("berta.whisperModel", el.value); voice.configure({ model: el.value as WhisperModelId }); WhisperClient.isCached(el.value as WhisperModelId).then((c) => { state.modelCached = c; renderTalk(); }); }
});
// Space bar = push-to-talk toggle when not typing
document.addEventListener("keydown", (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  if (e.code === "Space" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "BUTTON" && !state.ticketOpen) { e.preventDefault(); toggleMic(); }
});
document.addEventListener("input", (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === "q") { state.query = el.value; const pos = el.selectionStart; renderMenu(); const q = $("#q") as HTMLInputElement; q.focus(); q.setSelectionRange(pos, pos); }
  if (el.id === "table") { state.table = el.value.replace(/\D/g, "") || "1"; localStorage.setItem("berta.table", state.table); renderOrder(); }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.ticketOpen) { state.ticketOpen = false; renderTicket(); } });

// demo hook for screenshots / quick testing: ?say=...|...
const demo = new URLSearchParams(location.search).get("say");
if (demo) { session.reset(); }
shell();
if (demo) for (const s of demo.split("|")) submit(s);
const tab = new URLSearchParams(location.search).get("tab");
if (tab === "menu" || tab === "order" || tab === "talk") { state.tab = tab; renderTabs(); }
if (new URLSearchParams(location.search).get("ticket")) openTicket();
