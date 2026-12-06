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
const pts = h => ((h && h.points) || []).map(p => ({ t: Date.parse(p.ts), side: sideOf(p), line: lineOf(p), label: p.label, o: +p.odds, sus: !!p.suspended }))
  .filter(p => isFinite(p.t)).sort((a, b) => a.t - b.t);

// dernière cote ouverte (non suspendue) d'une sélection, au plus 15 min avant l'instant du but
function lastOpen(list, pred, until) {
  let best = null;
  for (const p of list) { if (p.t > until + 500) break; if (p.t >= until - 15 * 60e3 && !p.sus && p.o > 1 && pred(p)) best = p; }
  return best ? { o: Math.round(best.o * 1000) / 1000, t: new Date(best.t).toISOString() } : null;
}

// Analyse d'un match : buts ESPN (ordre, minute, buteur) + cotes juste avant chaque but.
export function analyseMatch(out, ev) {
  const H = out.history || {};
  const total = pts({ points: [].concat((H[421] || {}).points || [], (H[17] || {}).points || []) });
  const home = pts(H[1]), away = pts(H[2]), res = pts(H[1777]);
  const comp = ev && ev.competitions && ev.competitions[0];
  const kickoff = ev ? ev.date : null;
  if (!comp) return { kickoff, goals: [] };
  const cs = comp.competitors || [];
  const hId = String((cs.find(c => c.homeAway === 'home') || {}).team?.id || '');
  const details = (comp.details || []).filter(d => d.scoringPlay).sort((a, b) => ((a.clock || {}).value || 0) - ((b.clock || {}).value || 0));
  let hs = 0, as = 0;
  const ko = kickoff ? Date.parse(kickoff) : null;
  const goals = details.map(d => {
    const mn = minuteOf((d.clock || {}).displayValue, (d.clock || {}).value);
    const side = String((d.team || {}).id || '') === hId ? 'home' : 'away';
    const before = hs + '-' + as, k = hs + as, hb = hs, ab = as;
    if (side === 'home') hs++; else as++;
    const ath = (d.athletesInvolved || [])[0] || {};
    const type = String((d.type || {}).text || '');
    // instant du but = dernière cote de « plus de k,5 buts » (le marché se ferme au but)
    const over = total.filter(p => p.side === 'over' && p.line === k + 0.5);
    let ts = over.length ? over[over.length - 1].t : null;
    // contrôle : l'instant doit coller à la minute ESPN (coup d'envoi + minute, + ~15 min de pause en 2e mi-temps)
    let sure = !!ts;
    if (ts && ko && mn.abs) {
      const est = ko + (mn.abs + (mn.half === 2 ? 15 : 0)) * 60e3;
      if (Math.abs(ts - est) > 25 * 60e3) sure = false;
    }
    const odds = {};
    if (ts && sure) {
      odds.plus = { line: k + 0.5, ...(lastOpen(total, p => p.side === 'over' && p.line === k + 0.5, ts) || {}) };
      odds.dom = { line: hb + 0.5, ...(lastOpen(home, p => p.side === 'over' && p.line === hb + 0.5, ts) || {}) };
      odds.ext = { line: ab + 0.5, ...(lastOpen(away, p => p.side === 'over' && p.line === ab + 0.5, ts) || {}) };
      const lab = (pred) => lastOpen(res, pred, ts);
      odds.r1 = lab(p => same(p.label, out.home)); odds.rN = lab(p => /draw|nul|^x$/i.test(String(p.label))); odds.r2 = lab(p => same(p.label, out.away));
    }
    return { minute: mn.txt, abs: mn.abs, team: side, scorer: ath.displayName || ath.shortName || null,
      og: !!d.ownGoal || /own goal/i.test(type) || undefined, pen: !!d.penaltyKick || /penalty/i.test(type) || undefined,
      before, after: hs + '-' + as, ts: ts ? new Date(ts).toISOString() : null, sure, odds };
  });
  // ESPN incomplet (buts manquants) : l'ordre des buts est faux, donc on ne garde aucune cote
  if (hs + '-' + as !== String(out.final_score || '').replace(/\s/g, '')) goals.forEach(g => { g.sure = false; g.odds = {}; g.incomplet = true; });
  return { kickoff, goals };
}
