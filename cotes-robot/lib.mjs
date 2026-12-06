// Outils partagés du robot « base des buts » (et testables sans réseau).

// Les 14 championnats : nom MoviOdds (motif), nom affiché, pays, code ESPN (buteurs).
// Les motifs sont larges : le robot écrit championnats-vus.json pour vérifier qu'ils attrapent les bons noms.
export const LEAGUES = [
  { re: /^France Ligue 1$/i, n: 'Ligue 1', c: 'France', espn: 'fra.1' },
  { re: /^France Ligue 2$/i, n: 'Ligue 2', c: 'France', espn: 'fra.2' },
  { re: /^England Premier League$/i, n: 'Premier League', c: 'Angleterre', espn: 'eng.1' },
  { re: /^England (Championship|EFL Championship|Football League Championship)$/i, n: 'Championship', c: 'Angleterre', espn: 'eng.2' },
  { re: /^Germany Bundesliga( I| 1)?$/i, n: 'Bundesliga', c: 'Allemagne', espn: 'ger.1' },
  { re: /^Germany (Bundesliga II|Bundesliga 2|2\. Bundesliga)$/i, n: '2. Bundesliga', c: 'Allemagne', espn: 'ger.2' },
  { re: /^Italy Serie A$/i, n: 'Serie A', c: 'Italie', espn: 'ita.1' },
  { re: /^Spain (LaLiga|La Liga|Primera Liga|Primera Division|LaLiga EA Sports)$/i, n: 'LaLiga', c: 'Espagne', espn: 'esp.1' },
  { re: /^Portugal (Primeira Liga|Liga Portugal( Betclic)?|Liga NOS|Liga Portugal 1)$/i, n: 'Liga Portugal', c: 'Portugal', espn: 'por.1' },
  { re: /^Netherlands (Eredivisie)$/i, n: 'Eredivisie', c: 'Pays-Bas', espn: 'ned.1' },
  { re: /^Belgium (First Division A|Pro League|Jupiler (Pro )?League|1st Division A)$/i, n: 'Pro League', c: 'Belgique', espn: 'bel.1' },
  { re: /^Scotland (Premiership|Scottish Premiership|Premier League)$/i, n: 'Premiership', c: 'Écosse', espn: 'sco.1' },
  { re: /^(Turkey|T[uü]rkiye) (Super Lig|S[uü]per Lig)$/i, n: 'Süper Lig', c: 'Turquie', espn: 'tur.1' },
  { re: /^Greece (Super League|Super League 1|Superleague)$/i, n: 'Super League', c: 'Grèce', espn: 'gre.1' },
];
export const leagueOf = lg => LEAGUES.find(l => l.re.test(String(lg || '').trim()));

export const slug = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const norm = x => ' ' + slug(x).replace(/-/g, ' ').replace(/\b(fc|cf|afc|sc|ac|cd|ud|sd|sv|vfb|vfl|tsg|club|de|the|as|ss|us|rc|og|ogc|stade|olympique)\b/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
export const same = (a, b) => { const x = norm(a), y = norm(b); return x.length > 3 && y.length > 3 && (x.includes(y) || y.includes(x)); };

// minute ESPN « 90'+5' » → { txt:"90+5'", abs:95, half:2 }
export function minuteOf(display, seconds) {
  const m = String(display || '').match(/(\d+)'?\s*(?:\+\s*(\d+))?/);
  if (!m) { const abs = seconds ? Math.ceil(seconds / 60) : null; return { txt: abs ? abs + "'" : '?', abs, half: abs > 45 ? 2 : 1 }; }
  const base = +m[1], add = m[2] ? +m[2] : 0;
  return { txt: base + (add ? '+' + add : '') + "'", abs: base + add, half: base > 45 ? 2 : 1, base };
}

function sideOf(p) {
  const s = String(p.side || '').toLowerCase();
  if (s === 'o' || s.startsWith('over')) return 'over';
  if (s === 'u' || s.startsWith('under')) return 'under';
  const l = String(p.label || '').toLowerCase();
  if (l.startsWith('over')) return 'over';
  if (l.startsWith('under')) return 'under';
  return null;
}
function lineOf(p) {
  const v = p.line != null && p.line !== '' ? p.line : (String(p.label || '').match(/\d+(\.\d+)?/) || [])[0];
  const n = parseFloat(String(v).replace(',', '.'));
  return isFinite(n) ? n : null;
}
const pts = h => ((h && h.points) || []).map(p => ({ t: Date.parse(p.ts), side: sideOf(p), line: lineOf(p), label: p.label, gn: p.gn, o: +p.odds, sus: !!p.suspended }))
  .filter(p => isFinite(p.t)).sort((a, b) => a.t - b.t);

// dernière cote ouverte (non suspendue) d'une sélection, au plus 15 min avant l'instant du but
function lastOpen(list, pred, until, from) {
  let best = null; const lo = Math.max(until - 15 * 60e3, from || 0);
  for (const p of list) { if (p.t > until + 500) break; if (p.t > lo && !p.sus && p.o > 1 && pred(p)) best = p; }
  return best ? { o: Math.round(best.o * 1000) / 1000, t: new Date(best.t).toISOString() } : null;
}

export const LIB_VERSION = 5;

// Buts ESPN → liste simple (ordre, minute, équipe, buteur)
export function espnGoals(ev) {
  const comp = ev && ev.competitions && ev.competitions[0];
  if (!comp) return null;
  const hId = String(((comp.competitors || []).find(c => c.homeAway === 'home') || {}).team?.id || '');
  return (comp.details || []).filter(d => d.scoringPlay).sort((a, b) => ((a.clock || {}).value || 0) - ((b.clock || {}).value || 0)).map(d => {
    const mn = minuteOf((d.clock || {}).displayValue, (d.clock || {}).value);
    const ath = (d.athletesInvolved || [])[0] || {}, type = String((d.type || {}).text || '');
    return { minute: mn.txt, abs: mn.abs, half: mn.half, team: String((d.team || {}).id || '') === hId ? 'home' : 'away',
      scorer: ath.displayName || ath.shortName || null,
      og: !!d.ownGoal || /own goal/i.test(type) || undefined, pen: !!d.penaltyKick || /penalty/i.test(type) || undefined };
  });
}

// Cartons rouges ESPN (null si ESPN ne donne pas le détail du match)
export function espnReds(ev) {
  const comp = ev && ev.competitions && ev.competitions[0];
  if (!comp || !Array.isArray(comp.details)) return null;
  const hId = String(((comp.competitors || []).find(c => c.homeAway === 'home') || {}).team?.id || '');
  return comp.details.filter(d => d.redCard).sort((a, b) => ((a.clock || {}).value || 0) - ((b.clock || {}).value || 0)).map(d => {
    const mn = minuteOf((d.clock || {}).displayValue, (d.clock || {}).value), ath = (d.athletesInvolved || [])[0] || {};
    return { minute: mn.txt, abs: mn.abs, half: mn.half, team: String((d.team || {}).id || '') === hId ? 'home' : 'away', player: ath.displayName || ath.shortName || null,
      // 2e jaune : ESPN note souvent le rouge seul ; on regarde si le même joueur a pris un jaune avant
      second_jaune: !!d.yellowCard || /second yellow|2nd yellow/i.test(String((d.type || {}).text || '')) ||
        comp.details.some(y => y.yellowCard && !y.redCard && ((y.clock || {}).value || 0) <= ((d.clock || {}).value || 0) &&
          ((y.athletesInvolved || [])[0] || {}).id && ((y.athletesInvolved || [])[0] || {}).id === ath.id) };
  });
}

// Cartons jaunes sur tout le match, par équipe (un 2e jaune compte aussi)
export function espnYellows(ev) {
  const comp = ev && ev.competitions && ev.competitions[0];
  if (!comp || !Array.isArray(comp.details)) return null;
  const hId = String(((comp.competitors || []).find(c => c.homeAway === 'home') || {}).team?.id || '');
  const n = { home: 0, away: 0 };
  comp.details.filter(d => d.yellowCard).forEach(d => { n[String((d.team || {}).id || '') === hId ? 'home' : 'away']++; });
  return n;
}

// Cotes juste avant chaque but, à partir de l'historique Bet365 du match.
export function goalOdds(out, basic, kickoff) {
  const H = out.history || {};
  const total = pts({ points: [].concat((H[421] || {}).points || [], (H[17] || {}).points || []) });
  const home = pts(H[1]), away = pts(H[2]), res = pts(H[1777]), nth = pts(H[1778]);
  const ko = kickoff ? Date.parse(kickoff) : null;
  let hs = 0, as = 0, prevTs = 0;
  const goals = basic.map(b => {
    const before = hs + '-' + as, k = hs + as, hb = hs, ab = as;
    if (b.team === 'home') hs++; else as++;
    // instant du but = dernière cote de « plus de k,5 buts » (ce marché se ferme quand le but est validé)
    const over = total.filter(p => p.side === 'over' && p.line === k + 0.5);
    let ts = over.length ? over[over.length - 1].t : null;
    let sure = !!ts;
    if (ts && ko && b.abs) {
      const half = b.half || (b.abs > 45 ? 2 : 1);
      const est = ko + (b.abs + (half === 2 ? 15 : 0)) * 60e3;
      if (Math.abs(ts - est) > 25 * 60e3) sure = false;
    }
    // Bet365 rouvre parfois le marché pendant la VAR avec une cote déjà « but compris » (forte chute) :
    // on coupe au moment de cette chute pour garder la vraie cote d'avant le but.
    let cut = ts;
    if (ts) {
      const open = over.filter(p => !p.sus && p.o > 1 && p.t >= Math.max(ts - 6 * 60e3, prevTs + 1000) && p.t <= ts + 500);
      for (let i = 1; i < open.length; i++) if (open[i].o <= open[i - 1].o / 1.4) { cut = open[i].t - 1000; break; }
    }
    const odds = {};
    if (ts && sure) {
      const from = prevTs + 1000; // jamais une cote d'avant le but précédent
      odds.plus = { line: k + 0.5, ...(lastOpen(total, p => p.side === 'over' && p.line === k + 0.5, cut, from) || {}) };
      odds.dom = { line: hb + 0.5, ...(lastOpen(home, p => p.side === 'over' && p.line === hb + 0.5, cut, from) || {}) };
      odds.ext = { line: ab + 0.5, ...(lastOpen(away, p => p.side === 'over' && p.line === ab + 0.5, cut, from) || {}) };
      const lab = pred => lastOpen(res, pred, cut, from);
      odds.r1 = lab(p => same(p.label, out.home)); odds.rN = lab(p => /draw|nul|^x$/i.test(String(p.label))); odds.r2 = lab(p => same(p.label, out.away));
      // équipe qui marque le prochain but (marché « (k+1)e but » : domicile / aucun / extérieur)
      const nm = p => +((String(p.gn || '').match(/^(\d+)/) || [])[1]) === k + 1;
      odds.nh = lastOpen(nth, p => nm(p) && same(p.label, out.home), cut, from);
      odds.nn = lastOpen(nth, p => nm(p) && /^no\b|no goal|aucun|none|neither/i.test(String(p.label)), cut, from);
      odds.na = lastOpen(nth, p => nm(p) && same(p.label, out.away), cut, from);
      // contrôle : « un but de plus » ne peut pas être plus cher que « but d'une équipe » ; sinon on ne l'affiche pas
      const d = odds.dom.o, e = odds.ext.o, pl = odds.plus.o;
      if (pl && d && e && pl > Math.min(d, e) * 1.05) { odds.plus = { line: k + 0.5, douteux: pl }; }
    }
    if (ts) prevTs = ts;
    return { minute: b.minute, abs: b.abs, half: b.half, team: b.team, scorer: b.scorer, og: b.og, pen: b.pen,
      before, after: hs + '-' + as, ts: ts ? new Date(ts).toISOString() : null, sure, odds };
  });
  // ESPN incomplet (buts manquants) : l'ordre des buts est faux, donc on ne garde aucune cote
  if (hs + '-' + as !== String(out.final_score || '').replace(/\s/g, '')) goals.forEach(g => { g.sure = false; g.odds = {}; g.incomplet = true; });
  return goals;
}

export function analyseMatch(out, ev) {
  const kickoff = ev ? ev.date : null, basic = espnGoals(ev);
  return { kickoff, goals: basic ? goalOdds(out, basic, kickoff) : [] };
}
