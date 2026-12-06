// ESPN team ids <-> abbreviations. ESPN ids are used by both the live
// play-by-play feed and ESPN Fantasy (as "proTeamId").
export const ESPN_TEAMS = {
  1: 'ATL', 2: 'BUF', 3: 'CHI', 4: 'CIN', 5: 'CLE', 6: 'DAL', 7: 'DEN', 8: 'DET',
  9: 'GB', 10: 'TEN', 11: 'IND', 12: 'KC', 13: 'LV', 14: 'LAR', 15: 'MIA', 16: 'MIN',
  17: 'NE', 18: 'NO', 19: 'NYG', 20: 'NYJ', 21: 'PHI', 22: 'ARI', 23: 'PIT', 24: 'LAC',
  25: 'SF', 26: 'SEA', 27: 'TB', 28: 'WSH', 29: 'CAR', 30: 'JAX', 33: 'BAL', 34: 'HOU',
};

// Other spellings used by Sleeper, Yahoo, etc.
const ALIASES = { WAS: 'WSH', LA: 'LAR', OAK: 'LV', SD: 'LAC', STL: 'LAR', JAC: 'JAX' };

const BY_ABBR = Object.fromEntries(Object.entries(ESPN_TEAMS).map(([id, abbr]) => [abbr, id]));

/** Abbreviation (any common spelling) -> ESPN team id as a string, or null. */
export function teamIdFromAbbr(abbr) {
  if (!abbr) return null;
  const up = String(abbr).toUpperCase().trim();
  return BY_ABBR[ALIASES[up] ?? up] ?? null;
}

export function abbrFromTeamId(id) {
  return ESPN_TEAMS[id] ?? null;
}
