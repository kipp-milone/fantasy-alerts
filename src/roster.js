// Builds the list of players to watch from Sleeper, ESPN Fantasy or a manual list.
//
// A roster is:
//   players:  Map<espnAthleteId, { name, pos, teamId, opponent }>
//   defenses: Map<espnTeamId, { name, opponent }>      (team D/ST units)
//   byName:   [{ name, short, teamId, pos, opponent }] (players with no ESPN id; matched by play text)
//   opponentName: the fantasy team you play this week, if known
// `opponent` is unset for your own players and holds the opposing fantasy
// team's name for theirs.
import fs from 'node:fs/promises';
import path from 'node:path';
import { getJson } from './http.js';
import { teamIdFromAbbr, abbrFromTeamId } from './teams.js';

const SLEEPER = 'https://api.sleeper.app/v1';
const DAY_MS = 24 * 60 * 60 * 1000;

export function emptyRoster() {
  return { players: new Map(), defenses: new Map(), byName: [], opponentName: null };
}

// Your own players win if a player somehow appears on both sides (e.g. across Sleeper leagues).
function addPlayer(roster, id, entry) {
  if (!roster.players.get(id) || roster.players.get(id).opponent) roster.players.set(id, entry);
}
function addDefense(roster, teamId, entry) {
  if (!roster.defenses.get(teamId) || roster.defenses.get(teamId).opponent) roster.defenses.set(teamId, entry);
}

/** "Patrick Mahomes" -> "P.Mahomes", the form ESPN uses in play text. */
export function shortName(fullName) {
  const parts = fullName.replace(/\s+(Jr\.?|Sr\.?|II|III|IV|V)$/i, '').trim().split(/\s+/);
  if (parts.length < 2) return fullName;
  return `${parts[0][0]}.${parts.slice(1).join(' ')}`;
}

/** All team ids the roster cares about, or null if some player's team is unknown. */
export function rosterTeamIds(roster) {
  const ids = new Set(roster.defenses.keys());
  for (const p of [...roster.players.values(), ...roster.byName]) {
    if (!p.teamId) return null;
    ids.add(p.teamId);
  }
  return ids;
}

const allEntries = (roster) => [...roster.players.values(), ...roster.byName, ...roster.defenses.values()];

/** { mine, opponent } player counts. */
export function rosterCounts(roster) {
  const all = allEntries(roster);
  return { mine: all.filter((p) => !p.opponent).length, opponent: all.filter((p) => p.opponent).length };
}

export function rosterSize(roster) {
  return allEntries(roster).length;
}

export function describeRoster(roster) {
  const lines = (opp) => [
    ...[...roster.players].filter(([, p]) => !p.opponent === !opp)
      .map(([id, p]) => `  ${p.name} (${p.pos ?? '?'}, ${abbrFromTeamId(p.teamId) ?? 'FA'}) espn:${id}`),
    ...roster.byName.filter((p) => !p.opponent === !opp)
      .map((p) => `  ${p.name} (${p.pos ?? '?'}, ${abbrFromTeamId(p.teamId) ?? 'FA'}) matched by name "${p.short}"`),
    ...[...roster.defenses.values()].filter((d) => !d.opponent === !opp).map((d) => `  ${d.name}`),
  ];
  const { mine, opponent } = rosterCounts(roster);
  let out = `Your players (${mine}):\n${lines(false).join('\n')}`;
  if (opponent) out += `\n\nYour opponent this week, ${roster.opponentName} (${opponent}):\n${lines(true).join('\n')}`;
  return out;
}

function addSleeperPlayer(roster, p, opponent) {
  if (!p) return;
  if (p.position === 'DEF') {
    const teamId = teamIdFromAbbr(p.player_id);
    if (teamId) addDefense(roster, teamId, { name: `${p.first_name} ${p.last_name} D/ST`, opponent });
    return;
  }
  const teamId = teamIdFromAbbr(p.team);
  const name = p.full_name ?? `${p.first_name} ${p.last_name}`;
  if (p.espn_id) {
    addPlayer(roster, String(p.espn_id), { name, pos: p.position, teamId, opponent });
  } else if (!roster.byName.some((x) => x.name === name && x.teamId === teamId)) {
    roster.byName.push({ name, short: shortName(name), pos: p.position, teamId, opponent });
  }
}

// ---------------------------------------------------------------- Sleeper

async function sleeperPlayerDb(cacheDir) {
  const file = path.join(cacheDir, 'sleeper-players.json');
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs < DAY_MS) return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch { /* no cache yet */ }
  console.log('Downloading Sleeper player database (about 15 MB, cached for a day)...');
  const db = await getJson(`${SLEEPER}/players/nfl`, { timeoutMs: 120000 });
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(file, JSON.stringify(db));
  return db;
}

async function sleeperRoster(cfg, cacheDir, withOpponent) {
  if (!cfg.username) throw new Error('sleeper.username is required in config.json');
  const user = await getJson(`${SLEEPER}/user/${encodeURIComponent(cfg.username)}`);
  if (!user?.user_id) throw new Error(`Sleeper user "${cfg.username}" not found`);
  const state = await getJson(`${SLEEPER}/state/nfl`);
  const season = cfg.season ?? state.league_season ?? state.season;

  let leagueIds = cfg.leagueIds?.length ? cfg.leagueIds.map(String) : null;
  if (!leagueIds) {
    const leagues = await getJson(`${SLEEPER}/user/${user.user_id}/leagues/nfl/${season}`);
    leagueIds = (leagues ?? []).map((l) => l.league_id);
    if (!leagueIds.length) throw new Error(`No Sleeper leagues found for ${cfg.username} in ${season}`);
  }

  const db = await sleeperPlayerDb(cacheDir);
  const roster = emptyRoster();
  for (const leagueId of leagueIds) {
    const rosters = await getJson(`${SLEEPER}/league/${leagueId}/rosters`);
    const mine = rosters.find((r) => r.owner_id === user.user_id || (r.co_owners ?? []).includes(user.user_id));
    if (!mine) {
      console.warn(`  You don't have a team in Sleeper league ${leagueId}; skipping it.`);
      continue;
    }
    const ids = cfg.startersOnly ? mine.starters : mine.players;
    for (const id of ids ?? []) if (id && id !== '0') addSleeperPlayer(roster, db[id]);

    if (withOpponent) {
      try {
        const matchups = await getJson(`${SLEEPER}/league/${leagueId}/matchups/${state.week}`);
        const me = matchups?.find((m) => m.roster_id === mine.roster_id);
        const them = me?.matchup_id != null && matchups.find((m) => m.matchup_id === me.matchup_id && m.roster_id !== mine.roster_id);
        if (them) {
          const theirRoster = rosters.find((r) => r.roster_id === them.roster_id);
          const users = await getJson(`${SLEEPER}/league/${leagueId}/users`);
          const owner = users.find((u) => u.user_id === theirRoster?.owner_id);
          const name = owner?.metadata?.team_name || owner?.display_name || `Team ${them.roster_id}`;
          roster.opponentName = roster.opponentName ? `${roster.opponentName} / ${name}` : name;
          const theirIds = cfg.opponentStartersOnly === false ? them.players : them.starters;
          for (const id of theirIds ?? []) if (id && id !== '0') addSleeperPlayer(roster, db[id], name);
        }
      } catch (e) {
        console.warn(`  Could not load your opponent in league ${leagueId}: ${e.message}`);
      }
    }
  }
  return roster;
}

// ---------------------------------------------------------------- ESPN Fantasy

/** Undo common copy-paste damage: spaces, line breaks, quotes, a leading "espn_s2=". */
function cleanCookie(value, name) {
  if (!value) return '';
  let v = String(value).replace(/\s+/g, '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
  v = v.replace(new RegExp(`^${name}=`, 'i'), '');
  // Browsers sometimes show the decoded form ("+" and "/" instead of "%2B" and "%2F").
  if (name === 'espn_s2' && !v.includes('%') && /[+/=]/.test(v)) v = encodeURIComponent(v);
  return v;
}

/** Says what may be wrong with the cookie without printing it (logs can be public). */
function cookieDiagnosis(raw, cleaned) {
  if (!raw) return 'The config has no espn_s2 value. Private leagues need it (see README).';
  const notes = [`The espn_s2 value is ${cleaned.length} characters long (ESPN's are usually 250-350)`];
  if (/\s/.test(raw)) notes.push('it contained spaces or line breaks, which were removed');
  if (/["'“”‘’]/.test(raw)) notes.push('it contained quote marks');
  if (!/^AE/.test(cleaned)) notes.push('it does not start with "AE" like ESPN cookies do');
  if (/\.\.\.|…/.test(raw)) notes.push('it contains "..." so it may have been cut short');
  return `${notes.join('; ')}. Copy espn_s2 again; if it was right, ESPN may have expired it (logging out of ESPN does that), so log in and copy the new value.`;
}

const ESPN_POS = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'D/ST' };
const ESPN_BENCH_SLOTS = new Set([20, 21]); // bench, IR

async function espnFantasyRoster(cfg, withOpponent) {
  if (!cfg.leagueId || cfg.teamId == null) throw new Error('espn.leagueId and espn.teamId are required in config.json');
  const now = new Date();
  const season = cfg.season ?? (now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear());
  const base = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${season}/segments/0/leagues/${cfg.leagueId}`;
  const url = `${base}?view=mRoster&view=mTeam`;
  const s2 = cleanCookie(cfg.espn_s2, 'espn_s2');
  const swid = cleanCookie(cfg.swid, 'SWID');
  const cookie = (withSwid) => (s2 ? { Cookie: `espn_s2=${s2}` + (withSwid && swid ? `; SWID=${swid.replace(/^\{?(.*?)\}?$/, '{$1}')}` : '') } : {});
  let useSwid = true;
  const fetchLeague = (withSwid) => getJson(url, { headers: cookie(withSwid) });
  let data;
  try {
    data = await fetchLeague(true);
  } catch (e) {
    if (e.status !== 401) throw e;
    // A mistyped SWID can spoil a good espn_s2, so try once without it.
    if (s2 && swid) {
      data = await fetchLeague(false).catch(() => null);
      useSwid = false;
    }
    if (!data) throw new Error(`ESPN refused to show league ${cfg.leagueId} (HTTP 401). ${cookieDiagnosis(cfg.espn_s2, s2)}`);
  }
  const team = data.teams?.find((t) => String(t.id) === String(cfg.teamId));
  if (!team) throw new Error(`ESPN team ${cfg.teamId} not found. Teams: ${data.teams?.map((t) => `${t.id}=${t.name ?? t.abbrev}`).join(', ')}`);

  const roster = emptyRoster();
  const addTeam = (t, startersOnly, opponent) => {
    for (const entry of t.roster?.entries ?? []) {
      if (startersOnly && ESPN_BENCH_SLOTS.has(entry.lineupSlotId)) continue;
      const p = entry.playerPoolEntry?.player;
      if (!p) continue;
      const teamId = p.proTeamId ? String(p.proTeamId) : null;
      if (p.id < 0 || p.defaultPositionId === 16) {
        if (teamId) addDefense(roster, teamId, { name: p.fullName ?? `${abbrFromTeamId(teamId)} D/ST`, opponent });
      } else {
        addPlayer(roster, String(p.id), { name: p.fullName, pos: ESPN_POS[p.defaultPositionId], teamId, opponent });
      }
    }
  };
  addTeam(team, cfg.startersOnly);

  if (withOpponent) {
    try {
      // The schedule is a separate, much smaller request.
      const sched = await getJson(`${base}?view=mMatchupScore`, { headers: cookie(useSwid) });
      const period = sched.status?.currentMatchupPeriod ?? data.status?.currentMatchupPeriod;
      const mineId = String(cfg.teamId);
      const game = sched.schedule?.find((m) => m.matchupPeriodId === period
        && (String(m.home?.teamId) === mineId || String(m.away?.teamId) === mineId));
      const theirId = game && (String(game.home?.teamId) === mineId ? game.away?.teamId : game.home?.teamId);
      const theirs = theirId != null && data.teams.find((t) => t.id === theirId);
      if (theirs) {
        roster.opponentName = theirs.name || [theirs.location, theirs.nickname].filter(Boolean).join(' ') || theirs.abbrev || `Team ${theirId}`;
        addTeam(theirs, cfg.opponentStartersOnly !== false, roster.opponentName);
      }
    } catch (e) {
      console.warn(`  Could not load this week's opponent: ${e.message}`);
    }
  }
  return roster;
}

// ---------------------------------------------------------------- Manual list

const norm = (s) => s.toLowerCase().replace(/\s+(jr|sr|ii|iii|iv|v)\.?\s*$/, '').replace(/[^a-z]/g, '');

async function manualRoster(cfg, cacheDir, withOpponent) {
  if (!cfg.players?.length) throw new Error('manual.players is empty in config.json');
  const db = await sleeperPlayerDb(cacheDir);
  const candidates = Object.values(db).filter((p) => p.full_name || p.position === 'DEF');
  const roster = emptyRoster();
  addManual(roster, candidates, cfg.players);
  if (withOpponent && cfg.opponent?.length) {
    roster.opponentName = cfg.opponentName || 'Opponent';
    addManual(roster, candidates, cfg.opponent, roster.opponentName);
  }
  return roster;
}

function addManual(roster, candidates, entries, opponent) {
  for (const raw of entries) {
    // Accept "KC", "KC D/ST", "KC DEF", "Patrick Mahomes", "Josh Allen (BUF)".
    const defMatch = raw.match(/^\s*([A-Za-z]{2,3})(\s+(D\/?ST|DEF|DST|defense))?\s*$/i);
    if (defMatch && teamIdFromAbbr(defMatch[1])) {
      const teamId = teamIdFromAbbr(defMatch[1]);
      addDefense(roster, teamId, { name: `${abbrFromTeamId(teamId)} D/ST`, opponent });
      continue;
    }
    const m = raw.match(/^(.*?)\s*(?:\(([A-Za-z]{2,3})\))?\s*$/);
    const wanted = norm(m[1]);
    const wantedTeam = m[2] ? teamIdFromAbbr(m[2]) : null;
    let found = candidates.filter((p) => p.full_name && norm(p.full_name) === wanted);
    if (wantedTeam) found = found.filter((p) => teamIdFromAbbr(p.team) === wantedTeam);
    const active = found.filter((p) => p.active && p.team);
    if (active.length) found = active;
    if (!found.length) {
      console.warn(`  Could not find "${raw}". Check the spelling.`);
      continue;
    }
    if (!active.length) console.warn(`  "${raw}" is not on an NFL team right now.`);
    if (found.length > 1) {
      console.warn(`  "${raw}" matches ${found.length} players (${found.map((p) => p.team ?? 'FA').join(', ')}). Watching all; add a team like "${m[1]} (${found[0].team})" to pick one.`);
    }
    for (const p of found) addSleeperPlayer(roster, p, opponent);
  }
}

export async function loadRoster(config, cacheDir) {
  const withOpponent = config.alerts?.opponent !== false;
  switch (config.platform) {
    case 'sleeper': return sleeperRoster(config.sleeper ?? {}, cacheDir, withOpponent);
    case 'espn': return espnFantasyRoster(config.espn ?? {}, withOpponent);
    case 'manual': return manualRoster(config.manual ?? {}, cacheDir, withOpponent);
    default: throw new Error(`platform must be "sleeper", "espn" or "manual" (got "${config.platform}")`);
  }
}
