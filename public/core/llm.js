// LLM client (OpenRouter via the local /api/llm proxy, or straight from the browser when the game is served as
// static files, e.g. GitHub Pages: then the player's own key goes from this browser directly to openrouter.ai).
//
// Every call names a task, asks for JSON matching a schema, and supplies a `fallback` function that
// produces a deterministic heuristic answer. The fallback is used when no API key is configured or a
// call fails, so the game is fully playable offline; results are flagged `mock: true` so the UI can say so.
//
// Two kinds of model, each used for what it is built for:
// - Chat models (default Claude Haiku 5.5) write: role-play replies, feedback, quoted evidence. ask()/panel().
// - Jev (TypeSafe's System One model) decides: typed questions about a state, answered with probabilities
//   instead of text: `choice` (pick one option), `noul` (yes/no), `score` (position on an ordered scale).
//   decide(). A rubric-scored panel also asks Jev to score each criterion and blends it with the chat scores,
//   so a judgment rests on two independent signals. Never send Jev prose or role-play.

import { LLM, webPlugin, reasoningOff, providerFor } from './params.js';
import { hash } from './util.js';
import { nicheHash } from './niche-disguise.js';
import * as transport from './transport.js';
import { busyStart } from './busy.js';
import { getKv, putKv } from './store.js';

const SETTINGS_KEY = 'saas-sim-llm-settings';
let settingsCache = null;
let baseUrl = '';
let usageSink = null;
let serverKey = null;

export function configure({ base = '', onUsage = null } = {}) {
  baseUrl = base;
  transport.setBase(base);
  usageSink = onUsage;
}

export function getSettings() {
  if (settingsCache) return settingsCache;
  let s = {};
  try { s = JSON.parse(globalThis.localStorage?.getItem(SETTINGS_KEY) ?? '{}'); } catch {}
  settingsCache = normalize({ apiKey: '', models: LLM.defaultModels.slice(), decisionModel: LLM.decisionModel, enabled: true, connection: 'auto', proxyUrl: '', serverUrl: '', ...s });
  return settingsCache;
}

// Saves from before the split listed a Jev model among the chat models; Jev only answers typed questions.
function normalize(s) {
  s.models = (s.models ?? []).filter((m) => !/jev/i.test(m));
  if (!s.models.length) s.models = LLM.defaultModels.slice();
  if (!/jev/i.test(s.decisionModel ?? '')) s.decisionModel = LLM.decisionModel;
  return s;
}

export function setSettings(patch) {
  settingsCache = normalize({ ...getSettings(), ...patch });
  try { globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(settingsCache)); } catch {}
  return settingsCache;
}

// The connection actually in use (core/transport.js resolveConnection), for the Settings page and the top bar.
let connectionInfo = { connection: 'selfhost', mode: 'server', reachable: false, serverKey: false };
export const getConnectionInfo = () => connectionInfo;

/** Apply the player's connection choice (Settings). Called at boot and whenever the choice changes. */
export async function applyConnection(opts = {}) {
  const st = getSettings();
  // An old save with the "use live models" box unticked means the player chose no LLM.
  const choice = st.enabled === false ? 'offline' : st.connection ?? 'auto';
  connectionInfo = await transport.resolveConnection({ choice, proxyUrl: st.proxyUrl, serverUrl: st.serverUrl, defaultProxy: LLM.proxyUrl, hasKey: Boolean(st.apiKey), ...opts });
  serverKey = connectionInfo.serverKey;
  return connectionInfo;
}

// Kept for older callers and tests: detect once whether a local server answers ./api/status ('server') or not ('static').
export async function checkServerKey(opts) {
  const r = await transport.detectMode(opts);
  serverKey = r.serverKey;
  return serverKey;
}

export const apiBase = () => baseUrl;
export const isServerless = () => transport.isStatic();
export const setServerless = (v) => transport.setMode(v ? 'static' : 'server'); // tests
export { getMode, isStatic } from './transport.js';
export const authHeaders = () => (getSettings().apiKey && transport.sendsKey() ? { 'X-OpenRouter-Key': getSettings().apiKey } : {}); // own server only
export const isLive = () => {
  const st = getSettings();
  if (!st.enabled || transport.isOffline()) return false;
  if (transport.isStatic()) return Boolean(st.apiKey); // own key, straight to OpenRouter
  return Boolean(serverKey || (st.apiKey && transport.sendsKey())); // a server with its own key, or your key on your server
};

/** POST an OpenRouter call: through the local proxy (server mode) or straight to OpenRouter (static mode). */
export function openrouterPost(kind, body, opts = {}) {
  const key = getSettings().apiKey;
  return kind === 'llm' ? transport.llmFetch(body, key, opts) : transport.decideFetch(body, key, opts);
}

// ---- state.cache hygiene: the cache lives in the save (IndexedDB doc + a ~5MB localStorage copy on unload), so it is
// bounded. Insertion order is recency order (a hit re-inserts); the oldest entries go first.
export const CACHE_LIMITS = { maxEntries: 400, maxEntryChars: 40_000, maxTotalChars: 1_500_000, checkEvery: 20 };
let cachePuts = 0;
export function cacheGet(cache, key) {
  const v = cache[key];
  if (v === undefined) return undefined;
  delete cache[key]; cache[key] = v; // refresh recency
  return v;
}
export function cachePut(cache, key, value) {
  const L = CACHE_LIMITS;
  let chars = 0;
  try { chars = JSON.stringify(value).length; } catch { return false; }
  if (chars > L.maxEntryChars) return false; // too big to keep in a save; the disk cache can still hold it
  delete cache[key]; cache[key] = value;
  const keys = Object.keys(cache);
  let drop = Math.max(0, keys.length - L.maxEntries);
  if (++cachePuts % L.checkEvery === 0 || drop) {
    const sizes = keys.map((k) => JSON.stringify(cache[k] ?? null).length);
    let total = sizes.slice(drop).reduce((x, y) => x + y, 0); // entries already dropped for count no longer count toward size
    if (total > L.maxTotalChars) for (let i = drop; i < keys.length - 1 && total > L.maxTotalChars * 0.8; i++, drop++) total -= sizes[i];
  }
  for (let i = 0; i < drop; i++) delete cache[keys[i]];
  return true;
}

// Disk cache (server data/cache/niches via /api/cache/:key) for expensive grounded calls: opt in with diskCache: true.
const diskKeyOf = (parts) => nicheHash(JSON.stringify(parts));
// Disk cache for expensive calls (diskCache: true). On a game server (hosted proxy or self-hosted) the SERVER caches the
// reply itself, keyed by a hash of the exact request (X-Disk-Cache header), so clients can't write into a shared cache.
// With your own key and no server, the same cache lives in this browser's IndexedDB ('kv' store, all saves).
const KV_MAX_CHARS = 256 * 1024;
async function diskGet(key) {
  if (!transport.isStatic()) return null;
  try { return (await getKv(`llm:${key}`)) ?? null; } catch { return null; }
}
function diskPut(key, value) {
  if (!transport.isStatic()) return;
  try { if (JSON.stringify(value).length <= KV_MAX_CHARS) putKv(`llm:${key}`, value).catch(() => {}); } catch {}
}

// Simple concurrency gate so a burst of jobs doesn't fire 50 requests at once.
let active = 0;
const waiters = [];
async function gate(fn) {
  const done = busyStart(); // spinner on the button that triggered this call (core/busy.js), from queueing to reply
  // A finishing call hands its slot straight to the next waiter; decrementing first let a new caller slip in before
  // the woken waiter resumed, so more than maxConcurrent requests could run at once.
  if (active >= LLM.maxConcurrent) await new Promise((r) => waiters.push(r));
  else active++;
  try { return await fn(); } finally { done(); const next = waiters.shift(); if (next) next(); else active--; }
}

// Every task asks for a JSON object: a reply that parses to null, a number, a string or an array is not an answer
// (callers read fields off r.data and would crash or read undefined), so it is retried and then falls back offline.
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
export function parseJson(text) {
  const t = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { const v = JSON.parse(t); if (isObj(v)) return v; } catch {}
  const m = t.match(/\{[\s\S]*\}/);
  if (m) { const v = JSON.parse(m[0]); if (isObj(v)) return v; }
  throw new Error('Model did not return a JSON object');
}

function buildContent(prompt, files = []) {
  if (!files.length) return prompt;
  const parts = [{ type: 'text', text: prompt }];
  for (const f of files) {
    if (f.mime?.startsWith('image/')) parts.push({ type: 'image_url', image_url: { url: `data:${f.mime};base64,${f.base64}` } });
    else if (f.mime === 'application/pdf') parts.push({ type: 'file', file: { filename: f.name, file_data: `data:application/pdf;base64,${f.base64}` } });
    else if (f.text) parts.push({ type: 'text', text: `--- ${f.name} ---\n${f.text.slice(0, 40000)}` });
  }
  return parts;
}

/**
 * ask({ task, model, system, context, prompt, files, schema, temperature, maxTokens, fallback, cache })
 * → { data, mock, model, usd, error }
 *
 * - schema: JSON Schema for the response object (sent as response_format json_schema).
 * - fallback: () => data. Required. Must return the same shape as the schema.
 * - cache: optional state.cache object; identical requests return the cached result.
 */
/**
 * web: true → OpenRouter web search plugin (real-time results; costs ~$0.02 per request on top of tokens).
 * Returned citations: [{ url, title }] from the model's url_citation annotations.
 */
export async function ask(opts) {
  if (!opts.rubric?.length) return askChat(opts);
  // Rubric judgment: the chat model scores and quotes evidence while Jev scores the same criteria; blend.
  const jevP = opts._jev ?? (isLive() ? scoreRubric({ task: opts.task, rubric: opts.rubric, context: `${opts.system ?? ''}${opts.context ?? ''}`, submission: opts.prompt, cache: opts.cache }) : null);
  const [r, jev] = await Promise.all([askChat(opts), jevP]);
  if (jev && !jev.mock && r.data) { blendRubric(r.data, opts.rubric, jev.scores); r.jev = jev.answers; }
  return r;
}

// Criterion scores live at the top level of the result or under `rubric`; average each with Jev's.
function blendRubric(data, rubric, scores) {
  for (const c of rubric) {
    const j = scores[c.key];
    if (!Number.isFinite(j)) continue;
    for (const obj of [data, data.rubric]) {
      if (obj && typeof obj === 'object' && Number.isFinite(obj[c.key])) { obj[c.key] = Math.round(((obj[c.key] + j) / 2) * 100) / 100; break; }
    }
  }
}

// A failed attempt is retried once when retrying can help: a network error, rate limit or server error, or a
// reply cut off / not JSON (the retry gets twice the token budget). Bad requests (unknown model, no key) are not.
const RETRYABLE = (e) => e.retry === true;
const MAX_ATTEMPTS = 2;

async function askChat({ task, model, system, context = '', prompt, files = [], schema, temperature = 0.7, maxTokens = 1200, fallback, cache = null, web = false, webResults = 8, webDepth = 'standard', reasoning = null, diskCache = false }) {
  model ??= getSettings().models[0];
  if (context) system = `${system ?? ''}${context}`; // business facts (apps/context.js), appended so personas stay first
  const key = cache ? `${task}:${model}:${hash(JSON.stringify([system, prompt, files.map((f) => f.name + (f.base64?.length ?? f.text?.length)), schema]))}` : null;
  if (key) { const hit = cacheGet(cache, key); if (hit) return { ...hit, cached: true }; }
  const diskKey = diskCache ? diskKeyOf([task, model, system, prompt, schema, web, webResults, web ? webPlugin(webDepth, webResults) : null]) : null;
  if (diskKey) {
    const hit = await diskGet(diskKey);
    if (hit?.data) { const out = { data: hit.data, mock: false, model: hit.model ?? model, usd: 0, citations: hit.citations ?? [], disk: true }; if (key) cachePut(cache, key, out); return { ...out, cached: true }; }
  }

  let spent = 0; // cost of failed attempts is still real spend
  const offline = (error = null) => {
    usageSink?.({ mock: true, task, model, usd: spent, error });
    return { data: fallback({ model }), mock: true, model, usd: spent, error, citations: [] };
  };
  if (!isLive()) return offline();

  const body = {
    model,
    messages: [
      ...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: buildContent(prompt, files) },
    ],
    temperature,
    max_tokens: maxTokens,
    // Hidden reasoning is off unless a call asks for it: thinking tokens count against max_tokens, so short
    // budgets (250-450 tokens for a reply) came back cut off and empty, and every such call fell back offline.
    reasoning: reasoning ?? reasoningOff(model),
    ...providerFor(model),
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: task.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 60), strict: true, schema } } } : {}),
  };
  const plugins = [
    ...(files.some((f) => f.mime === 'application/pdf') ? [{ id: 'file-parser', pdf: { engine: 'pdf-text' } }] : []),
    ...(web ? [webPlugin(webDepth, webResults)] : []),
  ];
  if (plugins.length) body.plugins = plugins;
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      let res;
      try {
        res = await gate(() => openrouterPost('llm', body, diskCache ? { extraHeaders: { 'X-Disk-Cache': '1' } } : {}));
      } catch (e) { throw Object.assign(new Error(`network: ${e.message}`), { retry: true }); }
      const json = await res.json().catch(() => ({ error: `HTTP ${res.status} (no JSON body)` }));
      if (!res.ok || json.error) throw Object.assign(new Error(json.error?.message ?? json.error ?? `HTTP ${res.status}`), { retry: res.status === 429 || res.status >= 500 });
      spent += json.usage?.cost ?? 0;
      const msg = json.choices?.[0]?.message ?? {};
      const finish = json.choices?.[0]?.finish_reason;
      let data;
      try { data = parseJson(msg.content); } catch (e) {
        if (finish === 'length') body.max_tokens = Math.min(4000, body.max_tokens * 2);
        throw Object.assign(new Error(`${e.message} (finish: ${finish ?? 'n/a'}; got: ${String(msg.content ?? '').slice(0, 160).replace(/\s+/g, ' ')})`), { retry: true });
      }
      usageSink?.({ mock: false, task, model, usd: spent, attempts: attempt });
      const citations = (msg.annotations ?? []).filter((a) => a.type === 'url_citation').map((a) => ({ url: a.url_citation?.url, title: a.url_citation?.title }));
      const out = { data, mock: false, model: json.model ?? model, usd: spent, citations, ...(attempt > 1 ? { attempts: attempt } : {}) };
      if (key) cachePut(cache, key, out);
      if (diskKey) diskPut(diskKey, { data, model: out.model, citations });
      return out;
    } catch (e) {
      lastError = e;
      if (!RETRYABLE(e) || attempt === MAX_ATTEMPTS) break;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  console.warn(`[llm] ${task} on ${model} failed, using fallback:`, lastError?.message);
  return offline(lastError?.message ?? 'failed');
}

// Ask every configured chat model. Returns an array of results (one per model).
// rubric: [{ key, label, anchors }] (core/rubric.js). When given and live, Jev also scores each criterion on the
// same 1-5 scale and every result's numeric criterion fields become the mean of the chat score and Jev's
// probability-weighted score (result.jev holds Jev's raw answers). Result shapes are unchanged.
export async function panel(opts) {
  const models = opts.models ?? getSettings().models;
  // One Jev scoring shared by every chat model's answer.
  const _jev = opts.rubric?.length && isLive() ? scoreRubric({ task: opts.task, rubric: opts.rubric, context: `${opts.system ?? ''}${opts.context ?? ''}`, submission: opts.prompt, cache: opts.cache }) : null;
  const results = await Promise.all(models.map((model) => ask({ ...opts, model, _jev })));
  return dedupeOffline(results);
}

// Offline (or when several models failed), every model runs the same deterministic fallback, so a "panel" of three
// came back as three word-for-word identical cards under three model names. Identical offline answers are one
// answer: keep the first. Live answers and fallbacks that genuinely differ (fallback receives { model }) are kept.
export function dedupeOffline(results) {
  const seen = new Set();
  return results.filter((r) => {
    if (!r?.mock) return true;
    let k;
    try { k = JSON.stringify(r.data); } catch { return true; }
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Jev typed decisions
// ---------------------------------------------------------------------------

const clipText = (s, n) => { const t = typeof s === 'string' ? s : JSON.stringify(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };

/**
 * decide({ task, state, questions, fallback, cache }) → { answers, mock, model, usd, error }
 * - state: plain object of facts Jev reasons over (keep it under ~30 KB of text: larger runs slower and less accurate).
 * - questions: { id: { type: 'choice', instructions, criteria: { option: 'when to pick it' } }
 *                    | { type: 'noul', instructions, criteria: { true: '…', false: '…' } }
 *                    | { type: 'score', instructions, criteria: ['lowest level', …, 'highest level'] } }
 *   Questions are answered in parallel and can't see each other. Make each option concrete and distinguishable.
 * - answers: { id: { type:'choice', choice, confidence, probabilities } | { type:'noul', noul (P of yes) }
 *                  | { type:'score', score (0-based weighted position), confidence, probabilities } }
 * - fallback: () => answers in the same shape (deterministic heuristic). Required.
 * Confidence describes how spread the alternatives are, not whether acting is safe: pick thresholds from the
 * cost of each mistake.
 */
export async function decide({ task, state = {}, questions, fallback, cache = null }) {
  const model = getSettings().decisionModel ?? LLM.decisionModel;
  const key = cache ? `decide:${task}:${model}:${hash(JSON.stringify([state, questions]))}` : null;
  if (key) { const hit = cacheGet(cache, key); if (hit) return { ...hit, cached: true }; }
  const offline = (error = null) => {
    usageSink?.({ mock: true, task, model, error });
    return { answers: fallback(), mock: true, model, usd: 0, error };
  };
  if (!isLive()) return offline();
  try {
    const call = () => gate(() => openrouterPost('decide', { model, state, questions }));
    // One retry on a network error, rate limit or server error (not on a bad request).
    let res = await call().catch(() => null);
    if (!res || res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 400)); res = await call(); }
    const json = await res.json();
    if (!res.ok || json.error) throw new Error(json.error?.message ?? json.error ?? `HTTP ${res.status}`);
    const answers = json.answers ?? {};
    for (const id of Object.keys(questions)) if (!answers[id]) throw new Error(`No answer for "${id}"`);
    const usd = json.usage?.cost ?? 0;
    usageSink?.({ mock: false, task, model, usd });
    const out = { answers, mock: false, model: json.model ?? model, usd };
    if (key) cachePut(cache, key, out);
    return out;
  } catch (e) {
    console.warn(`[llm] decide ${task} failed, using fallback:`, e.message);
    return offline(e.message);
  }
}

/** Rubric criteria → Jev score questions on a 5-level scale built from the 1/3/5 (or 0/2/4) anchors. */
const zeroBased = (c) => (typeof c.anchors === 'string' ? /(^|\s)0\s*[:=]/.test(c.anchors) : c.anchors && '0' in c.anchors);

export function rubricQuestions(rubric) {
  const levels = (c) => {
    if (zeroBased(c)) {
      const a = typeof c.anchors === 'string' ? {} : c.anchors;
      return [`0: ${a[0] ?? 'very weak'}`, '1: between 0 and 2', `2: ${a[2] ?? 'adequate'}`, '3: between 2 and 4', `4: ${a[4] ?? 'excellent'}`];
    }
    const a = typeof c.anchors === 'string'
      ? Object.fromEntries([...c.anchors.matchAll(/(?:^|\s)([135])\s*[:=]\s*([^]*?)(?=\s[135]\s*[:=]|$)/g)].map((m) => [m[1], m[2].trim().replace(/[.;|]\s*$/, '')]))
      : c.anchors ?? {};
    return [`1: ${a[1] ?? 'very weak'}`, '2: between 1 and 3', `3: ${a[3] ?? 'adequate'}`, '4: between 3 and 5', `5: ${a[5] ?? 'excellent'}`];
  };
  return Object.fromEntries(rubric.map((c) => [c.key, { type: 'score', instructions: `Rate the submission on: ${c.label}. Judge only what is in the submission; anything missing counts as low.`, criteria: levels(c) }]));
}

/** Ask Jev to score a submission on every rubric criterion. → { scores: { key: 1..5 }, answers, mock } */
export async function scoreRubric({ task, rubric, context = '', submission = '', cache = null }) {
  const r = await decide({
    task: `${task}:rubric`,
    state: { judging_context: clipText(context, 12000), submission: clipText(submission, 16000) },
    questions: rubricQuestions(rubric),
    fallback: () => ({}),
    cache,
  });
  const scores = {};
  for (const c of rubric) {
    const a = r.answers?.[c.key];
    if (a && Number.isFinite(a.score)) scores[c.key] = Math.round((a.score + (zeroBased(c) ? 0 : 1)) * 100) / 100; // 0-based → rubric scale
  }
  return { scores, answers: r.answers, mock: r.mock || !Object.keys(scores).length };
}

// Average numeric fields across panel results (ignores non-numbers).
export function averageField(results, field) {
  const vals = results.map((r) => r.data?.[field]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

// Shared instruction appended to every customer/investor role-play so models behave like real,
// busy, skeptical people instead of eager assistants.
export const REALISM = `You are role-playing a real person, not an assistant. Be as skeptical, busy and indifferent as real people are in 2026: inboxes are flooded with AI-written outreach, most products are ignored, and people rarely commit time or money. Never be polite for its own sake. Judge only what is actually in front of you; do not assume features or qualities that are not stated. Generic claims, buzzwords and vague benefits make you less interested, not more.`;
