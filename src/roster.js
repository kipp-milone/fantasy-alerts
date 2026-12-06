// Builds the list of players to watch from Sleeper, ESPN Fantasy or a manual list.
//
// A roster is:
//   players:  Map<espnAthleteId, { name, pos, teamId }>
//   defenses: Map<espnTeamId, name>          (team D/ST units)
//   byName:   [{ name, short, teamId, pos }] (players with no ESPN id; matched by play text)
import fs from 'node:fs/promises';
import path from 'node:path';
import { getJson } from './http.js';
import { teamIdFromAbbr, abbrFromTeamId } from './teams.js';

const SLEEPER = 'https://api.sleeper.app/v1';
const DAY_MS = 24 * 60 * 60 * 1000;

export function emptyRoster() {
  return { players: new Map(), defenses: new Map(), byName: [] };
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

export function rosterSize(roster) {
  return roster.players.size + roster.defenses.size + roster.byName.length;
}

export function describeRoster(roster) {
  const lines = [];
  for (const [id, p] of roster.players) lines.push(`  ${p.name} (${p.pos ?? '?'}, ${abbrFromTeamId(p.teamId) ?? 'FA'}) espn:${id}`);
  for (const p of roster.byName) lines.push(`  ${p.name} (${p.pos ?? '?'}, ${abbrFromTeamId(p.teamId) ?? 'FA'}) matched by name "${p.short}"`);
  for (const [, name] of roster.defenses) lines.push(`  ${name}`);
  return lines.join('\n');
}

function addSleeperPlayer(roster, p) {
  if (!p) return;
  if (p.position === 'DEF') {
    const teamId = teamIdFromAbbr(p.player_id);
    if (teamId) roster.defenses.set(teamId, `${p.first_name} ${p.last_name} D/ST`);
    return;
  }
  const teamId = teamIdFromAbbr(p.team);
  const name = p.full_name ?? `${p.first_name} ${p.last_name}`;
  if (p.espn_id) {
    roster.players.set(String(p.espn_id), { name, pos: p.position, teamId });
  } else {
    roster.byName.push({ name, short: shortName(name), pos: p.position, teamId });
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

async function sleeperRoster(cfg, cacheDir) {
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

async function espnFantasyRoster(cfg) {
  if (!cfg.leagueId || cfg.teamId == null) throw new Error('espn.leagueId and espn.teamId are required in config.json');
  const now = new Date();
  const season = cfg.season ?? (now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear());
  const url = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${season}/segments/0/leagues/${cfg.leagueId}?view=mRoster&view=mTeam`;
  const s2 = cleanCookie(cfg.espn_s2, 'espn_s2');
  const swid = cleanCookie(cfg.swid, 'SWID');
  const fetchLeague = (withSwid) => getJson(url, {
    headers: s2 ? { Cookie: `espn_s2=${s2}` + (withSwid && swid ? `; SWID=${swid.replace(/^\{?(.*?)\}?$/, '{$1}')}` : '') } : {},
  });
  let data;
  try {
    data = await fetchLeague(true);
  } catch (e) {
    if (e.status !== 401) throw e;
    // A mistyped SWID can spoil a good espn_s2, so try once without it.
    if (s2 && swid) data = await fetchLeague(false).catch(() => null);
    if (!data) throw new Error(`ESPN refused to show league ${cfg.leagueId} (HTTP 401). ${cookieDiagnosis(cfg.espn_s2, s2)}`);
  }
  const team = data.teams?.find((t) => String(t.id) === String(cfg.teamId));
  if (!team) throw new Error(`ESPN team ${cfg.teamId} not found. Teams: ${data.teams?.map((t) => `${t.id}=${t.name ?? t.abbrev}`).join(', ')}`);

  const roster = emptyRoster();
  for (const entry of team.roster?.entries ?? []) {
    if (cfg.startersOnly && ESPN_BENCH_SLOTS.has(entry.lineupSlotId)) continue;
    const p = entry.playerPoolEntry?.player;
    if (!p) continue;
    const teamId = p.proTeamId ? String(p.proTeamId) : null;
    if (p.id < 0 || p.defaultPositionId === 16) {
      if (teamId) roster.defenses.set(teamId, p.fullName ?? `${abbrFromTeamId(teamId)} D/ST`);
    } else {
      roster.players.set(String(p.id), { name: p.fullName, pos: ESPN_POS[p.defaultPositionId], teamId });
    }
  }
  return roster;
}

// ---------------------------------------------------------------- Manual list

const norm = (s) => s.toLowerCase().replace(/\s+(jr|sr|ii|iii|iv|v)\.?\s*$/, '').replace(/[^a-z]/g, '');

async function manualRoster(cfg, cacheDir) {
  const entries = cfg.players ?? [];
  if (!entries.length) throw new Error('manual.players is empty in config.json');
  const db = await sleeperPlayerDb(cacheDir);
  const candidates = Object.values(db).filter((p) => p.full_name || p.position === 'DEF');
  const roster = emptyRoster();

  for (const raw of entries) {
    // Accept "KC", "KC D/ST", "KC DEF", "Patrick Mahomes", "Josh Allen (BUF)".
    const defMatch = raw.match(/^\s*([A-Za-z]{2,3})(\s+(D\/?ST|DEF|DST|defense))?\s*$/i);
    if (defMatch && teamIdFromAbbr(defMatch[1])) {
      const teamId = teamIdFromAbbr(defMatch[1]);
      roster.defenses.set(teamId, `${abbrFromTeamId(teamId)} D/ST`);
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
    for (const p of found) addSleeperPlayer(roster, p);
  }
  return roster;
}

export async function loadRoster(config, cacheDir) {
  switch (config.platform) {
    case 'sleeper': return sleeperRoster(config.sleeper ?? {}, cacheDir);
    case 'espn': return espnFantasyRoster(config.espn ?? {});
    case 'manual': return manualRoster(config.manual ?? {}, cacheDir);
    default: throw new Error(`platform must be "sleeper", "espn" or "manual" (got "${config.platform}")`);
  }
}
