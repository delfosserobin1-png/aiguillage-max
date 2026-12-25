#!/usr/bin/env node
/*
 * FloRoBot, le robot de Rob et Flo : relève le jeu SNCF « tgvmax » quand une nouvelle version est publiée,
 * met à jour l'historique de tout le réseau et envoie les alertes ntfy.
 *
 *   node collector/collect.mjs --state state --config config.json
 *
 * Variables d'environnement :
 *   NTFY_TOPIC       canal ntfy secret de Rob, et des alertes sans « pour » (sans canal : pas d'alerte)
 *   NTFY_TOPIC_FLO   canal ntfy secret de Flo (alertes "pour": "flo")
 *   NTFY_SERVER      serveur ntfy (défaut https://ntfy.sh)
 *   APP_URL          adresse de l'app, ouverte quand on touche une alerte
 *   TGVMAX_API       URL du jeu de données (défaut : API SNCF)
 *   TGVMAX_FIXTURE   dossier de test contenant meta.json et export.jsonl (remplace l'API)
 *   KEEP_PAST_DAYS   jours de voyage passés gardés en détail dans l'historique de l'app (défaut 35 ; le détail
 *                    complet de chaque date passée est de toute façon écrit pour toujours dans state/archive)
 *   NTFY_DRYRUN=1    affiche les alertes au lieu de les envoyer
 */
import { readFile, writeFile, mkdir, readdir, appendFile } from 'node:fs/promises';
import path from 'node:path';
import * as E from '../app/shared.js';
import * as A from './archive.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
  return acc;
}, []));
const STATE = path.resolve(args.state || 'state');
const PUB = path.join(STATE, 'public');
const ARCH = path.join(STATE, 'archive');
const CONFIG = args.config ? path.resolve(args.config) : null;
const API = process.env.TGVMAX_API || E.API_BASE;
const FIXTURE = process.env.TGVMAX_FIXTURE || '';
const KEEP_PAST = +(process.env.KEEP_PAST_DAYS || 35);
const NTFY_TOPIC = (process.env.NTFY_TOPIC || '').trim();
const TOPICS = { rob: NTFY_TOPIC, flo: (process.env.NTFY_TOPIC_FLO || '').trim() };
const topicFor = rule => (rule.pour && rule.pour in TOPICS ? TOPICS[rule.pour] : NTFY_TOPIC);
const NTFY_SERVER = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '');
const APP_URL = process.env.APP_URL || '';
const SNCF_CONNECT = 'https://www.sncf-connect.com/';
const RAPPEL_VEILLE = '17:00';
const RAPPEL_MINUIT = '23:55';
const RAPPEL_EXPORT_JOURS = 10;
const MIN_ROWS = +(process.env.MIN_ROWS || 5000);

const log = (...a) => console.log('[robot]', ...a);

async function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function http(url, { timeout = 60000, tries = 4 } = {}) {
  let last;
  for (let k = 0; k < tries; k++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { 'User-Agent': 'aiguillage-robot (GitHub Actions)' } });
      if (res.status >= 400 && res.status < 500) { const t = await res.text(); const err = new Error(`HTTP ${res.status} ${t.slice(0, 300)}`); err.status = res.status; throw err; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (e) {
      last = e;
      if (e.status && e.status < 500) throw e;
      log(`échec ${k + 1}/${tries} (${e.message}), nouvel essai…`);
      await sleep(2000 * 2 ** k);
    }
  }
  throw last;
}

/* ---------- lecture de la source ---------- */

async function fetchMeta() {
  if (FIXTURE) return JSON.parse(await readFile(path.join(FIXTURE, 'meta.json'), 'utf8'));
  const j = await (await http(API, { timeout: 30000 })).json();
  const m = j.metas?.default || j.metas || {};
  const fields = (j.fields || []).map(f => f.name);
  const version = m.data_processed || m.modified || m.metadata_processed;
  if (!version) throw new Error('Métadonnées sans date de publication');
  return { version, at: m.data_processed || m.modified, fields, records: m.records_count };
}

function parseJsonl(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try { rows.push(JSON.parse(s)); } catch { /* ligne tronquée : ignorée */ }
  }
  return rows;
}

async function fetchRows(fields) {
  if (FIXTURE) return parseJsonl(await readFile(path.join(FIXTURE, 'export.jsonl'), 'utf8'));
  const sel = E.WANTED_FIELDS.filter(f => !fields.length || fields.includes(f));
  const missing = E.REQUIRED_FIELDS.filter(f => fields.length && !fields.includes(f));
  if (missing.length) throw new Error(`Champs absents du jeu SNCF : ${missing.join(', ')} — le format a changé`);
  const select = encodeURIComponent(sel.join(','));
  try {
    const res = await http(`${API}/exports/jsonl?select=${select}`, { timeout: 240000, tries: 3 });
    return parseJsonl(await res.text());
  } catch (e) {
    log(`export jsonl indisponible (${e.message}), repli sur json`);
    const res = await http(`${API}/exports/json?select=${select}`, { timeout: 240000, tries: 3 });
    return await res.json();
  }
}

/* ---------- historique ---------- */

async function loadOdFiles() {
  const files = new Map();
  const root = path.join(PUB, 'od');
  let dirs = [];
  try { dirs = await readdir(root); } catch { return files; }
  for (const dir of dirs) {
    let names = [];
    try { names = await readdir(path.join(root, dir)); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
      const f = await readJson(path.join(root, dir, n), null);
      if (f && f.o && f.d) files.set(f.o + '\u0000' + f.d, f);
    }
  }
  return files;
}

const bump4 = (obj, key, i) => { (obj[key] ||= [0, 0, 0, 0])[i]++; };

function mergeTrains(str, trains) {
  const set = new Set((str || '').split('/').filter(Boolean));
  for (const t of trains) set.add(t);
  return [...set].join('/');
}

/** Ajoute le relevé « idx » à un fichier de trajet. Retourne les changements d'état observés.
 *  ctx : { night (bilan de la nuit), gIx (compteurs récents du réseau, figés avant le relevé), lam (oubli),
 *          score (noter les prévisions), prevDay, canDrop(date) (date archivée : son détail peut quitter l'historique) } */
function updateOd(file, deps, idx, snapDay, prevIdx, countTransitions, stats, wantChanges, dayByIdx, ctx) {
  const changes = [], night = ctx.night;
  file.r ||= {};
  const odIx = A.frozenIndex(file.r);
  if (prevIdx >= 0) E.decayCounters(file.r, ctx.lam);
  const entries = new Map();
  for (const [date, arr] of Object.entries(file.x)) for (const e of arr) entries.set(`${date}|${e[0]}|${e[1]}|${e[2]}|${e[3]}`, { date, e });
  const seen = new Set();
  for (const x of deps) {
    const key = `${x.date}|${x.oi}|${x.di}|${x.dep}|${x.arr}`;
    seen.add(key);
    const J = E.diffDays(x.date, snapDay);
    const wd = E.isoWeekday(x.date), sl = E.slotOf(x.depMin);
    const c = x.ok ? '1' : '0';
    if (x.date >= snapDay) { night.n++; if (x.ok) night.o++; }
    const ent = entries.get(key);
    if (!ent) {
      const e = [x.oi, x.di, x.dep, x.arr, x.trains.join('/'), idx, c];
      (file.x[x.date] ||= []).push(e);
      entries.set(key, { date: x.date, e });
      if (prevIdx >= 0 && x.date >= snapDay) { const t = E.diffDays(x.date, ctx.prevDay) > 30 ? night.j30 : night.nv; t[0]++; if (x.ok) t[1]++; }
      if (J >= 29 && prevIdx >= 0) { const f = (file.fs ||= {})[`${wd}|${sl}`] ||= [0, 0]; f[x.ok ? 0 : 1]++; }
      if (wantChanges && x.ok && prevIdx >= 0) changes.push({ type: 'open', x, J, nouveau: true });
      continue;
    }
    const e = ent.e;
    const expected = idx - e[5];
    let s = e[6];
    const prevC = s.length && e[5] + s.length - 1 === prevIdx ? s[s.length - 1] : null;
    if (s.length < expected) s += '.'.repeat(expected - s.length);
    e[6] = s + c;
    e[4] = mergeTrains(e[4], x.trains);
    if (prevC === '1' || prevC === '0') {
      const b = E.bucketOf(J);
      if (ctx.score) { const [p, p0] = A.predictOpen(odIx, ctx.gIx, wd, sl, b, prevC); A.scorePrediction(night, p, p0, x.ok ? 1 : 0); }
      const t = A.tallyTransition(night, prevC, c, J);
      if (countTransitions) {
        const k = `${wd}|${sl}|${b}`;
        bump4(file.c, k, t);
        bump4(stats.c, k, t);
        bump4(file.r, k, t);
        bump4(stats.r, k, t);
        if (x.axe) { const a = stats.axe[x.axe] ||= Array.from({ length: 6 }, () => [0, 0, 0, 0]); a[b][t]++; }
      }
      if (wantChanges && prevC === '0' && x.ok) changes.push({ type: 'open', x, J });
      if (wantChanges && prevC === '1' && !x.ok) changes.push({ type: 'close', x, J });
    }
  }
  for (const [key, { date, e }] of entries) {
    if (seen.has(key) || date < snapDay) continue;
    const expected = idx - e[5];
    let s = e[6];
    const prevC = s.length && e[5] + s.length - 1 === prevIdx ? s[s.length - 1] : null;
    if (prevC === '1' || prevC === '0') night.ds++;
    if (s.length < expected) s += '.'.repeat(expected - s.length);
    e[6] = s + '.';
  }
  for (const date of Object.keys(file.x)) {
    if (E.diffDays(snapDay, date) > KEEP_PAST && ctx.canDrop(date)) {
      // le détail est dans l'archive : l'historique de l'app garde un résumé compact de la date
      (file.y ||= {})[date] = E.summarizeDate(file.x[date], date, dayByIdx);
      delete file.x[date];
    } else file.x[date].sort((a, b) => E.toMin(a[2]) - E.toMin(b[2]));
  }
  file.last = idx;
  return changes;
}

/* ---------- alertes ---------- */

// boutons ntfy : la recherche SNCF Connect pré-remplie de chaque trajet du rappel (3 au plus)
const legButtons = list => list.slice(0, 3).map(l => ({ action: 'view', label: `${E.pretty(l.first.o).replace(' (intramuros)', '')} → ${E.pretty(l.first.d).replace(' (intramuros)', '')}`, url: E.sncfConnectLink(l.first.o, l.first.d, l.first.date, l.first.dep) }));

/* ---------- rappel de 17 h la veille ----------
   Les réservations MAX non confirmées sont annulées la veille à 17 h : des places reviennent, visibles en direct sur
   SNCF Connect, alors que l'open data ne les montrera qu'au relevé du lendemain. Au relevé du matin, le robot programme
   (ntfy, livraison différée) une notification pour 17 h si demain est un jour de voyage suivi. Une seule par jour. */
async function scheduleEveningWindow(rules, deps, meta) {
  const today = E.parisDay(), tomorrow = E.addDays(today, 1);
  const at = E.parisToUTC(today, RAPPEL_VEILLE).getTime();
  meta.rappels = (meta.rappels || []).slice(-14);
  if (meta.rappels.includes(today) || at - Date.now() < 5 * 60e3) return 0;
  meta.rappels.push(today);
  const legs = E.tomorrowLegs(rules, deps, today);
  const byTopic = new Map();
  for (const l of legs) {
    const t = topicFor(rules[l.rule]);
    if (!byTopic.has(t)) byTopic.set(t, []);
    byTopic.get(t).push(l);
  }
  let sent = 0;
  for (const [topic, list] of byTopic) {
    const lines = list.map(l => {
      const r = rules[l.rule];
      const name = r.nom || `${E.pretty(r.de?.[0] || '?')} → ${E.pretty(r.vers?.[0] || '?')}`;
      return `- ${l.sens === 'retour' ? '↩︎ ' : ''}${name} : ${l.open} sur ${l.total} ouvert${l.open > 1 ? 's' : ''} ce matin`;
    });
    const ok = await ntfy({
      title: '17 h : des places MAX reviennent pour demain',
      message: `Les réservations MAX non confirmées pour demain (${E.frDay(tomorrow)}) sont annulées à 17 h. `
        + `Les places libérées apparaissent en direct sur SNCF Connect : c’est le moment de vérifier.\n\n${lines.join('\n')}`,
      tags: ['alarm_clock', 'train'],
      priority: 4,
      click: legButtons(list)[0]?.url || SNCF_CONNECT,
      actions: legButtons(list),
      delay: String(Math.floor(at / 1000)),
    }, topic);
    if (ok) sent++;
  }
  return sent;
}

/* ---------- rappel de minuit ----------
   Au relevé du matin, la date qui arrive à J-30 n'est presque pas ouverte (0,2 % des départs le 25/11/2026) ; le
   relevé suivant la montre ouverte (12 %). Les places s'ouvrent donc entre deux relevés, souvent à minuit d'après
   les abonnés. Le robot programme un rappel à 23 h 55 quand cette date est un jour de voyage suivi. */
async function scheduleMidnightWindow(rules, deps, meta) {
  const today = E.parisDay(), target = E.addDays(today, 30);
  const at = E.parisToUTC(today, RAPPEL_MINUIT).getTime();
  meta.minuit = (meta.minuit || []).slice(-14);
  if (meta.minuit.includes(today) || at - Date.now() < 5 * 60e3) return 0;
  meta.minuit.push(today);
  const legs = E.tomorrowLegs(rules, deps, E.addDays(target, -1));
  const byTopic = new Map();
  for (const l of legs) {
    const t = topicFor(rules[l.rule]);
    if (!byTopic.has(t)) byTopic.set(t, []);
    byTopic.get(t).push(l);
  }
  let sent = 0;
  for (const [topic, list] of byTopic) {
    const lines = list.map(l => {
      const r = rules[l.rule];
      const name = r.nom || `${E.pretty(r.de?.[0] || '?')} → ${E.pretty(r.vers?.[0] || '?')}`;
      return `- ${l.sens === 'retour' ? '↩︎ retour ' : ''}${name} (${l.total} départ${l.total > 1 ? 's' : ''} dans ton créneau)`;
    });
    const ok = await ntfy({
      title: `Minuit : les places du ${E.frDay(target)} vont s’ouvrir`,
      message: `Les places MAX du ${E.frDayLong(target)} n’étaient pas encore ouvertes ce matin : elles arrivent d’ici demain matin, `
        + `souvent à minuit. Regarde SNCF Connect vers 0 h : si elles s’ouvrent à cette heure-là, tu passes avant le rush du matin.\n\n${lines.join('\n')}`,
      tags: ['crescent_moon', 'train'],
      priority: 4,
      click: legButtons(list)[0]?.url || SNCF_CONNECT,
      actions: legButtons(list),
      delay: String(Math.floor(at / 1000)),
    }, topic);
    if (ok) sent++;
  }
  return sent;
}

/* ---------- rappel de sauvegarde ----------
   Tous les 10 jours, un rappel (à Rob) pour exporter l'archive depuis l'app : un fichier CSV par tranche de 10 dates de
   voyage, sans doublon. Livré à 12 h 30 (ntfy, livraison différée) plutôt qu'au relevé du matin. */
async function remindExport(meta, index) {
  const today = E.parisDay();
  if (!index || (meta.rappelExport && E.diffDays(today, meta.rappelExport) < RAPPEL_EXPORT_JOURS)) return false;
  const dates = Object.keys(index.voyages).sort();
  if (!dates.length) return false;
  const fresh = meta.rappelExport ? dates.filter(d => d > E.addDays(meta.rappelExport, -2)) : dates;
  const at = E.parisToUTC(today, '12:30').getTime();
  const ok = await ntfy({
    title: 'FloRoBot : pense à exporter l’historique',
    message: `${dates.length} dates de voyage sont archivées, du ${E.frShort(dates[0])} au ${E.frShort(dates[dates.length - 1])}`
      + `${meta.rappelExport ? `, dont ${fresh.length} depuis le dernier rappel` : ''}.\n\nDans FloRoBot, onglet Guide → « Sauvegarde » : `
      + 'un fichier CSV par tranche de 10 dates, jamais deux fois la même. Il s’ouvre dans Excel.',
    tags: ['floppy_disk'],
    priority: 3,
    click: APP_URL ? `${APP_URL}#guide` : undefined,
    ...(at - Date.now() > 5 * 60e3 ? { delay: String(Math.floor(at / 1000)) } : {}),
  });
  if (ok) meta.rappelExport = today;
  return ok;
}

async function ntfy(msg, topic = NTFY_TOPIC) {
  if (process.env.NTFY_DRYRUN) { log('ALERTE (simulation) :', JSON.stringify(msg, null, 1)); return true; }
  if (!topic) { log('canal ntfy absent : alerte non envoyée'); return false; }
  try {
    const body = { topic, markdown: true, ...msg };
    if (APP_URL && !body.click) body.click = APP_URL;
    const res = await fetch(NTFY_SERVER, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    if (!res.ok) { log(`ntfy a répondu ${res.status}`); return false; }
    return true;
  } catch (e) { log(`ntfy injoignable : ${e.message}`); return false; }
}

// règle à plusieurs gares d'un côté : chaque ligne dit laquelle
function where(ch, rule) {
  const manyDe = (rule.de?.length || 0) > 1, manyVers = (rule.vers?.length || 0) > 1;
  if (manyDe && manyVers) return ` ${E.pretty(ch.x.o)} → ${E.pretty(ch.x.d)}`;
  const back = ch.sens === 'retour';
  if (manyVers) return back ? ` depuis ${E.pretty(ch.x.o)}` : ` vers ${E.pretty(ch.x.d)}`;
  if (manyDe) return back ? ` vers ${E.pretty(ch.x.d)}` : ` depuis ${E.pretty(ch.x.o)}`;
  return '';
}
const line = (ch, rule) => `${E.frDay(ch.x.date)} ${ch.x.dep}→${ch.x.arr}${where(ch, rule)} (J-${ch.J})`;
function deepLink(rule, ch) {
  if (!APP_URL) return '';
  const p = new URLSearchParams({ o: ch.x.o, d: ch.x.d, date: ch.x.date });
  const h = ch.sens === 'retour' && rule.heures_retour ? rule.heures_retour : rule.heures;
  if (h?.length === 2) { p.set('from', h[0]); p.set('to', h[1]); }
  return `${APP_URL}?${p}#trajet`;
}

async function sendAlerts(rules, changes, openNowByRule) {
  let sent = 0;
  for (const [i, rule] of rules.entries()) {
    const mine = changes.filter(ch => ch.rule === i);
    const opens = mine.filter(ch => ch.type === 'open').sort((a, b) => a.x.date.localeCompare(b.x.date) || a.x.depMin - b.x.depMin);
    const closes = mine.filter(ch => ch.type === 'close').sort((a, b) => a.x.date.localeCompare(b.x.date) || a.x.depMin - b.x.depMin);
    const notifyClose = rule.fermetures !== false;
    if (!opens.length && !(notifyClose && closes.length)) continue;
    const name = rule.nom || `${E.pretty(rule.de?.[0] || '?')} → ${E.pretty(rule.vers?.[0] || '?')}`;
    const parts = [];
    if (opens.length) parts.push(`🟢 **${opens.length} ouverture${opens.length > 1 ? 's' : ''}**\n` + opens.slice(0, 12).map(c => `- ${c.sens === 'retour' ? '↩︎ ' : ''}${line(c, rule)}`).join('\n') + (opens.length > 12 ? `\n- … et ${opens.length - 12} autres` : ''));
    if (notifyClose && closes.length) parts.push(`🔴 **${closes.length} fermeture${closes.length > 1 ? 's' : ''}**\n` + closes.slice(0, 8).map(c => `- ${c.sens === 'retour' ? '↩︎ ' : ''}${line(c, rule)}`).join('\n') + (closes.length > 8 ? `\n- … et ${closes.length - 8} autres` : ''));
    const now = openNowByRule[i];
    parts.push(`Ouverts en ce moment : ${now.open} départ${now.open > 1 ? 's' : ''} sur ${now.total}.`);
    const first = opens[0] || closes[0];
    const ok = await ntfy({
      title: `${name} : ${opens.length ? `${opens.length} départ${opens.length > 1 ? 's' : ''} à 0 € ouvert${opens.length > 1 ? 's' : ''}` : `${closes.length} départ${closes.length > 1 ? 's' : ''} fermé${closes.length > 1 ? 's' : ''}`}`,
      message: parts.join('\n\n').slice(0, 3900),
      tags: [opens.length ? 'green_circle' : 'red_circle', 'train'],
      priority: opens.length ? 5 : 2,
      click: opens.length ? E.sncfConnectLink(first.x.o, first.x.d, first.x.date, first.x.dep) : deepLink(rule, first) || undefined,
      actions: opens.length ? [{ action: 'view', label: 'Réserver sur SNCF Connect', url: E.sncfConnectLink(first.x.o, first.x.d, first.x.date, first.x.dep) }, ...(deepLink(rule, first) ? [{ action: 'view', label: 'Voir dans FloRoBot', url: deepLink(rule, first) }] : [])] : undefined,
    }, topicFor(rule));
    if (ok) sent++;
  }
  return sent;
}

/* ---------- programme ---------- */

async function main() {
  const meta = await readJson(path.join(PUB, 'meta.json'), { v: 1, snaps: [] });
  let remote = await fetchMeta();
  const lastSnap = meta.snaps[meta.snaps.length - 1];
  // Le matin, GitHub saute souvent des passages programmés : un passage lancé avant la publication du jour
  // guette la SNCF (toutes les 20 s) au lieu de repartir, pour alerter dans la minute qui suit la publication.
  const waitMin = Math.min(+(args.attendre || 0), 100);
  const nowMin = E.parisMinutes();
  if (waitMin > 0 && lastSnap && lastSnap.v === remote.version && lastSnap.day !== E.parisDay() && nowMin >= 5 * 60 && nowMin < 8 * 60 + 30) {
    const until = Math.min(Date.now() + waitMin * 60e3, E.parisToUTC(E.parisDay(), '08:30').getTime());
    log(`Publication du jour pas encore là : je guette la SNCF jusqu'à ${E.fmtMin(E.parisMinutes(new Date(until)))}.`);
    while (Date.now() < until && remote.version === lastSnap.v) {
      await sleep(20000);
      try { remote = await fetchMeta(); } catch (e) { log(`métadonnées injoignables : ${e.message}`); }
    }
    log(remote.version !== lastSnap.v ? 'Nouvelle publication détectée.' : 'Toujours rien : le prochain passage reprendra.');
  }
  log(`version SNCF : ${remote.version}${lastSnap ? ` (dernier relevé : ${lastSnap.v})` : ' (premier relevé)'}`);
  await setOutput('version', remote.version);
  if (lastSnap && lastSnap.v === remote.version) {
    // pas de nouvelle publication : il peut rester le rappel de 17 h à programmer (relevé du matin manqué, mise à jour du robot)
    const today = E.parisDay();
    const config = CONFIG ? await readJson(CONFIG, {}) : {};
    const rules = (config.alertes || []).filter(r => r && r.de?.length && r.vers?.length);
    const pending = (k, hhmm) => !(meta[k] || []).includes(today) && E.parisToUTC(today, hhmm).getTime() - Date.now() > 5 * 60e3;
    if (rules.length && (pending('rappels', RAPPEL_VEILLE) || pending('minuit', RAPPEL_MINUIT))) {
      const deps = E.normalizeRows(await fetchRows(remote.fields || []));
      log(`rappel de 17 h : ${await scheduleEveningWindow(rules, deps, meta)} notification(s) programmée(s)`);
      log(`rappel de minuit : ${await scheduleMidnightWindow(rules, deps, meta)} notification(s) programmée(s)`);
      await writeJson(path.join(PUB, 'meta.json'), meta);
      await setOutput('changed', 'true');
      return;
    }
    log('Pas de nouvelle publication : rien à faire.');
    await setOutput('changed', 'false');
    return;
  }

  const rows = await fetchRows(remote.fields || []);
  if (!Array.isArray(rows) || rows.length < MIN_ROWS) throw new Error(`Export suspect : ${rows?.length ?? 0} lignes (minimum ${MIN_ROWS}). Historique laissé intact.`);
  const deps = E.normalizeRows(rows);
  if (deps.length < MIN_ROWS / 4) throw new Error(`Seulement ${deps.length} départs exploitables : format inattendu. Historique laissé intact.`);
  const snapDay = E.parisDay(new Date(remote.at || Date.now()));
  const idx = lastSnap ? lastSnap.i + 1 : 0;
  const prevIdx = lastSnap ? lastSnap.i : -1;
  const gap = lastSnap ? E.diffDays(snapDay, lastSnap.day) : null;
  const countTransitions = !!lastSnap && gap >= 0 && gap <= 2;
  const openCount = deps.filter(x => x.ok).length;
  log(`${rows.length} lignes, ${deps.length} départs (${openCount} ouverts), relevé n°${idx} du ${snapDay}`);

  const config = CONFIG ? await readJson(CONFIG, {}) : {};
  const rules = (config.alertes || []).filter(r => r && r.de?.length && r.vers?.length);

  const stats = await readJson(path.join(PUB, 'stats.json'), { v: 1, c: {}, axe: {}, j: {}, daily: [] });
  stats.r ||= {};
  const files = await loadOdFiles();
  const byOd = new Map();
  for (const x of deps) {
    const k = x.o + '\u0000' + x.d;
    if (!byOd.has(k)) byOd.set(k, []);
    byOd.get(k).push(x);
  }
  for (const k of byOd.keys()) if (!files.has(k)) {
    const [o, d] = k.split('\u0000');
    files.set(k, { v: 1, o, d, last: -1, x: {}, c: {}, fs: {} });
  }

  const dayByIdx = new Map(meta.snaps.map(s => [s.i, s.day]));

  // archive : chaque date de voyage passée est écrite une fois pour toutes, avant que son détail puisse être allégé
  let index = null;
  try {
    index = await A.loadIndex(ARCH);
    if (lastSnap) {
      const byDate = A.pendingDates(files.values(), lastSnap.day, index);
      if (byDate.size) {
        const n = await A.writeDates(ARCH, byDate, meta.snaps, index);
        for (const [date, list] of byDate) (stats.y ||= {})[date] = A.networkSummary(list, date, dayByIdx);
        log(`archive : ${n} date(s) de voyage ajoutée(s) (${[...byDate.keys()].sort().join(', ')})`);
      }
    }
  } catch (e) {
    log(`archive en échec (${e.message}) : le détail reste dans l'historique, nouvel essai au prochain relevé`);
    index = null;
  }
  const canDrop = date => !!index?.voyages?.[date];

  dayByIdx.set(idx, snapDay);
  // la nuit écoulée : bilan des changements et note des prévisions faites la veille (compteurs figés avant le relevé)
  const night = A.newNight(snapDay, gap);
  const gIx = A.frozenIndex(stats.r);
  const lam = E.DECAY ** Math.max(1, gap || 1);
  if (lastSnap) E.decayCounters(stats.r, lam);
  const ctx = { night, gIx, lam, score: countTransitions && gap === 1, prevDay: lastSnap?.day, canDrop };
  const changes = [];
  const openNowByRule = rules.map(() => ({ open: 0, total: 0 }));
  for (const [k, file] of files) {
    const list = byOd.get(k) || [];
    const wantChanges = rules.length > 0 && list.some(x => rules.some(r => E.ruleMatches(r, x)));
    const ch = updateOd(file, list, idx, snapDay, prevIdx, countTransitions, stats, wantChanges, dayByIdx, ctx);
    if (wantChanges) {
      for (const c of ch) rules.forEach((r, i) => { const s = E.ruleMatches(r, c.x); if (s && c.x.date >= snapDay) changes.push({ ...c, rule: i, sens: s }); });
      for (const x of list) rules.forEach((r, i) => { if (x.date >= snapDay && E.ruleMatches(r, x)) { openNowByRule[i].total++; if (x.ok) openNowByRule[i].open++; } });
    }
    const empty = !Object.keys(file.x).length && !Object.keys(file.c).length && !Object.keys(file.y || {}).length;
    if (!empty) await writeJson(path.join(PUB, E.odPath(file.o, file.d)), file);
  }

  // statistiques du réseau
  const jcurve = Array.from({ length: 32 }, () => [0, 0]);
  for (const x of deps) { const J = E.diffDays(x.date, snapDay); if (J >= 0 && J < 32) { jcurve[J][0]++; if (x.ok) jcurve[J][1]++; } }
  stats.j[snapDay] = jcurve;
  for (const key of Object.keys(stats.j).sort().slice(0, -60)) delete stats.j[key];
  stats.daily = (stats.daily || []).filter(d => d.day !== snapDay);
  stats.daily.push({ day: snapDay, deps: deps.length, open: openCount });
  if (lastSnap) (stats.nuits ||= {})[snapDay] = A.roundNight(night);
  for (const key of Object.keys(stats.nuits || {}).sort().slice(0, -400)) delete stats.nuits[key];
  await writeJson(path.join(PUB, 'stats.json'), stats);

  // gares
  const st = new Map();
  for (const x of deps) for (const [n, i] of [[x.o, x.oi], [x.d, x.di]]) {
    if (!st.has(n)) st.set(n, { n, i: new Set(), c: 0 });
    const s = st.get(n); s.c++; if (i && i !== n) s.i.add(i);
  }
  await writeJson(path.join(PUB, 'stations.json'), [...st.values()].sort((a, b) => b.c - a.c).map(s => ({ n: s.n, i: [...s.i], c: s.c })));

  // index des trajets ayant un historique (évite à l'app de chercher des fichiers absents)
  const odIndex = {};
  for (const f of files.values()) if (Object.keys(f.x).length || Object.keys(f.c).length || Object.keys(f.y || {}).length) (odIndex[f.o] ||= []).push(f.d);
  for (const k in odIndex) odIndex[k].sort();
  await writeJson(path.join(PUB, 'od-index.json'), odIndex);

  // méta
  meta.first ||= snapDay;
  meta.keepPastDays = KEEP_PAST;
  meta.odCount = [...files.values()].filter(f => Object.keys(f.x).length).length;
  meta.snaps.push({ i: idx, v: remote.version, day: snapDay, at: remote.at || null, rows: rows.length, deps: deps.length, open: openCount, counted: countTransitions });
  if (rules.length) log(`rappel de 17 h : ${await scheduleEveningWindow(rules, deps, meta)} notification(s) programmée(s)`);
  if (rules.length) log(`rappel de minuit : ${await scheduleMidnightWindow(rules, deps, meta)} notification(s) programmée(s)`);
  try { if (await remindExport(meta, index)) log('rappel de sauvegarde programmé'); } catch (e) { log(`rappel de sauvegarde : ${e.message}`); }
  meta.updated = new Date().toISOString();
  await writeJson(path.join(PUB, 'meta.json'), meta);
  try { await A.writeReleves(ARCH, meta.snaps); } catch (e) { log(`liste des relevés non écrite : ${e.message}`); }
  log(`${meta.odCount} trajets suivis dans l'historique, ${changes.length} changements sur les alertes`);
  if (lastSnap) log(`nuit : ${night.t[1]} fermetures, ${night.t[2]} réouvertures, ${night.nv[0]} départs ajoutés, ${night.ds} disparus${night.f.n ? `, prévisions notées sur ${night.f.n} départs` : ''}`);

  // alertes
  if (idx === 0) {
    await ntfy({
      title: 'FloRoBot est en service',
      message: `Premier relevé réussi : **${openCount} départs ouverts** sur ${deps.length} dans les 30 prochains jours.\n\n`
        + (rules.length ? `${rules.length} alerte${rules.length > 1 ? 's' : ''} configurée${rules.length > 1 ? 's' : ''}. Tu seras prévenu à chaque ouverture.` : 'Aucune alerte configurée pour l’instant : ajoute tes trajets dans l’onglet Suivi.'),
      tags: ['white_check_mark', 'train'],
      priority: 3,
    });
  } else if (changes.length) {
    const n = await sendAlerts(rules, changes, openNowByRule);
    log(`${n} notification(s) envoyée(s)`);
  }
  await setOutput('changed', 'true');
}

main().catch(async e => {
  console.error('[robot] ÉCHEC :', e.stack || e.message);
  await setOutput('changed', 'false');
  process.exitCode = 1;
});
