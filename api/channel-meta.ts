import { fetchChannelMetadata } from '../server/youtubeResolver.js';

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
      res.status(405).json({ ok: false, error: 'Method Not Allowed' });
      return;
    }

    const rawInput = readQueryParam(req?.query, req?.url, 'input').trim().slice(0, 300);
    if (!rawInput) {
      res.status(400).json({
        ok: false,
        error: 'Provide a YouTube URL, @handle, Video ID, or Channel ID.',
      });
      return;
    }

    const meta = await fetchChannelMetadata(rawInput);
    if (!meta) {
      res.status(404).json({
        ok: false,
        error: 'Could not extract channel details. Verify the YouTube link or ID.',
      });
      return;
    }
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    res.status(200).json(meta);
  } catch {
    try {
      res.status(502).json({
        ok: false,
        error: 'Failed to reach YouTube to inspect channel metadata.',
      });
    } catch {
      // Response already closed
    }
  }
}
