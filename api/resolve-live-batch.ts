import type { VercelRequest, VercelResponse } from '@vercel/node';
import { resolveBatchChannels } from '../server/youtubeResolver';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method Not Allowed', results: {} });
    return;
  }

  let body: { items?: unknown; refresh?: unknown } | null = null;
  if (typeof req.body === 'string') {
    try {
      body = JSON.parse(req.body) as { items?: unknown; refresh?: unknown };
    } catch {
      body = null;
    }
  } else if (req.body && typeof req.body === 'object') {
    body = req.body as { items?: unknown; refresh?: unknown };
  }

  if (!body || !Array.isArray(body.items)) {
    res.status(400).json({ error: 'Expected JSON body with an "items" array.', results: {} });
    return;
  }

  const bypassCache = body.refresh === true || body.refresh === '1' || body.refresh === 'true';

  try {
    const results = await resolveBatchChannels(body.items, bypassCache);
    res.setHeader('Cache-Control', bypassCache ? 'no-store' : 'public, max-age=60');
    res.status(200).json({ results });
  } catch {
    res.status(502).json({ results: {} });
  }
}
