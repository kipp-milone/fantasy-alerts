// Push notification senders. ntfy is free and needs no account; Pushover
// is a paid ($5 one-time) app; Discord sends to a channel webhook.

async function post(url, init) {
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(15000), ...init });
  if (!res.ok) throw new Error(`${url.split('?')[0]} answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

const senders = {
  async ntfy(cfg, n) {
    if (!cfg.topic) throw new Error('notify.ntfy.topic is required');
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    await post((cfg.server ?? 'https://ntfy.sh').replace(/\/$/, ''), {
      headers,
      body: JSON.stringify({ topic: cfg.topic, title: n.title, message: n.message, priority: n.priority, tags: n.tags }),
    });
  },

  async pushover(cfg, n) {
    if (!cfg.token || !cfg.user) throw new Error('notify.pushover.token and notify.pushover.user are required');
    // Pushover priority runs -2..2; ntfy-style 1..5 maps onto it. 2 (emergency) is never used.
    const priority = Math.min(1, Math.max(-1, (n.priority ?? 3) - 3));
    await post('https://api.pushover.net/1/messages.json', {
      body: new URLSearchParams({ token: cfg.token, user: cfg.user, title: n.title, message: n.message, priority: String(priority) }),
    });
  },

  async discord(cfg, n) {
    if (!cfg.webhookUrl) throw new Error('notify.discord.webhookUrl is required');
    await post(cfg.webhookUrl, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `**${n.title}**\n${n.message}`.slice(0, 2000) }),
    });
  },
};

/** Sends to every service configured under `notify`. Never throws. */
export async function send(notifyCfg, n, { dryRun = false, quiet = false } = {}) {
  const stamp = new Date().toLocaleTimeString();
  console.log(quiet ? `[${stamp}] Sent a ${n.kind ?? 'test'} alert` : `[${stamp}] ${n.title}\n    ${n.message.replace(/\n/g, '\n    ')}`);
  if (dryRun) return;
  for (const [service, cfg] of Object.entries(notifyCfg ?? {})) {
    if (!senders[service]) {
      console.warn(`    Unknown notify service "${service}" (use ntfy, pushover or discord)`);
      continue;
    }
    if (cfg?.enabled === false) continue;
    try {
      await senders[service](cfg, n);
    } catch (e) {
      console.error(`    ${service} failed: ${e.message}`);
    }
  }
}
