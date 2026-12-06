import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { alertsForPlay, DEFAULT_ALERTS } from '../src/plays.js';
import { emptyRoster, shortName } from '../src/roster.js';
import { teamIdFromAbbr } from '../src/teams.js';

// Real plays from Chiefs at Rams, 2026 week 13 (ESPN event 401873096).
const plays = JSON.parse(fs.readFileSync(new URL('./fixtures/kc-at-lar-plays.json', import.meta.url)));
const game = { away: 'KC', home: 'LAR', awayId: '12', homeId: '14' };

function roster({ players = {}, defenses = {}, byName = [] }) {
  const r = emptyRoster();
  for (const [id, p] of Object.entries(players)) r.players.set(id, p);
  for (const [id, n] of Object.entries(defenses)) r.defenses.set(id, n);
  r.byName.push(...byName);
  return r;
}
const run = (r, alerts = DEFAULT_ALERTS) => plays.flatMap((p) => alertsForPlay(p, game, r, alerts));

test('QB: TD passes, interceptions and big completions', () => {
  const r = roster({ players: { 12483: { name: 'Matthew Stafford', pos: 'QB', teamId: '14' } } });
  const titles = run(r).map((a) => a.title);
  assert.ok(titles.includes('TD pass: Matthew Stafford'));
});

test('QB interceptions are reported as turnovers', () => {
  const r = roster({ players: { 3139477: { name: 'Patrick Mahomes', pos: 'QB', teamId: '12' } } });
  const out = run(r);
  assert.equal(out.filter((a) => a.title === 'Interception thrown: Patrick Mahomes').length, 2);
  assert.ok(out.some((a) => /completion: Patrick Mahomes/.test(a.title)));
  assert.ok(out.some((a) => a.title === '2-pt conversion: Patrick Mahomes'));
});

test('rushing TD scorer', () => {
  const r = roster({ players: { 4567048: { name: 'Kenneth Walker III', pos: 'RB', teamId: '12' } } });
  const td = run(r).find((a) => a.kind === 'touchdown');
  assert.equal(td.title, 'TOUCHDOWN: Kenneth Walker III');
  assert.match(td.message, /KC \d+ - LAR \d+ · Q4/);
  assert.equal(td.priority, 5);
});

test('kicker makes and misses', () => {
  const r = roster({ players: { 15683: { name: 'Justin Tucker', pos: 'K', teamId: '12' } } });
  const titles = run(r).map((a) => a.title);
  assert.equal(titles.filter((t) => t === 'Field goal: Justin Tucker').length, 3);
  assert.ok(titles.includes('FG missed: Justin Tucker'));
});

test('team defense gets interceptions and sacks', () => {
  const rams = run(roster({ defenses: { 14: 'Rams D/ST' } })).map((a) => a.title);
  assert.equal(rams.filter((t) => t === 'Interception: Rams D/ST').length, 2);
  const allDefense = run(roster({ defenses: { 12: 'Chiefs D/ST', 14: 'Rams D/ST' } }));
  assert.ok(allDefense.some((a) => a.title.startsWith('Sack:')));
});

test('switches turn alert kinds off, and everyTouch adds routine plays', () => {
  const r = roster({ players: { 4683062: { name: 'Xavier Worthy', pos: 'WR', teamId: '12' } } });
  const quiet = run(r, { ...DEFAULT_ALERTS, bigPlays: false });
  const busy = run(r, { ...DEFAULT_ALERTS, everyTouch: true });
  assert.ok(busy.length > quiet.length);
  assert.ok(busy.some((a) => a.title === 'Catch: Xavier Worthy'));
  assert.ok(busy.some((a) => /38-yard catch: Xavier Worthy/.test(a.title)));
});

test('players without an ESPN id are matched by name in the play text', () => {
  const r = roster({ byName: [{ name: 'Xavier Worthy', short: shortName('Xavier Worthy'), pos: 'WR', teamId: '12' }] });
  const out = run(r, { ...DEFAULT_ALERTS, everyTouch: true });
  assert.ok(out.some((a) => a.title === '38-yard catch: Xavier Worthy'));
  // Not playing in this game: no alerts.
  const other = roster({ byName: [{ name: 'Xavier Worthy', short: 'X.Worthy', pos: 'WR', teamId: '2' }] });
  assert.equal(run(other, { ...DEFAULT_ALERTS, everyTouch: true }).length, 0);
});

test('alert keys are unique so nothing is sent twice', () => {
  const r = roster({
    players: { 3139477: { name: 'Patrick Mahomes' }, 15847: { name: 'Travis Kelce' } },
    defenses: { 14: 'Rams D/ST' },
  });
  const keys = run(r, { ...DEFAULT_ALERTS, everyTouch: true }).map((a) => a.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('helpers', () => {
  assert.equal(shortName('Patrick Mahomes'), 'P.Mahomes');
  assert.equal(shortName('Kenneth Walker III'), 'K.Walker');
  assert.equal(shortName('Amon-Ra St. Brown'), 'A.St. Brown');
  assert.equal(teamIdFromAbbr('WAS'), '28');
  assert.equal(teamIdFromAbbr('lar'), '14');
});
