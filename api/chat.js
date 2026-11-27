// Vercel Serverless Function. GEMINI_API_KEY is injected from Vercel env vars at runtime.
import { SYSTEM, JD_SYSTEM } from './_profile.js';

const hits = new Map(); // best-effort per-instance rate limit

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'GEMINI_API_KEY is not set. Add it in Vercel > Settings > Environment Variables.' });

  const ip = String(req.headers['x-forwarded-for'] || 'anon').split(',')[0].trim();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (recent.length >= 25) return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
  hits.set(ip, [...recent, now]);

  const { messages, mode } = req.body || {};
  if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: 'messages array required.' });

  const limit = mode === 'jd' ? 8000 : 1500;
  const contents = messages.slice(-12).map((m) => ({
    role: m.role === 'model' ? 'model' : 'user',
    parts: [{ text: String(m.parts?.[0]?.text ?? '').slice(0, limit) }],
  }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  if (!contents.length) return res.status(400).json({ error: 'No user message.' });

  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const generationConfig = { maxOutputTokens: 1024, temperature: 0.7 };
  if (model.includes('2.5-flash')) generationConfig.thinkingConfig = { thinkingBudget: 0 };

  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: mode === 'jd' ? JD_SYSTEM : SYSTEM }] },
        contents,
        generationConfig,
      }),
    });
    const data = await r.json();
    if (data.error) return res.status(502).json({ error: data.error.message || 'Gemini API error' });
    const reply = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!reply) return res.status(502).json({ error: 'Empty response from the model.' });
    return res.status(200).json({ reply });
  } catch (e) {
    console.error('SKAI proxy error:', e);
    return res.status(500).json({ error: 'Internal error. Please try again.' });
  }
}
