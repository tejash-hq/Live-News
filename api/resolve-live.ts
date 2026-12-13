import {
  createBlockedResponse,
  createOfflineResponse,
  isValidChannelIdentifier,
  resolveChannelLiveStream,
} from '../server/youtubeResolver.js';

export const maxDuration = 30;

function readQueryParam(
  query: Record<string, unknown> | undefined,
  url: string | undefined,
  key: string,
): string {
  const val = query?.[key];
  if (typeof val === 'string') return val;
  if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
  if (url) {
    try {
      const parsed = new URL(url, 'http://localhost');
      return parsed.searchParams.get(key) ?? '';
    } catch {
      return '';
    }
  }
  return '';
}

export default async function handler(req: any, res: any) {
  try {
    if (req?.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    const rawChannelId = readQueryParam(req?.query, req?.url, 'channelId').trim();
    const rawChannelName = readQueryParam(req?.query, req?.url, 'channelName').trim().slice(0, 80);
    const rawRefresh = readQueryParam(req?.query, req?.url, 'refresh');
    const bypassCache = rawRefresh === '1' || rawRefresh === 'true';

    if (!isValidChannelIdentifier(rawChannelId)) {
      res.status(400).json({
        error: 'Invalid channelId. Provide a 24-character UC... Channel ID or @handle.',
        ...createOfflineResponse(),
      });
      return;
    }

    const result = await resolveChannelLiveStream(rawChannelId, rawChannelName, bypassCache);
    res.setHeader(
      'Cache-Control',
      bypassCache || result.resolverBlocked
        ? 'no-store'
        : 'public, s-maxage=180, stale-while-revalidate=300',
    );
    res.status(200).json(result);
  } catch {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(createBlockedResponse());
    } catch {
      // Response already closed
    }
  }
}
