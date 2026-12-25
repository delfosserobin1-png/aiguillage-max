import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../app/shared.js';

const row = (o, d, dep, arr, ok, train, date = '2026-12-04', oi, di) => ({
  date, train_no: train, origine: o, destination: d, origine_iata: oi || o.slice(0, 5), destination_iata: di || d.slice(0, 5),
  heure_depart: dep, heure_arrivee: arr, od_happy_card: ok ? 'OUI' : 'NON', axe: 'SUD EST',
});

test('replie les deux rames d’un même départ et garde « ouvert » si une rame l’est', () => {
  const deps = E.normalizeRows([row('PARIS', 'LYON', '18:00', '19:56', false, 6625), row('PARIS', 'LYON', '18:00', '19:56', true, 6675)]);
  assert.equal(deps.length, 1);
  assert.equal(deps[0].ok, true);
  assert.deepEqual(deps[0].trains, ['6625', '6675']);
  assert.equal(deps[0].dur, 116);
});

test('créneaux, tranches et jours de semaine', () => {
  assert.equal(E.slotOf(E.toMin('08:59')), 0);
  assert.equal(E.slotOf(E.toMin('17:00')), 4);
  assert.equal(E.bucketOf(0), 0); assert.equal(E.bucketOf(3), 1); assert.equal(E.bucketOf(30), 5);
  assert.equal(E.isoWeekday('2026-12-04'), 5);
  assert.equal(E.diffDays('2026-12-04', '2026-11-24'), 10);
});

test('heure de Paris -> UTC, été comme hiver', () => {
  assert.equal(E.parisToUTC('2026-12-04', '17:00').toISOString(), '2026-12-04T16:00:00.000Z');
  assert.equal(E.parisToUTC('2026-07-04', '17:00').toISOString(), '2026-07-04T15:00:00.000Z');
});

test('échéances MAX : J-30, J-7, J-2, veille 17 h', () => {
  const { list } = E.deadlinesFor('2026-12-04', '2026-11-24');
  const by = Object.fromEntries(list.map(d => [d.id, d]));
  assert.equal(by.ouverture.day, '2026-11-04');
  assert.equal(by.remboursement.day, '2026-11-27');
  assert.equal(by['confirmation-debut'].day, '2026-12-02');
  assert.equal(by['confirmation-fin'].day, '2026-12-03');
  assert.equal(by['confirmation-fin'].time, '17:00');
});

test('compteur, confirmation et règle « une réservation par jour et par ville »', () => {
  const now = E.parisToUTC('2026-12-03', '10:00');
  const resas = [
    { id: 'a', o: 'PARIS (intramuros)', d: 'LYON (intramuros)', date: '2026-12-04', dep: '18:00', tarif: 'max', statut: 'active' },
    { id: 'b', o: 'PARIS (intramuros)', d: 'LILLE (intramuros)', date: '2026-12-04', dep: '08:00', tarif: 'max', statut: 'active' },
    { id: 'c', o: 'LYON (intramuros)', d: 'PARIS (intramuros)', date: '2026-12-20', dep: '18:00', tarif: 'max', statut: 'active' },
    { id: 'd', o: 'LYON (intramuros)', d: 'PARIS (intramuros)', date: '2026-12-21', dep: '18:00', tarif: 'avantage', statut: 'active' },
  ];
  const st = E.checkResas(resas, now);
  assert.equal(st.used, 3);
  const a = st.list.find(r => r.id === 'a');
  assert.equal(a.etat, 'urgent');
  assert.equal(a.conflits.length, 1);
  assert.equal(st.list.find(r => r.id === 'c').etat, 'attente');
  assert.equal(st.list.find(r => r.id === 'd').etat, 'payant');
  const late = E.checkResas(resas, E.parisToUTC('2026-12-03', '17:30'));
  assert.equal(late.list.find(r => r.id === 'a').etat, 'expiree');
});

test('stratégie : direct ouvert = réserver ; sinon correspondance, découpage et billet prolongé', () => {
  const today = '2026-11-24';
  const D = '2026-12-04';
  const rows = [
    row('PARIS (intramuros)', 'LYON (intramuros)', '18:00', '19:56', false, 6625, D, 'FRPLY', 'FRLPD'),
    row('PARIS (intramuros)', 'VALENCE TGV', '18:00', '20:10', true, 6625, D, 'FRPLY', 'FRVAF'),
    row('PARIS (intramuros)', 'DIJON VILLE', '17:45', '19:22', true, 6701, D, 'FRPLY', 'FRDIJ'),
    row('DIJON VILLE', 'LYON (intramuros)', '20:00', '21:40', true, 6801, D, 'FRDIJ', 'FRLPD'),
    row('PARIS (intramuros)', 'MACON LOCHE TGV', '17:30', '19:05', true, 6611, D, 'FRPLY', 'FRMLT'),
    row('MACON LOCHE TGV', 'LYON (intramuros)', '19:07', '19:40', true, 6611, D, 'FRMLT', 'FRLPD'),
    row('PARIS (intramuros)', 'LYON (intramuros)', '17:30', '19:40', false, 6611, D, 'FRPLY', 'FRLPD'),
  ];
  const deps = E.normalizeRows(rows);
  const q = { o: ['PARIS (intramuros)'], d: ['LYON (intramuros)'], oAlt: [], dAlt: [], date: D, from: '17:00', to: '20:00',
    flexH: 0, allowConn: true, allowSplit: true, allowExtend: true };
  const data = { direct: deps, fromO: deps, toD: deps };
  const plan = E.buildPlan(q, data, { today, nowMin: 600 });
  assert.equal(plan.verdict.code, 'compromis');
  const kinds = plan.free.map(o => o.kind);
  assert.ok(kinds.includes('split'), 'découpage du 6611 à Mâcon');
  assert.ok(kinds.includes('connection'), 'correspondance à Dijon');
  assert.ok(kinds.includes('extend'), 'billet prolongé jusqu’à Valence');
  const split = plan.free.find(o => o.kind === 'split');
  assert.equal(split.slots, 2);
  const conn = plan.free.find(o => o.kind === 'connection');
  assert.equal(conn.wait, 38);
  const ext = plan.free.find(o => o.kind === 'extend');
  assert.equal(ext.getOff, 'LYON (intramuros)');

  const open = E.normalizeRows([...rows, row('PARIS (intramuros)', 'LYON (intramuros)', '19:00', '20:56', true, 6627, D, 'FRPLY', 'FRLPD')]);
  const plan2 = E.buildPlan(q, { direct: open, fromO: open, toD: open }, { today, nowMin: 600 });
  assert.equal(plan2.verdict.code, 'reserver');
  assert.equal(plan2.verdict.best.legs[0].dep, '19:00');

  const early = E.buildPlan({ ...q, date: '2027-01-15' }, { direct: [] }, { today });
  assert.equal(early.verdict.code, 'trop-tot');
  assert.equal(early.verdict.openDay, '2026-12-16');
});

test('le compteur plein et le conflit de ville apparaissent dans les avertissements', () => {
  const D = '2026-12-04';
  const deps = E.normalizeRows([row('PARIS (intramuros)', 'LYON (intramuros)', '19:00', '20:56', true, 6627, D, 'FRPLY', 'FRLPD')]);
  const resas = Array.from({ length: 6 }, (_, i) => ({ id: String(i), o: i ? 'NANTES' : 'PARIS (intramuros)', d: 'X', date: E.addDays(D, i === 0 ? 0 : i), tarif: 'max', statut: 'active' }));
  const plan = E.buildPlan({ o: ['PARIS (intramuros)'], d: ['LYON (intramuros)'], date: D, from: '17:00', to: '21:00' }, { direct: deps }, { today: '2026-11-24', nowMin: 600, resas, now: E.parisToUTC('2026-11-24', '10:00') });
  assert.equal(plan.verdict.code, 'reserver');
  assert.ok(plan.warnings.some(w => w.kind === 'compteur'));
  assert.ok(plan.warnings.some(w => w.kind === 'ville'));
});

test('probabilités : lissage vers le réseau quand le trajet manque de données', () => {
  const globalC = { '5|4|2': [800, 100, 30, 300], '1|1|2': [500, 20, 10, 200] };
  const sparse = { '5|4|2': [1, 0, 1, 0] };
  const r = E.transitionRates(sparse, globalC, 5, 4, 2);
  assert.ok(r.reopen > 0.05 && r.reopen < 0.5, `réouverture lissée ${r.reopen}`);
  assert.ok(E.hasHistory(sparse, globalC));
  const p = E.pReopen(5, 5, 4, sparse, globalC);
  assert.ok(p > r.reopen && p < 1);
  assert.equal(E.pReopen(0, 5, 4, sparse, globalC), 0);
});

test('fichier .ics valide (fins de ligne CRLF, lignes pliées à 75 octets)', () => {
  const ics = E.buildICS([{ uid: 'x@y', start: new Date('2026-12-02T08:00:00Z'), title: 'Confirmer ma résa MAX Paris (intramuros) → Lyon (intramuros), très long titre pour tester le pliage', alarm: 0 }]);
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.includes('DTSTART:20261202T080000Z'));
  for (const l of ics.split('\r\n')) assert.ok(new TextEncoder().encode(l).length <= 75, l);
});

test('règles d’alerte : sens, jours, heures', () => {
  const rule = { de: ['PARIS (intramuros)'], vers: ['LYON (intramuros)'], sens: 'aller-retour', jours: ['ven', 'dim'], heures: ['17:00', '21:00'], heures_retour: ['15:00', '22:00'] };
  const [fri] = E.normalizeRows([row('PARIS (intramuros)', 'LYON (intramuros)', '18:00', '19:56', true, 1, '2026-12-04')]);
  const [sunBack] = E.normalizeRows([row('LYON (intramuros)', 'PARIS (intramuros)', '21:30', '23:26', true, 2, '2026-12-06')]);
  const [monday] = E.normalizeRows([row('PARIS (intramuros)', 'LYON (intramuros)', '18:00', '19:56', true, 3, '2026-12-07')]);
  assert.equal(E.ruleMatches(rule, fri), 'aller');
  assert.equal(E.ruleMatches(rule, sunBack), 'retour');
  assert.equal(E.ruleMatches(rule, monday), false);
});

test('règles d’alerte : jours et arrivée propres au retour', () => {
  const rule = { de: ['PARIS (intramuros)'], vers: ['VANNES'], sens: 'aller-retour', jours: ['jeu', 'ven'], heures: ['19:30', '23:59'],
    jours_retour: ['dim'], heures_retour: ['12:00', '23:59'], arrivee_retour: ['00:00', '20:30'] };
  const dep = (o, d, h1, h2, n, date) => E.normalizeRows([row(o, d, h1, h2, true, n, date)])[0];
  assert.equal(E.ruleMatches(rule, dep('PARIS (intramuros)', 'VANNES', '22:15', '01:25', 1, '2026-12-03')), 'aller');
  assert.equal(E.ruleMatches(rule, dep('PARIS (intramuros)', 'VANNES', '18:00', '20:25', 2, '2026-12-04')), false);
  assert.equal(E.ruleMatches(rule, dep('VANNES', 'PARIS (intramuros)', '17:46', '20:09', 3, '2026-12-06')), 'retour');
  assert.equal(E.ruleMatches(rule, dep('VANNES', 'PARIS (intramuros)', '18:26', '21:16', 4, '2026-12-06')), false);
  assert.equal(E.ruleMatches(rule, dep('VANNES', 'PARIS (intramuros)', '17:46', '20:09', 5, '2026-12-04')), false);
  assert.equal(E.ruleMatches(rule, dep('PARIS (intramuros)', 'VANNES', '20:00', '22:29', 6, '2026-12-06')), false);
  const midnight = { ...rule, arrivee_retour: ['00:00', '23:59'] };
  assert.equal(E.ruleMatches(midnight, dep('VANNES', 'PARIS (intramuros)', '20:14', '22:42', 7, '2026-12-06')), 'retour');
  assert.equal(E.ruleMatches(midnight, dep('VANNES', 'PARIS (intramuros)', '21:26', '00:04', 8, '2026-12-06')), false);
});

test('gares voisines', () => {
  const all = ['PARIS (intramuros)', 'MASSY TGV', 'MARNE LA VALLEE CHESSY', 'LYON (intramuros)', 'LYON ST EXUPERY TGV', 'AIX EN PROVENCE TGV', 'MARSEILLE ST CHARLES'];
  assert.deepEqual(E.nearbyStations('PARIS (intramuros)', all), ['MARNE LA VALLEE CHESSY', 'MASSY TGV']);
  assert.deepEqual(E.nearbyStations('LYON (intramuros)', all), ['LYON ST EXUPERY TGV']);
  assert.deepEqual(E.nearbyStations('MARSEILLE ST CHARLES', all), ['AIX EN PROVENCE TGV']);
});

test('bilan annuel : résumé compact d’une date et série par créneau', () => {
  const date = '2026-12-20';
  const snaps = Array.from({ length: 31 }, (_, i) => ({ i, day: E.addDays('2026-11-20', i) }));
  const dayByIdx = new Map(snaps.map(s => [s.i, s.day]));
  // A : fermé à J-30, ouvert de J-29 à J-21, fermé ensuite, rouvert la veille
  const sA = '0' + '1'.repeat(9) + '0'.repeat(19) + '11';
  const eA = ['FRPLY', 'FRLPD', '18:00', '19:56', '6625', 0, sA];
  const eB = ['FRPLY', 'FRLPD', '19:00', '20:56', '6627', 0, '0'.repeat(31)];
  const rec = E.summarizeDate([eA, eB], date, dayByIdx);
  assert.equal(rec[0], 15);
  assert.equal(rec[1], '1800b19000');
  const d = E.decodeSummary(rec);
  assert.deepEqual(d.deps.map(x => [x.depMin, x.f]), [[1080, 11], [1140, 0]]);

  const files = [{ x: {}, y: { [date]: rec } }];
  const all = E.yearSeries(files, snaps, 0, 1439, '2026-12-25');
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].n, all[0].ever, all[0].open, all[0].j7, all[0].j1], [2, 1, 1, 0, 1]);
  assert.equal(E.yearRate(all[0], 'ever'), 0.5);
  const late = E.yearSeries(files, snaps, E.toMin('18:30'), 1439, '2026-12-25');
  assert.deepEqual([late[0].n, late[0].ever], [1, 0]);

  // date encore en cours : calculée depuis le détail, marquée « partielle »
  const live = E.yearSeries([{ x: { [date]: [eA] }, y: {} }], snaps.slice(0, 12), 0, 1439, '2026-12-01');
  assert.equal(live[0].partial, true);
  assert.equal(live[0].known & E.YF.j7, 0);
  assert.equal(E.groupRates(live, 'ever', a => a.date.slice(0, 7)).size, 0);
});

test('explorer : plusieurs créneaux à la fois', () => {
  const out = E.normalizeRows([
    row('PARIS (intramuros)', 'LYON (intramuros)', '08:00', '10:00', true, 1, '2026-12-04'),
    row('PARIS (intramuros)', 'LYON (intramuros)', '12:30', '14:30', true, 2, '2026-12-04'),
    row('PARIS (intramuros)', 'LYON (intramuros)', '15:00', '17:00', true, 3, '2026-12-04'),
  ]);
  const q = { from: ['PARIS (intramuros)'], outDates: ['2026-12-04'], withReturn: false };
  const deps = w => E.exploreDestinations(out, [], { ...q, outWins: w })[0]?.out.map(x => x.dep) || [];
  assert.deepEqual(deps([['05:00', '12:00'], ['13:00', '18:00']]), ['08:00', '15:00']);
  assert.deepEqual(deps([['11:00', '14:30']]), ['12:30']);
  assert.deepEqual(E.exploreDestinations(out, [], { ...q, outFrom: '00:00', outTo: '23:59' })[0].out.length, 3);
});

test('veille de voyage : départs de demain suivis, par règle et par sens', () => {
  const rule = { de: ['PARIS'], vers: ['LYON'], sens: 'aller-retour', jours: ['ven'], jours_retour: ['dim'], heures: ['17:00', '23:59'] };
  const deps = E.normalizeRows([
    row('PARIS', 'LYON', '18:00', '19:56', true, 1, '2026-12-04'),
    row('PARIS', 'LYON', '19:00', '20:56', false, 2, '2026-12-04'),
    row('PARIS', 'LYON', '08:00', '09:56', true, 3, '2026-12-04'),
    row('LYON', 'PARIS', '18:00', '19:56', true, 4, '2026-12-06'),
  ]);
  const fri = E.tomorrowLegs([rule], deps, '2026-12-03');
  assert.equal(fri.length, 1);
  assert.deepEqual([fri[0].sens, fri[0].open, fri[0].total], ['aller', 1, 2]);
  const sun = E.tomorrowLegs([rule], deps, '2026-12-05');
  assert.deepEqual(sun.map(l => [l.sens, l.open, l.total]), [['retour', 1, 1]]);
  assert.equal(E.tomorrowLegs([rule], deps, '2026-12-04').length, 0);
});

test('lien SNCF Connect pré-rempli', () => {
  assert.equal(E.sncfConnectLink('PARIS (intramuros)', 'LYON (intramuros)', '2026-11-26', '19:56'),
    'https://www.sncf-connect.com/home/search?userInput=Paris+Lyon+le+26+novembre+%C3%A0+19h');
  assert.equal(E.sncfConnectLink('ST PIERRE DES CORPS', 'SAUMUR', '2026-12-06'),
    'https://www.sncf-connect.com/home/search?userInput=Saint+Pierre+Des+Corps+Saumur+le+6+d%C3%A9cembre');
});

test('trajets avec un TER', () => {
  assert.equal(E.runsOn('3', '2026-12-01', '2026-12-02'), true);
  assert.equal(E.runsOn('1', '2026-12-01', '2026-12-02'), false);
  assert.ok(E.netFare(60).min > 4 && E.netFare(60).max < 12);
  const net = { hubs: [['PARIS (intramuros)', '87547000'], ['LES AUBRAIS ORLEANS', '87543017']],
    stations: [['87547000', 'Paris Austerlitz', 48.84, 2.36], ['87543017', 'Les Aubrais', 47.92, 1.9], ['87574004', 'Blois - Chambord', 47.58, 1.32]] };
  // TER Les Aubrais 9:10 -> Blois 9:48 ; train MAX Paris 8:00 -> Les Aubrais 9:02 (8 min : chaud)
  const gD = [{ uic: '87574004', base: '2026-12-01', t: [[0, 'T', '14001', '1', 588, 589, [[1, 550]], []]] }];
  const rows = [{ o: 'PARIS (intramuros)', d: 'LES AUBRAIS ORLEANS', date: '2026-12-01', dep: '08:00', arr: '09:02', depMin: 480, arrMin: 542, ok: true, trains: ['4001'] }];
  const opts = E.mixedOptions({ O: { name: 'PARIS (intramuros)', uics: ['87547000'] }, D: { name: null, uics: ['87574004'] }, date: '2026-12-01', gO: [], gD, net, rows });
  assert.equal(opts.length, 1);
  assert.equal(opts[0].arrMin, 588);
  assert.equal(opts[0].changes[0].gap, 8);
  assert.equal(opts[0].changes[0].hot, true);
  assert.equal(opts[0].free, true);
});

test('grille officielle des prix', () => {
  assert.equal(E.tarifPattern('PARIS (intramuros)'), 'PARIS*');
  assert.equal(E.tarifPattern('LYON ST EXUPERY TGV.'), 'LYON ST EXUPERY TGV');
  assert.equal(E.tarifPattern('ST PIERRE DES CORPS'), 'ST PIERRE DES CORPS');
  const rows = [
    { transporteur: 'TGV INOUI', profil_tarifaire: 'Tarif Avantage', prix_minimum: 10.5, prix_maximum: 51 },
    { transporteur: 'TGV INOUI', profil_tarifaire: 'Tarif Avantage', prix_minimum: 12, prix_maximum: 49 },
    { transporteur: 'TGV INOUI', profil_tarifaire: 'Tarif Normal', prix_minimum: 15, prix_maximum: 74 },
    { transporteur: 'OUIGO', profil_tarifaire: 'Tarif Normal', prix_minimum: 16, prix_maximum: 69 },
  ];
  assert.deepEqual(E.pickFare(rows), { min: 10.5, max: 51, kind: 'avantage' });
  assert.deepEqual(E.pickFare(rows.slice(3)), { min: 16, max: 69, kind: 'ouigo' });
  assert.equal(E.pickFare([]), null);
  assert.equal(E.euros(10.5), '10,50');
  assert.equal(E.euros(51), '51');
});

test('prix maximum Carte Avantage selon la durée', () => {
  assert.equal(E.capAvantage({ dur: 89 }), 49);
  assert.equal(E.capAvantage({ dur: 90 }), 69);
  assert.equal(E.capAvantage({ dur: 180 }), 69);
  assert.equal(E.capAvantage({ dur: 181 }), 89);
  assert.equal(E.capAvantage({ dur: 120, entity: 'AUTOCAR SNCF' }), null);
});

test('jauge du jour et solidité', () => {
  const mk = ok => ({ ok });
  assert.equal(E.dayGauge([]), null);
  assert.equal(E.dayGauge([mk(false), mk(false)]).level, 'max');
  assert.equal(E.dayGauge([mk(true), mk(false), mk(false), mk(false), mk(false), mk(false)]).level, 'dernieres');
  assert.equal(E.dayGauge([mk(true), mk(true), mk(true), mk(false)]).level, 'places');
  assert.equal(E.solidity({ date: '2026-12-04', depMin: 1140 }, '2026-11-25', null, null), null);
  const g = {};
  for (let w = 1; w <= 7; w++) for (let sl = 0; sl < 6; sl++) for (let b = 0; b < 6; b++) g[`${w}|${sl}|${b}`] = [10, 90, 5, 95];
  const s = E.solidity({ date: '2026-12-04', depMin: 1140 }, '2026-11-25', null, g);
  assert.equal(s.level, 'fragile');
  assert.equal(s.label, 'part souvent dans la journée');
});

/* ---------- archive, nuits, fiabilité, vacances, prix TER, ouvertures passées ---------- */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile as rf } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import * as A from '../collector/archive.mjs';
import { generate } from './fixture.mjs';

test('lissage : le calcul rapide du robot donne les mêmes taux que l’app', () => {
  const c = { '5|4|2': [30, 10, 4, 50], '5|4|3': [5, 1, 0, 9], '1|0|2': [2, 2, 2, 2] }, g = { '5|4|2': [300, 100, 40, 500], '3|1|2': [7, 1, 3, 90] };
  for (const [wd, sl, b] of [[5, 4, 2], [1, 0, 2], [6, 3, 5]]) {
    const r = E.transitionRates(c, g, wd, sl, b), f = E.fastRates(E.counterIndex(c), E.counterIndex(g), wd, sl, b);
    assert.ok(Math.abs(r.close - f.close) < 1e-12 && Math.abs(r.reopen - f.reopen) < 1e-12);
  }
  const d = E.decayCounters({ a: [10, 0, 0, 0], b: [0.004, 0, 0, 0] }, 0.9);
  assert.deepEqual(d, { a: [9, 0, 0, 0] });
});

test('prix TER : réduction Carte Avantage de la région, la moins avantageuse entre deux régions', () => {
  assert.equal(E.regionOf([48.11, -1.68]), 'BRE');
  assert.equal(E.regionOf([43.3, 5.37]), 'PAC');
  assert.equal(E.regionOf([45.76, 4.84]), 'ARA');
  assert.equal(E.regionOf([48.86, 2.35]), 'IDF');
  assert.equal(E.regionOf([50.63, 3.06]), 'HDF');
  const bre = E.netFare(100, { ra: 'BRE', rb: 'BRE', date: '2026-12-30' });
  assert.equal(bre.min, bre.max);
  assert.match(bre.label, /-30 %/);
  assert.match(E.netFare(100, { ra: 'PAC', rb: 'PAC' }).label, /non acceptée/);
  const pac = E.netFare(100, { ra: 'PAC', rb: 'PAC' });
  assert.ok(pac.min === pac.max && Math.abs(pac.min - pac.plein) <= 0.5);
  assert.match(E.netFare(100, { ra: 'ARA', rb: 'ARA', date: '2026-12-31' }).label, /-25 à -50 %/);
  assert.match(E.netFare(100, { ra: 'ARA', rb: 'ARA', date: '2027-01-01' }).label, /non acceptée/);
  assert.match(E.netFare(100, { ra: 'IDF', rb: 'CVL' }).label, /-25 %.*Centre/);
  assert.match(E.netFare(100, { ra: 'BRE', rb: 'PDL' }).label, /-30 %/);
  assert.match(E.netFare(100).label, /25 à 50 %/);
});

test('vacances scolaires et jours fériés', () => {
  assert.equal(E.easterDay(2027), '2027-03-28');
  assert.equal(E.easterDay(2028), '2028-04-16');
  assert.equal(E.holidayLabel('2026-12-18'), 'Veille : vacances de Noël (toutes zones)');
  assert.equal(E.holidayLabel('2027-02-05'), 'Veille : vacances d’hiver (zone C)');
  assert.equal(E.holidayLabel('2027-02-15'), 'Vacances d’hiver (zones A et C)');
  assert.equal(E.holidayLabel('2027-05-06'), 'Férié : Ascension · Pont de l’Ascension (toutes zones)');
  assert.equal(E.holidayLabel('2027-01-04'), null);
  assert.equal(E.holidayLabel('2027-11-12'), 'Pont (11 Novembre)');
  assert.ok(E.isHoliday('2026-12-25') && !E.isHoliday('2027-01-05'));
});

test('ouvertures passées : premier J ouvert, ouverture déjà acquise au premier relevé, créneau typique', () => {
  const snaps = Array.from({ length: 12 }, (_, i) => ({ i, day: E.addDays('2026-12-01', i) }));
  // date 2026-12-10 : relevés du 01/12 (J-9) au 10/12 (J-0)
  const f = { o: 'A', d: 'B', x: { '2026-12-10': [
    ['A', 'B', '18:00', '19:00', '1', 0, '0000110011'], // ouvert à J-5, J-4, puis J-1, J-0
    ['A', 'B', '19:00', '20:00', '2', 0, '1100000000'], // déjà ouvert au premier relevé (J-9)
    ['A', 'B', '20:00', '21:00', '3', 0, '0000000000'], // jamais
  ] } };
  const h = E.openingHistory([f], snaps, '2026-12-12', 30);
  assert.equal(h.length, 3);
  const [a, b, c] = h;
  assert.equal(a.firstJ, 5); assert.equal(a.censored, false); assert.deepEqual(a.runs, [[5, 4], [1, 0]]);
  assert.equal(E.runsText(a), 'ouvert J-5 à J-4, puis J-1 à J-0');
  assert.equal(b.firstJ, 9); assert.equal(b.censored, true); assert.equal(E.runsText(b), 'ouvert J-9+ à J-8');
  assert.equal(c.firstJ, null); assert.equal(E.openingClass(c), 'never');
  assert.deepEqual(E.lastDayReopenings(h), { closed: 2, reopened: 0 });
  const slot = E.slotOpenings(h, E.toMin('17:00'), E.toMin('20:30'));
  assert.equal(slot[0].firstJ, 9); assert.equal(slot[0].censored, true);
  const t = E.typicalOpening([{ date: '2026-12-10', firstJ: 9 }, { date: '2026-12-03', firstJ: 4 }, { date: '2026-11-26', firstJ: null }, { date: '2026-11-19', firstJ: 12 }]);
  assert.equal(t.J, 9); assert.equal(t.n, 3); assert.equal(t.m, 4);
  const dl = E.deadlinesFor('2027-01-15', '2026-12-25', { typical: { J: 12, n: 3, m: 4, sameWd: true }, j29: 0.1 });
  assert.match(dl.list.find(x => x.id === 'ouverture').label, /Mise en vente MAX \(J-30\).*10 %/);
  const p = dl.list.find(x => x.id === 'premieres');
  assert.equal(p.day, '2027-01-03'); assert.ok(p.estimate); assert.match(p.label, /J-12 \(3 dates sur 4, les vendredis\)/);
  // le résumé gardé pour toujours conserve le J d'ouverture
  const dayByIdx = new Map(snaps.map(s => [s.i, s.day]));
  const sum = E.decodeSummary(E.summarizeDate(f.x['2026-12-10'], '2026-12-10', dayByIdx));
  assert.deepEqual(sum.deps.map(d => [d.firstJ, d.censored]), [[5, false], [9, true], [null, false]]);
  assert.equal(E.decodeSummary([1, '18001']).deps[0].firstJ, undefined);
});

test('archive : CSV d’une date (J-30 à J-0) et rejeu des nuits identique au robot', async () => {
  const dir = await mkdtemp(nodePath.join(tmpdir(), 'florobot-'));
  const snaps = await generate({ out: nodePath.join(dir, 'fx'), days: 9 });
  const ROOT = nodePath.resolve(nodePath.dirname(new URL(import.meta.url).pathname), '..');
  for (const s of snaps) execFileSync('node', [nodePath.join(ROOT, 'collector/collect.mjs'), '--state', nodePath.join(dir, 'state')], { env: { ...process.env, TGVMAX_FIXTURE: s.dir, MIN_ROWS: '1000', NTFY_DRYRUN: '1', KEEP_PAST_DAYS: '60' }, stdio: 'ignore' });
  const pub = nodePath.join(dir, 'state/public');
  const meta = JSON.parse(await rf(nodePath.join(pub, 'meta.json'), 'utf8')), stats = JSON.parse(await rf(nodePath.join(pub, 'stats.json'), 'utf8'));
  const files = await A.loadOdFiles(pub);
  const { nuits, c, r, fileR } = A.replayNights([...files.entries()], meta.snaps);
  assert.deepEqual(c, stats.c);
  for (const k in stats.r) for (let i = 0; i < 4; i++) assert.ok(Math.abs(stats.r[k][i] - r[k][i]) < 0.01, `r ${k}`);
  for (const [k, f] of files) for (const kk in f.r) assert.ok(Math.abs(f.r[kk][0] - fileR.get(k)[kk][0]) < 0.01);
  assert.deepEqual(Object.keys(nuits).sort(), Object.keys(stats.nuits).sort());
  for (const d in nuits) {
    const a = nuits[d], b = stats.nuits[d];
    for (const key of ['n', 'o', 't', 'b10', 'b01', 'nv', 'ds', 'j30', 'v1']) assert.deepEqual(a[key], b[key], `${d} ${key}`);
    assert.equal(a.f.n, b.f.n); assert.ok(Math.abs(a.f.b - b.f.b) < 0.05);
  }
  // archive : une date passée, lisible, triée, 31 colonnes d'états
  const ix = JSON.parse(await rf(nodePath.join(dir, 'state/archive/index.json'), 'utf8'));
  const dates = Object.keys(ix.voyages).sort();
  assert.ok(dates.length >= 7 && dates[dates.length - 1] < meta.snaps[meta.snaps.length - 1].day);
  const csv = gunzipSync(readFileSync(nodePath.join(dir, 'state/archive', A.archivePath(dates[dates.length - 1])))).toString('utf8').trim().split('\n');
  assert.deepEqual(csv[0].split(';'), A.COLS);
  const row = csv[1].split(';');
  assert.equal(row.length, A.COLS.length);
  assert.equal(row[0], dates[dates.length - 1]);
  assert.ok(row.slice(9, 40).every(v => ['', '0', '1', '-'].includes(v)));
  assert.equal(csv.length - 1, ix.voyages[dates[dates.length - 1]].lignes);
});
