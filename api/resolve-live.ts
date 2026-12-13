import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  createOfflineResponse,
  isValidChannelIdentifier,
  resolveChannelLiveStream,
} from '../server/youtubeResolver';

function readQueryParam(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const rawChannelId = readQueryParam(req.query.channelId).trim();
  const rawChannelName = readQueryParam(req.query.channelName).trim().slice(0, 80);
  const rawRefresh = readQueryParam(req.query.refresh);
  const bypassCache = rawRefresh === '1' || rawRefresh === 'true';

  if (!isValidChannelIdentifier(rawChannelId)) {
    res.status(400).json({
      error: 'Invalid channelId. Provide a 24-character UC... Channel ID or @handle.',
      ...createOfflineResponse(),
    });
    return;
  }

  try {
    const result = await resolveChannelLiveStream(rawChannelId, rawChannelName, bypassCache);
    res.setHeader(
      'Cache-Control',
      bypassCache ? 'no-store' : 'public, s-maxage=180, stale-while-revalidate=300',
    );
    res.status(200).json(result);
  } catch {
    res.status(502).json(createOfflineResponse());
  }
}
