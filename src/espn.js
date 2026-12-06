// ESPN's public NFL feeds: the weekly scoreboard and each game's play-by-play.
import { getJson } from './http.js';

const SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const CORE = 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl';

/** Games of the current week: [{ id, name, state: 'pre'|'in'|'post', start, away, home, awayId, homeId }]. */
export async function getGames() {
  const data = await getJson(SCOREBOARD);
  return (data.events ?? []).map((e) => {
    const comp = e.competitions?.[0] ?? {};
    const side = (ha) => comp.competitors?.find((c) => c.homeAway === ha)?.team ?? {};
    return {
      id: e.id,
      name: e.shortName ?? e.name,
      state: e.status?.type?.state,
      detail: e.status?.type?.shortDetail,
      start: new Date(e.date),
      away: side('away').abbreviation,
      home: side('home').abbreviation,
      awayId: String(side('away').id),
      homeId: String(side('home').id),
    };
  });
}

/** One game's info by id, for games outside the current week (used by --replay). */
export async function getGame(eventId) {
  const data = await getJson(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=${eventId}`);
  const comp = data.header?.competitions?.[0] ?? {};
  const side = (ha) => comp.competitors?.find((c) => c.homeAway === ha)?.team ?? {};
  return {
    id: String(eventId),
    name: `${side('away').abbreviation} @ ${side('home').abbreviation}`,
    state: comp.status?.type?.state,
    away: side('away').abbreviation,
    home: side('home').abbreviation,
    awayId: String(side('away').id),
    homeId: String(side('home').id),
  };
}

/** Every play so far, in game order. Each play lists its athletes and their roles. */
export async function getPlays(eventId) {
  const data = await getJson(`${CORE}/events/${eventId}/competitions/${eventId}/plays?limit=1000`, { timeoutMs: 30000 });
  return (data.items ?? []).sort((a, b) => Number(a.sequenceNumber) - Number(b.sequenceNumber));
}
