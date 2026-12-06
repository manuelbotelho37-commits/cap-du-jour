// Robot « archive des cotes » : chaque jour, range dans la branche cotes-data l'historique complet
// des cotes Bet365 (avant-match + en direct, chaque changement horodaté) des matchs terminés de
// Ligue 1, Premier League, Serie A, Bundesliga et Liga Portugal. Source : MoviOdds (clé gratuite de Manu,
// lue dans le secret GitHub MOVIODDS_KEY, jamais écrite dans le dépôt).
// Lancé dans le dossier de la branche cotes-data. Rejouable : un match déjà archivé n'est pas relu.
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';

const KEY = process.env.MOVIODDS_KEY;
// sans secret, on essaie l'accès libre de MoviOdds (sans clé, limité par adresse IP)
if (!KEY) console.log('Secret MOVIODDS_KEY absent : essai sans clé.');
const BASE = 'https://moviodds.com';
const FAVS = [
  [/^France Ligue 1$/i, 'Ligue 1'],
  [/^England Premier League$/i, 'Premier League'],
  [/^Italy Serie A$/i, 'Serie A'],
  [/^Germany Bundesliga( I)?$/i, 'Bundesliga'],
  [/^Portugal (Primeira Liga|Liga Portugal( Betclic)?|Liga NOS|Liga Portugal 1)$/i, 'Liga Portugal'],
];
const fav = lg => (FAVS.find(([re]) => re.test(String(lg || '').trim())) || [])[1];
// marchés gardés : 1N2 en direct (1777) et avant-match (40), nombre de buts (421)
const GROUPS = [1777, 40, 421];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let calls = 0;
async function get(path) {
  for (let i = 0; i < 4; i++) {
    await sleep(2200); // reste sous 30 demandes/minute (futur plafond du gratuit)
    calls++;
    const r = await fetch(BASE + path, { headers: KEY ? { 'X-API-Key': KEY } : {} });
    if (r.status === 429) { const s = +r.headers.get('retry-after') || 60; console.log('429, pause', s, 's'); await sleep(s * 1000); continue; }
    if (!r.ok) throw new Error(path.split('?')[0] + ' -> ' + r.status + ' ' + (await r.text()).slice(0, 200));
    return r.json();
  }
  throw new Error('trop de 429');
}

const day = d => d.toISOString().slice(0, 10);
const dates = [day(new Date(Date.now() - 86400e3)), day(new Date())];
const idxFile = 'index.json';
const index = existsSync(idxFile) ? JSON.parse(readFileSync(idxFile, 'utf8')) : { matches: {} };
let added = 0, seen = 0;
const leaguesSeen = new Set(), errors = [];

for (const date of dates) {
  let res;
  try { res = await get(`/results?sport=soccer&date=${date}`); }
  catch (e) { console.log('results', date, e.message); errors.push('results ' + date + ' : ' + e.message); continue; }
  const list = res.results || res.data || [];
  list.forEach(m => leaguesSeen.add(m.league));
  const mine = list.filter(m => fav(m.league) && m.status !== 'unknown');
  console.log(date, ':', list.length, 'matchs terminés,', mine.length, 'dans les 5 championnats');
  for (const m of mine) {
    seen++;
    const fi = String(m.fixture_id);
    if (index.matches[fi]) continue;
    const out = { fixture_id: fi, date, league: m.league, championnat: fav(m.league), home: m.home, away: m.away,
      final_score: m.final_score, periods: m.periods, finished_at: m.finished_at, archived_at: new Date().toISOString(), history: {}, closing: null };
    try {
      for (const g of GROUPS) {
        const h = await get(`/history?fi=${fi}&group=${g}&limit=50000`);
        out.history[g] = { count: h.count, truncated: h.truncated, points: (h.points || []).map(p => ({ ts: p.ts, market: p.market_id, sel: p.sel_id, label: p.label, side: p.side, line: p.line, odds: p.odds_dec, suspended: p.suspended || undefined })) };
      }
      try { out.closing = await get(`/closing?fi=${fi}`); } catch (e) { out.closing = { error: e.message }; }
    } catch (e) { console.log('history', fi, e.message); errors.push('history ' + fi + ' : ' + e.message); continue; }
    const dir = `matchs/${date}`; mkdirSync(dir, { recursive: true });
    const slug = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const file = `${dir}/${slug(m.home)}-${slug(m.away)}-${fi}.json`;
    writeFileSync(file, JSON.stringify(out));
    index.matches[fi] = { date, championnat: out.championnat, home: m.home, away: m.away, score: m.final_score, file,
      points: Object.values(out.history).reduce((a, h) => a + (h.points ? h.points.length : 0), 0) };
    added++;
    console.log('  +', out.championnat, m.home, m.final_score, m.away, '→', index.matches[fi].points, 'cotes');
  }
}
index.updated = new Date().toISOString();
writeFileSync(idxFile, JSON.stringify(index, null, 1));
// noms de championnats vus (pour vérifier que les 5 filtres attrapent bien les bons)
writeFileSync('championnats-vus.json', JSON.stringify([...leaguesSeen].sort(), null, 1));
// dernier passage : visible sur la branche, pour vérifier sans ouvrir GitHub Actions
writeFileSync('dernier-passage.json', JSON.stringify({ at: new Date().toISOString(), cle: !!KEY, ajoutes: added, vus: seen, demandes: calls, erreurs: errors }, null, 1));
console.log(`Fini : ${added} nouveaux matchs archivés, ${seen} vus, ${calls} demandes MoviOdds.`);
