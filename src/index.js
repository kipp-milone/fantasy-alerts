#!/usr/bin/env node
// Fantasy football play alerts: watches live NFL games and sends a push
// notification when a player on your fantasy team does something.
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadRoster, describeRoster, rosterSize, rosterCounts, rosterTeamIds } from './roster.js';
import { getGames, getGame, getPlays } from './espn.js';
import { alertsForPlay, DEFAULT_ALERTS } from './plays.js';
import { send } from './notify.js';

const { values: args } = parseArgs({
  options: {
    config: { type: 'string', default: 'config.json' },
    test: { type: 'boolean', default: false },
    roster: { type: 'boolean', default: false },
    replay: { type: 'string' },
    send: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    once: { type: 'boolean', default: false },
    'until-idle': { type: 'boolean', default: false },
    'max-minutes': { type: 'string' },
    quiet: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (args.help) {
  console.log(`Usage: node src/index.js [options]

  (no options)        Watch live games and send notifications
  --config <file>     Config file (default: config.json)
  --test              Send one test notification and exit
  --roster            Print the players being watched and exit
  --replay <gameId>   Print the alerts a past game would have produced (add --send to push them)
  --dry-run           Watch live games but only print alerts
  --once              Check once and exit (for cron jobs)
  --until-idle        Exit when none of your games is live or starts within lookaheadMinutes
  --max-minutes <n>   Exit after n minutes (for hosts that limit run time)
  --quiet             Don't print player names or plays (for public logs)

The config can also come from the FANTASY_CONFIG environment variable (the whole JSON).`);
  process.exit(0);
}

const configPath = path.resolve(args.config);
const baseDir = path.dirname(configPath);
const cacheDir = path.join(baseDir, '.cache');
const statePath = path.join(baseDir, '.state.json');

let config;
try {
  config = JSON.parse(process.env.FANTASY_CONFIG || await fs.readFile(configPath, 'utf8'));
} catch (e) {
  console.error(e.code === 'ENOENT'
    ? `No config at ${configPath}. Copy config.example.json to config.json and fill it in.`
    : `Could not read the config: ${e.message}`);
  process.exit(1);
}
const quiet = args.quiet;
const startedAt = Date.now();
const maxRunMs = args['max-minutes'] ? Number(args['max-minutes']) * 60 * 1000 : Infinity;
const lookaheadMs = (config.lookaheadMinutes ?? 75) * 60 * 1000;

const alerts = { ...DEFAULT_ALERTS, ...config.alerts };
const pollMs = Math.max(10, config.pollSeconds ?? 20) * 1000;
const maxAgeMs = (config.maxPlayAgeMinutes ?? 15) * 60 * 1000;
const rosterRefreshMs = (config.rosterRefreshMinutes ?? 30) * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (args.test) {
  await send(config.notify, {
    title: 'Fantasy alerts are working',
    message: 'You will get a notification like this when one of your players does something.',
    priority: 3,
    tags: ['football'],
  }, { quiet });
  process.exit(0);
}

console.log(`Loading your roster (${config.platform})...`);
let roster;
try {
  roster = await loadRoster(config, cacheDir);
} catch (e) {
  console.error(`Could not load your roster: ${e.message}`);
  process.exit(1);
}
let rosterLoadedAt = Date.now();
const counts = rosterCounts(roster);
console.log(quiet
  ? `Watching ${counts.mine} of your players${counts.opponent ? ` and ${counts.opponent} of your opponent's` : ''}.`
  : `${describeRoster(roster)}\n`);
if (args.roster) process.exit(0);
if (!rosterSize(roster)) {
  console.error('Your roster is empty, so there is nothing to watch.');
  process.exit(1);
}

if (args.replay) {
  const game = await getGame(args.replay);
  console.log(`Replaying ${game.name} (${args.replay})${args.send ? '' : ' (printing only; add --send to push)'}\n`);
  let count = 0;
  for (const play of await getPlays(args.replay)) {
    for (const a of alertsForPlay(play, game, roster, alerts)) {
      count++;
      await send(config.notify, a, { dryRun: !args.send });
    }
  }
  console.log(`\n${count} alerts.`);
  process.exit(0);
}

// ------------------------------------------------------------- live loop

let state = { games: {} };
try {
  state = JSON.parse(await fs.readFile(statePath, 'utf8'));
} catch { /* first run */ }

async function saveState() {
  const cutoff = Date.now() - 4 * 24 * 60 * 60 * 1000;
  for (const [id, g] of Object.entries(state.games)) if (g.updated < cutoff) delete state.games[id];
  await fs.writeFile(statePath, JSON.stringify(state));
}

async function checkGame(game) {
  const record = (state.games[game.id] ??= { seen: [], updated: Date.now() });
  const seen = new Set(record.seen);
  const plays = await getPlays(game.id);
  let sent = 0;
  for (const play of plays) {
    for (const a of alertsForPlay(play, game, roster, alerts)) {
      if (seen.has(a.key)) continue;
      seen.add(a.key);
      const age = play.wallclock ? Date.now() - Date.parse(play.wallclock) : 0;
      if (age > maxAgeMs) continue; // happened before we started watching
      await send(config.notify, a, { dryRun: args['dry-run'], quiet });
      sent++;
    }
  }
  record.seen = [...seen];
  record.updated = Date.now();
  return sent;
}

async function tick() {
  if (Date.now() - rosterLoadedAt > rosterRefreshMs) {
    try {
      roster = await loadRoster(config, cacheDir);
      rosterLoadedAt = Date.now();
    } catch (e) {
      console.error(`Roster refresh failed, keeping the old one: ${e.message}`);
    }
  }

  const games = await getGames();
  const teams = rosterTeamIds(roster);
  const mine = games.filter((g) => !teams || teams.has(g.awayId) || teams.has(g.homeId));
  // A game that just went final is checked once more to catch its last plays.
  const toCheck = mine.filter((g) => g.state === 'in' || (g.state === 'post' && state.games[g.id]?.live));

  for (const game of toCheck) {
    try {
      await checkGame(game);
    } catch (e) {
      console.error(`${game.name}: ${e.message}`);
    }
    if (state.games[game.id]) state.games[game.id].live = game.state === 'in';
  }
  await saveState();

  if (mine.some((g) => g.state === 'in')) return { wait: pollMs, idle: false };
  const next = mine.filter((g) => g.state === 'pre').map((g) => g.start.getTime()).sort((a, b) => a - b)[0];
  const idle = !next || next - Date.now() > lookaheadMs;
  if (idle && args['until-idle']) {
    console.log(`None of your players' games is live or starting within ${lookaheadMs / 60000} minutes.`);
    return { wait: 0, idle };
  }
  // Wake up a little before kickoff. ESPN's start time is approximate.
  const wait = next ? Math.max(pollMs, Math.min(next - Date.now() - 60000, 10 * 60 * 1000)) : 10 * 60 * 1000;
  console.log(`[${new Date().toLocaleTimeString()}] None of your players' games are live.${
    next ? ` Next kickoff: ${new Date(next).toLocaleString()}.` : ''} Checking again in ${Math.round(wait / 60000)} min.`);
  return { wait, idle };
}

console.log(args['dry-run'] ? 'Watching games (dry run: nothing will be pushed).' : 'Watching games. Press Ctrl+C to stop.');
for (;;) {
  let wait = pollMs;
  let idle = false;
  try {
    ({ wait, idle } = await tick());
  } catch (e) {
    console.error(`Check failed: ${e.message}. Retrying shortly.`);
    wait = Math.max(pollMs, 60000);
  }
  if (args.once || (idle && args['until-idle'])) break;
  if (Date.now() + wait - startedAt > maxRunMs) {
    console.log('Reached --max-minutes; stopping. The next scheduled run takes over.');
    break;
  }
  await sleep(wait);
}
