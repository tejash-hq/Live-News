import { resolveBatchChannels } from '../server/youtubeResolver.js';

export const maxDuration = 30;

function parseRequestBody(rawBody: unknown): { items?: unknown; refresh?: unknown } | null {
  if (!rawBody) return null;
  if (typeof rawBody === 'string') {
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      return parsed && typeof parsed === 'object'
        ? (parsed as { items?: unknown; refresh?: unknown })
        : null;
    } catch {
      return null;
    }
  }
  if (Buffer.isBuffer(rawBody)) {
    try {
      const parsed = JSON.parse(rawBody.toString('utf8')) as unknown;
      return parsed && typeof parsed === 'object'
        ? (parsed as { items?: unknown; refresh?: unknown })
        : null;
    } catch {
      return null;
    }
  }
  if (typeof rawBody === 'object') {
    return rawBody as { items?: unknown; refresh?: unknown };
  }
  return null;
}

export default async function handler(req: any, res: any) {
  try {
    if (req?.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      res.status(405).json({ error: 'Method Not Allowed', results: {} });
      return;
    }

    const body = parseRequestBody(req?.body);
    if (!body || !Array.isArray(body.items)) {
      res.status(400).json({ error: 'Expected JSON body with an "items" array.', results: {} });
      return;
    }

    const bypassCache = body.refresh === true || body.refresh === '1' || body.refresh === 'true';

    const results = await resolveBatchChannels(body.items, bypassCache);
    const hasBlocked = Object.values(results).some((item) => item.resolverBlocked);
    res.setHeader('Cache-Control', bypassCache || hasBlocked ? 'no-store' : 'public, max-age=60');
    res.status(200).json({ results });
  } catch {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.status(502).json({ error: 'Resolver unavailable', results: {} });
    } catch {
      // Response already closed
    }
  }
}
