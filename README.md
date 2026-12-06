# Fantasy Football Play Alerts

Sends a push notification to your phone when a player on your fantasy team does something in a live NFL game.

```
TOUCHDOWN: Kenneth Walker III
K.Walker left end for 5 yards, TOUCHDOWN. ...
KC 17 - LAR 10 · Q4 10:55
```

It reads your roster from **Sleeper**, **ESPN Fantasy** or a **list of names** you type in. It also works for Yahoo, NFL.com and other platforms through that list. It watches ESPN's live play-by-play feed and pushes alerts through **ntfy**, which is free and needs no account. It can also send to **Pushover** or **Discord**.

It needs Node.js 20 or later. There is nothing to `npm install`.

## Setup (5 minutes)

1. **Get the phone app.** Install **ntfy** from the App Store or Google Play. Tap **+** and subscribe to a topic. Pick a long, hard-to-guess name such as `fantasy-alerts-k7q2m9x`, because anyone who knows the topic name can read it.

2. **Create your config.**
   ```bash
   cd fantasy-alerts
   cp config.example.json config.json
   ```
   Edit `config.json`:
   - Set `"platform"` to `"sleeper"`, `"espn"` or `"manual"`. Then fill in that section (see below).
   - Put your ntfy topic in `notify.ntfy.topic`.

3. **Check it.**
   ```bash
   node src/index.js --test     # a test notification should reach your phone
   node src/index.js --roster   # lists the players it will watch
   ```

4. **Run it** on game day, and leave it running:
   ```bash
   node src/index.js
   ```
   Between games it checks every 10 minutes. While any of your players' games is live, it checks every 20 seconds.

## Platforms

**Sleeper.** Enter your username. All your leagues are watched by default. To watch only some of them, list their IDs in `leagueIds`. The ID is the number in the league's URL.

**ESPN Fantasy.** `leagueId` is the `leagueId=` number in your league's URL. `teamId` is the `teamId=` number on your team's page. For a **private** league you also need your `espn_s2` login cookie (`SWID` is optional):
1. Log in at fantasy.espn.com on a computer.
2. Open DevTools (F12), then go to Application → Cookies → `https://fantasy.espn.com`.
3. Copy the value of `espn_s2` into the config. If you also copy `SWID`, include its curly braces.

**Manual (Yahoo, NFL.com, CBS, anything else).** List names in `manual.players`:
```json
"players": ["Patrick Mahomes", "Josh Allen (BUF)", "Puka Nacua", "KC D/ST"]
```
Add a team in parentheses when two players share a name. A team abbreviation on its own, or followed by `D/ST`, means that team's defense.

On any platform, set `startersOnly: true` to skip your bench.

**Your opponent.** With Sleeper and ESPN, the program finds whoever you play this week by itself, and reloads it every 30 minutes, so lineup changes and a new week's opponent are picked up. Only their starters are watched, because bench points don't count against you; set `opponentStartersOnly: false` to watch their bench too. With a manual list, add `"opponent": ["Name", ...]` and `"opponentName": "Their team"` under `manual`, and update them each week. Turn opponent alerts off with `"alerts": { "opponent": false }`.

An opponent alert looks like this:
```
🔴 OPPONENT · TOUCHDOWN: Jayden Daniels
Your opponent Need A Ring's player
J.Daniels left end for 5 yards, TOUCHDOWN. ...
WSH 14 - TEN 7 · Q2 4:12
```
They are sent at normal priority, so only your own players' touchdowns and turnovers come through as urgent.

## What triggers a notification

Each alert type can be switched on or off under `alerts` in `config.json`:

| Setting | Default | Fires when |
|---|---|---|
| `touchdowns` | on | your player scores a TD, throws one, or converts a 2-point try |
| `turnovers` | on | your QB throws an interception, or your player loses a fumble |
| `fieldGoals` | on | your kicker makes, misses or has a field goal blocked, or misses an extra point |
| `bigPlays` | on | a run, catch, completion or return of `bigPlayYards` (20) or more |
| `defense` | on | your D/ST gets a sack, interception, fumble recovery, safety, blocked kick or defensive/return TD |
| `opponent` | on | the same alerts for the starters of the team you play this week. These alerts start with 🔴 **OPPONENT** and say whose player it is. |
| `everyTouch` | **off** | every carry, catch, completion and sack. Expect about 100 notifications on a Sunday. |

Each play produces at most one alert per player: the most important one. Touchdowns and turnovers are sent at high priority, so they can come through Do Not Disturb if you allow ntfy to.

## Other options

| Option | Default | |
|---|---|---|
| `pollSeconds` | 20 | how often live games are checked |
| `maxPlayAgeMinutes` | 15 | plays older than this are never sent, so starting mid-game doesn't flood you with old plays |
| `rosterRefreshMinutes` | 30 | how often your roster is reloaded, to pick up trades and pickups |
| `lookaheadMinutes` | 75 | with `--until-idle`, keep running when one of your games starts within this many minutes |

You can send to more than one service at once:
```json
"notify": {
  "ntfy": { "topic": "fantasy-alerts-k7q2m9x" },
  "pushover": { "token": "app token", "user": "user key" },
  "discord": { "webhookUrl": "https://discord.com/api/webhooks/..." }
}
```
For a self-hosted or protected ntfy server, add `"server": "https://ntfy.example.com"` and `"token"`.

## Commands

```bash
node src/index.js                      # watch live games and send alerts
node src/index.js --dry-run            # watch, but only print alerts
node src/index.js --replay 401873096   # print what a past game would have sent (ESPN game id from its URL)
node src/index.js --replay 401873096 --send   # ...and push those alerts
node src/index.js --once               # check once and exit (for cron)
node src/index.js --config other.json  # use another config file (e.g. a second team)
npm test
```

## Run it in the cloud (best for iPhone)

iOS won't keep a program like this running on the phone, so let GitHub run it for free. The ntfy app on your phone receives the alerts. You can do every step below in Safari on your phone.

1. **Use a public GitHub repository** (this one). Public repositories get unlimited free GitHub Actions minutes. A private one would need about 4,000 minutes a month, and the free plan includes 2,000.
2. **Add your config as a secret.** In the repository, go to **Settings → Secrets and variables → Actions → New repository secret**. Name it `FANTASY_CONFIG` and paste the whole contents of your `config.json` as its value. Secrets stay private even in a public repository, so your ESPN cookies and ntfy topic are not exposed.
3. **Test it.** On the **Actions** tab, open **Fantasy alerts** and tap **Run workflow**.

After that, it runs every 30 minutes:
- If none of your players' games is live or starts within 75 minutes, the run exits in a few seconds.
- If one is, the run keeps watching until those games end.

The logs are public, so the workflow runs with `--quiet`, which keeps your players' names and the plays out of them.

Notes:
- GitHub pauses scheduled workflows in a public repository after 60 days without a commit. Push any small change, or click **Enable workflow** on the Actions tab, to turn it back on.
- ESPN's `espn_s2` cookie lasts about a year. If ESPN logs you out, alerts stop and the Actions runs show the error. Update the secret with new cookie values.
- To change settings, edit the `FANTASY_CONFIG` secret. The next run uses the new value.

## Keeping it running on your own machine

It only sends alerts while it's running. Some options:

- **Your computer**, left on during games. Run `node src/index.js` in a terminal.
- **An always-on machine** such as a Raspberry Pi, home server or small cloud VM, with `pm2` or systemd:
  ```bash
  npm i -g pm2 && pm2 start src/index.js --name fantasy && pm2 save
  ```
- **Cron with `--once`**, every minute:
  ```
  * * * * * cd /path/to/fantasy-notifier && node src/index.js --once >> alerts.log 2>&1
  ```

The program stores which alerts it has sent in `.state.json`. Restarting it won't send any alert twice.

## How it works

- `src/roster.js` gets your players and maps them to ESPN athlete IDs. Sleeper's player database lists each player's ESPN ID; it is cached in `.cache/` for a day. A few players have no ESPN ID there. Those are matched by name in the play description (for example `P.Nacua`) instead, which is slightly less precise.
- `src/espn.js` reads ESPN's public scoreboard and play-by-play feeds. These are the feeds ESPN's own apps and site use. They're free and need no key, but they're unofficial, so ESPN could change them. Plays usually appear 10–60 seconds after they happen.
- `src/plays.js` decides whether a play involves your players and what kind of alert it is. Every ESPN play lists the athletes involved and their role, such as passer, rusher, receiver, scorer, kicker or returner.
- `src/notify.js` sends the push notifications.
