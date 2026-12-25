#!/usr/bin/env node
/*
 * FloRoBot — archive complète : rien n'est jamais jeté.
 *
 * Chaque date de voyage, une fois passée, est écrite une fois pour toutes dans
 *   state/archive/voyages/AAAA-MM/AAAA-MM-JJ.csv.gz
 * une ligne par départ de tout le réseau MAX, une colonne par relevé du matin, de J-30 à J-0 :
 *   1 = ouvert à 0 € ce matin-là, 0 = complet, - = relevé fait mais départ absent des données SNCF,
 *   vide = pas de relevé ce matin-là (robot pas encore lancé, ou relevé manqué).
 * Séparateur « ; », UTF-8, lignes triées par gare de départ, gare d'arrivée puis heure. L'app ajoute le BOM pour Excel.
 *
 * Utilisé par collect.mjs à chaque relevé, et seul pour le rattrapage :
 *   node collector/archive.mjs --state state --sources ancien1 ancien2…
 * Chaque source est une ancienne version de la branche data (dossier contenant public/). Le rattrapage écrit les dates
 * absentes de l'archive, remet dans l'historique le détail des dates encore utiles à l'app (KEEP_PAST_DAYS, 35 par
 * défaut), recalcule le bilan réseau de chaque date, puis rejoue toutes les nuits (ouvertures, fermetures, injections
 * de places, fiabilité des prévisions).
 */
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as E from '../app/shared.js';

export const J_COLS = Array.from({ length: 31 }, (_, k) => `J-${30 - k}`);
export const COLS = ['date_voyage', 'jour', 'origine', 'code_origine', 'destination', 'code_destination', 'depart', 'arrivee', 'trains',
  ...J_COLS, 'releves', 'matins_ouverts', 'premier_J_ouvert', 'dernier_J_ouvert'];
export const RELEVES_COLS = ['releve', 'jour', 'publie_a', 'version_sncf', 'lignes', 'departs', 'ouverts', 'nuit_comptee'];

export async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}
export async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data));
}
export async function loadOdFiles(pub) {
  const files = new Map(), root = path.join(pub, 'od');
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

const cell = v => { const s = v == null ? '' : String(v); return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** Relevé du matin de chaque jour (le dernier si deux le même jour). */
export function dayIndex(snaps) {
  const m = new Map();
  for (const s of snaps) m.set(s.day, s.i);
  return m;
}

/** Les 31 états d'un départ, de J-30 à J-0. */
export function statesRow(e, date, idxOfDay) {
  const out = [];
  for (let J = 30; J >= 0; J--) {
    const i = idxOfDay.get(E.addDays(date, -J));
    if (i == null) { out.push(''); continue; }
    const k = i - e[5], ch = k >= 0 && k < e[6].length ? e[6][k] : '.';
    out.push(ch === '1' ? '1' : ch === '0' ? '0' : '-');
  }
  return out;
}

/** CSV d'une date de voyage. list : [{ o, d, e }] (e = entrée de l'historique). */
export function csvForDate(date, list, idxOfDay) {
  const jour = E.WEEKDAYS[E.isoWeekday(date) - 1];
  const rows = list.slice().sort((a, b) => (a.o < b.o ? -1 : a.o > b.o ? 1 : a.d < b.d ? -1 : a.d > b.d ? 1 : E.toMin(a.e[2]) - E.toMin(b.e[2])));
  let out = COLS.join(';') + '\n', ouverts = 0;
  for (const { o, d, e } of rows) {
    const st = statesRow(e, date, idxOfDay);
    let rel = 0, ouv = 0, premier = '', dernier = '';
    st.forEach((c, k) => { if (c === '1' || c === '0') rel++; if (c === '1') { ouv++; const J = 30 - k; if (premier === '') premier = J; dernier = J; } });
    if (ouv) ouverts++;
    out += [date, jour, o, e[0], d, e[1], e[2], e[3], e[4], ...st, rel, ouv, premier, dernier].map(cell).join(';') + '\n';
  }
  return { csv: out, lignes: rows.length, ouverts };
}

export async function loadIndex(dir) {
  const ix = await readJson(path.join(dir, 'index.json'), null);
  return ix && ix.voyages ? ix : { v: 1, colonnes: COLS, voyages: {} };
}
export const archivePath = date => `voyages/${date.slice(0, 7)}/${date}.csv.gz`;

/** Écrit les dates demandées. byDate : Map date -> [{ o, d, e }]. Retourne le nombre de dates écrites. */
export async function writeDates(dir, byDate, snaps, index) {
  const idxOfDay = dayIndex(snaps);
  let n = 0;
  for (const date of [...byDate.keys()].sort()) {
    const { csv, lignes, ouverts } = csvForDate(date, byDate.get(date), idxOfDay);
    const gz = gzipSync(Buffer.from(csv, 'utf8'), { level: 9 });
    const file = path.join(dir, archivePath(date));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, gz);
    let releves = 0;
    for (let J = 30; J >= 0; J--) if (idxOfDay.has(E.addDays(date, -J))) releves++;
    index.voyages[date] = { lignes, ouverts, releves, taille: csv.length, gz: gz.length };
    n++;
  }
  index.colonnes = COLS;
  index.maj = new Date().toISOString();
  await writeJson(path.join(dir, 'index.json'), index);
  return n;
}

export async function writeReleves(dir, snaps) {
  let out = RELEVES_COLS.join(';') + '\n';
  for (const s of snaps) out += [s.i, s.day, s.at || '', s.v || '', s.rows ?? '', s.deps ?? '', s.open ?? '', s.counted ? 1 : 0].map(cell).join(';') + '\n';
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'releves.csv'), out);
}

/** Regroupe par date les départs à archiver : dates passées (≤ lastDay) absentes de l'index. */
export function pendingDates(files, lastDay, index) {
  const byDate = new Map();
  for (const f of files) for (const [date, arr] of Object.entries(f.x || {})) {
    if (date > lastDay || index.voyages[date]) continue;
    if (!byDate.has(date)) byDate.set(date, []);
    const list = byDate.get(date);
    for (const e of arr) list.push({ o: f.o, d: f.d, e });
  }
  return byDate;
}

/** Bilan réseau d'une date (stats.y) : [départs, ouverts un jour, ouverts à l'ouverture, connus, J-7, connus, veille, connus]. */
export function networkSummary(list, date, dayByIdx) {
  const t = [0, 0, 0, 0, 0, 0, 0, 0];
  const byFile = new Map();
  for (const { o, d, e } of list) { const k = o + '\u0000' + d; if (!byFile.has(k)) byFile.set(k, []); byFile.get(k).push(e); }
  for (const entries of byFile.values()) {
    const { known, deps } = E.decodeSummary(E.summarizeDate(entries, date, dayByIdx));
    for (const x of deps) {
      t[0]++;
      if (x.f & E.YF.ever) t[1]++;
      if (known & E.YF.opening) { t[3]++; if (x.f & E.YF.opening) t[2]++; }
      if (known & E.YF.j7) { t[5]++; if (x.f & E.YF.j7) t[4]++; }
      if (known & E.YF.j1) { t[7]++; if (x.f & E.YF.j1) t[6]++; }
    }
  }
  return t;
}

/* ---------- nuits : ce que la SNCF a changé entre deux relevés, et fiabilité des prévisions ---------- */

// classes de probabilité annoncée (d'être ouvert au relevé suivant) pour la courbe de calibration
export const CAL = [0, 0.01, 0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 0.7, 0.85, 0.95, 1.0001];
export function newNight(day, gap) {
  return {
    day, g: gap, n: 0, o: 0,
    t: [0, 0, 0, 0],                       // restés ouverts, fermés, rouverts, restés fermés
    b10: [0, 0, 0, 0, 0, 0], b01: [0, 0, 0, 0, 0, 0], // fermetures et réouvertures par tranche de J
    nv: [0, 0],                           // départs ajoutés à une date déjà en vente (dont ouverts)
    ds: 0,                                // départs disparus des données
    j30: [0, 0],                          // départs de la date qui entre en vente (dont ouverts)
    v1: [0, 0],                           // fermés la veille au matin, dont rouverts le jour même (annulations de 17 h)
    f: { n: 0, b: 0, b0: 0, cal: CAL.slice(1).map(() => [0, 0, 0]) },
  };
}
const calBin = p => { let k = 0; while (k < CAL.length - 2 && p >= CAL[k + 1]) k++; return k; };
/** Note une prévision : p (FloRoBot) et p0 (moyenne du réseau) = probabilité d'être ouvert ; y = 1 si ouvert. */
export function scorePrediction(night, p, p0, y) {
  const f = night.f;
  f.n++; f.b += (p - y) ** 2; f.b0 += (p0 - y) ** 2;
  const c = f.cal[calBin(p)]; c[0]++; c[1] += p; c[2] += y;
}
/** Une transition observée entre deux relevés consécutifs (prev, cur : '1' ou '0'). */
export function tallyTransition(night, prev, cur, J) {
  const t = prev === '1' ? (cur === '1' ? 0 : 1) : (cur === '1' ? 2 : 3);
  night.t[t]++;
  if (t === 1) night.b10[E.bucketOf(J)]++;
  if (t === 2) night.b01[E.bucketOf(J)]++;
  if (J === 0 && prev === '0') { night.v1[0]++; if (cur === '1') night.v1[1]++; }
  return t;
}
export function roundNight(night) {
  night.f.b = Math.round(night.f.b * 1000) / 1000;
  night.f.b0 = Math.round(night.f.b0 * 1000) / 1000;
  night.f.cal = night.f.cal.map(([n, sp, sy]) => [n, Math.round(sp * 1000) / 1000, sy]);
  return night;
}
/** Probabilités annoncées d'être ouvert au relevé suivant : FloRoBot (lissage trajet / créneau / jour) et réseau seul. */
export function predictOpen(odIx, gIx, wd, sl, b, prev) {
  const r = E.fastRates(odIx, gIx, wd, sl, b);
  const r0 = E.smoothRates(gIx.byB[b], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]);
  return prev === '1' ? [1 - r.close, 1 - r0.close] : [r.reopen, r0.reopen];
}
export const frozenIndex = c => { const copy = {}; for (const k in c || {}) copy[k] = c[k].slice(); return E.counterIndex(copy); };

/** Rejoue toutes les nuits à partir du détail complet (rattrapage).
 *  entries : [[clé, { o, d, x }]]. Retourne { nuits, c, r, fileR } : compteurs bruts et récents (oubli progressif)
 *  rejoués pour le réseau, et compteurs récents de chaque trajet (Map clé -> r). */
export function replayNights(entries, snaps) {
  const nuits = {}, gC = {}, gR = {}, fileR = entries.map(() => ({}));
  const stateAt = (e, i) => { const k = i - e[5]; return k >= 0 && k < e[6].length ? e[6][k] : null; };
  // départs par date, une fois pour toutes
  const work = entries.map(([, f]) => Object.entries(f.x || {}).map(([date, arr]) => ({ date, wd: E.isoWeekday(date), arr: arr.map(e => ({ e, sl: E.slotOf(E.toMin(e[2])) })) })));
  for (let k = 1; k < snaps.length; k++) {
    const p = snaps[k - 1], q = snaps[k], gap = E.diffDays(q.day, p.day);
    const night = newNight(q.day, gap), score = gap === 1 && q.counted, bumps = [];
    const gIx = frozenIndex(gR);
    work.forEach((dates, fi) => {
      const odIx = frozenIndex(fileR[fi]);
      for (const { date, wd, arr } of dates) {
        if (date < q.day) continue;
        const J = E.diffDays(date, q.day);
        for (const { e, sl } of arr) {
          const cq = stateAt(e, q.i);
          if (cq == null) continue;
          if (cq === '.') { const cp = stateAt(e, p.i); if (cp === '1' || cp === '0') night.ds++; continue; }
          night.n++; if (cq === '1') night.o++;
          if (e[5] === q.i) {
            const t = E.diffDays(date, p.day) > 30 ? night.j30 : night.nv;
            t[0]++; if (cq === '1') t[1]++;
            continue;
          }
          const cp = stateAt(e, p.i);
          if (cp !== '1' && cp !== '0') continue;
          const b = E.bucketOf(J);
          if (score) { const [pp, p0] = predictOpen(odIx, gIx, wd, sl, b, cp); scorePrediction(night, pp, p0, cq === '1' ? 1 : 0); }
          const t = tallyTransition(night, cp, cq, J);
          if (q.counted) bumps.push([fi, `${wd}|${sl}|${b}`, t]);
        }
      }
    });
    const lam = E.DECAY ** Math.max(1, gap);
    E.decayCounters(gR, lam);
    for (const r of fileR) E.decayCounters(r, lam);
    for (const [fi, key, t] of bumps) {
      (gC[key] ||= [0, 0, 0, 0])[t]++;
      (gR[key] ||= [0, 0, 0, 0])[t]++;
      (fileR[fi][key] ||= [0, 0, 0, 0])[t]++;
    }
    nuits[q.day] = roundNight(night);
  }
  for (const r of [gR, ...fileR]) E.decayCounters(r, 1);
  return { nuits, c: gC, r: gR, fileR: new Map(entries.map(([k], i) => [k, fileR[i]])) };
}

/* ---------- rattrapage ---------- */

async function backfill(stateDir, sourceDirs, keep) {
  const PUB = path.join(stateDir, 'public'), ARCH = path.join(stateDir, 'archive');
  const meta = await readJson(path.join(PUB, 'meta.json'), null);
  if (!meta?.snaps?.length) throw new Error('Pas d’historique dans ' + PUB);
  const stats = await readJson(path.join(PUB, 'stats.json'), { v: 1, c: {}, axe: {}, j: {}, daily: [] });
  const files = await loadOdFiles(PUB);
  const lastDay = meta.snaps[meta.snaps.length - 1].day;
  const dayOf = new Map(meta.snaps.map(s => [s.i, s.day]));

  const sources = [];
  for (const dir of sourceDirs) {
    const m = await readJson(path.join(dir, 'public', 'meta.json'), null);
    if (!m?.snaps?.length) { console.log(`[archive] source ignorée (pas d'historique) : ${dir}`); continue; }
    for (const s of m.snaps) if (dayOf.get(s.i) !== s.day) throw new Error(`Source ${dir} : relevé n°${s.i} du ${s.day} inconnu de l'historique actuel`);
    sources.push({ dir, last: m.snaps[m.snaps.length - 1].i, files: await loadOdFiles(path.join(dir, 'public')) });
  }
  sources.sort((a, b) => b.last - a.last);

  // détail le plus récent de chaque date : l'historique actuel d'abord, puis les sources de la plus récente à la plus ancienne
  const union = new Map();
  for (const [k, f] of files) union.set(k, { o: f.o, d: f.d, x: { ...f.x } });
  let fromSources = 0;
  for (const s of sources) for (const [k, f] of s.files) {
    let u = union.get(k);
    if (!u) union.set(k, u = { o: f.o, d: f.d, x: {} });
    for (const [date, arr] of Object.entries(f.x || {})) if (!(date in u.x)) { u.x[date] = arr; fromSources++; }
  }
  console.log(`[archive] ${sources.length} source(s), ${fromSources} dates de trajet retrouvées`);

  // 1. archive des dates passées
  const index = await loadIndex(ARCH);
  const byDate = pendingDates(union.values(), lastDay, index);
  const written = await writeDates(ARCH, byDate, meta.snaps, index);
  await writeReleves(ARCH, meta.snaps);
  console.log(`[archive] ${written} date(s) écrite(s) : ${[...byDate.keys()].sort().join(', ') || '—'}`);

  // 2. le détail des dates encore utiles revient dans l'historique
  let restored = 0;
  for (const [k, u] of union) {
    let f = files.get(k);
    for (const [date, arr] of Object.entries(u.x)) {
      if (E.diffDays(lastDay, date) > keep) continue;
      if (!f) files.set(k, f = { v: 1, o: u.o, d: u.d, last: -1, x: {}, c: {}, fs: {} });
      if (date in f.x) continue;
      f.x[date] = arr.slice().sort((a, b) => E.toMin(a[2]) - E.toMin(b[2]));
      if (f.y) delete f.y[date];
      restored++;
    }
  }
  console.log(`[archive] ${restored} dates de trajet remises dans l'historique (${keep} jours)`);

  // 3. bilan réseau de chaque date passée (recalculé, jamais additionné deux fois)
  const allByDate = new Map();
  for (const u of union.values()) for (const [date, arr] of Object.entries(u.x)) {
    if (date > lastDay) continue;
    if (!allByDate.has(date)) allByDate.set(date, []);
    for (const e of arr) allByDate.get(date).push({ o: u.o, d: u.d, e });
  }
  stats.y ||= {};
  for (const [date, list] of allByDate) stats.y[date] = networkSummary(list, date, dayOf);

  // 4. nuits rejouées, avec les prévisions que FloRoBot aurait faites chaque soir
  const { nuits, c, r, fileR } = replayNights([...union.entries()], meta.snaps);
  stats.nuits = { ...(stats.nuits || {}), ...nuits };
  stats.r = r;
  for (const [k, f] of files) f.r = fileR.get(k) || {};
  const diff = Object.keys({ ...c, ...stats.c }).filter(k => String(c[k]) !== String(stats.c[k]));
  console.log(`[archive] ${Object.keys(nuits).length} nuits rejouées ; compteurs ${diff.length ? `différents sur ${diff.length} cases` : 'identiques'} à ceux du robot`);

  for (const f of files.values()) {
    const empty = !Object.keys(f.x).length && !Object.keys(f.c || {}).length && !Object.keys(f.y || {}).length;
    if (!empty) await writeJson(path.join(PUB, E.odPath(f.o, f.d)), f);
  }
  const odIndex = {};
  for (const f of files.values()) if (Object.keys(f.x).length || Object.keys(f.c || {}).length || Object.keys(f.y || {}).length) (odIndex[f.o] ||= []).push(f.d);
  for (const k in odIndex) odIndex[k].sort();
  await writeJson(path.join(PUB, 'od-index.json'), odIndex);
  meta.keepPastDays = keep;
  meta.odCount = [...files.values()].filter(f => Object.keys(f.x).length).length;
  meta.rattrapage = { le: new Date().toISOString(), sources: sources.map(s => path.basename(s.dir)), dates: written, remises: restored };
  await writeJson(path.join(PUB, 'meta.json'), meta);
  await writeJson(path.join(PUB, 'stats.json'), stats);
  return { written, restored };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2), opt = { sources: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--state') opt.state = argv[++i];
    else if (argv[i] === '--sources') while (argv[i + 1] && !argv[i + 1].startsWith('--')) opt.sources.push(argv[++i]);
  }
  backfill(path.resolve(opt.state || 'state'), opt.sources.map(s => path.resolve(s)), +(process.env.KEEP_PAST_DAYS || 35))
    .then(r => console.log(`[archive] rattrapage terminé : ${r.written} date(s) archivée(s), ${r.restored} remise(s)`))
    .catch(e => { console.error('[archive] ÉCHEC :', e.stack || e.message); process.exitCode = 1; });
}
