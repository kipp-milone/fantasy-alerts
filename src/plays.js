// Turns one ESPN play into zero or more alerts about your players.
import { shortName } from './roster.js';
import { abbrFromTeamId } from './teams.js';

export const DEFAULT_ALERTS = {
  touchdowns: true,   // scored, threw, or converted a 2-pt try
  turnovers: true,    // your player threw an INT or lost a fumble
  fieldGoals: true,   // made / missed / blocked FGs and missed XPs
  bigPlays: true,     // runs, catches, completions and returns of bigPlayYards or more
  bigPlayYards: 20,
  defense: true,      // your D/ST: sacks, takeaways, safeties, return/defensive TDs, blocked kicks
  everyTouch: false,  // every carry, catch, completion and sack: lots of notifications
  opponent: true,     // the same alerts for your opponent's starters this week, clearly marked
};

// Highest priority first; each alert kind maps to the config switch that enables it.
const KINDS = [
  ['touchdown', 'touchdowns'],
  ['turnover', 'turnovers'],
  ['defense', 'defense'],
  ['fieldGoal', 'fieldGoals'],
  ['bigPlay', 'bigPlays'],
  ['touch', 'everyTouch'],
];
const PRIORITY = { touchdown: 5, turnover: 4, defense: 4, fieldGoal: 3, bigPlay: 3, touch: 2 };
const TAGS = {
  touchdown: ['football', 'tada'],
  turnover: ['rotating_light'],
  defense: ['shield'],
  fieldGoal: ['dart'],
  bigPlay: ['zap'],
  touch: ['football'],
};

const idFromRef = (ref) => ref?.match(/\/(?:athletes|teams)\/(-?\d+)/)?.[1] ?? null;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Map of athleteId -> Set of roles (passer, rusher, receiver, scorer, kicker, ...). */
function rolesByAthlete(play) {
  const out = new Map();
  for (const p of play.participants ?? []) {
    const id = idFromRef(p.athlete?.$ref);
    if (!id) continue;
    if (!out.has(id)) out.set(id, new Set());
    out.get(id).add(p.type);
  }
  return out;
}

/** Best-effort roles for a player we only know by name, read from the play text. */
function rolesFromText(text, short) {
  const n = escapeRe(short);
  const roles = new Set();
  if (!new RegExp(`(^|[^A-Za-z.])${n}\\b`, 'i').test(text)) return roles;
  if (new RegExp(`${n} pass`, 'i').test(text)) roles.add('passer');
  if (new RegExp(`\\bto ${n}\\b`, 'i').test(text)) roles.add('receiver');
  if (new RegExp(`${n} \\d+ yard field goal|${n} extra point`, 'i').test(text)) roles.add('kicker');
  if (new RegExp(`^(\\([^)]*\\)\\s*)*${n} (?!pass|\\d+ yard field|extra point|punts|kicks)`, 'i').test(text)) roles.add('rusher');
  if (/TOUCHDOWN/.test(text) && (roles.has('receiver') || roles.has('rusher'))) roles.add('scorer');
  if (roles.size === 0) roles.add('mentioned');
  return roles;
}

const isNullified = (play) => /\bNo Play\b|NULLIFIED/i.test(play.text ?? '');

/** Every alert kind this play could be for one of your players, best first. */
export function playerKinds(play, roles, name, alerts) {
  const type = play.type?.text ?? '';
  const text = play.text ?? '';
  const kinds = [];
  const offense = roles.has('passer') || roles.has('rusher') || roles.has('receiver');
  const completed = type === 'Pass Reception' || type === 'Passing Touchdown';
  const yards = Number(play.statYardage ?? 0);

  if (/Touchdown/i.test(type) && (roles.has('scorer') || (roles.has('passer') && type === 'Passing Touchdown'))) {
    kinds.push(['touchdown', roles.has('scorer') ? 'TOUCHDOWN' : 'TD pass']);
  }
  if ((roles.has('patScorer') || roles.has('patPasser')) && /ATTEMPT SUCCEEDS/i.test(text)) {
    kinds.push(['touchdown', '2-pt conversion']);
  }
  if (roles.has('passer') && /Interception/i.test(type)) kinds.push(['turnover', 'Interception thrown']);
  if (play.isTurnover && offense && new RegExp(`${escapeRe(shortName(name))} FUMBLES`, 'i').test(text)) {
    kinds.push(['turnover', 'Fumble lost']);
  }
  if (roles.has('kicker')) {
    if (/Field Goal Good/i.test(type)) kinds.push(['fieldGoal', 'Field goal']);
    else if (/Field Goal/i.test(type)) kinds.push(['fieldGoal', /block/i.test(type + text) ? 'FG blocked' : 'FG missed']);
    else if (/extra point is (No Good|Blocked)/i.test(text)) kinds.push(['fieldGoal', 'Missed XP']);
  }
  const gained = (roles.has('rusher') && type === 'Rush')
    || ((roles.has('receiver') || roles.has('passer')) && completed)
    || roles.has('returner');
  if (gained && yards >= (alerts.bigPlayYards ?? 20)) kinds.push(['bigPlay', `${yards}-yard ${roles.has('returner') ? 'return' : roles.has('passer') ? 'completion' : roles.has('receiver') ? 'catch' : 'run'}`]);
  if (gained || (roles.has('passer') && type === 'Sack')) {
    kinds.push(['touch', type === 'Sack' ? 'Sacked' : roles.has('returner') ? 'Return' : roles.has('passer') ? 'Completion' : roles.has('receiver') ? 'Catch' : 'Run']);
  }
  return kinds;
}

/** Every alert kind this play could be for one of your team defenses, best first. */
export function defenseKinds(play, teamId) {
  const type = play.type?.text ?? '';
  const scoringTeam = idFromRef(play.team?.$ref) ?? play.team?.id;
  const defTeam = (play.teamParticipants ?? []).find((t) => t.type === 'defense')?.id;
  const kinds = [];
  if (play.scoringPlay && String(scoringTeam) === teamId) {
    if (/Touchdown/i.test(type) && /Return|Recovery|Interception|Fumble|Blocked/i.test(type)) kinds.push(['touchdown', 'D/ST TOUCHDOWN']);
    if (/Safety/i.test(type)) kinds.push(['defense', 'Safety']);
  }
  if (String(defTeam) === teamId) {
    if (play.isTurnover) kinds.push(['defense', /Interception/i.test(type) ? 'Interception' : 'Takeaway']);
    if (type === 'Sack') kinds.push(['defense', 'Sack']);
    if (/Blocked/i.test(type)) kinds.push(['defense', 'Blocked kick']);
  }
  return kinds;
}

function pick(kinds, alerts) {
  for (const [kind, toggle] of KINDS) {
    const hit = kinds.find(([k]) => k === kind);
    if (hit && alerts[toggle]) return hit;
  }
  return null;
}

function scoreLine(play, game) {
  const q = play.period?.number;
  const period = q > 4 ? (q === 5 ? 'OT' : `${q - 4}OT`) : `Q${q}`;
  const clock = play.clock?.displayValue ? ` ${play.clock.displayValue}` : '';
  return `${game.away} ${play.awayScore ?? 0} - ${game.home} ${play.homeScore ?? 0} · ${period}${clock}`;
}

/**
 * @param play   one item from the ESPN core "plays" feed
 * @param game   { away: 'KC', home: 'LAR', awayId: '12', homeId: '14' }
 * @param roster from loadRoster()
 * @param alerts settings (see DEFAULT_ALERTS)
 * @returns [{ key, kind, title, message, priority, tags }]
 */
export function alertsForPlay(play, game, roster, alerts = DEFAULT_ALERTS) {
  if (isNullified(play)) return [];
  const out = [];
  const add = (entry, [kind, label], dedupeId) => {
    const who = entry.name;
    const opp = entry.opponent;
    out.push({
      key: `${play.id}:${dedupeId}`,
      kind,
      opponent: Boolean(opp),
      // Opponent alerts start with a red circle and "OPPONENT" so they can't be mistaken for yours.
      title: opp ? `OPPONENT · ${label}: ${who}` : `${label}: ${who}`,
      message: `${opp ? `Your opponent ${opp}'s player\n` : ''}${play.text}\n${scoreLine(play, game)}`,
      priority: opp ? Math.min(PRIORITY[kind], 3) : PRIORITY[kind],
      tags: opp ? ['red_circle', ...TAGS[kind]] : TAGS[kind],
    });
  };

  for (const [athleteId, roles] of rolesByAthlete(play)) {
    const p = roster.players.get(athleteId);
    if (!p) continue;
    const hit = pick(playerKinds(play, roles, p.name, alerts), alerts);
    if (hit) add(p, hit, athleteId);
  }

  const gameTeams = new Set([game.awayId, game.homeId]);
  for (const p of roster.byName) {
    if (p.teamId && !gameTeams.has(p.teamId)) continue;
    const roles = rolesFromText(play.text ?? '', p.short);
    if (!roles.size) continue;
    const hit = pick(playerKinds(play, roles, p.name, alerts), alerts);
    if (hit) add(p, hit, `name:${p.short}`);
  }

  for (const [teamId, d] of roster.defenses) {
    if (!gameTeams.has(teamId)) continue;
    const hit = pick(defenseKinds(play, teamId), alerts);
    if (hit) add({ ...d, name: d.name || `${abbrFromTeamId(teamId)} D/ST` }, hit, `def:${teamId}`);
  }
  return out;
}
