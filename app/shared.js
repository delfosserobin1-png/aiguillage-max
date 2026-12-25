/*
 * Aiguillage — moteur partagé entre l'app (navigateur) et le robot (Node).
 * Aucune dépendance. Toutes les dates sont des chaînes 'AAAA-MM-JJ' (jour de Paris),
 * toutes les heures des minutes depuis minuit.
 */

export const API_BASE = 'https://ressources.data.sncf.com/api/explore/v2.1/catalog/datasets/tgvmax';
export const WANTED_FIELDS = ['date', 'train_no', 'origine_iata', 'destination_iata', 'origine', 'destination',
  'heure_depart', 'heure_arrivee', 'od_happy_card', 'axe', 'entity'];
export const REQUIRED_FIELDS = ['date', 'train_no', 'origine', 'destination', 'heure_depart', 'heure_arrivee', 'od_happy_card'];

/* Règles MAX JEUNE (aide SNCF Connect, novembre 2026). */
export const RULES = {
  maxSlots: 6,               // trajets à 0 € réservés en même temps
  openDaysBefore: 30,        // ouverture des réservations à J-30
  freeRefundDaysBefore: 7,   // billet MAX AVANTAGE -30 % : remboursable sans frais jusqu'à J-7 inclus
  lateFeeTgvInoui: 19,       // ensuite : 19 € sur TGV INOUI
  confirmFromDaysBefore: 2,  // confirmation possible dès J-2…
  confirmDeadline: '17:00',  // …et jusqu'à la veille 17 h, sinon annulation automatique
};

export const WEEKDAYS = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
export const WEEKDAYS_LONG = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
export const SLOT_BOUNDS = [0, 540, 720, 900, 1020, 1200, 1440];
export const SLOT_LABELS = ['avant 9 h', '9 h–12 h', '12 h–15 h', '15 h–17 h', '17 h–20 h', 'après 20 h'];
export const BUCKET_LABELS = ['J-1 / J-0', 'J-2 à J-3', 'J-4 à J-7', 'J-8 à J-14', 'J-15 à J-21', 'J-22 et +'];

/* ---------- heures et jours ---------- */

export function toMin(hhmm) {
  if (hhmm == null) return NaN;
  const m = String(hhmm).match(/(\d{1,2})\D?(\d{2})/);
  return m ? (+m[1]) * 60 + (+m[2]) : NaN;
}
export function fmtMin(min) {
  if (!Number.isFinite(min)) return '';
  const v = ((Math.round(min) % 1440) + 1440) % 1440;
  return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
}
export function fmtDur(min) {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}

const DAY_MS = 86400000;
export function parseDay(ds) { const [y, m, d] = String(ds).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); }
export function fmtDay(ts) { return new Date(ts).toISOString().slice(0, 10); }
export function addDays(ds, n) { return fmtDay(parseDay(ds) + n * DAY_MS); }
export function diffDays(a, b) { return Math.round((parseDay(a) - parseDay(b)) / DAY_MS); }
export function isoWeekday(ds) { const w = new Date(parseDay(ds)).getUTCDay(); return w === 0 ? 7 : w; }
export function slotOf(min) { for (let i = 0; i < 6; i++) if (min < SLOT_BOUNDS[i + 1]) return i; return 5; }
export function bucketOf(J) { return J <= 1 ? 0 : J <= 3 ? 1 : J <= 7 ? 2 : J <= 14 ? 3 : J <= 21 ? 4 : 5; }

const TZ = 'Europe/Paris';
let partsFmt = null;
function parisParts(date) {
  partsFmt ||= new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  return Object.fromEntries(partsFmt.formatToParts(date).map(p => [p.type, p.value]));
}
export function parisDay(date = new Date()) { const p = parisParts(date); return `${p.year}-${p.month}-${p.day}`; }
export function parisMinutes(date = new Date()) { const p = parisParts(date); return (+p.hour) * 60 + (+p.minute); }
/** Instant UTC correspondant à une heure de Paris (gère l'heure d'été). */
export function parisToUTC(ds, hhmm) {
  const [y, m, d] = ds.split('-').map(Number);
  const min = toMin(hhmm);
  const target = Date.UTC(y, m - 1, d, Math.floor(min / 60), min % 60);
  let guess = target;
  for (let k = 0; k < 3; k++) {
    const p = parisParts(new Date(guess));
    const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    if (wall === target) break;
    guess += target - wall;
  }
  return new Date(guess);
}

const dayFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayFmtLong = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
export function frDay(ds) { return dayFmt.format(new Date(parseDay(ds))).replace(/\.(?=\s|$)/g, ''); }
export function frDayLong(ds) { return dayFmtLong.format(new Date(parseDay(ds))); }
export function frShort(ds) { return `${ds.slice(8, 10)}/${ds.slice(5, 7)}`; }

/* ---------- noms de gares ---------- */

export function slugify(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
}
export function odPath(o, d) { return `od/${slugify(o)}/${slugify(d)}.json`; }
export function fold(s) { return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase(); }

/** Nom lisible : "MARSEILLE ST CHARLES" -> "Marseille St Charles". */
export function pretty(name) {
  return String(name).toLowerCase().replace(/(^|[\s(\/-])([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase())
    .replace(/\bTgv\b/g, 'TGV').replace(/\bCdg(\d?)\b/g, 'CDG$1').replace(/\(Intramuros\)/, '(intramuros)');
}

/* Lien SNCF Connect pré-rempli : la même phrase que dans sa barre de recherche (« Paris Lyon le 26 novembre à 19h »)
   ouvre directement la liste des trains. */
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
/* Carte Avantage (Jeune, Adulte, Senior) : prix maximum garanti en 2de sur TGV INOUI et INTERCITÉS, selon la durée du
   trajet direct : 49 € sous 1 h 30, 69 € de 1 h 30 à 3 h, 89 € au-delà. Rien pour les cars (entité AUTOCAR SNCF). */
/* ===== Réseau complet (index du robot, d'après le GTFS national SNCF) : trajets avec un TER, un car ou un OUIGO Train Classique ===== */
export const NET_LABEL = { T: 'TER', C: 'car TER', R: 'tram-train', N: 'navette', I: 'Intercités', O: 'OUIGO Train Classique' };
// correspondances : confortable à partir de 15 min, « chaude » de 5 à 14 min ; dans une ville à plusieurs gares, 60 et 25 min
export const CHANGE = { ok: 15, min: 5, cityOk: 60, cityMin: 25 };
export function haversineKm([la1, lo1], [la2, lo2]) {
  const r = Math.PI / 180, x = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo2 - lo1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
}
/* Régions TER : villes repères (latitude, longitude) ; une gare appartient à la région de la ville repère la plus proche. */
const REGION_PTS = {
  ARA: '45.76,4.84 45.19,5.72 45.44,4.39 45.78,3.08 45.9,6.13 45.57,5.92 44.93,4.89 46.21,5.23 46.57,3.33 44.93,2.44 45.04,3.88 44.73,4.6 45.53,4.87 46.13,3.43',
  BFC: '47.32,5.04 47.24,6.02 47.8,3.57 46.99,3.16 46.31,4.83 47.64,6.86 46.67,5.55 47.62,6.15 46.78,4.85 47.09,5.49 46.9,6.35',
  BRE: '48.11,-1.68 48.39,-4.49 48,-4.1 47.66,-2.76 48.51,-2.76 47.75,-3.37 48.65,-2.01 48.58,-3.83 48.36,-1.2',
  CVL: '47.9,1.9 47.39,0.69 47.59,1.33 47.08,2.4 48.45,1.49 46.81,1.69 47.22,2.07 47.79,1.07 48,2.73 47.68,2.63',
  GES: '48.57,7.75 49.12,6.18 48.69,6.18 49.26,4.03 47.75,7.34 48.3,4.08 48.96,4.36 49.77,4.72 48.17,6.45 48.08,7.36 48.77,5.16 48.11,5.14 49.36,6.17',
  HDF: '50.63,3.06 49.89,2.3 50.29,2.78 49.43,2.08 49.56,3.62 50.95,1.86 50.73,1.61 50.36,3.52 49.85,3.29 49.42,2.83 51.03,2.37 50.18,3.24',
  NOR: '49.44,1.1 49.18,-0.37 49.49,0.11 49.63,-1.62 49.02,1.15 48.43,0.09 49.12,-1.09 49.92,1.08 49.15,0.23 48.84,-1.6 48.76,0.64',
  NAQ: '44.84,-0.58 45.83,1.26 46.58,0.34 46.16,-1.15 43.3,-0.37 43.49,-1.47 45.65,0.16 45.18,0.72 44.2,0.62 46.32,-0.46 43.89,-0.5 46.17,1.87 45.27,1.77 45.16,1.53 45.75,-0.63 44.4,-1.17',
  OCC: '43.6,1.44 43.61,3.88 43.84,4.36 42.7,2.9 43.18,3 43.34,3.21 43.21,2.35 43.93,2.15 44.35,2.57 43.23,0.08 44.02,1.35 44.45,1.44 44.52,3.5 43.65,0.59 42.96,1.61 44.12,4.08',
  PDL: '47.22,-1.55 47.47,-0.55 48,0.2 48.07,-0.77 46.67,-1.43 47.27,-2.21 47.26,-0.08 47.06,-0.88 47.85,-0.33',
  PAC: '43.3,5.37 43.7,7.27 43.12,5.93 43.95,4.81 43.53,5.45 44.56,6.08 44.09,6.24 43.55,7.01 43.68,4.63 44.2,5.95',
  IDF: '48.86,2.35 48.8,2.13 48.54,2.66 49.05,2.1 48.63,2.44 48.96,2.88 48.99,1.72 48.43,2.16 48.64,1.83 48.56,3.3 48.41,2.7',
};
export const REGION_NAMES = { ARA: 'Auvergne-Rhône-Alpes', BFC: 'Bourgogne-Franche-Comté', BRE: 'Bretagne', CVL: 'Centre-Val de Loire', GES: 'Grand Est', HDF: 'Hauts-de-France', NOR: 'Normandie', NAQ: 'Nouvelle-Aquitaine', OCC: 'Occitanie', PDL: 'Pays de la Loire', PAC: 'Provence-Alpes-Côte d’Azur', IDF: 'Île-de-France' };
const REGION_LIST = Object.entries(REGION_PTS).flatMap(([r, s]) => s.split(' ').map(p => { const [la, lo] = p.split(',').map(Number); return [r, la, lo]; }));
export function regionOf(coord) {
  if (!coord) return null;
  let best = null, bd = Infinity;
  for (const [r, la, lo] of REGION_LIST) { const d = (la - coord[0]) ** 2 + ((lo - coord[1]) * Math.cos(coord[0] * Math.PI / 180)) ** 2; if (d < bd) { bd = d; best = r; } }
  return best;
}
/* Réduction de la Carte Avantage Jeune sur les TER, par région (SNCF Voyageurs, page « Cartes de réduction », mise à jour
   du 17 décembre 2026) : [mini, maxi] ; 25/50 % = selon le calendrier voyageurs TER ; 0 = carte non acceptée.
   En Auvergne-Rhône-Alpes, plus de réduction à partir du 1er janvier 2027. */
export function terReduction(region, date) {
  if (region === 'ARA') return date >= '2027-01-01' ? [0, 0] : [0.25, 0.5];
  return { BFC: [0, 0], BRE: [0.3, 0.3], CVL: [0.25, 0.25], GES: [0.25, 0.25], HDF: [0.25, 0.25], NOR: [0.3, 0.3], NAQ: [0.3, 0.3], OCC: [0.25, 0.5], PDL: [0.3, 0.3], PAC: [0, 0] }[region] || null;
}
// prix TER estimé (les tarifs TER ne sont plus publiés) : plein tarif ≈ 2 € + 0,16 €/km de voie, voie ≈ 1,15 × vol d'oiseau ;
// réduction Carte Avantage Jeune de la région (trajet entre deux régions : la moins avantageuse des deux ; un bout en
// Île-de-France compte pour l'autre région) ; sans région connue : 25 à 50 %
export function netFare(km, { ra = null, rb = null, date = '' } = {}) {
  if (!Number.isFinite(km)) return null;
  const plein = 2 + 0.16 * km * 1.15;
  const regs = [ra, rb].filter(r => r && r !== 'IDF');
  const reds = [...new Set(regs)].map(r => terReduction(r, date)).filter(Boolean);
  let red = [0.25, 0.5], label = 'réduction selon la région (25 à 50 %)';
  if (reds.length) {
    red = reds.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1])]);
    const reg = [...new Set(regs)].map(r => REGION_NAMES[r]).join(' / ');
    label = red[1] === 0 ? `Carte Avantage non acceptée (${reg})` : red[0] === red[1] ? `-${Math.round(red[0] * 100)} % Carte Avantage (${reg})` : `-${Math.round(red[0] * 100)} à -${Math.round(red[1] * 100)} % Carte Avantage (${reg})`;
  }
  const r2 = v => Math.round(v * 2) / 2;
  return { min: r2(plein * (1 - red[1])), max: r2(plein * (1 - red[0])), plein: Math.round(plein), label };
}
export function runsOn(mask36, base, date) {
  const i = diffDays(date, base), m = parseInt(mask36, 36);
  return i >= 0 && i < 53 && Math.floor(m / 2 ** i) % 2 === 1;
}
/** Trajets combinant un train MAX et un TER (ou car, OUIGO Train Classique) au départ et/ou à l'arrivée,
 *  plus les trains hors MAX directs. O, D : { name: nom dans les données MAX ou null, uics }. */
export function mixedOptions({ O, D, date, gO, gD, net, rows, from = 0, to = 1439 }) {
  const coord = new Map(net.stations.map(s => [s[0], [s[2], s[3]]]));
  const name = new Map(net.stations.map(s => [s[0], s[1]]));
  const km = (a, b) => (coord.has(a) && coord.has(b) ? haversineKm(coord.get(a), coord.get(b)) : NaN);
  const hub = i => net.hubs[i];
  const pre = [], post = [];
  for (const g of gO) for (const e of g.t) if (runsOn(e[3], g.base, date)) for (const [h, t] of e[7]) if (hub(h)[0] !== O.name) pre.push({ hub: hub(h)[0], at: hub(h)[1], st: g.uic, dep: e[5], arr: t, cat: e[1], num: e[2] });
  for (const g of gD) for (const e of g.t) if (runsOn(e[3], g.base, date)) for (const [h, t] of e[6]) if (hub(h)[0] !== D.name) post.push({ hub: hub(h)[0], at: hub(h)[1], st: g.uic, dep: t, arr: e[4], cat: e[1], num: e[2] });
  const intra = n => /intramuros/i.test(n);
  const gapOk = (gap, n) => gap >= (intra(n) ? CHANGE.cityMin : CHANGE.min);
  const hot = (gap, n) => gap < (intra(n) ? CHANGE.cityOk : CHANGE.ok);
  const netLeg = (x, a, b) => ({ net: true, cat: x.cat, num: x.num, oName: name.get(a) || '', dName: name.get(b) || '', depMin: x.dep, arrMin: x.arr, fare: netFare(km(a, b), { ra: regionOf(coord.get(a)), rb: regionOf(coord.get(b)), date }) });
  const out = [], seen = new Set();
  for (const m of rows) {
    if (m.date !== date) continue;
    const needPre = m.o !== O.name, needPost = m.d !== D.name;
    if (!needPre && !needPost) continue;
    let a = null, b = null;
    if (needPre) for (const p of pre) if (p.hub === m.o && gapOk(m.depMin - p.arr, m.o) && (!a || p.arr > a.arr || (p.arr === a.arr && p.dep > a.dep))) a = p;
    if (needPre && !a) continue;
    if (needPost) for (const p of post) if (p.hub === m.d && gapOk(p.dep - m.arrMin, m.d) && (!b || p.dep < b.dep || (p.dep === b.dep && p.arr < b.arr))) b = p;
    if (needPost && !b) continue;
    const depMin = a ? a.dep : m.depMin, arrMin = b ? b.arr : m.arrMin;
    if (depMin < from || depMin > to) continue;
    const key = depMin + '|' + arrMin + '|' + m.trains.join('/');
    if (seen.has(key)) continue;
    seen.add(key);
    const legs = [], changes = [];
    if (a) { legs.push(netLeg(a, a.st, a.at)); const gap = m.depMin - a.arr; changes.push({ at: m.o, gap, hot: hot(gap, m.o), city: intra(m.o) }); }
    legs.push(m);
    if (b) { legs.push(netLeg(b, b.at, b.st)); const gap = b.dep - m.arrMin; changes.push({ at: m.d, gap, hot: hot(gap, m.d), city: intra(m.d) }); }
    const fares = legs.filter(l => l.net).map(l => l.fare);
    const fare = fares.every(Boolean) ? { min: fares.reduce((s, f) => s + f.min, 0), max: fares.reduce((s, f) => s + f.max, 0) } : null;
    out.push({ depMin, arrMin, dur: arrMin - depMin, legs, changes, free: m.ok, fare });
  }
  // trains hors MAX directs : le même trajet passe par la gare de départ puis par celle d'arrivée
  const atD = new Map();
  for (const g of gD) for (const e of g.t) if (runsOn(e[3], g.base, date)) atD.set(e[0], { e, uic: g.uic });
  for (const g of gO) for (const e of g.t) {
    const d = atD.get(e[0]);
    if (!d || !runsOn(e[3], g.base, date) || d.e[4] <= e[5] || e[5] < from || e[5] > to) continue;
    const key = 'n' + e[0] + '|' + e[5];
    if (seen.has(key)) continue;
    seen.add(key);
    const leg = netLeg({ cat: e[1], num: e[2], dep: e[5], arr: d.e[4] }, g.uic, d.uic);
    out.push({ depMin: e[5], arrMin: d.e[4], dur: d.e[4] - e[5], legs: [leg], changes: [], free: false, fare: leg.fare, direct: true });
  }
  return out.sort((x, y) => (y.free - x.free) || ((x.fare?.max ?? 99) - (y.fare?.max ?? 99)) || x.dur - y.dur).slice(0, 8);
}

// grille officielle SNCF (open data) : fourchette de prix par trajet ; « Tarif Avantage » = prix avec la Carte Avantage
export const TARIFS_API = 'https://ressources.data.sncf.com/api/explore/v2.1/catalog/datasets/tarifs-tgv-inoui-ouigo/records';
export function tarifPattern(name) {
  const f = fold(name), intra = /\(INTRAMUROS\)/.test(f);
  const n = f.replace(/\s*\(INTRAMUROS\)\s*/, ' ').replace(/[.\s]+$/, '').trim();
  return intra ? n + '*' : n;
}
export function pickFare(rows) {
  let rs = (rows || []).filter(r => r.profil_tarifaire === 'Tarif Avantage' && /INOUI/i.test(r.transporteur)), kind = 'avantage';
  if (!rs.length) { rs = (rows || []).filter(r => r.profil_tarifaire === 'Tarif Normal' && /OUIGO/i.test(r.transporteur)); kind = 'ouigo'; }
  if (!rs.length) return null;
  const min = Math.min(...rs.map(r => +r.prix_minimum)), max = Math.max(...rs.map(r => +r.prix_maximum));
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max, kind } : null;
}
export const euros = n => (Math.round(n * 100) % 100 ? (Math.round(n * 100) / 100).toFixed(2).replace('.', ',') : String(Math.round(n)));

export function capAvantage(leg) {
  if (!leg || /AUTOCAR/i.test(leg.entity || '') || !Number.isFinite(leg.dur)) return null;
  return leg.dur < 90 ? 49 : leg.dur <= 180 ? 69 : 89;
}
export function sncfConnectLink(o, d, date, hhmm) {
  const name = st => pretty(String(st).replace(/\s*\(intramuros\)\s*/i, ' ').replace(/\bSTE\b/g, 'SAINTE').replace(/\bST\b/g, 'SAINT').trim());
  const [, m, day] = String(date).split('-').map(Number);
  const min = hhmm ? toMin(hhmm) : NaN;
  const q = `${name(o)} ${name(d)} le ${day} ${MOIS[m - 1]}${Number.isFinite(min) ? ` à ${Math.floor(min / 60)}h` : ''}`;
  return `https://www.sncf-connect.com/home/search?userInput=${encodeURIComponent(q).replace(/%20/g, '+')}`;
}

/* Gares proches les unes des autres (même agglomération ou gare TGV de la ville). */
const NEAR_GROUPS = [
  [/^PARIS\b/, /MARNE.LA.VALL/, /^MASSY/, /AEROPORT.CDG|ROISSY/],
  [/^MARSEILLE/, /^AIX.EN.PROVENCE/],
  [/^METZ/, /^NANCY/, /LORRAINE/],
  [/^REIMS/, /CHAMPAGNE/],
  [/^TOURS\b/, /PIERRE.DES.CORPS/],
  [/^AMIENS/, /HAUTE.PICARDIE/],
  [/^BELFORT/, /MONTBELIARD/],
  [/^NICE\b/, /^ANTIBES/, /^CANNES/],
  [/^CHAMBERY/, /^AIX.LES.BAINS/],
  [/^ARRAS/, /^DOUAI/],
];
const firstWord = s => fold(s).split(/[\s(\/-]+/)[0];
export function nearbyStations(name, all) {
  const N = fold(name);
  const out = new Set();
  for (const g of NEAR_GROUPS) {
    if (!g.some(re => re.test(N))) continue;
    for (const s of all) if (g.some(re => re.test(fold(s)))) out.add(s);
  }
  const fw = firstWord(name);
  if (fw.length >= 4) for (const s of all) if (firstWord(s) === fw) out.add(s);
  out.delete(name);
  return [...out].sort();
}

/* ---------- données SNCF ---------- */

const clean = v => (v == null ? '' : String(v).trim());

/**
 * Lignes brutes du jeu « tgvmax » -> départs.
 * Deux rames d'un même départ (mêmes gares, mêmes heures) sont repliées en un seul départ,
 * ouvert si au moins une rame l'est.
 */
export function normalizeRows(rows) {
  const map = new Map();
  for (const r of rows) {
    const date = clean(r.date).slice(0, 10);
    const o = clean(r.origine), d = clean(r.destination);
    const depMin = toMin(r.heure_depart), arrMin = toMin(r.heure_arrivee);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !o || !d || !Number.isFinite(depMin) || !Number.isFinite(arrMin)) continue;
    const dep = fmtMin(depMin), arr = fmtMin(arrMin);
    const oi = clean(r.origine_iata) || o, di = clean(r.destination_iata) || d;
    const key = `${date}|${oi}|${di}|${dep}|${arr}`;
    let x = map.get(key);
    if (!x) {
      x = { key, date, o, d, oi, di, dep, arr, depMin, arrMin, trains: [], ok: false, axe: clean(r.axe), entity: clean(r.entity) };
      x.dur = ((arrMin - depMin) + 1440) % 1440;
      x.night = arrMin < depMin;
      map.set(key, x);
    }
    const t = clean(r.train_no);
    if (t && !x.trains.includes(t)) x.trains.push(t);
    if (/^(oui|true|1|yes)$/i.test(clean(r.od_happy_card))) x.ok = true;
  }
  return [...map.values()].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.depMin - b.depMin);
}

/* Fragments ODSQL pour l'API Opendatasoft. */
export const sqlStr = v => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
export const orEq = (field, values) => '(' + values.map(v => `${field}=${sqlStr(v)}`).join(' or ') + ')';
export const dateRange = (d1, d2) => d1 === d2 ? `\`date\`=date'${d1}'` : `\`date\`>=date'${d1}' and \`date\`<=date'${d2}'`;

/* ---------- règles MAX et échéances ---------- */

/** Échéances d'un voyage. info (facultatif) : { typical: résultat de typicalOpening, j29: part du réseau ouverte à J-29 }. */
export function deadlinesFor(date, today, info = {}) {
  const J = diffDays(date, today);
  const list = [];
  const openDay = addDays(date, -RULES.openDaysBefore);
  // Au relevé du matin de J-30, la date est fermée partout (0 % sur tous les relevés depuis novembre 2026) :
  // les places arrivent au plus tôt pour le relevé suivant.
  const j29 = info.j29 != null ? ` ; le lendemain matin, ${Math.round(info.j29 * 100)} % des départs du réseau sont ouverts` : '';
  list.push({ id: 'ouverture', day: openDay, time: null, past: openDay < today, label: `Mise en vente MAX (J-30) : encore tout fermé au relevé du matin${j29}` });
  const t = info.typical;
  if (t && t.J != null && t.n >= 2) {
    const day = addDays(date, -t.J);
    const who = t.sameWd ? `les ${WEEKDAYS_LONG[isoWeekday(date) - 1]}s` : 'ces 30 derniers jours';
    list.push({ id: 'premieres', day, time: null, past: day < today, estimate: true, J: t.J,
      label: `Sur ton créneau, des places à 0 € sont apparues en général à J-${t.J}${t.plusTot ? ' ou plus tôt' : ''} (${t.n} date${t.n > 1 ? 's' : ''} sur ${t.m}, ${who})` });
  } else if (t && t.m >= 3 && t.n === 0) {
    const who = t.sameWd ? `les ${WEEKDAYS_LONG[isoWeekday(date) - 1]}s des 30 derniers jours` : 'ces 30 derniers jours';
    list.push({ id: 'premieres', day: openDay, time: null, past: openDay < today, estimate: true, J: null,
      label: `Sur ton créneau, aucune place à 0 € n’est apparue ${who} (${t.m} dates) : vise une autre option ou guette les annulations de la veille 17 h` });
  }
  const refund = addDays(date, -RULES.freeRefundDaysBefore);
  list.push({ id: 'remboursement', day: refund, time: '23:59', past: refund < today,
    label: 'Dernier jour pour annuler sans frais un billet -30 % (J-7)' });
  const cStart = addDays(date, -RULES.confirmFromDaysBefore);
  list.push({ id: 'confirmation-debut', day: cStart, time: '00:00', past: cStart < today, label: 'La confirmation ouvre (J-2)' });
  const cEnd = addDays(date, -1);
  list.push({ id: 'confirmation-fin', day: cEnd, time: RULES.confirmDeadline, past: cEnd < today,
    label: 'Confirmation avant 17 h, sinon annulation automatique' });
  list.push({ id: 'liberations', day: cEnd, time: RULES.confirmDeadline, past: cEnd < today, hypothesis: true,
    label: 'Places non confirmées libérées à 17 h : à surveiller sur SNCF Connect' });
  list.sort((a, b) => a.day.localeCompare(b.day) || (a.id === 'ouverture' ? -1 : 0));
  return { J, list };
}

/** État de chaque réservation : confirmation, compteur, conflits « 1 résa par jour et par ville ». */
export function checkResas(resas, now = new Date()) {
  const today = parisDay(now), nowMin = parisMinutes(now);
  const active = resas.filter(r => r.statut !== 'annulee' && r.date >= today);
  const free = active.filter(r => r.tarif !== 'avantage');
  const out = resas.map(r => {
    const cStart = addDays(r.date, -RULES.confirmFromDaysBefore), cEnd = addDays(r.date, -1);
    let etat;
    if (r.statut === 'annulee') etat = 'annulee';
    else if (r.date < today) etat = 'passee';
    else if (r.tarif === 'avantage') etat = 'payant';
    else if (r.statut === 'confirmee') etat = 'confirmee';
    else if (today < cStart) etat = 'attente';
    else if (today < cEnd || (today === cEnd && nowMin < toMin(RULES.confirmDeadline))) etat = today === cEnd ? 'urgent' : 'a-confirmer';
    else etat = 'expiree';
    const conflits = r.statut === 'annulee' || r.tarif === 'avantage' ? [] :
      free.filter(x => x !== r && x.date === r.date && fold(x.o) === fold(r.o));
    return { ...r, etat, confirmDu: cStart, confirmAu: cEnd, conflits };
  });
  return { list: out, used: free.length, max: RULES.maxSlots };
}

/* ---------- probabilités issues de l'historique ---------- */

/** Somme des compteurs [ouvert→ouvert, ouvert→fermé, fermé→ouvert, fermé→fermé] qui vérifient pred(jour, créneau, tranche). */
export function sumCells(c, pred) {
  const s = [0, 0, 0, 0];
  if (!c) return s;
  for (const k in c) {
    const [wd, sl, b] = k.split('|').map(Number);
    if (pred(wd, sl, b)) { const v = c[k]; s[0] += v[0]; s[1] += v[1]; s[2] += v[2]; s[3] += v[3]; }
  }
  return s;
}
export function mergeCounters(list) {
  const out = {};
  for (const c of list) for (const k in c || {}) {
    const t = out[k] ||= [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) t[i] += c[k][i];
  }
  return out;
}

/**
 * Taux journaliers de réouverture et de fermeture pour une tranche J, avec lissage hiérarchique :
 * réseau entier -> ce trajet -> ce trajet et ce créneau -> ce trajet, ce créneau et ce jour de semaine.
 */
export function transitionRates(odC, globalC, wd, sl, b) {
  const g = sumCells(globalC, (w, s, bb) => bb === b);
  const route = sumCells(odC, (w, s, bb) => bb === b);
  const slot = sumCells(odC, (w, s, bb) => s === sl && bb === b);
  const fine = sumCells(odC, (w, s, bb) => w === wd && s === sl && bb === b);
  const { reopen, close } = smoothRates(g, route, slot, fine);
  return {
    reopen, close,
    nFine: fine[0] + fine[1] + fine[2] + fine[3],
    nRoute: route[0] + route[1] + route[2] + route[3],
    nGlobal: g[0] + g[1] + g[2] + g[3],
  };
}
/** Lissage hiérarchique des taux (réseau -> trajet -> créneau -> jour) à partir des quatre sommes de compteurs. */
export function smoothRates(g, route, slot, fine) {
  const A = 6;
  let pr = (g[2] + 1) / (g[2] + g[3] + 20);
  let pc = (g[1] + 1) / (g[0] + g[1] + 10);
  for (const L of [route, slot, fine]) {
    pr = (L[2] + A * pr) / (L[2] + L[3] + A);
    pc = (L[1] + A * pc) / (L[0] + L[1] + A);
  }
  return { reopen: pr, close: pc };
}
/* Oubli progressif : chaque nuit, les compteurs « récents » (r) sont multipliés par DECAY avant d'ajouter la nuit.
   Mémoire effective ≈ 10 nuits : après la fermeture massive du 11/12/2026, les prévisions faites avec ces compteurs se
   sont trompées 15 % de moins qu'avec tout l'historique (rejeu des 30 premières nuits). Les compteurs bruts (c) restent. */
export const DECAY = 0.9;
export function decayCounters(c, factor) {
  for (const k in c) {
    const v = c[k];
    for (let i = 0; i < 4; i++) v[i] = Math.round(v[i] * factor * 1000) / 1000;
    if (v[0] + v[1] + v[2] + v[3] < 0.01) delete c[k];
  }
  return c;
}
/** Sommes des compteurs préparées une fois (le robot estime ainsi des centaines de milliers de départs rapidement). */
export function counterIndex(c) {
  const byB = Array.from({ length: 6 }, () => [0, 0, 0, 0]), bySB = Array.from({ length: 36 }, () => [0, 0, 0, 0]);
  for (const k in c || {}) {
    const [, s, b] = k.split('|').map(Number), v = c[k];
    for (let i = 0; i < 4; i++) { byB[b][i] += v[i]; bySB[s * 6 + b][i] += v[i]; }
  }
  return { c: c || {}, byB, bySB };
}
const Z4 = [0, 0, 0, 0];
export function fastRates(odIx, gIx, wd, sl, b) {
  return smoothRates(gIx.byB[b], odIx.byB[b], odIx.bySB[sl * 6 + b], odIx.c[`${wd}|${sl}|${b}`] || Z4);
}

export function hasHistory(odC, globalC) {
  const g = sumCells(globalC, () => true), r = sumCells(odC, () => true);
  return g[0] + g[1] + g[2] + g[3] + r[0] + r[1] + r[2] + r[3] >= 50;
}

/** Probabilité qu'un départ fermé à J rouvre au moins une fois d'ici au relevé du jour du départ. */
export function pReopen(J, wd, sl, odC, globalC) {
  if (J <= 0) return 0;
  let stay = 1;
  for (let j = J - 1; j >= 0; j--) stay *= 1 - transitionRates(odC, globalC, wd, sl, bucketOf(j)).reopen;
  return 1 - stay;
}
/** Probabilité qu'un départ ouvert à J soit encore ouvert au prochain relevé. */
export function pStillOpenTomorrow(J, wd, sl, odC, globalC) {
  if (J <= 0) return null;
  return 1 - transitionRates(odC, globalC, wd, sl, bucketOf(J - 1)).close;
}
/* Jauge d'un jour, sur l'échelle du simulateur MAX JEUNE de la SNCF (trois niveaux), calculée sur les départs directs
   du relevé : aucun ouvert = « Déjà au max » ; 2 ouverts ou moins, ou moins d'un quart = « Dernières places ». */
export function dayGauge(deps) {
  const total = deps.length, open = deps.filter(x => x.ok).length;
  if (!total) return null;
  const level = open === 0 ? 'max' : open <= 2 || open / total < 0.25 ? 'dernieres' : 'places';
  return { level, open, total, label: { places: 'Un max de places', dernieres: 'Dernières places', max: 'Déjà au max' }[level] };
}
/* Solidité d'un départ ouvert : chance qu'il soit encore ouvert au relevé suivant, d'après l'historique du même trajet
   (jour de la semaine, créneau, distance au départ). Durée typique = 1 / probabilité de fermeture par jour. */
export function solidity(leg, today, odC, globalC) {
  if (!hasHistory(odC, globalC)) return null;
  const p = pStillOpenTomorrow(diffDays(leg.date, today), isoWeekday(leg.date), slotOf(leg.depMin), odC, globalC);
  if (p == null) return null;
  const close = 1 - p, days = close > 0 ? 1 / close : Infinity;
  const level = close >= 0.5 ? 'fragile' : close >= 0.25 ? 'moyen' : 'solide';
  const label = level === 'fragile' ? 'part souvent dans la journée'
    : days >= 7 ? 'tient d’habitude plus d’une semaine' : `tient d’habitude ${Math.round(days)} jours`;
  return { p, close, days, level, label };
}
export function reliability(n) { return n >= 120 ? 'bonne' : n >= 30 ? 'moyenne' : 'faible'; }

/* ---------- moteur de stratégie ---------- */

const KIND_LABELS = {
  direct: 'Direct', shift: 'Direct, autre horaire', alt: 'Gare voisine', day: 'Autre jour',
  split: 'Même train, 2 billets', connection: 'Correspondance', extend: 'Billet prolongé',
  mixed: 'En partie gratuit', paid: 'Payant (-30 %)',
};
export const kindLabel = k => KIND_LABELS[k] || k;

/**
 * Construit le plan de réservation.
 * q    : { o:[], d:[], oAlt:[], dAlt:[], date, from, to, flexH, flexDays, allowAlt, allowConn, allowSplit, allowExtend,
 *          minChangeSame, minChangeOther, maxWait }
 * data : { direct: départs O->D sur toute la fenêtre, fromO: départs depuis O le jour J, toD: départs vers D le jour J }
 * ctx  : { today, nowMin, resas, odC (compteurs du trajet), globalC (compteurs réseau) }
 */
export function buildPlan(q, data, ctx = {}) {
  const today = ctx.today || parisDay();
  const nowMin = ctx.nowMin ?? parisMinutes();
  const J = diffDays(q.date, today);
  const fromM = toMin(q.from || '00:00'), toM = toMin(q.to || '23:59');
  const flex = (q.flexH || 0) * 60;
  const O = new Set(q.o), D = new Set(q.d);
  const Oall = new Set([...q.o, ...(q.allowAlt ? q.oAlt || [] : [])]);
  const Dall = new Set([...q.d, ...(q.allowAlt ? q.dAlt || [] : [])]);
  const dev = m => (m < fromM ? fromM - m : m > toM ? m - toM : 0);
  const notGone = x => !(x.date === today && x.depMin <= nowMin);
  const isRoute = x => Oall.has(x.o) && Dall.has(x.d);

  const directAll = (data.direct || []).filter(isRoute);
  const durs = directAll.filter(x => O.has(x.o) && D.has(x.d)).map(x => x.dur);
  const ref = durs.length ? Math.min(...durs) : null;
  const opts = [];

  const add = (kind, legs, extra = {}) => {
    const first = legs[0], last = legs[legs.length - 1];
    const paidLegs = legs.filter(l => !l.ok).length;
    const dur = legs.length === 1 ? first.dur : ((last.arrMin - first.depMin) + 1440) % 1440;
    const devm = extra.dayShift ? 0 : dev(first.depMin);
    const slots = legs.filter(l => l.ok).length;
    const alt = legs.some((l, i) => (i === 0 && !O.has(l.o)) || (i === legs.length - 1 && !D.has(l.d)));
    let score = devm / 60 * 1.2 + (ref ? Math.max(0, dur - ref) / 60 * 0.8 : 0) + Math.max(0, slots - 1) * 1.5
      + (alt ? 1 : 0) + (extra.changeStation ? 1 : 0) + Math.abs(extra.dayShift || 0) * 3 + paidLegs * 5
      + (kind === 'extend' ? 2.5 : 0) + (extra.wait ? extra.wait / 60 * 0.3 : 0);
    if (paidLegs && paidLegs < legs.length) kind = 'mixed';
    if (paidLegs === legs.length && legs.length === 1 && kind !== 'extend') kind = 'paid';
    opts.push({ kind, label: kindLabel(kind), legs, free: paidLegs === 0, paidLegs, slots, dur, dev: devm, alt,
      date: first.date, depMin: first.depMin, arrMin: last.arrMin, score: Math.round(score * 100) / 100, ...extra });
  };

  if (J >= 0 && J <= RULES.openDaysBefore) {
    const day = directAll.filter(x => x.date === q.date && notGone(x));
    for (const x of day) {
      if (dev(x.depMin) > flex) continue;
      const alt = !O.has(x.o) || !D.has(x.d);
      add(alt ? 'alt' : dev(x.depMin) ? 'shift' : 'direct', [x]);
    }
    if (q.flexDays) {
      for (const shift of [-1, 1]) {
        const d2 = addDays(q.date, shift);
        if (d2 < today) continue;
        for (const x of directAll) if (x.date === d2 && x.ok && notGone(x) && dev(x.depMin) <= flex) add('day', [x], { dayShift: shift });
      }
    }
    const fromO = (data.fromO || []).filter(x => x.date === q.date && Oall.has(x.o) && !Dall.has(x.d) && !Oall.has(x.d) && !x.night && notGone(x));
    const toD = (data.toD || []).filter(x => x.date === q.date && Dall.has(x.d) && !Oall.has(x.o) && !x.night);
    const toDByCity = new Map();
    for (const y of toD) { if (!toDByCity.has(y.o)) toDByCity.set(y.o, []); toDByCity.get(y.o).push(y); }

    if (q.allowSplit || q.allowConn) {
      const found = [];
      for (const a of fromO) {
        if (dev(a.depMin) > flex) continue;
        for (const b of toDByCity.get(a.d) || []) {
          const same = a.trains.some(t => b.trains.includes(t));
          const wait = b.depMin - a.arrMin;
          if (same) {
            if (!q.allowSplit || wait < -5 || wait > 30) continue;
            if (!a.ok && !b.ok) continue;
            found.push(['split', [a, b], { via: a.d, wait: Math.max(0, wait) }]);
          } else if (q.allowConn) {
            const sameStation = a.di && b.oi && a.di === b.oi;
            const min = sameStation ? (q.minChangeSame ?? 10) : (q.minChangeOther ?? 60);
            if (wait < min || wait > (q.maxWait ?? 180)) continue;
            if (!a.ok && !b.ok) continue;
            found.push(['connection', [a, b], { via: a.d, wait, changeStation: !sameStation }]);
          }
        }
      }
      for (const [k, legs, ex] of found) add(k, legs, ex);
    }
    if (q.allowExtend) {
      const closed = day.filter(x => !x.ok && dev(x.depMin) <= flex);
      const pool = (data.fromO || []).filter(x => x.date === q.date && x.ok);
      for (const x of closed) {
        const cand = pool.filter(y => y.oi === x.oi && y.depMin === x.depMin && y.arrMin > x.arrMin
          && !Dall.has(y.d) && y.trains.some(t => x.trains.includes(t)))
          .sort((p, r) => p.arrMin - r.arrMin)[0];
        if (cand) add('extend', [cand], { getOff: x.d, getOffAt: x.arrMin, closedLeg: x });
      }
    }
  }

  // tri, dédoublonnage
  opts.sort((a, b) => a.score - b.score || a.depMin - b.depMin);
  const seen = new Set();
  const uniq = opts.filter(o => {
    const k = o.kind + '|' + o.legs.map(l => l.key).join('+');
    if (seen.has(k)) return false; seen.add(k); return true;
  });
  const free = uniq.filter(o => o.free);
  const partial = capPer(uniq.filter(o => o.kind === 'mixed'), 4);
  const paid = uniq.filter(o => o.kind === 'paid').slice(0, 4);
  const freeCapped = capConnections(free, 10);

  // verdict
  let verdict;
  const deadlines = deadlinesFor(q.date, today, ctx.deadlineInfo || {});
  if (J < 0) verdict = { code: 'passe' };
  else if (J > RULES.openDaysBefore) verdict = { code: 'trop-tot', openDay: addDays(q.date, -RULES.openDaysBefore) };
  else if (freeCapped.length && freeCapped[0].kind === 'direct') verdict = { code: 'reserver', best: freeCapped[0] };
  else if (freeCapped.length) verdict = { code: 'compromis', best: freeCapped[0] };
  else verdict = { code: 'rien', bestPaid: paid[0] || null };

  // attendre ou agir ? (sur le créneau idéal, sans la souplesse)
  const wait = waitAnalysis(q, directAll.filter(x => x.date === q.date && notGone(x) && dev(x.depMin) === 0), J, ctx);
  verdict.hasDirect = directAll.length > 0;
  if (verdict.best && ctx.globalC && hasHistory(ctx.odC, ctx.globalC)) {
    const b = verdict.best.legs[0];
    verdict.stillOpen = pStillOpenTomorrow(diffDays(b.date, today), isoWeekday(b.date), slotOf(b.depMin), ctx.odC, ctx.globalC);
  }

  // règles du compteur
  const warnings = [];
  if (ctx.resas) {
    const st = checkResas(ctx.resas, ctx.now || new Date());
    const need = verdict.best ? verdict.best.slots : 1;
    if (st.used + need > RULES.maxSlots) warnings.push({ kind: 'compteur', text: `Ton compteur est à ${st.used}/${RULES.maxSlots} : libère une réservation avant de réserver.` });
    if (verdict.best) {
      for (const leg of verdict.best.legs) {
        if (!leg.ok) continue;
        const clash = st.list.find(r => r.etat !== 'annulee' && r.etat !== 'passee' && r.tarif !== 'avantage' && r.date === leg.date && fold(r.o) === fold(leg.o));
        if (clash) warnings.push({ kind: 'ville', text: `Tu as déjà une réservation au départ de ${pretty(leg.o)} le ${frDay(leg.date)} (${clash.dep || ''}). Une seule réservation par jour et par ville de départ : annule-la d'abord.` });
      }
    }
  }

  return { J, today, verdict, free: freeCapped, partial, paid, deadlines, wait, warnings, refDur: ref };
}

function capConnections(list, max) {
  const out = [], perVia = new Map();
  for (const o of list) {
    if (o.kind === 'connection' || o.kind === 'split') {
      const k = o.kind + o.via;
      const n = perVia.get(k) || 0;
      if (n >= 2) continue;
      perVia.set(k, n + 1);
    }
    out.push(o);
    if (out.length >= max) break;
  }
  return out;
}
function capPer(list, max) { return capConnections(list, max); }

function waitAnalysis(q, sameDay, J, ctx) {
  const closed = sameDay.filter(x => !x.ok);
  const open = sameDay.filter(x => x.ok);
  const res = { closed: closed.length, open: open.length, perDep: [], any: null, available: false };
  if (!ctx.globalC || !hasHistory(ctx.odC, ctx.globalC) || J < 0 || J > RULES.openDaysBefore) return res;
  res.available = true;
  let none = 1;
  for (const x of closed) {
    const wd = isoWeekday(x.date), sl = slotOf(x.depMin);
    const p = pReopen(J, wd, sl, ctx.odC, ctx.globalC);
    const r = transitionRates(ctx.odC, ctx.globalC, wd, sl, bucketOf(Math.max(0, J - 1)));
    res.perDep.push({ dep: x, p, n: r.nFine, nRoute: r.nRoute });
    none *= 1 - p;
  }
  res.any = closed.length ? 1 - none : null;
  res.perDep.sort((a, b) => b.p - a.p);
  return res;
}

/* ---------- radar : lecture de la fenêtre de 30 jours ---------- */

export function radarStats(deps, today) {
  const z = () => [0, 0];
  const byWd = Array.from({ length: 7 }, z), bySlot = Array.from({ length: 6 }, z), byBucket = Array.from({ length: 6 }, z);
  const cells = new Map(), wdJ = new Map();
  let total = 0, open = 0;
  for (const x of deps) {
    const J = diffDays(x.date, today);
    if (J < 0) continue;
    const wd = isoWeekday(x.date), sl = slotOf(x.depMin), b = bucketOf(J), v = x.ok ? 1 : 0;
    total++; open += v;
    byWd[wd - 1][0]++; byWd[wd - 1][1] += v;
    bySlot[sl][0]++; bySlot[sl][1] += v;
    byBucket[b][0]++; byBucket[b][1] += v;
    const ck = `${wd}|${sl}`;
    if (!cells.has(ck)) cells.set(ck, [0, 0]);
    cells.get(ck)[0]++; cells.get(ck)[1] += v;
    const jk = `${wd}|${J}`;
    if (!wdJ.has(jk)) wdJ.set(jk, { wd, J, date: x.date, t: 0, o: 0 });
    const e = wdJ.get(jk); e.t++; e.o += v;
  }
  const rate = a => (a[0] ? a[1] / a[0] : 0);
  const insights = [];
  if (total) insights.push({ tone: 'neutre', text: `${open} départs ouverts sur ${total} dans la fenêtre de réservation (${Math.round(open / total * 100)} %).` });
  const cellList = [...cells.entries()].map(([k, v]) => { const [wd, sl] = k.split('|').map(Number); return { wd, sl, t: v[0], o: v[1], r: rate(v) }; });
  const best = cellList.filter(c => c.t >= 3).sort((a, b) => b.r - a.r || b.t - a.t)[0];
  if (best && best.r > 0) insights.push({ tone: 'bon', text: `Créneau le plus ouvert : ${WEEKDAYS_LONG[best.wd - 1]} ${SLOT_LABELS[best.sl]} (${best.o} départs ouverts sur ${best.t}).` });
  const dead = cellList.filter(c => c.t >= 4 && c.o === 0).sort((a, b) => b.t - a.t).slice(0, 2);
  for (const c of dead) insights.push({ tone: 'mauvais', text: `Fermé partout : ${WEEKDAYS_LONG[c.wd - 1]} ${SLOT_LABELS[c.sl]} (0 départ ouvert sur ${c.t}). Ne compte pas sur une place ici.` });
  const lastDay = addDays(today, 30), lastDeps = deps.filter(x => x.date === lastDay);
  if (lastDeps.length >= 2 && lastDeps.every(x => !x.ok)) insights.push({ tone: 'neutre', text: `La date la plus lointaine (${frDay(lastDay)}, J-30) est encore entièrement fermée : une date qui vient d'ouvrir apparaît souvent fermée dans l'open data, puis ses places arrivent au relevé suivant.` });
  const near = [0, 0], far = [0, 0];
  for (const x of deps) { const J = diffDays(x.date, today); if (J < 0) continue; const t = J <= 7 ? near : J >= 15 ? far : null; if (t) { t[0]++; t[1] += x.ok ? 1 : 0; } }
  if (near[0] >= 5 && far[0] >= 5) {
    const rn = rate(near), rf = rate(far);
    if (rn > rf + 0.15) insights.push({ tone: 'neutre', text: `Les départs proches (J-7 et moins) sont plus ouverts (${Math.round(rn * 100)} %) que les lointains (${Math.round(rf * 100)} %) : des places sont remises en vente à l'approche du départ.` });
    else if (rf > rn + 0.15) insights.push({ tone: 'neutre', text: `Les places se raréfient à l'approche du départ (${Math.round(rf * 100)} % ouverts au-delà de J-15, ${Math.round(rn * 100)} % à J-7 et moins) : réserve tôt.` });
  }
  return { total, open, byWd, bySlot, byBucket, cells: cellList, wdJ: [...wdJ.values()].sort((a, b) => a.wd - b.wd || a.J - b.J), insights };
}

/* ---------- explorer : où partir ? ---------- */

export function exploreDestinations(outDeps, retDeps, q) {
  // créneaux : liste de [début, fin] (outWins / retWins), ou un seul créneau outFrom–outTo / retFrom–retTo
  const wins = (w, f, t) => (w?.length ? w : [[f || '00:00', t || '23:59']]).map(([a, b]) => [toMin(a), toMin(b)]);
  const ow = wins(q.outWins, q.outFrom, q.outTo), rw = wins(q.retWins, q.retFrom, q.retTo);
  const inAny = (x, ws) => ws.some(([a, b]) => x.depMin >= a && x.depMin <= b);
  const from = new Set(q.from);
  const map = new Map();
  for (const x of outDeps) {
    if (!x.ok || !from.has(x.o) || from.has(x.d) || !inAny(x, ow)) continue;
    if (q.outDates && !q.outDates.includes(x.date)) continue;
    if (!map.has(x.d)) map.set(x.d, { city: x.d, out: [], ret: [] });
    map.get(x.d).out.push(x);
  }
  if (q.withReturn) {
    for (const x of retDeps) {
      if (!x.ok || !from.has(x.d) || !map.has(x.o) || !inAny(x, rw)) continue;
      if (q.retDates && !q.retDates.includes(x.date)) continue;
      map.get(x.o).ret.push(x);
    }
  }
  const list = [...map.values()].map(e => ({
    ...e,
    minDur: Math.min(...e.out.map(x => x.dur)),
    both: !q.withReturn || e.ret.length > 0,
  }));
  list.sort((a, b) => (b.both - a.both) || (b.out.length + b.ret.length) - (a.out.length + a.ret.length) || a.minDur - b.minDur);
  return list;
}

/** Explorer avec un budget : par destination, les options d'aller (et de retour) dont le prix est sous le budget.
 *  MAX ouvert = 0 € ; TGV INOUI / Intercités complet en MAX = prix Carte Avantage de la grille SNCF (« dès »),
 *  plafonné par la Carte ; TER direct = estimation par la distance et la réduction régionale.
 *  ter : { out: [{ city, dep, arr, cat, num, fare }], ret: [...] } ; fareOf(city) -> { min, max, kind } | null. */
export function exploreBudget(outDeps, retDeps, ter, fareOf, q) {
  const wins = (w, f, t) => (w?.length ? w : [[f || '00:00', t || '23:59']]).map(([a, b]) => [toMin(a), toMin(b)]);
  const ow = wins(q.outWins, q.outFrom, q.outTo), rw = wins(q.retWins, q.retFrom, q.retTo);
  const inAny = (m, ws) => ws.some(([a, b]) => m >= a && m <= b);
  const from = new Set(q.from), budget = q.budget;
  const map = new Map();
  const get = c => { if (!map.has(c)) map.set(c, { city: c, out: [], ret: [] }); return map.get(c); };
  const maxPrice = (x, city) => {
    if (x.ok) return { price: 0, kind: 'max' };
    const f = fareOf(city), cap = capAvantage(x);
    if (f?.kind === 'avantage') return { price: cap != null ? Math.min(f.min, cap) : f.min, kind: 'tgv', max: cap != null ? Math.min(f.max, cap) : f.max };
    if (f?.kind === 'ouigo') return { price: f.min, kind: 'ouigo', max: f.max };
    return cap != null ? { price: null, kind: 'tgv', max: cap } : null;
  };
  for (const x of outDeps) {
    if (!from.has(x.o) || from.has(x.d) || !inAny(x.depMin, ow) || (q.outDates && !q.outDates.includes(x.date))) continue;
    const p = maxPrice(x, x.d);
    if (p && p.price != null && p.price <= budget) get(x.d).out.push({ ...p, date: x.date, dep: x.dep, depMin: x.depMin, arr: x.arr, trains: x.trains, dur: x.dur });
  }
  for (const t of ter.out || []) if (inAny(t.dep, ow) && t.fare && t.fare.min <= budget) get(t.city).out.push({ price: t.fare.min, max: t.fare.max, kind: 'ter', dep: fmtMin(t.dep), depMin: t.dep, arr: fmtMin(t.arr), trains: [`${t.cat} ${t.num}`], dur: t.arr - t.dep, label: t.fare.label });
  if (q.withReturn) {
    for (const x of retDeps) {
      if (!from.has(x.d) || !map.has(x.o) || !inAny(x.depMin, rw) || (q.retDates && !q.retDates.includes(x.date))) continue;
      const p = maxPrice(x, x.o);
      if (p && p.price != null && p.price <= budget) map.get(x.o).ret.push({ ...p, date: x.date, dep: x.dep, depMin: x.depMin, arr: x.arr, trains: x.trains, dur: x.dur });
    }
    for (const t of ter.ret || []) if (map.has(t.city) && inAny(t.dep, rw) && t.fare && t.fare.min <= budget) map.get(t.city).ret.push({ price: t.fare.min, max: t.fare.max, kind: 'ter', dep: fmtMin(t.dep), depMin: t.dep, arr: fmtMin(t.arr), trains: [`${t.cat} ${t.num}`], dur: t.arr - t.dep, label: t.fare.label });
  }
  const best = l => (l.length ? Math.min(...l.map(o => o.price)) : null);
  const list = [...map.values()].filter(e => e.out.length).map(e => {
    e.out.sort((a, b) => a.price - b.price || a.depMin - b.depMin);
    e.ret.sort((a, b) => a.price - b.price || a.depMin - b.depMin);
    const bo = best(e.out), br = best(e.ret);
    return { ...e, bestOut: bo, bestRet: br, total: bo + (br ?? 0), both: !q.withReturn || e.ret.length > 0, minDur: Math.min(...e.out.map(o => o.dur)) };
  });
  list.sort((a, b) => (b.both - a.both) || a.total - b.total || a.minDur - b.minDur);
  return list;
}
/** La ligne de la grille de prix qui correspond à une gare (nom des données MAX). */
export function fareRowsFor(rows, name, field = 'gare_destination') {
  const pat = tarifPattern(name), star = pat.endsWith('*'), p = star ? pat.slice(0, -1) : pat;
  return (rows || []).filter(r => { const n = fold(r[field] || ''); return star ? n.startsWith(p) : n === p; });
}

/* ---------- historique (fichiers du robot) ---------- */

/** Pour une date de voyage : nombre de départs ouverts relevé après relevé, dans un créneau horaire. */
export function fillCurve(odFiles, snaps, date, fromMin = 0, toMinV = 1439) {
  const byIdx = new Map();
  for (const f of odFiles) for (const e of (f?.x?.[date] || [])) {
    const dm = toMin(e[2]);
    if (dm < fromMin || dm > toMinV) continue;
    const first = e[5], s = e[6];
    for (let k = 0; k < s.length; k++) {
      const idx = first + k;
      if (!byIdx.has(idx)) byIdx.set(idx, [0, 0]);
      const v = byIdx.get(idx);
      if (s[k] === '1') { v[0]++; v[1]++; } else if (s[k] === '0') v[1]++;
    }
  }
  const snapByIdx = new Map(snaps.map(s => [s.i, s]));
  return [...byIdx.entries()].filter(([i]) => snapByIdx.has(i)).map(([i, [o, t]]) => {
    const s = snapByIdx.get(i);
    return { i, day: s.day, J: diffDays(date, s.day), open: o, total: t };
  }).sort((a, b) => b.J - a.J);
}

/** Départs ouverts au relevé de J (par exemple J-29, la mise en vente) dans un créneau : [ouverts, relevés]. */
export function shareOpenAtJ(odFiles, snaps, J, fromMin = 0, toMinV = 1439) {
  const idxOfDay = new Map((snaps || []).map(s => [s.day, s.i]));
  let o = 0, n = 0;
  for (const f of odFiles) for (const [date, arr] of Object.entries(f?.x || {})) {
    const i = idxOfDay.get(addDays(date, -J));
    if (i == null) continue;
    for (const e of arr) {
      const m = toMin(e[2]);
      if (m < fromMin || m > toMinV) continue;
      const ch = e[6][i - e[5]];
      if (ch === '1') { o++; n++; } else if (ch === '0') n++;
    }
  }
  return [o, n];
}

export function departuresOf(odFiles, date) {
  const out = [];
  for (const f of odFiles) for (const e of (f?.x?.[date] || [])) out.push({ o: f.o, d: f.d, oi: e[0], di: e[1], dep: e[2], arr: e[3], trains: e[4], first: e[5], states: e[6] });
  return out.sort((a, b) => toMin(a.dep) - toMin(b.dep));
}

/* ---------- ouvertures passées : à partir de quand la SNCF a ouvert des places ---------- */

/** Pour chaque départ des dates de voyage passées (les `days` derniers jours) : premier relevé du matin où il était
 *  ouvert à 0 € (firstJ), séquences d'ouverture, et s'il était déjà ouvert au premier relevé qui le voit (censored :
 *  le vrai J d'ouverture est au moins aussi grand). */
export function openingHistory(odFiles, snaps, today, days = 30) {
  const dayByIdx = new Map((snaps || []).map(s => [s.i, s.day]));
  const out = [];
  for (const f of odFiles) for (const [date, arr] of Object.entries(f?.x || {})) {
    const back = diffDays(today, date);
    if (back < 1 || back > days) continue;
    for (const e of arr) {
      const st = statesByJ(e, date, dayByIdx);
      const fo = firstOpen(st);
      if (fo.seenFrom == null) continue;
      const runs = [];
      let cur = null;
      for (const J of fo.Js) {
        if (st[J] === '1') { if (cur) cur[1] = J; else runs.push(cur = [J, J]); } else cur = null;
      }
      out.push({ date, o: f.o, d: f.d, dep: e[2], depMin: toMin(e[2]), arr: e[3], trains: String(e[4] || '').split('/').filter(Boolean),
        firstJ: fo.firstJ, censored: fo.censored, seenFrom: fo.seenFrom, nObs: fo.Js.length, runs, st });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.depMin - b.depMin);
}
export function openingClass(h) { return h.firstJ == null ? 'never' : h.firstJ >= 15 ? 'early' : h.firstJ >= 3 ? 'mid' : 'late'; }
export const OPENING_LABELS = { early: 'dès J-15 ou avant', mid: 'de J-14 à J-3', late: 'J-2 à J-0', never: 'jamais ouvert' };
/** Texte des séquences d'ouverture : « J-15 à J-9, puis J-2 à J-0 ». */
export function runsText(h) {
  if (!h.runs.length) return 'jamais ouvert';
  const part = ([a, b], k) => { const A = `J-${a}${k === 0 && h.censored ? '+' : ''}`; return a === b ? A : `${A} à J-${b}`; };
  return 'ouvert ' + h.runs.map(part).join(', puis ');
}
/** Par date : premier J où au moins un départ du créneau était ouvert. */
export function slotOpenings(hist, fromMin, toMinV) {
  const byDate = new Map();
  for (const h of hist) {
    if (h.depMin < fromMin || h.depMin > toMinV) continue;
    let a = byDate.get(h.date);
    if (!a) byDate.set(h.date, a = { date: h.date, n: 0, nOpen: 0, firstJ: null, censored: false });
    a.n++;
    if (h.firstJ != null) { a.nOpen++; if (a.firstJ == null || h.firstJ > a.firstJ) { a.firstJ = h.firstJ; a.censored = h.censored; } }
  }
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
}
/** J d'ouverture typique (médiane basse, donc prudente) sur un ensemble de dates. */
export function typicalOpening(dates, wd = null) {
  const same = wd ? dates.filter(d => isoWeekday(d.date) === wd) : [];
  const use = same.length >= 3 ? same : dates;
  const opened = use.filter(d => d.firstJ != null);
  if (!opened.length) return { n: 0, m: use.length, J: null, sameWd: use === same };
  const Js = opened.map(d => d.firstJ).sort((a, b) => a - b);
  const J = Js[Math.floor((Js.length - 1) / 2)];
  return { n: opened.length, m: use.length, J, sameWd: use === same, plusTot: opened.some(d => d.censored && d.firstJ >= J) };
}
/** Historique d'un train (même numéro, sinon même heure) sur les dates passées, même jour de semaine si possible. */
export function trainTrack(hist, leg) {
  const wd = isoWeekday(leg.date);
  const mine = hist.filter(h => h.o === leg.o && h.d === leg.d && (leg.trains?.length ? h.trains.some(t => leg.trains.includes(t)) : h.dep === leg.dep));
  const same = mine.filter(h => isoWeekday(h.date) === wd);
  const use = same.length >= 2 ? same : mine;
  if (!use.length) return null;
  const opened = use.filter(h => h.firstJ != null);
  const Js = opened.map(h => h.firstJ).sort((a, b) => a - b);
  return { n: use.length, open: opened.length, sameWd: use === same, J: Js.length ? Js[Math.floor((Js.length - 1) / 2)] : null };
}
/** Départs fermés au relevé de la veille et rouverts au relevé du jour même (annulations de 17 h la veille). */
export function lastDayReopenings(hist, fromMin = 0, toMinV = 1439) {
  let closed = 0, reopened = 0;
  for (const h of hist) {
    if (h.depMin < fromMin || h.depMin > toMinV) continue;
    if (h.st[1] === '0' && (h.st[0] === '1' || h.st[0] === '0')) { closed++; if (h.st[0] === '1') reopened++; }
  }
  return { closed, reopened };
}
/** Chance qu'une place ouverte à J le soit encore au relevé du jour du départ (taux de fermeture nuit après nuit). */
export function survivalToDeparture(J, wd, sl, odC, globalC) {
  let p = 1;
  for (let j = J - 1; j >= 0; j--) p *= 1 - transitionRates(odC, globalC, wd, sl, bucketOf(j)).close;
  return p;
}

/* ---------- vacances scolaires et jours fériés ---------- */

/* Vacances scolaires de métropole (arrêtés du 22 octobre 2025 et du 21 juillet 2026) : [nom, premier jour sans classe,
   jour de reprise, zones]. Zone A : Besançon, Bordeaux, Clermont-Ferrand, Dijon, Grenoble, Limoges, Lyon, Poitiers ;
   zone B : Aix-Marseille, Amiens, Lille, Nancy-Metz, Nantes, Nice, Normandie, Orléans-Tours, Reims, Rennes, Strasbourg ;
   zone C : Créteil, Montpellier, Paris, Toulouse, Versailles. */
export const VACANCES = [
  ['vacances de la Toussaint', '2026-10-17', '2026-11-02', 'ABC'], ['vacances de Noël', '2026-12-19', '2027-01-04', 'ABC'],
  ['vacances d’hiver', '2027-02-06', '2027-02-22', 'C'], ['vacances d’hiver', '2027-02-13', '2027-03-01', 'A'], ['vacances d’hiver', '2027-02-20', '2027-03-08', 'B'],
  ['vacances de printemps', '2027-04-03', '2027-04-19', 'C'], ['vacances de printemps', '2027-04-10', '2027-04-26', 'A'], ['vacances de printemps', '2027-04-17', '2027-05-03', 'B'],
  ['pont de l’Ascension', '2027-05-06', '2027-05-10', 'ABC'], ['vacances d’été', '2027-07-03', '2027-09-02', 'ABC'],
  ['vacances de la Toussaint', '2027-10-23', '2027-11-08', 'ABC'], ['vacances de Noël', '2027-12-18', '2028-01-03', 'ABC'],
  ['vacances d’hiver', '2028-02-05', '2028-02-21', 'B'], ['vacances d’hiver', '2028-02-12', '2028-02-28', 'C'], ['vacances d’hiver', '2028-02-19', '2028-03-06', 'A'],
  ['vacances de printemps', '2028-04-08', '2028-04-24', 'B'], ['vacances de printemps', '2028-04-15', '2028-05-02', 'C'], ['vacances de printemps', '2028-04-22', '2028-05-09', 'A'],
  ['pont de l’Ascension', '2028-05-25', '2028-05-29', 'ABC'], ['vacances d’été', '2028-07-04', '2028-09-01', 'ABC'],
];
export function easterDay(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
const FERIES_CACHE = new Map();
export function feries(y) {
  if (!FERIES_CACHE.has(y)) {
    const e = easterDay(y);
    FERIES_CACHE.set(y, { [`${y}-01-01`]: 'Jour de l’an', [addDays(e, 1)]: 'Lundi de Pâques', [`${y}-05-01`]: 'Fête du Travail', [`${y}-05-08`]: '8 Mai',
      [addDays(e, 39)]: 'Ascension', [addDays(e, 50)]: 'Lundi de Pentecôte', [`${y}-07-14`]: '14 Juillet', [`${y}-08-15`]: 'Assomption',
      [`${y}-11-01`]: 'Toussaint', [`${y}-11-11`]: '11 Novembre', [`${y}-12-25`]: 'Noël' });
  }
  return FERIES_CACHE.get(y);
}
/** Contexte d'une date : vacances (zones), veille de vacances, dernier jour avant la reprise, férié, pont. */
export function holidayInfo(date) {
  const y = +date.slice(0, 4), F = feries(y);
  const res = { ferie: F[date] || null, pont: null, vac: null, depart: null, retour: null };
  const wd = isoWeekday(date);
  if (wd === 5 && F[addDays(date, -1)]) res.pont = F[addDays(date, -1)];
  if (wd === 1 && F[addDays(date, 1)]) res.pont = F[addDays(date, 1)];
  const zones = (list, nom) => { const z = [...new Set(list.join(''))].sort().join(''); return { nom, zones: z }; };
  const inV = VACANCES.filter(v => date >= v[1] && date < v[2]);
  if (inV.length) res.vac = zones(inV.map(v => v[3]), inV[0][0]);
  const dep = VACANCES.filter(v => addDays(date, 1) === v[1]);
  if (dep.length) res.depart = zones(dep.map(v => v[3]), dep[0][0]);
  const ret = VACANCES.filter(v => addDays(date, 1) === v[2]);
  if (ret.length) res.retour = zones(ret.map(v => v[3]), ret[0][0]);
  return res;
}
const zoneTxt = z => (z === 'ABC' ? 'toutes zones' : z.length === 1 ? `zone ${z}` : `zones ${z.split('').join(' et ')}`);
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
/** Étiquette courte (ou null) : « Vacances de Noël (toutes zones) », « Veille : vacances d’hiver (zone C) »… */
export function holidayLabel(date) {
  const h = holidayInfo(date), out = [];
  if (h.ferie) out.push(`Férié : ${h.ferie}`);
  if (h.depart) out.push(`Veille : ${h.depart.nom} (${zoneTxt(h.depart.zones)})`);
  else if (h.retour) out.push(`Dernier jour : ${h.retour.nom} (${zoneTxt(h.retour.zones)})`);
  else if (h.vac) out.push(`${cap(h.vac.nom)} (${zoneTxt(h.vac.zones)})`);
  else if (h.pont) out.push(`Pont (${h.pont})`);
  return out.length ? out.join(' · ') : null;
}
export function isHoliday(date) { const h = holidayInfo(date); return !!(h.ferie || h.pont || h.vac || h.depart); }

/* ---------- calendrier .ics ---------- */

export function buildICS(events) {
  const esc = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const dt = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const stamp = dt(new Date());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Aiguillage//MAX JEUNE//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`, `DTSTART:${dt(e.start)}`,
      `DTEND:${dt(e.end || new Date(e.start.getTime() + 15 * 60000))}`, `SUMMARY:${esc(e.title)}`);
    if (e.description) lines.push(`DESCRIPTION:${esc(e.description)}`);
    if (e.alarm != null) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title)}`, `TRIGGER:-PT${e.alarm}M`, 'END:VALARM');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}
function foldLine(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts = [];
  let cur = '';
  for (const ch of line) {
    const limit = parts.length ? 74 : 75;
    if (enc.encode(cur + ch).length > limit) { parts.push(cur); cur = ch; } else cur += ch;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

/* ---------- règles d'alerte (config.json) ---------- */

const DAY_NAMES = { lun: 1, lundi: 1, mar: 2, mardi: 2, mer: 3, mercredi: 3, jeu: 4, jeudi: 4, ven: 5, vendredi: 5, sam: 6, samedi: 6, dim: 7, dimanche: 7 };
export function parseDays(list) {
  if (!list || !list.length) return null;
  return new Set(list.map(v => typeof v === 'number' ? v : DAY_NAMES[fold(v).toLowerCase()] || +v).filter(n => n >= 1 && n <= 7));
}
/**
 * Une règle d'alerte s'applique-t-elle à ce départ ? Renvoie 'aller', 'retour' ou false.
 * Au retour, jours_retour, heures_retour et arrivee_retour remplacent jours, heures et arrivee quand ils sont donnés.
 * heures = fenêtre de départ, arrivee = fenêtre d'arrivée ; une arrivée après minuit compte après 23:59.
 */
export function ruleMatches(rule, x) {
  const de = (rule.de || []).map(fold), vers = (rule.vers || []).map(fold);
  const fwd = (de.includes(fold(x.o)) || de.includes(fold(x.oi))) && (vers.includes(fold(x.d)) || vers.includes(fold(x.di)));
  const back = !fwd && /retour/.test(rule.sens || '') && (vers.includes(fold(x.o)) || vers.includes(fold(x.oi))) && (de.includes(fold(x.d)) || de.includes(fold(x.di)));
  if (!fwd && !back) return false;
  const pick = k => (back && rule[k + '_retour'] ? rule[k + '_retour'] : rule[k]);
  const days = parseDays(pick('jours'));
  if (days && !days.has(isoWeekday(x.date))) return false;
  const h = pick('heures');
  if (h && h.length === 2 && (x.depMin < toMin(h[0]) || x.depMin > toMin(h[1]))) return false;
  const a = pick('arrivee');
  if (a && a.length === 2) {
    const arr = x.arrMin + (x.night ? 1440 : 0);
    if (arr < toMin(a[0]) || arr > toMin(a[1])) return false;
  }
  if (rule.dates && rule.dates.length === 2 && (x.date < rule.dates[0] || x.date > rule.dates[1])) return false;
  return fwd ? 'aller' : 'retour';
}
// Veille de voyage : départs de demain que suivent les règles, regroupés par règle et par sens,
// avec combien étaient ouverts au relevé du matin.
export function tomorrowLegs(rules, deps, today) {
  const tomorrow = addDays(today, 1), out = [];
  rules.forEach((rule, i) => {
    const legs = new Map();
    for (const x of deps) {
      if (x.date !== tomorrow) continue;
      const s = ruleMatches(rule, x);
      if (!s) continue;
      if (!legs.has(s)) legs.set(s, { rule: i, sens: s, open: 0, total: 0, first: x });
      const l = legs.get(s);
      l.total++;
      if (x.ok) l.open++;
    }
    out.push(...legs.values());
  });
  return out;
}

/* ---------- bilan à l'année ---------- */

/* Drapeaux d'un départ dans le résumé annuel. */
export const YF = { ever: 1, opening: 2, j7: 4, j1: 8 };
export const YEAR_METRICS = {
  ever: { label: 'Ouverts à un moment', bit: YF.ever, key: 'ever' },
  open: { label: 'À l’ouverture', bit: YF.opening, key: 'open' },
  j7: { label: 'À J-7', bit: YF.j7, key: 'j7' },
  j1: { label: 'La veille', bit: YF.j1, key: 'j1' },
};

function statesByJ(e, date, dayByIdx) {
  const first = e[5], s = e[6], st = {};
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (ch !== '1' && ch !== '0') continue;
    const day = dayByIdx.get(first + k);
    if (!day) continue;
    const J = diffDays(date, day);
    if (!(J in st)) st[J] = ch;
  }
  return st;
}

/* J d'ouverture dans le résumé : un caractère par départ. J0_ = J exact (0 à 30) ; JC_ = « déjà ouvert au premier
   relevé » (vrai J au moins égal, 0 à 28) ; '-' = jamais ouvert ; '?' = jamais relevé. */
const J0_ = '0123456789abcdefghijklmnopqrstu', JC_ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ()*';
export function encodeFirstJ(firstJ, censored) { return firstJ == null ? '-' : (censored ? JC_[Math.min(28, firstJ)] : J0_[Math.min(30, firstJ)]); }
export function decodeFirstJ(ch) {
  if (ch == null || ch === '?') return { known: false, firstJ: null, censored: false };
  if (ch === '-') return { known: true, firstJ: null, censored: false };
  const a = J0_.indexOf(ch);
  if (a >= 0) return { known: true, firstJ: a, censored: false };
  const b = JC_.indexOf(ch);
  return b >= 0 ? { known: true, firstJ: b, censored: true } : { known: false, firstJ: null, censored: false };
}
/** J d'ouverture d'un départ à partir de ses états par J : premier relevé où il était ouvert. */
export function firstOpen(st) {
  const Js = Object.keys(st).map(Number).sort((a, b) => b - a);
  if (!Js.length) return { firstJ: null, censored: false, seenFrom: null, Js };
  const o = Js.find(J => st[J] === '1');
  return { firstJ: o ?? null, censored: o != null && o === Js[0] && Js[0] < 29, seenFrom: Js[0], Js };
}

/**
 * Résumé compact d'une date de voyage (gardé pour toujours) :
 * [drapeaux connus, "HHMMf…", "J…"] avec 5 caractères par départ (heure, puis drapeaux en hexadécimal),
 * puis un caractère par départ pour le J d'ouverture (voir encodeFirstJ).
 * « À l'ouverture » = premier relevé complet (J-29, sinon J-28) : à J-30 la date apparaît fermée.
 */
export function summarizeDate(entries, date, dayByIdx) {
  let known = YF.ever, out = '', js = '';
  for (const e of entries) {
    const st = statesByJ(e, date, dayByIdx);
    const fo = firstOpen(st);
    js += fo.seenFrom == null ? '?' : encodeFirstJ(fo.firstJ, fo.censored);
    const pick = (...Js) => { for (const J of Js) if (J in st) return st[J]; return null; };
    let f = Object.values(st).includes('1') ? YF.ever : 0;
    const o = pick(29, 28), s7 = pick(7, 6, 8), s1 = pick(1, 2);
    if (o != null) { known |= YF.opening; if (o === '1') f |= YF.opening; }
    if (s7 != null) { known |= YF.j7; if (s7 === '1') f |= YF.j7; }
    if (s1 != null) { known |= YF.j1; if (s1 === '1') f |= YF.j1; }
    out += String(e[2]).replace(':', '') + f.toString(16);
  }
  return [known, out, js];
}

export function decodeSummary(rec) {
  const [known, s, js] = rec, deps = [];
  for (let i = 0, k = 0; i + 5 <= s.length; i += 5, k++) {
    const d = { depMin: (+s.slice(i, i + 2)) * 60 + (+s.slice(i + 2, i + 4)), f: parseInt(s[i + 4], 16) };
    if (js) Object.assign(d, decodeFirstJ(js[k]));
    deps.push(d);
  }
  return { known, deps };
}

/** Série annuelle d'un trajet, limitée à un créneau horaire : une entrée par date de voyage. */
export function yearSeries(odFiles, snaps, fromMin, toMinV, today) {
  const dayByIdx = new Map((snaps || []).map(s => [s.i, s.day]));
  const acc = new Map();
  const add = (date, rec, partial) => {
    const { known, deps } = decodeSummary(rec);
    let a = acc.get(date);
    if (!a) acc.set(date, a = { date, n: 0, ever: 0, open: 0, j7: 0, j1: 0, known: 0, partial });
    a.known |= known;
    for (const d of deps) {
      if (d.depMin < fromMin || d.depMin > toMinV) continue;
      a.n++;
      if (d.f & YF.ever) a.ever++;
      if (d.f & YF.opening) a.open++;
      if (d.f & YF.j7) a.j7++;
      if (d.f & YF.j1) a.j1++;
    }
  };
  for (const f of odFiles) {
    for (const [date, rec] of Object.entries(f?.y || {})) add(date, rec, false);
    for (const [date, entries] of Object.entries(f?.x || {})) add(date, summarizeDate(entries, date, dayByIdx), date >= today);
  }
  return [...acc.values()].filter(a => a.n > 0).sort((a, b) => a.date.localeCompare(b.date));
}

/** Part de départs ouverts pour une date et un indicateur (null si inconnu). */
export function yearRate(a, metric) {
  const m = YEAR_METRICS[metric];
  if (!a || !a.n || !(a.known & m.bit)) return null;
  if (metric === 'ever' && a.partial) return a.ever ? a.ever / a.n : null;
  return a[m.key] / a.n;
}

/** Regroupe la série (par mois, par jour de semaine…) : clé -> [départs, ouverts]. Les dates en cours sont exclues. */
export function groupRates(series, metric, keyFn) {
  const m = YEAR_METRICS[metric], g = new Map();
  for (const a of series) {
    if (a.partial || !(a.known & m.bit)) continue;
    const k = keyFn(a);
    const t = g.get(k) || [0, 0];
    t[0] += a.n; t[1] += a[m.key];
    g.set(k, t);
  }
  return g;
}
