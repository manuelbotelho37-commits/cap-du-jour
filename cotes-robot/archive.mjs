// Robot « base des buts » : chaque jour, pour les matchs terminés des 14 championnats de Manu,
//  1) archive l'historique des cotes Bet365 en direct (MoviOdds) : 1N2, nombre de buts, buts domicile, buts extérieur ;
//  2) récupère les buteurs et la minute exacte (ESPN, temps additionnel compris) ;
//  3) calcule pour chaque but la cote juste avant (un but de plus, but du domicile, but de l'extérieur, 1N2).
// Tout est rangé dans la branche cotes-data (lancé depuis son dossier). La clé MoviOdds vient du secret
// GitHub MOVIODDS_KEY et n'est jamais écrite dans le dépôt. Rejouable : un match déjà archivé n'est pas relu.
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { LEAGUES, leagueOf, same, analyseMatch, goalOdds, espnReds, espnYellows, slug, LIB_VERSION } from './lib.mjs';

const KEY = process.env.MOVIODDS_KEY;
if (!KEY) console.log('Secret MOVIODDS_KEY absent : essai sans clé.');
const BASE = 'https://moviodds.com';
// groupes Bet365 en direct : 1777 = 1N2, 421 = nombre de buts, 17 = autres lignes de buts, 1 = buts domicile, 2 = buts extérieur
const GROUPS = [1777, 421, 17, 1, 2, 1778]; // 1778 = « Ne but » (équipe qui marque le prochain but)
const sleep = ms => new Promise(r => setTimeout(r, ms));
let calls = 0;
async function get(path) {
  for (let i = 0; i < 4; i++) {
    await sleep(+process.env.SLEEP_MS || 250); // gratuit actuel : 300 demandes/minute ; mettre SLEEP_MS=2200 si le plafond passe à 30/minute
    calls++;
    const r = await fetch(BASE + path, { headers: KEY ? { 'X-API-Key': KEY } : {} });
    if (r.status === 429) { const s = +r.headers.get('retry-after') || 60; console.log('429, pause', s, 's'); await sleep(s * 1000); continue; }
    if (!r.ok) throw new Error(path.split('?')[0] + ' -> ' + r.status + ' ' + (await r.text()).slice(0, 200));
    return r.json();
  }
  throw new Error('trop de 429');
}
async function espn(code, ymd) {
  try {
    const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${code}/scoreboard?dates=${ymd}`, { headers: { accept: 'application/json' } });
    if (!r.ok) return [];
    return (await r.json()).events || [];
  } catch (e) { return []; }
}

const day = d => d.toISOString().slice(0, 10);
const dates = (process.env.DATES || '').split(',').filter(Boolean);
if (!dates.length) dates.push(day(new Date(Date.now() - 86400e3)), day(new Date()));
// rattrapage : dates passées listées dans cotes-robot/rattrapage.txt (tant que MoviOdds garde l'historique)
const RATT = new URL('./rattrapage.txt', import.meta.url);
if (existsSync(RATT)) readFileSync(RATT, 'utf8').split(/\s+/).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).forEach(d => { if (!dates.includes(d)) dates.push(d); });
// le robot s'arrête de lui-même au bout de BUDGET_MIN minutes et enregistre ; le passage suivant continue
const STOP_AT = Date.now() + (+process.env.BUDGET_MIN || 320) * 60e3;
let stopped = false;
const index = existsSync('index.json') ? JSON.parse(readFileSync('index.json', 'utf8')) : { matches: {} };
const buts = existsSync('buts.json') ? JSON.parse(readFileSync('buts.json', 'utf8')) : { buts: [] };
let added = 0, seen = 0, espnAdded = 0;
const leaguesSeen = {}, errors = [], espnCache = {};

// journée de championnat : nombre de matchs de championnat joués par chaque équipe jusqu'à ce match (ESPN, calendrier de l'équipe).
// Si les deux équipes n'ont pas le même nombre (match reporté…), on laisse vide plutôt qu'une journée fausse.
const schedCache = {};
async function teamSchedule(code, teamId, season) {
  const k = code + '/' + teamId + '/' + season;
  if (!(k in schedCache)) {
    try {
      const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${code}/teams/${teamId}/schedule?season=${season}`, { headers: { accept: 'application/json' } });
      const j = r.ok ? await r.json() : {};
      schedCache[k] = (j.events || []).filter(e => !e.league || !e.league.slug || e.league.slug === code).map(e => ({ id: String(e.id), t: Date.parse(e.date) }));
    } catch (e) { schedCache[k] = []; }
  }
  return schedCache[k];
}
async function journeeOf(code, ev) {
  try {
    const c = ((ev.competitions || [])[0] || {}).competitors || [];
    const season = (ev.season || {}).year; if (!season || c.length !== 2) return null;
    const t = Date.parse(ev.date), n = [];
    for (const x of c) {
      const sch = await teamSchedule(code, x.team.id, season);
      if (!sch.some(e => e.id === String(ev.id))) return null;
      n.push(sch.filter(e => e.t <= t).length);
    }
    return n[0] > 0 && n[0] === n[1] ? n[0] : null;
  } catch (e) { return null; }
}
async function espnEvents(code, date) {
  const k = code + date;
  if (!espnCache[k]) {
    const d = new Date(date + 'T12:00:00Z'), ymd = x => x.toISOString().slice(0, 10).replace(/-/g, '');
    const [a, b] = await Promise.all([espn(code, ymd(d)), espn(code, ymd(new Date(d - 86400e3)))]);
    espnCache[k] = a.concat(b);
  }
  return espnCache[k];
}

function saveAll() {
  buts.updated = index.updated = new Date().toISOString();
  buts.buts.sort((a, b) => (b.date + b.fi + String(b.n).padStart(2, '0')).localeCompare(a.date + a.fi + String(a.n).padStart(2, '0')));
  writeFileSync('index.json', JSON.stringify(index, null, 1));
  writeFileSync('buts.json', JSON.stringify(buts));
  // noms de championnats vus chez MoviOdds (pour vérifier que les 14 filtres attrapent bien les bons)
  const prev = existsSync('championnats-vus.json') ? JSON.parse(readFileSync('championnats-vus.json', 'utf8')) : {};
  const prevObj = Array.isArray(prev) ? {} : prev;
  for (const k in leaguesSeen) prevObj[k] = { vus: ((prevObj[k] || {}).vus || 0) + leaguesSeen[k], suivi: leagueOf(k) ? leagueOf(k).n : null };
  writeFileSync('championnats-vus.json', JSON.stringify(Object.fromEntries(Object.entries(prevObj).sort()), null, 1));
  writeFileSync('dernier-passage.json', JSON.stringify({ at: new Date().toISOString(), cle: !!KEY, dates, ajoutes: added, ajoutes_espn: espnAdded, calendriers_officiels: ofStatus, controle: controle(), vus: seen, arrete_par_le_temps: stopped, demandes: calls, erreurs: errors,
    championnats: LEAGUES.map(l => l.n) }, null, 1));
}
function slim(p) { return { ts: p.ts, label: p.label, side: p.side, line: p.line, odds: p.odds_dec, suspended: p.suspended || undefined, gn: p.group_id == 1778 ? p.group_name : undefined }; }
// nouvelle méthode de calcul : on recalcule les cotes des buts déjà archivés (sans rien redemander à MoviOdds)
{
  let redone = 0;
  const kick = {}; buts.buts.forEach(b => { if (b.kickoff) kick[b.fi] = b.kickoff; });
  for (const [fi, im] of Object.entries(index.matches)) {
    if ((im.lib || 1) >= LIB_VERSION || !existsSync(im.file)) continue;
    if (Date.now() > STOP_AT) break;
    const out = JSON.parse(readFileSync(im.file, 'utf8'));
    if (!out.goals || !out.goals.length) { im.lib = LIB_VERSION; continue; }
    if (!out.history[1778]) { // marché « équipe qui marque le prochain but », ajouté après coup
      try { const h = await get(`/history?fi=${fi}&group=1778&limit=50000`); out.history[1778] = { count: h.count, truncated: h.truncated, points: (h.points || []).map(slim) }; }
      catch (e) { errors.push('history 1778 ' + fi + ' : ' + e.message); continue; }
    }
    out.kickoff = out.kickoff || kick[fi] || null;
    out.goals = goalOdds(out, out.goals, out.kickoff); out.lib = LIB_VERSION;
    writeFileSync(im.file, JSON.stringify(out));
    const L = leagueOf(out.league) || { n: out.championnat, c: out.pays };
    buts.buts = buts.buts.filter(b => b.fi !== fi).concat(out.goals.map((g, i) => ({ fi, n: i + 1, date: out.date, kickoff: out.kickoff, championnat: L.n, pays: L.c,
      home: out.home, away: out.away, final: out.final_score, file: im.file, journee: out.journee, rouges: out.rouges === undefined ? null : out.rouges, jaunes: out.jaunes === undefined ? null : out.jaunes, ...g })));
    im.lib = LIB_VERSION; redone++;
  }
  if (redone) { console.log('Cotes recalculées pour', redone, 'matchs déjà archivés'); pushNow(`Base des buts : ${redone} matchs recalculés`); }
}
// journée de championnat et cartons rouges pour les matchs déjà archivés
{
  let done = 0;
  for (const [fi, im] of Object.entries(index.matches)) {
    if (('journee' in im && 'rouges3' in im && 'kickoff' in im) || !existsSync(im.file)) continue;
    if (Date.now() > STOP_AT) break;
    const out = JSON.parse(readFileSync(im.file, 'utf8'));
    const L = leagueOf(out.league);
    let j = 'journee' in im ? im.journee : null, r = null, y = null;
    if (L && out.espn_id) {
      const ev = (await espnEvents(L.espn, out.date)).find(e => String(e.id) === String(out.espn_id));
      if (ev) { if (!('journee' in im)) j = await journeeOf(L.espn, ev); r = espnReds(ev); y = espnYellows(ev); }
    }
    out.journee = j; im.journee = j; out.rouges = r; im.rouges = r; out.jaunes = y; im.jaunes = y; im.rouges3 = 1; im.kickoff = out.kickoff || im.kickoff || null; if (out.espn_id) im.espn_id = String(out.espn_id); writeFileSync(im.file, JSON.stringify(out));
    buts.buts.forEach(b => { if (b.fi === fi) { b.journee = j; b.rouges = r; b.jaunes = y; } });
    done++;
  }
  if (done) { console.log('Journée/rouges ajoutés pour', done, 'matchs'); pushNow(`Base des buts : journées ajoutées (${done} matchs)`); }
}
// Calendrier ESPN : chaque match terminé des 14 championnats entre dans la base, même sans cote Bet365
// (buts avec sure:false). Si un match MoviOdds déjà archivé n'avait pas trouvé son match ESPN, on le relie ici.
var espnKnown = new Set(Object.values(index.matches).map(m => String(m.espn_id || '')).filter(Boolean));
async function espnPass(date) {
  const ymd = date.replace(/-/g, '');
  for (const L of LEAGUES) {
    let evs = [];
    try { const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${L.espn}/scoreboard?dates=${ymd}`, { headers: { accept: 'application/json' } }); evs = r.ok ? (await r.json()).events || [] : []; }
    catch (e) { errors.push('espn ' + L.espn + ' ' + date + ' : ' + e.message); continue; }
    for (const ev of evs) {
      const st = ((ev.status || {}).type || {});
      if (!st.completed || String(ev.date).slice(0, 10) !== date) continue;
      if (espnKnown.has(String(ev.id))) continue;
      const c = ((ev.competitions || [])[0] || {}).competitors || [];
      const h = c.find(x => x.homeAway === 'home'), a = c.find(x => x.homeAway === 'away');
      if (!h || !a) continue;
      const score = h.score + '-' + a.score;
      // match MoviOdds déjà archivé sans lien ESPN ?
      const twin = Object.entries(index.matches).find(([fi, m]) => !m.espn_id && !fi.startsWith('espn:') && m.championnat === L.n && m.score === score &&
        Math.abs(Date.parse(m.date) - Date.parse(date)) <= 86400e3 && (same(m.home, h.team.displayName) || same(m.away, a.team.displayName) || same(m.home, h.team.shortDisplayName) || same(m.away, a.team.shortDisplayName)));
      let fi, out;
      if (twin) {
        fi = twin[0]; out = JSON.parse(readFileSync(twin[1].file, 'utf8'));
      } else {
        fi = 'espn:' + ev.id;
        out = { fixture_id: null, espn_only: true, date, league: null, championnat: L.n, pays: L.c, home: h.team.displayName, away: a.team.displayName,
          final_score: score, archived_at: new Date().toISOString(), history: {} };
      }
      out.espn_id = String(ev.id); out.kickoff = ev.date;
      out.journee = await journeeOf(L.espn, ev); out.rouges = espnReds(ev); out.jaunes = espnYellows(ev);
      const an = analyseMatch(out, ev); out.goals = an.goals; out.lib = LIB_VERSION;
      const file = twin ? twin[1].file : `matchs/${date}/${slug(out.home)}-${slug(out.away)}-espn${ev.id}.json`;
      mkdirSync(`matchs/${date}`, { recursive: true });
      writeFileSync(file, JSON.stringify(out));
      index.matches[fi] = { ...(twin ? twin[1] : {}), date, kickoff: ev.date, championnat: L.n, home: out.home, away: out.away, score, file, espn_id: String(ev.id),
        buteurs: true, cotes: !!twin, lib: LIB_VERSION, rouges3: 1, journee: out.journee, rouges: out.rouges, jaunes: out.jaunes };
      buts.buts = buts.buts.filter(b => b.fi !== fi).concat(out.goals.map((g, i) => ({ fi, n: i + 1, date, kickoff: ev.date, championnat: L.n, pays: L.c,
        journee: out.journee, rouges: out.rouges, jaunes: out.jaunes, home: out.home, away: out.away, final: score, file, ...g })));
      espnKnown.add(String(ev.id)); espnAdded++;
    }
  }
}
// contrôle : nombre de matchs par journée et par championnat
var ATTENDU = { 'Ligue 1': 9, 'Ligue 2': 9, 'Bundesliga': 9, '2. Bundesliga': 9, 'Liga Portugal': 9, 'Eredivisie': 9, 'Süper Lig': 9,
  'Premier League': 10, 'Serie A': 10, 'LaLiga': 10, 'Championship': 12, 'Pro League': 9, 'Premiership': 6, 'Super League': 7 };
// Matchs sans journée (une équipe a un match reporté) : on les range dans la journée jouée à ±3 jours
// où aucune des deux équipes n'a déjà de match et où il reste de la place. Sinon on laisse vide.
function deduireJournees() {
  const ATT = { 'Ligue 1': 9, 'Ligue 2': 9, 'Bundesliga': 9, '2. Bundesliga': 9, 'Liga Portugal': 9, 'Eredivisie': 9, 'Süper Lig': 9,
    'Premier League': 10, 'Serie A': 10, 'LaLiga': 10, 'Championship': 12, 'Pro League': 9, 'Premiership': 6, 'Super League': 7 };
  const all = Object.entries(index.matches);
  let n = 0;
  for (const [fi, m] of all) {
    if (m.journee != null || m.journee_deduite === false) continue;
    const t = Date.parse(m.kickoff || m.date);
    const sameLg = all.filter(([, x]) => x.championnat === m.championnat && x.journee != null);
    const cands = [...new Set(sameLg.filter(([, x]) => Math.abs(Date.parse(x.kickoff || x.date) - t) <= 3 * 86400e3).map(([, x]) => x.journee))];
    const ok = cands.filter(j => {
      const inJ = sameLg.filter(([, x]) => x.journee === j);
      return inJ.length < (ATT[m.championnat] || 99) && !inJ.some(([, x]) => same(x.home, m.home) || same(x.away, m.away) || same(x.home, m.away) || same(x.away, m.home));
    });
    if (ok.length === 1) {
      m.journee = ok[0]; m.journee_deduite = true; n++;
      buts.buts.forEach(b => { if (b.fi === fi) { b.journee = ok[0]; b.journee_deduite = true; } });
    }
  }
  if (n) console.log('Journée déduite pour', n, 'matchs');
}
function controle() {
  deduireJournees();
  const ATTENDU = { 'Ligue 1': 9, 'Ligue 2': 9, 'Bundesliga': 9, '2. Bundesliga': 9, 'Liga Portugal': 9, 'Eredivisie': 9, 'Süper Lig': 9,
    'Premier League': 10, 'Serie A': 10, 'LaLiga': 10, 'Championship': 12, 'Pro League': 9, 'Premiership': 6, 'Super League': 7 };
  const n = {}, sansJ = {};
  for (const m of Object.values(index.matches)) {
    if (m.journee == null) { sansJ[m.championnat] = (sansJ[m.championnat] || 0) + 1; continue; }
    ((n[m.championnat] = n[m.championnat] || {})[m.journee] = (n[m.championnat][m.journee] || 0) + 1);
  }
  const trous = {};
  for (const [ch, js] of Object.entries(n)) {
    // dernière journée réellement entamée (au moins la moitié des matchs) : les matchs avancés d'une journée future ne créent pas de faux trous
    const max = Math.max(0, ...Object.keys(js).map(Number).filter(j => js[j] * 2 >= (ATTENDU[ch] || 0)));
    const avances = Object.keys(js).map(Number).filter(j => j > max);
    if (avances.length) (trous[ch] = trous[ch] || {}).matchs_avances = avances.map(j => `J${j} : ${js[j]}`).join(', ');
    for (let j = 1; j <= max; j++) { const v = js[j] || 0; if (v < (ATTENDU[ch] || 0)) (trous[ch] = trous[ch] || {})[j] = `${v}/${ATTENDU[ch]}`; }
  }
  return { trous, sans_journee: sansJ, matchs_par_championnat: Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Object.values(v).reduce((a, b) => a + b, 0)])) };
}
// envoi sur GitHub en cours de route (PUSH_EN_COURS=1) : l'appli voit les buts sans attendre la fin
function pushNow(msg) {
  if (!process.env.PUSH_EN_COURS) return;
  saveAll();
  try { execSync(`git add -A && (git diff --cached --quiet || (git commit -q -m "${msg}" && git push -q origin HEAD:cotes-data))`, { stdio: 'inherit' }); }
  catch (e) { console.log('push en cours de route raté :', e.message); }
}
// Journée officielle : calendrier openfootball (football.json, gratuit, sans compte). Chaque affiche domicile-extérieur
// n'existe qu'une fois dans la saison, donc la journée reste juste même pour un match reporté.
const OF = { 'eng.1': 'en.1', 'eng.2': 'en.2', 'ger.1': 'de.1', 'ger.2': 'de.2', 'esp.1': 'es.1', 'ita.1': 'it.1', 'fra.1': 'fr.1', 'fra.2': 'fr.2',
  'por.1': 'pt.1', 'ned.1': 'nl.1', 'bel.1': 'be.1', 'sco.1': 'sco.1', 'tur.1': 'tr.1', 'gre.1': 'gr.1' };
const ofCache = {}, ofStatus = {};
async function ofMatches(code) {
  if (!(code in ofCache)) {
    ofCache[code] = null;
    const f = OF[code];
    if (f) try {
      const r = await fetch(`https://raw.githubusercontent.com/openfootball/football.json/master/2026-27/${f}.json`);
      if (r.ok) { const j = await r.json(); ofCache[code] = (j.matches || []).map(m => ({ r: +((String(m.round || '').match(/(\d+)/) || [])[1]) || null, h: m.team1, a: m.team2, d: m.date ? Date.parse(m.date) : null })); }
      ofStatus[code] = r.ok ? (ofCache[code] || []).length + ' matchs' : 'absent (' + r.status + ')';
    } catch (e) { ofStatus[code] = 'erreur ' + e.message; }
  }
  return ofCache[code];
}
// correspondance des noms d'équipes (nos noms ↔ openfootball) : mots communs (Jaccard) + quelques alias, une équipe = un nom
const ALIAS = { internazionale: 'inter', milano: 'milan', munchen: 'munich', munchengladbach: 'gladbach', utd: 'united', man: 'manchester',
  koln: 'cologne', bilbao: 'athletic', nurnberg: 'nuremberg', sporting: 'sporting', lisboa: 'lisbon', wolves: 'wolverhampton', spurs: 'tottenham', brestois: 'brest', lyonnais: 'lyon', rennais: 'rennes', hamburger: 'hamburg', sheff: 'sheffield', nottm: 'nottingham' };
const STOP = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'cd', 'ud', 'sd', 'sv', 'vfb', 'vfl', 'tsg', 'club', 'de', 'the', 'as', 'ss', 'us', 'rc', 'ogc', 'sk', 'fk', 'calcio', 'football', 'futbol', 'cp', 'sad', 'bc', '1', '1.', 'and', 'hove', 'albion', 'real', 'la', 'del', 'clube', 'e', 'c', 'd']);
const WHOLE = { psg: 'paris-saint-germain', qpr: 'queens-park-rangers', wba: 'west-bromwich', 'sheff-utd': 'sheffield-united', 'sheff-wed': 'sheffield-wednesday', 'nottm-forest': 'nottingham-forest', om: 'marseille', ol: 'lyon' };
const toks = x => new Set((WHOLE[slug(x)] || slug(x)).split('-').map(t => ALIAS[t] || t).filter(t => t && !STOP.has(t)));
function sim(a, b) {
  const A = toks(a), B = toks(b); if (!A.size || !B.size) return 0;
  let i = 0; A.forEach(t => { if (B.has(t)) i++; });
  const jac = i / (A.size + B.size - i), cont = i / Math.min(A.size, B.size);
  // cont = tous les mots du nom court sont dans le nom long (« Braga » ⊂ « Sporting Clube de Braga »)
  return cont + jac + (slug(a) === slug(b) ? 1 : 0) + (A.size === B.size && i === A.size ? 0.5 : 0);
}
function teamMap(ours, theirs) {
  // pour chacun de nos noms (ESPN et Bet365 écrivent parfois la même équipe différemment), le nom openfootball le plus proche, sans ex æquo
  const map = {};
  ours.forEach(o => {
    const sc = theirs.map(t => [sim(o, t), t]).sort((x, y) => y[0] - x[0]);
    if (sc.length && sc[0][0] >= 1.2 && (sc.length < 2 || sc[0][0] > sc[1][0])) map[o] = sc[0][1];
  });
  return map;
}
async function journeesOfficielles() {
  let n = 0;
  for (const L of LEAGUES) {
    const list = await ofMatches(L.espn); if (!list || !list.length) continue;
    const mine = Object.entries(index.matches).filter(([, m]) => m.championnat === L.n);
    const ours = [...new Set(mine.flatMap(([, m]) => [m.home, m.away]))];
    const theirs = [...new Set(list.flatMap(x => [x.h, x.a]))];
    const map = teamMap(ours, theirs);
    for (const [fi, m] of mine) {
      // 1) le match du calendrier officiel joué à ±3 jours avec les noms les plus proches (règle « Deportivo » = La Coruña, pas Alavés)
      const t0 = Date.parse(m.date);
      const near = list.filter(x => x.r && x.d && Math.abs(x.d - t0) <= 3 * 864e5)
        .map(x => [sim(m.home, x.h), sim(m.away, x.a), x]).filter(c => c[0] > 0 && c[1] > 0)
        .map(c => [c[0] + c[1], c[2]]).sort((x, y) => y[0] - x[0]);
      let rs = near.length && (near.length < 2 || near[0][0] > near[1][0]) ? [near[0][1].r] : null;
      // 2) sinon (match reporté) : la paire domicile|extérieur unique de la saison, à moins de 100 jours de la date officielle
      if (!rs) {
        const cand = list.filter(x => x.r && x.h === map[m.home] && x.a === map[m.away]);
        rs = cand.length === 1 && (!cand[0].d || Math.abs(cand[0].d - t0) <= 100 * 864e5) ? [cand[0].r] : null;
      }
      if (!rs || rs.length !== 1) {
        if (m.journee_source === 'officielle') { delete m.journee_source; m.journee = null; buts.buts.forEach(b => { if (b.fi === fi) { b.journee = null; delete b.journee_source; } }); }
        continue;
      }
      const j = rs[0];
      if (m.journee !== j || m.journee_source !== 'officielle') {
        m.journee = j; m.journee_source = 'officielle'; delete m.journee_deduite; n++;
        buts.buts.forEach(b => { if (b.fi === fi) { b.journee = j; b.journee_source = 'officielle'; delete b.journee_deduite; } });
      }
    }
  }
  if (n) console.log('Journée officielle mise pour', n, 'matchs');
}
await journeesOfficielles();
for (const date of dates) {
  if (Date.now() > STOP_AT) { stopped = true; break; }
  let res;
  try { res = await get(`/results?sport=soccer&date=${date}`); }
  catch (e) { console.log('results', date, e.message); errors.push('results ' + date + ' : ' + e.message); continue; }
  const list = res.results || res.data || [];
  list.forEach(m => { leaguesSeen[m.league] = (leaguesSeen[m.league] || 0) + 1; });
  const mine = list.filter(m => leagueOf(m.league) && m.status !== 'unknown');
  console.log(date, ':', list.length, 'matchs terminés,', mine.length, 'dans les 14 championnats');
  for (const m of mine) {
    if (Date.now() > STOP_AT) { stopped = true; break; }
    seen++;
    const fi = String(m.fixture_id);
    if (index.matches[fi]) continue;
    const L = leagueOf(m.league);
    const out = { fixture_id: fi, date, league: m.league, championnat: L.n, pays: L.c, home: m.home, away: m.away,
      final_score: m.final_score, periods: m.periods, finished_at: m.finished_at, archived_at: new Date().toISOString(), history: {} };
    try {
      for (const g of GROUPS) {
        const h = await get(`/history?fi=${fi}&group=${g}&limit=50000`);
        out.history[g] = { count: h.count, truncated: h.truncated, points: (h.points || []).map(slim) };
      }
    } catch (e) { console.log('history', fi, e.message); errors.push('history ' + fi + ' : ' + e.message); continue; }
    // buteurs (ESPN)
    const evs = await espnEvents(L.espn, date);
    const ev = evs.find(e => {
      const c = ((e.competitions || [])[0] || {}).competitors || [];
      const h = c.find(x => x.homeAway === 'home'), a = c.find(x => x.homeAway === 'away');
      if (!h || !a) return false;
      const okScore = (h.score + '-' + a.score) === String(m.final_score).replace(/\s/g, '');
      return okScore && (same(h.team.displayName, m.home) || same(a.team.displayName, m.away) || same(h.team.shortDisplayName, m.home) || same(a.team.shortDisplayName, m.away));
    });
    out.espn_id = ev ? String(ev.id) : null;
    if (ev) espnKnown.add(String(ev.id));
    out.journee = ev ? await journeeOf(L.espn, ev) : null;
    out.rouges = ev ? espnReds(ev) : null;
    out.jaunes = ev ? espnYellows(ev) : null;
    const an = analyseMatch(out, ev);
    out.goals = an.goals; out.kickoff = an.kickoff; out.lib = LIB_VERSION;
    const dir = `matchs/${date}`; mkdirSync(dir, { recursive: true });
    const file = `${dir}/${slug(m.home)}-${slug(m.away)}-${fi}.json`;
    writeFileSync(file, JSON.stringify(out));
    index.matches[fi] = { date, championnat: L.n, home: m.home, away: m.away, score: m.final_score, file, buteurs: !!ev, lib: LIB_VERSION, rouges3: 1, kickoff: out.kickoff, cotes: true, espn_id: out.espn_id, journee: out.journee, rouges: out.rouges, jaunes: out.jaunes,
      points: Object.values(out.history).reduce((a, h) => a + (h.points ? h.points.length : 0), 0) };
    buts.buts = buts.buts.filter(b => b.fi !== fi).concat(an.goals.map((g, i) => ({ fi, n: i + 1, date, kickoff: an.kickoff, championnat: L.n, pays: L.c, journee: out.journee, rouges: out.rouges, jaunes: out.jaunes,
      home: m.home, away: m.away, final: m.final_score, file, ...g })));
    added++;
    if (added % 25 === 0) pushNow(`Base des buts : ${added} matchs`);
    console.log('  +', L.n, m.home, m.final_score, m.away, '→', index.matches[fi].points, 'cotes,', an.goals.length, 'buts', ev ? '' : '(buteurs introuvables)');
  }
  await espnPass(date);
  pushNow(`Base des buts : journée du ${date}`);
}
await journeesOfficielles();
saveAll();
console.log(`Fini : ${added} nouveaux matchs archivés, ${seen} vus, ${calls} demandes MoviOdds.`);
