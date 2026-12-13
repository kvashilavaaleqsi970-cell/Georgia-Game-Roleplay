// Vercel serverless function: /api/vacancies
// GET  -> open vacancies for the website (public)
// POST -> admin actions from admin.html; needs the ADMIN_PASSWORD env var
//         { password, action: 'list' | 'add' | 'toggle' | 'delete', ... }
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

const SITE = 'https://ggrd-site.vercel.app';

function publicView(v) {
  return {
    id: v.id, title: v.title, dept: v.dept, description: v.description,
    requirements: v.requirements, slots: v.slots, deadline: v.deadline, created: v.created
  };
}

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') {
      const list = await loadVacancies();
      res.setHeader('Cache-Control', 's-maxage=10, stale-while-revalidate=30');
      res.status(200).json({ ok: true, vacancies: list.filter(v => v.open).map(publicView) });
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false });
      return;
    }

    const b = body(req);
    if (!process.env.ADMIN_PASSWORD) {
      res.status(500).json({ ok: false, error: 'ADMIN_PASSWORD is not set' });
      return;
    }
    if (!isAdmin(b.password)) {
      await new Promise(r => setTimeout(r, 600)); // slow down guessing
      res.status(401).json({ ok: false, error: 'wrong password' });
      return;
    }

    let list = await loadVacancies();

    if (b.action === 'list') {
      res.status(200).json({ ok: true, vacancies: list });
      return;
    }

    if (b.action === 'add') {
      const title = clean(b.title, 80);
      const description = clean(b.description, 1200);
      if (title.length < 3 || description.length < 10) {
        res.status(400).json({ ok: false, error: 'title or description too short' });
        return;
      }
      const dept = DEPTS[b.dept] ? b.dept : 'other';
      const slots = Math.max(0, Math.min(999, parseInt(b.slots, 10) || 0));
      const deadline = /^\d{4}-\d{2}-\d{2}$/.test(String(b.deadline || '')) ? b.deadline : '';
      const v = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        title, dept, description,
        requirements: clean(b.requirements, 1200),
        slots, deadline,
        open: true,
        created: new Date().toISOString()
      };
      list.unshift(v);
      list = list.slice(0, 60);
      await saveVacancies(list);
      let announced = false;
      if (b.announce) {
        announced = await discord({
          embeds: [{
            title: '📢 ახალი ვაკანსია: ' + title,
            url: SITE + '/#jobs',
            color: 0xC8102E,
            description: description.slice(0, 600),
            fields: [
              { name: 'დეპარტამენტი', value: DEPTS[dept], inline: true },
              { name: 'ადგილები', value: slots ? String(slots) : 'შეუზღუდავი', inline: true },
              { name: 'განაცხადი', value: 'საიტზე, „ვაკანსიები“ განყოფილებაში' }
            ],
            timestamp: v.created
          }]
        }).catch(() => false);
      }
      res.status(200).json({ ok: true, vacancy: v, announced });
      return;
    }

    if (b.action === 'toggle' || b.action === 'delete') {
      const i = list.findIndex(v => v.id === b.id);
      if (i < 0) {
        res.status(404).json({ ok: false, error: 'not found' });
        return;
      }
      if (b.action === 'toggle') list[i].open = !list[i].open;
      else list.splice(i, 1);
      await saveVacancies(list);
      res.status(200).json({ ok: true, vacancies: list });
      return;
    }

    res.status(400).json({ ok: false, error: 'unknown action' });
  } catch (e) {
    const noStore = e && e.code === 'NO_STORE';
    res.status(noStore ? 503 : 502).json({ ok: false, error: noStore ? 'storage not configured' : 'storage error' });
  }
};
