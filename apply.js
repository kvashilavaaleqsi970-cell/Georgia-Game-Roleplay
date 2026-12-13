// Vercel serverless function: POST /api/apply
// A visitor applies for an open vacancy; the application goes to the Discord channel
// (VACANCY_WEBHOOK_URL if set, otherwise the same DISCORD_WEBHOOK_URL as the question form).
// ---- storage + helpers (same block in api/apply.js) ----
// Storage: Upstash Redis through its REST API. Connect it once in Vercel:
// Project -> Storage -> Upstash for Redis -> Create -> Connect to this project.
// Vercel then adds KV_REST_API_URL and KV_REST_API_TOKEN by itself.
const crypto = require('crypto');

const KEY = 'ggrd:vacancies';

function config() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function redis(cmd) {
  const c = config();
  if (!c) throw Object.assign(new Error('storage not configured'), { code: 'NO_STORE' });
  const r = await fetch(c.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('storage error ' + r.status);
  return j.result;
}

async function loadVacancies() {
  const raw = await redis(['GET', KEY]);
  try {
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

async function saveVacancies(list) {
  await redis(['SET', KEY, JSON.stringify(list)]);
}

// strip Discord mass pings and trim to a max length
function clean(v, n) {
  return String(v == null ? '' : v)
    .replace(/@(everyone|here)/gi, '@​$1')
    .trim()
    .slice(0, n);
}

function body(req) {
  let b = req.body;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch (e) { b = {}; }
  }
  return b || {};
}

// constant-time password check against the ADMIN_PASSWORD env var
function isAdmin(pw) {
  const real = process.env.ADMIN_PASSWORD;
  if (!real || typeof pw !== 'string' || !pw) return false;
  const a = crypto.createHash('sha256').update(pw).digest();
  const b = crypto.createHash('sha256').update(real).digest();
  return crypto.timingSafeEqual(a, b);
}

async function discord(payload) {
  const hook = process.env.VACANCY_WEBHOOK_URL || process.env.DISCORD_WEBHOOK_URL;
  if (!hook) return false;
  const r = await fetch(hook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ username: 'GGRD საიტი', allowed_mentions: { parse: [] } }, payload))
  });
  return r.ok;
}

const DEPTS = {
  police: 'საპატრულო პოლიცია',
  crim: 'კრიმინალური პოლიცია',
  gi: 'გენერალური ინსპექცია',
  fire: 'სახანძრო-სამაშველო',
  ems: 'სასწრაფო დახმარება',
  dot: 'გზების დეპარტამენტი',
  admin: 'ადმინისტრაცია',
  other: 'სხვა'
};
// ---- end helpers ----

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false });
    return;
  }
  const b = body(req);
  // hidden field: people leave it empty, spam bots fill it
  if (b.website) {
    res.status(200).json({ ok: true });
    return;
  }
  const roblox = clean(b.roblox, 40);
  const discordName = clean(b.discord, 60);
  const about = clean(b.about, 1500);
  if (roblox.length < 2 || discordName.length < 2 || about.length < 20) {
    res.status(400).json({ ok: false, error: 'too short' });
    return;
  }
  try {
    const list = await loadVacancies();
    const v = list.find(x => x.id === b.vacancyId && x.open);
    if (!v) {
      res.status(404).json({ ok: false, error: 'closed' });
      return;
    }
    const sent = await discord({
      embeds: [{
        title: '📋 ახალი განაცხადი: ' + v.title,
        color: 0x1F5FD6,
        fields: [
          { name: 'დეპარტამენტი', value: DEPTS[v.dept] || 'სხვა', inline: true },
          { name: 'Roblox', value: roblox, inline: true },
          { name: 'Discord', value: discordName, inline: true },
          { name: 'რატომ ეს თანამდებობა / გამოცდილება', value: about }
        ],
        timestamp: new Date().toISOString()
      }]
    });
    res.status(sent ? 200 : 502).json({ ok: sent });
  } catch (e) {
    res.status(502).json({ ok: false });
  }
};
