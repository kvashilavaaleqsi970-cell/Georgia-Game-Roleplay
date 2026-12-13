// Vercel serverless function: POST /api/ask
// Sends a visitor's question to the server's Discord channel.
// The Discord webhook link stays secret on Vercel (Environment Variable DISCORD_WEBHOOK_URL).
module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false });
    return;
  }
  const hook = process.env.DISCORD_WEBHOOK_URL;
  if (!hook) {
    res.status(500).json({ ok: false, error: 'not configured' });
    return;
  }
  let b = req.body;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch (e) { b = {}; }
  }
  b = b || {};
  // hidden field: real people leave it empty, spam bots fill it
  if (b.website) {
    res.status(200).json({ ok: true });
    return;
  }
  const clean = (v, n) => String(v || '')
    .replace(/@(everyone|here)/gi, '@​$1')
    .trim()
    .slice(0, n);
  const name = clean(b.name, 60);
  const contact = clean(b.contact, 80);
  const question = clean(b.question, 1500);
  if (name.length < 2 || question.length < 5) {
    res.status(400).json({ ok: false, error: 'too short' });
    return;
  }
  try {
    const r = await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'GGRD საიტი',
        allowed_mentions: { parse: [] },
        embeds: [{
          title: '❓ ახალი კითხვა საიტიდან',
          color: 0xC8102E,
          fields: [
            { name: 'სახელი', value: name, inline: true },
            { name: 'Discord / კონტაქტი', value: contact || '—', inline: true },
            { name: 'კითხვა', value: question }
          ],
          timestamp: new Date().toISOString()
        }]
      })
    });
    res.status(r.ok ? 200 : 502).json({ ok: r.ok });
  } catch (e) {
    res.status(502).json({ ok: false });
  }
};
