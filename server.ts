import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBlockedResponse,
  createOfflineResponse,
  fetchChannelMetadata,
  isValidChannelIdentifier,
  resolveBatchChannels,
  resolveChannelLiveStream,
} from './server/youtubeResolver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DIST_DIR = path.resolve(__dirname, 'dist');
const HAS_DIST_BUILD = fs.existsSync(path.join(DIST_DIR, 'index.html'));
const IS_PROD =
  process.env.NODE_ENV === 'production' ||
  process.argv.includes('--prod') ||
  (Boolean(process.env.NODE_ENV) && process.env.NODE_ENV !== 'development' && HAS_DIST_BUILD);

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  // Zero-API Server-Side YouTube Live Resolver (Single Channel)
  app.get('/api/resolve-live', async (req: Request, res: Response) => {
    const rawChannelId = typeof req.query.channelId === 'string' ? req.query.channelId.trim() : '';
    const rawChannelName =
      typeof req.query.channelName === 'string' ? req.query.channelName.trim().slice(0, 80) : '';
    const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';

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
        bypassCache || result.resolverBlocked ? 'no-store' : 'public, max-age=60',
      );
      res.json(result);
    } catch {
      res.status(502).json(createBlockedResponse());
    }
  });

  // Single-Roundtrip Batch Live Resolver (shares cache & in-flight deduplication pool)
  app.post('/api/resolve-live-batch', async (req: Request, res: Response) => {
    const body = req.body as {
      items?: unknown;
      refresh?: unknown;
    } | null;

    if (!body || !Array.isArray(body.items)) {
      res.status(400).json({ error: 'Expected JSON body with an "items" array.', results: {} });
      return;
    }

    const bypassCache = body.refresh === true || body.refresh === '1' || body.refresh === 'true';

    try {
      const results = await resolveBatchChannels(body.items, bypassCache);
      const hasBlocked = Object.values(results).some((item) => item.resolverBlocked);
      res.setHeader(
        'Cache-Control',
        bypassCache || hasBlocked ? 'no-store' : 'public, max-age=60',
      );
      res.json({ results });
    } catch {
      res.status(502).json({ results: {} });
    }
  });

  // Zero-API 1-Click Channel Auto-Fill Metadata Resolver
  app.get('/api/channel-meta', async (req: Request, res: Response) => {
    const rawInput = typeof req.query.input === 'string' ? req.query.input.trim().slice(0, 300) : '';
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
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json(meta);
    } catch {
      res.status(502).json({
        ok: false,
        error: 'Failed to reach YouTube to inspect channel metadata.',
      });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(DIST_DIR, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Live Channels server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Live Channels server:', err);
  process.exit(1);
});
