import type { ChannelMetaResponse, ParsedYouTubeSource } from '../types/channel';

const CHANNEL_ID_REGEX = /^UC[a-zA-Z0-9_-]{22}$/;
const HANDLE_REGEX = /^@[a-zA-Z0-9._-]{2,64}$/;
const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

/**
 * Parses a YouTube video URL, /live/ URL, youtu.be link, 11-char video ID,
 * /channel/UC... URL, 24-char UC... Channel ID, or @handle URL/handle.
 */
export function parseYouTubeSource(rawInput: string): ParsedYouTubeSource {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      kind: 'invalid',
      id: '',
      label: 'Enter a YouTube URL, Video ID, UC Channel ID, or @handle',
    };
  }

  // Direct 24-char YouTube Channel ID (UC...)
  if (CHANNEL_ID_REGEX.test(trimmed)) {
    return {
      kind: 'channel',
      id: trimmed,
      label: `24-char Channel ID (${trimmed.slice(0, 8)}…)`,
    };
  }

  // Direct @handle
  if (HANDLE_REGEX.test(trimmed)) {
    return {
      kind: 'handle',
      id: trimmed,
      label: `YouTube Handle (${trimmed})`,
    };
  }

  // Direct 11-char Video ID
  if (VIDEO_ID_REGEX.test(trimmed)) {
    return {
      kind: 'video',
      id: trimmed,
      label: `Direct Video ID (${trimmed})`,
    };
  }

  // Try parsing as URL
  let url: URL | null = null;
  try {
    url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    url = null;
  }

  if (url) {
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    const isYouTubeHost =
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'youtu.be' ||
      host === 'youtube-nocookie.com';

    if (isYouTubeHost) {
      const vParam = url.searchParams.get('v');
      if (vParam && VIDEO_ID_REGEX.test(vParam)) {
        return {
          kind: 'video',
          id: vParam,
          label: `YouTube Watch URL (${vParam})`,
        };
      }

      const channelParam = url.searchParams.get('channel');
      if (channelParam && CHANNEL_ID_REGEX.test(channelParam)) {
        return {
          kind: 'channel',
          id: channelParam,
          label: `Channel Live Embed (${channelParam.slice(0, 8)}…)`,
        };
      }

      const segments = url.pathname.split('/').filter(Boolean);

      if (host === 'youtu.be' && segments[0] && VIDEO_ID_REGEX.test(segments[0])) {
        return {
          kind: 'video',
          id: segments[0],
          label: `Short URL (${segments[0]})`,
        };
      }

      if (
        (segments[0] === 'live' || segments[0] === 'embed' || segments[0] === 'shorts') &&
        segments[1] &&
        VIDEO_ID_REGEX.test(segments[1])
      ) {
        return {
          kind: 'video',
          id: segments[1],
          label: `Live / Embed URL (${segments[1]})`,
        };
      }

      if (segments[0] === 'channel' && segments[1] && CHANNEL_ID_REGEX.test(segments[1])) {
        return {
          kind: 'channel',
          id: segments[1],
          label: `YouTube Channel URL (${segments[1].slice(0, 8)}…)`,
        };
      }

      if (segments[0] && HANDLE_REGEX.test(segments[0])) {
        return {
          kind: 'handle',
          id: segments[0],
          label: `YouTube Handle URL (${segments[0]})`,
        };
      }
    }
  }

  const embeddedChannelMatch = trimmed.match(/UC[a-zA-Z0-9_-]{22}/);
  if (embeddedChannelMatch) {
    return {
      kind: 'channel',
      id: embeddedChannelMatch[0],
      label: `Channel ID (${embeddedChannelMatch[0].slice(0, 8)}…)`,
    };
  }

  return {
    kind: 'invalid',
    id: '',
    label: 'Unrecognized format — paste a YouTube URL, 11-char Video ID, UC... ID, or @handle',
  };
}

/**
 * Builds the YouTube IFrame Player API embed URL for a resolved 11-character videoId,
 * appending origin for reliable postMessage command handshakes.
 */
export function buildResolvedVideoEmbedUrl(videoId: string): string {
  const originSuffix =
    typeof window !== 'undefined' && window.location?.origin
      ? `&origin=${encodeURIComponent(window.location.origin)}`
      : '';
  return `https://www.youtube.com/embed/${videoId}?autoplay=1&mute=1&enablejsapi=1&playsinline=1&rel=0${originSuffix}`;
}

/**
 * Builds YouTube's official channel live stream embed URL for UC... channels
 * when the server-side resolver is blocked or unreachable.
 */
export function buildChannelLiveFallbackEmbedUrl(ucChannelId: string): string {
  const originSuffix =
    typeof window !== 'undefined' && window.location?.origin
      ? `&origin=${encodeURIComponent(window.location.origin)}`
      : '';
  return `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(ucChannelId)}&autoplay=1&mute=1&enablejsapi=1&playsinline=1&rel=0${originSuffix}`;
}

/**
 * Direct external YouTube watch/live URL for pop-out or embed-blocked fallback.
 */
export function buildDirectYouTubeUrl(
  sourceInput: string,
  liveVideoIdOverride?: string | null,
): string {
  if (liveVideoIdOverride && VIDEO_ID_REGEX.test(liveVideoIdOverride)) {
    return `https://www.youtube.com/watch?v=${liveVideoIdOverride}`;
  }

  const parsed = parseYouTubeSource(sourceInput);
  if (parsed.kind === 'video') {
    return `https://www.youtube.com/watch?v=${parsed.id}`;
  }
  if (parsed.kind === 'channel') {
    return `https://www.youtube.com/channel/${parsed.id}/live`;
  }
  if (parsed.kind === 'handle') {
    return `https://www.youtube.com/${parsed.id}/live`;
  }
  return 'https://www.youtube.com/live';
}

/**
 * Builds the YouTube /streams tab link for Offline cards ("Open Channel Live Tab ↗").
 */
export function buildChannelStreamsTabUrl(sourceInput: string): string {
  const parsed = parseYouTubeSource(sourceInput);
  if (parsed.kind === 'channel') {
    return `https://www.youtube.com/channel/${parsed.id}/streams`;
  }
  if (parsed.kind === 'handle') {
    return `https://www.youtube.com/${parsed.id}/streams`;
  }
  if (parsed.kind === 'video') {
    return `https://www.youtube.com/watch?v=${parsed.id}`;
  }
  return 'https://www.youtube.com/live';
}

/**
 * Result returned by the server-side Zero-API Live Resolver.
 */
export interface ServerResolveResult {
  isLive: boolean;
  videoId: string | null;
  title: string | null;
  viewersText: string | null;
  embedBlocked: boolean;
  resolverBlocked: boolean;
}

export interface ServerBatchResolveResponse {
  ok: boolean;
  results: Record<string, ServerResolveResult>;
}

function createBlockedClientResult(): ServerResolveResult {
  return {
    isLive: false,
    videoId: null,
    title: null,
    viewersText: null,
    embedBlocked: false,
    resolverBlocked: true,
  };
}

function normalizeServerResolveResult(
  data: Partial<ServerResolveResult> | undefined,
): ServerResolveResult {
  if (!data) {
    return {
      isLive: false,
      videoId: null,
      title: null,
      viewersText: null,
      embedBlocked: false,
      resolverBlocked: false,
    };
  }
  const videoId =
    typeof data.videoId === 'string' && VIDEO_ID_REGEX.test(data.videoId) ? data.videoId : null;
  return {
    isLive: Boolean(data.isLive && videoId),
    videoId,
    title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : null,
    viewersText:
      typeof data.viewersText === 'string' && data.viewersText.trim()
        ? data.viewersText.trim()
        : null,
    embedBlocked: Boolean(data.embedBlocked),
    resolverBlocked: Boolean(data.resolverBlocked),
  };
}

const inFlightSingleResolves = new Map<string, Promise<ServerResolveResult>>();
const inFlightBatchResolves = new Map<string, Promise<ServerBatchResolveResponse>>();

export async function resolveLiveViaServer(
  channelIdOrHandle: string,
  channelName: string,
  refresh = false,
): Promise<ServerResolveResult> {
  const dedupeKey = `${channelIdOrHandle.trim().toLowerCase()}::${refresh ? '1' : '0'}`;
  const existing = inFlightSingleResolves.get(dedupeKey);
  if (existing) {
    return existing;
  }

  const params = new URLSearchParams({
    channelId: channelIdOrHandle,
    channelName,
  });
  if (refresh) {
    params.set('refresh', '1');
  }

  const promise = (async () => {
    try {
      const res = await fetch(`/api/resolve-live?${params.toString()}`);
      if (!res.ok) {
        return createBlockedClientResult();
      }
      const data = (await res.json()) as Partial<ServerResolveResult>;
      return normalizeServerResolveResult(data);
    } catch {
      return createBlockedClientResult();
    }
  })().finally(() => {
    inFlightSingleResolves.delete(dedupeKey);
  });

  inFlightSingleResolves.set(dedupeKey, promise);
  return promise;
}

/**
 * Single-roundtrip batch live resolution via `POST /api/resolve-live-batch`.
 */
export async function resolveLiveBatchViaServer(
  items: Array<{ channelId: string; channelName: string }>,
  refresh = false,
): Promise<ServerBatchResolveResponse> {
  if (items.length === 0) return { ok: true, results: {} };

  const uniqueItems: Array<{ channelId: string; channelName: string }> = [];
  const seenLower = new Set<string>();
  for (const item of items) {
    const trimmedId = item.channelId.trim();
    const lower = trimmedId.toLowerCase();
    if (!trimmedId || seenLower.has(lower)) continue;
    seenLower.add(lower);
    uniqueItems.push({ channelId: trimmedId, channelName: item.channelName });
  }
  if (uniqueItems.length === 0) return { ok: true, results: {} };

  const batchKey = `${Array.from(seenLower).sort().join(',')}::${refresh ? '1' : '0'}`;
  const existingBatch = inFlightBatchResolves.get(batchKey);
  if (existingBatch) {
    return existingBatch;
  }

  const promise = (async () => {
    try {
      const res = await fetch('/api/resolve-live-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: uniqueItems, refresh }),
      });
      if (!res.ok) return { ok: false, results: {} };
      const body = (await res.json()) as {
        results?: Record<string, Partial<ServerResolveResult>>;
      };
      const normalized: Record<string, ServerResolveResult> = {};
      if (body?.results && typeof body.results === 'object') {
        for (const [key, value] of Object.entries(body.results)) {
          const normVal = normalizeServerResolveResult(value);
          normalized[key] = normVal;
          const lowerKey = key.toLowerCase();
          if (!(lowerKey in normalized)) {
            normalized[lowerKey] = normVal;
          }
        }
        return { ok: true, results: normalized };
      }
      return { ok: false, results: {} };
    } catch {
      return { ok: false, results: {} };
    }
  })().finally(() => {
    inFlightBatchResolves.delete(batchKey);
  });

  inFlightBatchResolves.set(batchKey, promise);
  return promise;
}

/**
 * 1-Click Auto-Fill channel metadata lookup via `GET /api/channel-meta?input=...`.
 */
export async function fetchChannelMetaViaServer(input: string): Promise<ChannelMetaResponse> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      channelId: null,
      handle: null,
      name: null,
      suggestedSource: '',
      defaultHeadline: null,
      error: 'Paste a YouTube URL, @handle, Video ID, or Channel ID first.',
    };
  }

  try {
    const params = new URLSearchParams({ input: trimmed });
    const res = await fetch(`/api/channel-meta?${params.toString()}`);
    const data = (await res.json().catch(() => null)) as Partial<ChannelMetaResponse> | null;
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        channelId: null,
        handle: null,
        name: null,
        suggestedSource: trimmed,
        defaultHeadline: null,
        error:
          typeof data?.error === 'string' && data.error
            ? data.error
            : 'Could not resolve YouTube channel details.',
      };
    }

    return {
      ok: true,
      channelId:
        typeof data.channelId === 'string' && CHANNEL_ID_REGEX.test(data.channelId)
          ? data.channelId
          : null,
      handle:
        typeof data.handle === 'string' && data.handle.trim() ? data.handle.trim() : null,
      name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : null,
      suggestedSource:
        typeof data.suggestedSource === 'string' && data.suggestedSource.trim()
          ? data.suggestedSource.trim()
          : trimmed,
      defaultHeadline:
        typeof data.defaultHeadline === 'string' && data.defaultHeadline.trim()
          ? data.defaultHeadline.trim()
          : null,
    };
  } catch {
    return {
      ok: false,
      channelId: null,
      handle: null,
      name: null,
      suggestedSource: trimmed,
      defaultHeadline: null,
      error: 'Network error while fetching channel details.',
    };
  }
}

/**
 * Sends the YouTube IFrame API listening handshake upon iframe load so subsequent
 * mute/unMute/setVolume/seekTo commands execute reliably without silent drops.
 */
export function sendYouTubeListening(iframe: HTMLIFrameElement | null | undefined): void {
  if (!iframe || !iframe.contentWindow) return;
  try {
    iframe.contentWindow.postMessage(
      JSON.stringify({
        event: 'listening',
      }),
      'https://www.youtube.com',
    );
  } catch {
    // Ignore cross-origin race conditions before iframe loads
  }
}

/**
 * Sends a YouTube IFrame Player API command via postMessage without reloading the stream.
 */
export function sendYouTubeCommand(
  iframe: HTMLIFrameElement | null | undefined,
  command: 'mute' | 'unMute' | 'playVideo' | 'pauseVideo' | 'seekTo' | 'setVolume',
  args: unknown[] = [],
): void {
  if (!iframe || !iframe.contentWindow) return;
  try {
    iframe.contentWindow.postMessage(
      JSON.stringify({
        event: 'command',
        func: command,
        args,
      }),
      'https://www.youtube.com',
    );
  } catch {
    // Ignore cross-origin race conditions before iframe loads
  }
}

/**
 * Sets YouTube IFrame playback volume (0–100) via postMessage.
 */
export function sendYouTubeVolume(
  iframe: HTMLIFrameElement | null | undefined,
  volume: number,
): void {
  const clamped = Math.max(0, Math.min(100, Math.round(volume)));
  sendYouTubeCommand(iframe, 'setVolume', [clamped]);
}

/**
 * Snaps a live YouTube embed forward to the real-time broadcast edge via postMessage.
 */
export function sendYouTubeSeekToLive(iframe: HTMLIFrameElement | null | undefined): void {
  sendYouTubeCommand(iframe, 'seekTo', [999999, true]);
}
