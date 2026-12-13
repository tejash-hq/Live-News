import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fetchChannelMetadata } from '../server/youtubeResolver';

function readQueryParam(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  const rawInput = readQueryParam(req.query.input).trim().slice(0, 300);
  if (!rawInput) {
    res.status(400).json({
      ok: false,
      error: 'Provide a YouTube URL, @handle, Video ID, or Channel ID.',
    });
    return;
  }

  try {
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
    res.status(502).json({
      ok: false,
      error: 'Failed to reach YouTube to inspect channel metadata.',
    });
  }
}
