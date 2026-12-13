import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DIST_DIR = path.resolve(__dirname, 'dist');
const HAS_DIST_BUILD = fs.existsSync(path.join(DIST_DIR, 'index.html'));
const IS_PROD =
  process.env.NODE_ENV === 'production' ||
  process.argv.includes('--prod') ||
  (Boolean(process.env.NODE_ENV) && process.env.NODE_ENV !== 'development' && HAS_DIST_BUILD);

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_ENTRIES = 500;
const FETCH_TIMEOUT_MS = 10_000;

const CHANNEL_ID_RE = /^UC[a-zA-Z0-9_-]{22}$/;
const HANDLE_RE = /^@[a-zA-Z0-9._-]{2,64}$/;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const YOUTUBE_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  Cookie: 'CONSENT=YES+cb; SOCS=CAI',
};

interface ResolvedLiveResponse {
  isLive: boolean;
  videoId: string | null;
  title: string | null;
  viewersText: string | null;
  embedBlocked?: boolean;
}

interface CacheEntry {
  data: ResolvedLiveResponse;
  expiresAt: number;
}

interface ChannelMetaResult {
  ok: boolean;
  channelId: string | null;
  handle: string | null;
  name: string | null;
  suggestedSource: string;
  defaultHeadline: string | null;
}

interface MetaCacheEntry {
  data: ChannelMetaResult;
  expiresAt: number;
}

const META_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_META_CACHE_ENTRIES = 300;
const SLUG_RE = /^[a-zA-Z0-9._-]{2,64}$/;

const resolveCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<ResolvedLiveResponse>>();
const channelMetaCache = new Map<string, MetaCacheEntry>();

/**
 * Extracts a balanced JSON object assigned after a marker like `ytInitialPlayerResponse = `
 * without brittle regex backtracking.
 */
function extractAssignedJson(html: string, markers: string[]): Record<string, unknown> | null {
  for (const marker of markers) {
    let searchFrom = 0;
    while (searchFrom < html.length) {
      const idx = html.indexOf(marker, searchFrom);
      if (idx === -1) break;

      const braceStart = html.indexOf('{', idx + marker.length);
      if (braceStart === -1 || braceStart - (idx + marker.length) > 32) {
        searchFrom = idx + marker.length;
        continue;
      }

      let depth = 0;
      let inString = false;
      let escaped = false;
      let endIdx = -1;

      for (let i = braceStart; i < html.length; i += 1) {
        const ch = html[i];
        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inString = false;
          }
          continue;
        }

        if (ch === '"') {
          inString = true;
        } else if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }

      if (endIdx !== -1) {
        const jsonSlice = html.slice(braceStart, endIdx + 1);
        try {
          const parsed = JSON.parse(jsonSlice) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') {
            return parsed;
          }
        } catch {
          // Continue searching for another occurrence
        }
      }

      searchFrom = idx + marker.length;
    }
  }
  return null;
}

function getTextFromRuns(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  const obj = node as Record<string, unknown>;
  if (typeof obj.content === 'string' && obj.content.trim()) {
    return obj.content.trim();
  }
  if (typeof obj.simpleText === 'string' && obj.simpleText.trim()) {
    return obj.simpleText.trim();
  }
  if (Array.isArray(obj.runs)) {
    const joined = obj.runs
      .map((r) =>
        r && typeof r === 'object' && typeof (r as Record<string, unknown>).text === 'string'
          ? (r as Record<string, unknown>).text
          : '',
      )
      .join('')
      .trim();
    if (joined) return joined;
  }
  return null;
}

function parseNumericViewers(text: string | null): number {
  if (!text) return 0;
  const cleaned = text.replace(/,/g, '').trim();
  const compactMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*([KMB])\b/i);
  if (compactMatch) {
    const num = Number.parseFloat(compactMatch[1]);
    const suffix = compactMatch[2].toUpperCase();
    if (suffix === 'K') return Math.round(num * 1_000);
    if (suffix === 'M') return Math.round(num * 1_000_000);
    if (suffix === 'B') return Math.round(num * 1_000_000_000);
  }
  const intMatch = cleaned.match(/(\d+)/);
  return intMatch ? Number.parseInt(intMatch[1], 10) : 0;
}

function formatCompactViewers(rawText: string | null): string | null {
  if (!rawText) return null;
  const num = parseNumericViewers(rawText);
  if (num <= 0) return null;
  if (num >= 1_000_000) {
    return `+${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (num >= 1_000) {
    return `+${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return `+${num.toLocaleString('en-US')}`;
}

interface PrimaryWatchInfo {
  videoId: string | null;
  title: string | null;
  isLive: boolean;
  isUpcomingOrWaiting: boolean;
  viewersText: string | null;
}

function extractPrimaryWatchInfo(initialData: Record<string, unknown> | null): PrimaryWatchInfo {
  const empty: PrimaryWatchInfo = {
    videoId: null,
    title: null,
    isLive: false,
    isUpcomingOrWaiting: false,
    viewersText: null,
  };
  if (!initialData) return empty;

  let videoId: string | null = null;

  // Read currentVideoEndpoint from ytInitialData (always populated on /live watch pages)
  const cve = initialData.currentVideoEndpoint as Record<string, unknown> | undefined;
  const watchEndpoint = cve?.watchEndpoint as Record<string, unknown> | undefined;
  if (typeof watchEndpoint?.videoId === 'string' && VIDEO_ID_RE.test(watchEndpoint.videoId)) {
    videoId = watchEndpoint.videoId;
  } else {
    const webMeta = (cve?.commandMetadata as Record<string, unknown> | undefined)
      ?.webCommandMetadata as Record<string, unknown> | undefined;
    const urlStr = typeof webMeta?.url === 'string' ? webMeta.url : '';
    const match = urlStr.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
    if (match) videoId = match[1];
  }

  let title: string | null = null;
  let isLive = false;
  let isUpcomingOrWaiting = false;
  let viewersText: string | null = null;

  const stack: unknown[] = [initialData];
  let visited = 0;

  while (stack.length > 0 && visited < 6000) {
    const current = stack.pop();
    visited += 1;
    if (!current || typeof current !== 'object') continue;

    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }

    const obj = current as Record<string, unknown>;

    if (obj.videoPrimaryInfoRenderer && typeof obj.videoPrimaryInfoRenderer === 'object') {
      const pir = obj.videoPrimaryInfoRenderer as Record<string, unknown>;
      const t = getTextFromRuns(pir.title);
      if (t) title = t;

      const vc = pir.viewCount as Record<string, unknown> | undefined;
      const vcr = vc?.videoViewCountRenderer as Record<string, unknown> | undefined;
      if (vcr) {
        if (vcr.isLive === true) {
          isLive = true;
        }
        const rawViewStr =
          getTextFromRuns(vcr.viewCount) ||
          getTextFromRuns(vcr.shortViewCount) ||
          (typeof vcr.originalViewCount === 'string' ? vcr.originalViewCount : null);

        if (rawViewStr) {
          if (/\b(waiting|premieres|scheduled)\b/i.test(rawViewStr)) {
            isUpcomingOrWaiting = true;
          }
          if (/\bwatching\b/i.test(rawViewStr)) {
            isLive = true;
          }
          const formatted = formatCompactViewers(
            typeof vcr.originalViewCount === 'string' ? vcr.originalViewCount : rawViewStr,
          );
          if (formatted) viewersText = formatted;
        }
      }

      const dateText = getTextFromRuns(pir.dateText);
      if (dateText && /\b(scheduled for|premieres)\b/i.test(dateText)) {
        isUpcomingOrWaiting = true;
      }
      break;
    }

    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') {
        stack.push(value);
      }
    }
  }

  return { videoId, title, isLive, isUpcomingOrWaiting, viewersText };
}

function parseLivePageHtml(html: string): ResolvedLiveResponse | null {
  const playerResponse = extractAssignedJson(html, [
    'var ytInitialPlayerResponse = ',
    'window["ytInitialPlayerResponse"] = ',
    'ytInitialPlayerResponse = ',
  ]);
  const initialData = extractAssignedJson(html, [
    'var ytInitialData = ',
    'window["ytInitialData"] = ',
    'ytInitialData = ',
  ]);

  const videoDetails = (playerResponse?.videoDetails ?? null) as Record<string, unknown> | null;
  const playabilityStatus = (playerResponse?.playabilityStatus ?? null) as Record<string, unknown> | null;
  const microformat = (playerResponse?.microformat ?? null) as Record<string, unknown> | null;
  const playerMicroformat = (microformat?.playerMicroformatRenderer ?? null) as Record<string, unknown> | null;
  const liveBroadcastDetails = (playerMicroformat?.liveBroadcastDetails ?? null) as Record<string, unknown> | null;

  const watchInfo = extractPrimaryWatchInfo(initialData);

  const playerVideoId =
    typeof videoDetails?.videoId === 'string' && VIDEO_ID_RE.test(videoDetails.videoId)
      ? videoDetails.videoId
      : null;
  const resolvedVideoId = playerVideoId || watchInfo.videoId;

  const isOfflineOrUpcoming =
    videoDetails?.isUpcoming === true ||
    playabilityStatus?.status === 'LIVE_STREAM_OFFLINE' ||
    playabilityStatus?.status === 'UNPLAYABLE' ||
    playabilityStatus?.status === 'ERROR' ||
    watchInfo.isUpcomingOrWaiting ||
    Boolean(
      playabilityStatus?.liveStreamability &&
        (playabilityStatus.liveStreamability as Record<string, unknown>).liveStreamabilityRenderer &&
        (
          (playabilityStatus.liveStreamability as Record<string, unknown>)
            .liveStreamabilityRenderer as Record<string, unknown>
        ).offlineSlate,
    );

  // Note: On cloud/datacenter IPs YouTube sometimes returns playabilityStatus.status === 'LOGIN_REQUIRED'
  // while ytInitialData still faithfully exposes currentVideoEndpoint + videoViewCountRenderer.isLive = true.
  const isActivelyLive =
    videoDetails?.isLive === true ||
    liveBroadcastDetails?.isLiveNow === true ||
    watchInfo.isLive;

  if (resolvedVideoId && isActivelyLive && !isOfflineOrUpcoming) {
    const title =
      (typeof videoDetails?.title === 'string' && videoDetails.title.trim()) ||
      getTextFromRuns(playerMicroformat?.title) ||
      watchInfo.title ||
      null;

    const embedBlocked = playabilityStatus?.playableInEmbed === false;

    return {
      isLive: true,
      videoId: resolvedVideoId,
      title,
      viewersText: watchInfo.viewersText,
      embedBlocked,
    };
  }

  return null;
}

interface StreamCandidate {
  videoId: string;
  title: string;
  viewersText: string | null;
  viewersNumeric: number;
  score: number;
}

function scoreStreamCandidate(
  title: string,
  viewersNumeric: number,
  channelNameHint: string,
): number {
  let score = 0;

  if (/24\s*[x×/]\s*7/i.test(title)) {
    score += 100;
  }
  if (
    /\blive\s*(tv|news|stream|telecast|broadcast)\b/i.test(title) ||
    /\bnon[-\s]?stop\b/i.test(title)
  ) {
    score += 45;
  }

  if (channelNameHint) {
    const lowerTitle = title.toLowerCase();
    const lowerHint = channelNameHint.toLowerCase().trim();
    if (lowerHint && lowerTitle.includes(lowerHint)) {
      score += 55;
    } else {
      const tokens = lowerHint
        .split(/[\s\-_]+/)
        .filter((t) => t.length >= 3 && t !== 'news' && t !== 'live' && t !== 'tamil');
      if (tokens.some((token) => lowerTitle.includes(token))) {
        score += 40;
      }
    }
  }

  // Penalize hourly clips / bulletins unless marked as 24x7 stream
  if (
    !/24\s*[x×/]\s*7/i.test(title) &&
    /\b(headlines|morning news|afternoon news|evening news|night news|top \d+|bulletin|debate|shorts|am news|pm news)\b/i.test(
      title,
    )
  ) {
    score -= 35;
  }

  score += Math.min(30, Math.floor(Math.log10(Math.max(1, viewersNumeric)) * 6));

  return score;
}

function extractLockupStrings(node: unknown): string[] {
  const results: string[] = [];
  const stack: unknown[] = [node];
  let steps = 0;
  while (stack.length > 0 && steps < 400) {
    const cur = stack.pop();
    steps += 1;
    if (!cur || typeof cur !== 'object') continue;
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item);
      continue;
    }
    const obj = cur as Record<string, unknown>;
    if (typeof obj.content === 'string' && obj.content.trim()) {
      results.push(obj.content.trim());
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return results;
}

function parseStreamsPageHtml(
  html: string,
  channelNameHint: string,
  excludeVideoId?: string | null,
): ResolvedLiveResponse | null {
  const initialData = extractAssignedJson(html, [
    'var ytInitialData = ',
    'window["ytInitialData"] = ',
    'ytInitialData = ',
  ]);
  if (!initialData) return null;

  const candidates: StreamCandidate[] = [];
  const seenIds = new Set<string>();
  const stack: unknown[] = [initialData];
  let visited = 0;

  while (stack.length > 0 && visited < 20_000) {
    const current = stack.pop();
    visited += 1;
    if (!current || typeof current !== 'object') continue;

    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }

    const obj = current as Record<string, unknown>;

    // Schema A: Classic videoRenderer / gridVideoRenderer
    const videoRenderer = (obj.videoRenderer ?? obj.gridVideoRenderer ?? null) as Record<
      string,
      unknown
    > | null;

    if (videoRenderer && typeof videoRenderer === 'object') {
      const vid = typeof videoRenderer.videoId === 'string' ? videoRenderer.videoId : '';
      const hasUpcoming = Boolean(videoRenderer.upcomingEventData);

      if (VIDEO_ID_RE.test(vid) && !hasUpcoming && !seenIds.has(vid)) {
        const badges = Array.isArray(videoRenderer.badges) ? videoRenderer.badges : [];
        const hasLiveBadge = badges.some((badge) => {
          const mbr = (badge as Record<string, unknown>)?.metadataBadgeRenderer as
            | Record<string, unknown>
            | undefined;
          if (!mbr) return false;
          const style = typeof mbr.style === 'string' ? mbr.style : '';
          const label = typeof mbr.label === 'string' ? mbr.label.trim().toUpperCase() : '';
          return style === 'BADGE_STYLE_TYPE_LIVE_NOW' || label === 'LIVE';
        });

        const overlays = Array.isArray(videoRenderer.thumbnailOverlays)
          ? videoRenderer.thumbnailOverlays
          : [];
        const hasLiveOverlay = overlays.some((ov) => {
          const ts = (ov as Record<string, unknown>)?.thumbnailOverlayTimeStatusRenderer as
            | Record<string, unknown>
            | undefined;
          return ts?.style === 'LIVE';
        });

        if (hasLiveBadge || hasLiveOverlay) {
          seenIds.add(vid);
          const title = getTextFromRuns(videoRenderer.title) || '';
          const rawViewers =
            getTextFromRuns(videoRenderer.viewCountText) ||
            getTextFromRuns(videoRenderer.shortViewCountText);
          const viewersNumeric = parseNumericViewers(rawViewers);
          const viewersText = formatCompactViewers(rawViewers);

          candidates.push({
            videoId: vid,
            title,
            viewersText,
            viewersNumeric,
            score: scoreStreamCandidate(title, viewersNumeric, channelNameHint),
          });
        }
      }
    }

    // Schema B: Modern YouTube lockupViewModel inside richItemRenderer
    const lockup = obj.lockupViewModel as Record<string, unknown> | undefined;
    if (lockup && typeof lockup === 'object') {
      const vid = typeof lockup.contentId === 'string' ? lockup.contentId : '';
      if (VIDEO_ID_RE.test(vid) && !seenIds.has(vid)) {
        const contentImageStr = JSON.stringify(lockup.contentImage ?? '');
        const hasLiveBadge =
          contentImageStr.includes('THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE') ||
          contentImageStr.includes('"text":"LIVE"') ||
          contentImageStr.includes('BADGE_STYLE_TYPE_LIVE_NOW');

        if (hasLiveBadge) {
          const metaObj = lockup.metadata as Record<string, unknown> | undefined;
          const lockupMeta = metaObj?.lockupMetadataViewModel as Record<string, unknown> | undefined;
          const title = getTextFromRuns(lockupMeta?.title) || '';
          const allMetaStrings = extractLockupStrings(lockupMeta?.metadata);
          const isScheduled = allMetaStrings.some((s) =>
            /\b(scheduled|upcoming|premieres|waiting)\b/i.test(s),
          );

          if (!isScheduled) {
            seenIds.add(vid);
            const watchingStr =
              allMetaStrings.find((s) => /\bwatching\b/i.test(s)) || null;
            const viewersNumeric = parseNumericViewers(watchingStr);
            const viewersText = formatCompactViewers(watchingStr);

            candidates.push({
              videoId: vid,
              title,
              viewersText,
              viewersNumeric,
              score: scoreStreamCandidate(title, viewersNumeric, channelNameHint),
            });
          }
        }
      }
    }

    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') {
        stack.push(value);
      }
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.viewersNumeric - a.viewersNumeric;
  });

  // Prefer an alternative active live stream when the /live videoId had external embedding disabled
  const filtered = excludeVideoId
    ? candidates.filter((c) => c.videoId !== excludeVideoId)
    : candidates;
  if (filtered.length === 0) return null;

  const best = filtered[0];
  return {
    isLive: true,
    videoId: best.videoId,
    title: best.title || null,
    viewersText: best.viewersText,
    embedBlocked: false,
  };
}

async function fetchYouTubeHtml(targetUrl: string): Promise<string | null> {
  // Enforce strict YouTube HTTPS host allowlist
  const parsed = new URL(targetUrl);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'www.youtube.com') {
    throw new Error('Disallowed target host');
  }

  try {
    const response = await fetch(parsed.toString(), {
      method: 'GET',
      headers: YOUTUBE_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

async function resolveChannelLiveStream(
  channelId: string,
  channelNameHint: string,
): Promise<ResolvedLiveResponse> {
  const isHandle = channelId.startsWith('@');
  const primaryUrl = isHandle
    ? `https://www.youtube.com/${channelId}/live`
    : `https://www.youtube.com/channel/${channelId}/live`;
  const fallbackUrl = isHandle
    ? `https://www.youtube.com/${channelId}/streams`
    : `https://www.youtube.com/channel/${channelId}/streams`;

  // Step 1: Try /live first
  let embedBlockedCandidate: ResolvedLiveResponse | null = null;
  const liveHtml = await fetchYouTubeHtml(primaryUrl);
  if (liveHtml) {
    const liveResult = parseLivePageHtml(liveHtml);
    if (liveResult?.isLive && liveResult.videoId) {
      if (liveResult.embedBlocked) {
        // Hold blocked candidate and inspect /streams for an embeddable 24x7 stream
        embedBlockedCandidate = liveResult;
      } else {
        return {
          isLive: true,
          videoId: liveResult.videoId,
          title: liveResult.title,
          viewersText: liveResult.viewersText,
          embedBlocked: false,
        };
      }
    }
  }

  // Step 2: Fallback to /streams when /live is offline, scheduled, or embed-blocked
  const streamsHtml = await fetchYouTubeHtml(fallbackUrl);
  if (streamsHtml) {
    const streamsResult = parseStreamsPageHtml(
      streamsHtml,
      channelNameHint,
      embedBlockedCandidate?.videoId,
    );
    if (streamsResult?.isLive && streamsResult.videoId) {
      return streamsResult;
    }
  }

  if (embedBlockedCandidate) {
    return {
      isLive: true,
      videoId: embedBlockedCandidate.videoId,
      title: embedBlockedCandidate.title,
      viewersText: embedBlockedCandidate.viewersText,
      embedBlocked: true,
    };
  }

  return {
    isLive: false,
    videoId: null,
    title: null,
    viewersText: null,
    embedBlocked: false,
  };
}

function setCachedResult(cacheKey: string, data: ResolvedLiveResponse): void {
  if (resolveCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = resolveCache.keys().next().value;
    if (oldestKey) resolveCache.delete(oldestKey);
  }
  resolveCache.set(cacheKey, {
    data,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

function setCachedMeta(cacheKey: string, data: ChannelMetaResult): void {
  if (channelMetaCache.size >= MAX_META_CACHE_ENTRIES) {
    const oldestKey = channelMetaCache.keys().next().value;
    if (oldestKey) channelMetaCache.delete(oldestKey);
  }
  channelMetaCache.set(cacheKey, {
    data,
    expiresAt: Date.now() + META_CACHE_TTL_MS,
  });
}

async function resolveSingleWithCache(
  rawChannelId: string,
  rawChannelName: string,
  bypassCache: boolean,
): Promise<ResolvedLiveResponse> {
  const cacheKey = rawChannelId.startsWith('@') ? rawChannelId.toLowerCase() : rawChannelId;
  const now = Date.now();

  if (!bypassCache) {
    const cached = resolveCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    const pending = inFlightRequests.get(cacheKey);
    if (pending) {
      return pending;
    }
  }

  const requestPromise: Promise<ResolvedLiveResponse> = resolveChannelLiveStream(
    rawChannelId,
    rawChannelName,
  )
    .then((result) => {
      setCachedResult(cacheKey, result);
      return result;
    })
    .finally(() => {
      if (inFlightRequests.get(cacheKey) === requestPromise) {
        inFlightRequests.delete(cacheKey);
      }
    });

  if (!bypassCache) {
    inFlightRequests.set(cacheKey, requestPromise);
  }

  return requestPromise;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function cleanYouTubeTitle(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = decodeHtmlEntities(raw)
    .replace(/\s*-\s*YouTube\s*$/i, '')
    .trim();
  return cleaned || null;
}

function extractHandleFromUrlOrPath(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/\/(@[a-zA-Z0-9._-]{2,64})(?:[/?#]|$)/);
  if (match && HANDLE_RE.test(match[1])) return match[1];
  if (HANDLE_RE.test(raw.trim())) return raw.trim();
  return null;
}

type ParsedMetaInput =
  | { kind: 'video'; id: string; targetUrl: string }
  | { kind: 'channel'; id: string; targetUrl: string }
  | { kind: 'handle'; id: string; targetUrl: string }
  | { kind: 'legacy_path'; prefix: 'c' | 'user'; slug: string; targetUrl: string }
  | null;

function parseChannelMetaInput(rawInput: string): ParsedMetaInput {
  const trimmed = rawInput.trim().slice(0, 300);
  if (!trimmed) return null;

  if (CHANNEL_ID_RE.test(trimmed)) {
    return {
      kind: 'channel',
      id: trimmed,
      targetUrl: `https://www.youtube.com/channel/${trimmed}`,
    };
  }

  if (HANDLE_RE.test(trimmed)) {
    return {
      kind: 'handle',
      id: trimmed,
      targetUrl: `https://www.youtube.com/${trimmed}`,
    };
  }

  if (VIDEO_ID_RE.test(trimmed)) {
    return {
      kind: 'video',
      id: trimmed,
      targetUrl: `https://www.youtube.com/watch?v=${trimmed}`,
    };
  }

  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    parsedUrl = null;
  }

  if (parsedUrl) {
    const host = parsedUrl.hostname.replace(/^www\./, '').toLowerCase();
    const isYouTube =
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'youtu.be' ||
      host === 'youtube-nocookie.com';

    if (isYouTube) {
      const vParam = parsedUrl.searchParams.get('v');
      if (vParam && VIDEO_ID_RE.test(vParam)) {
        return {
          kind: 'video',
          id: vParam,
          targetUrl: `https://www.youtube.com/watch?v=${vParam}`,
        };
      }

      const channelParam = parsedUrl.searchParams.get('channel');
      if (channelParam && CHANNEL_ID_RE.test(channelParam)) {
        return {
          kind: 'channel',
          id: channelParam,
          targetUrl: `https://www.youtube.com/channel/${channelParam}`,
        };
      }

      const segments = parsedUrl.pathname.split('/').filter(Boolean);

      if (host === 'youtu.be' && segments[0] && VIDEO_ID_RE.test(segments[0])) {
        return {
          kind: 'video',
          id: segments[0],
          targetUrl: `https://www.youtube.com/watch?v=${segments[0]}`,
        };
      }

      if (
        (segments[0] === 'live' || segments[0] === 'embed' || segments[0] === 'shorts') &&
        segments[1] &&
        VIDEO_ID_RE.test(segments[1])
      ) {
        return {
          kind: 'video',
          id: segments[1],
          targetUrl: `https://www.youtube.com/watch?v=${segments[1]}`,
        };
      }

      if (segments[0] === 'channel' && segments[1] && CHANNEL_ID_RE.test(segments[1])) {
        return {
          kind: 'channel',
          id: segments[1],
          targetUrl: `https://www.youtube.com/channel/${segments[1]}`,
        };
      }

      if (segments[0] && HANDLE_RE.test(segments[0])) {
        return {
          kind: 'handle',
          id: segments[0],
          targetUrl: `https://www.youtube.com/${segments[0]}`,
        };
      }

      if (
        (segments[0] === 'c' || segments[0] === 'user') &&
        segments[1] &&
        SLUG_RE.test(segments[1])
      ) {
        return {
          kind: 'legacy_path',
          prefix: segments[0],
          slug: segments[1],
          targetUrl: `https://www.youtube.com/${segments[0]}/${segments[1]}`,
        };
      }
    }
  }

  const embeddedChannelMatch = trimmed.match(/UC[a-zA-Z0-9_-]{22}/);
  if (embeddedChannelMatch) {
    return {
      kind: 'channel',
      id: embeddedChannelMatch[0],
      targetUrl: `https://www.youtube.com/channel/${embeddedChannelMatch[0]}`,
    };
  }

  return null;
}

function extractVideoOwnerFromInitialData(initialData: Record<string, unknown> | null): {
  channelId: string | null;
  handle: string | null;
  name: string | null;
} {
  if (!initialData) return { channelId: null, handle: null, name: null };

  const stack: unknown[] = [initialData];
  let visited = 0;

  while (stack.length > 0 && visited < 8000) {
    const cur = stack.pop();
    visited += 1;
    if (!cur || typeof cur !== 'object') continue;
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item);
      continue;
    }

    const obj = cur as Record<string, unknown>;
    if (obj.videoOwnerRenderer && typeof obj.videoOwnerRenderer === 'object') {
      const owner = obj.videoOwnerRenderer as Record<string, unknown>;
      const titleRuns = owner.title as Record<string, unknown> | undefined;
      const name = getTextFromRuns(titleRuns);
      let channelId: string | null = null;
      let handle: string | null = null;

      const nav = owner.navigationEndpoint as Record<string, unknown> | undefined;
      const browse = nav?.browseEndpoint as Record<string, unknown> | undefined;
      if (typeof browse?.browseId === 'string' && CHANNEL_ID_RE.test(browse.browseId)) {
        channelId = browse.browseId;
      }
      if (typeof browse?.canonicalBaseUrl === 'string') {
        handle = extractHandleFromUrlOrPath(browse.canonicalBaseUrl);
      }

      const webUrl = (
        (nav?.commandMetadata as Record<string, unknown> | undefined)?.webCommandMetadata as
          | Record<string, unknown>
          | undefined
      )?.url;
      if (!handle && typeof webUrl === 'string') {
        handle = extractHandleFromUrlOrPath(webUrl);
      }

      return { channelId, handle, name };
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') stack.push(val);
    }
  }

  return { channelId: null, handle: null, name: null };
}

function extractMetaFromHtml(html: string): {
  channelId: string | null;
  handle: string | null;
  name: string | null;
} {
  let channelId: string | null = null;
  let handle: string | null = null;
  let name: string | null = null;

  const initialData = extractAssignedJson(html, [
    'var ytInitialData = ',
    'window["ytInitialData"] = ',
    'ytInitialData = ',
  ]);

  const metaObj = (initialData?.metadata as Record<string, unknown> | undefined)
    ?.channelMetadataRenderer as Record<string, unknown> | undefined;

  if (metaObj) {
    if (typeof metaObj.externalId === 'string' && CHANNEL_ID_RE.test(metaObj.externalId)) {
      channelId = metaObj.externalId;
    }
    if (typeof metaObj.title === 'string' && metaObj.title.trim()) {
      name = cleanYouTubeTitle(metaObj.title);
    }
    if (typeof metaObj.vanityChannelUrl === 'string') {
      handle = extractHandleFromUrlOrPath(metaObj.vanityChannelUrl);
    }
    if (!handle && typeof metaObj.channelUrl === 'string') {
      handle = extractHandleFromUrlOrPath(metaObj.channelUrl);
    }
  }

  // Regex / HTML meta tag fallbacks
  if (!channelId) {
    const canonicalMatch = html.match(
      /<link[^>]+rel=["']canonical["'][^>]+href=["']https:\/\/www\.youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{22})["']/i,
    );
    if (canonicalMatch) channelId = canonicalMatch[1];
  }

  if (!channelId) {
    const extIdMatch = html.match(/"externalId"\s*:\s*"(UC[a-zA-Z0-9_-]{22})"/);
    if (extIdMatch) channelId = extIdMatch[1];
  }

  if (!channelId) {
    const browseMatch = html.match(/"browseId"\s*:\s*"(UC[a-zA-Z0-9_-]{22})"/);
    if (browseMatch) channelId = browseMatch[1];
  }

  if (!handle) {
    const canonicalBaseMatch = html.match(
      /"canonicalBaseUrl"\s*:\s*"\/(@[a-zA-Z0-9._-]{2,64})"/,
    );
    if (canonicalBaseMatch) handle = canonicalBaseMatch[1];
  }

  if (!handle) {
    const vanityMatch = html.match(
      /"vanityChannelUrl"\s*:\s*"https?:\/\/(?:www\.)?youtube\.com\/(@[a-zA-Z0-9._-]{2,64})"/i,
    );
    if (vanityMatch) handle = vanityMatch[1];
  }

  if (!name) {
    const ogTitleMatch =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    if (ogTitleMatch) name = cleanYouTubeTitle(ogTitleMatch[1]);
  }

  if (!name) {
    const titleTagMatch = html.match(/<title>([^<]+)<\/title>/i);
    if (titleTagMatch) name = cleanYouTubeTitle(titleTagMatch[1]);
  }

  return { channelId, handle, name };
}

async function resolveChannelMetadata(rawInput: string): Promise<ChannelMetaResult | null> {
  const parsed = parseChannelMetaInput(rawInput);
  if (!parsed) return null;

  const cacheKey = `${parsed.kind}:${parsed.kind === 'legacy_path' ? `${parsed.prefix}/${parsed.slug.toLowerCase()}` : parsed.kind === 'handle' ? parsed.id.toLowerCase() : parsed.id}`;
  const cached = channelMetaCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  let channelId: string | null = parsed.kind === 'channel' ? parsed.id : null;
  let handle: string | null = parsed.kind === 'handle' ? parsed.id : null;
  let name: string | null = null;
  let videoTitle: string | null = null;

  if (parsed.kind === 'video') {
    const watchHtml = await fetchYouTubeHtml(parsed.targetUrl);
    if (watchHtml) {
      const playerResponse = extractAssignedJson(watchHtml, [
        'var ytInitialPlayerResponse = ',
        'window["ytInitialPlayerResponse"] = ',
        'ytInitialPlayerResponse = ',
      ]);
      const initialData = extractAssignedJson(watchHtml, [
        'var ytInitialData = ',
        'window["ytInitialData"] = ',
        'ytInitialData = ',
      ]);

      const videoDetails = (playerResponse?.videoDetails ?? null) as Record<string, unknown> | null;
      const playerMicroformat = (
        (playerResponse?.microformat as Record<string, unknown> | undefined)
          ?.playerMicroformatRenderer ?? null
      ) as Record<string, unknown> | null;

      if (typeof videoDetails?.channelId === 'string' && CHANNEL_ID_RE.test(videoDetails.channelId)) {
        channelId = videoDetails.channelId;
      }
      if (typeof videoDetails?.author === 'string' && videoDetails.author.trim()) {
        name = cleanYouTubeTitle(videoDetails.author);
      }
      if (typeof videoDetails?.title === 'string' && videoDetails.title.trim()) {
        videoTitle = cleanYouTubeTitle(videoDetails.title);
      }
      if (typeof playerMicroformat?.ownerProfileUrl === 'string') {
        handle = extractHandleFromUrlOrPath(playerMicroformat.ownerProfileUrl);
      }
      if (!channelId && typeof playerMicroformat?.externalChannelId === 'string' && CHANNEL_ID_RE.test(playerMicroformat.externalChannelId)) {
        channelId = playerMicroformat.externalChannelId;
      }
      if (!name && typeof playerMicroformat?.ownerChannelName === 'string') {
        name = cleanYouTubeTitle(playerMicroformat.ownerChannelName);
      }

      const ownerFromData = extractVideoOwnerFromInitialData(initialData);
      if (!channelId && ownerFromData.channelId) channelId = ownerFromData.channelId;
      if (!handle && ownerFromData.handle) handle = ownerFromData.handle;
      if (!name && ownerFromData.name) name = cleanYouTubeTitle(ownerFromData.name);

      // If we got a UC channelId from the watch page but still miss @handle or clean name, fetch channel page
      if (channelId && (!handle || !name)) {
        const chHtml = await fetchYouTubeHtml(`https://www.youtube.com/channel/${channelId}`);
        if (chHtml) {
          const chMeta = extractMetaFromHtml(chHtml);
          if (!handle && chMeta.handle) handle = chMeta.handle;
          if (!name && chMeta.name) name = chMeta.name;
        }
      }
    }
  } else {
    const channelHtml = await fetchYouTubeHtml(parsed.targetUrl);
    if (channelHtml) {
      const meta = extractMetaFromHtml(channelHtml);
      if (meta.channelId) channelId = meta.channelId;
      if (meta.handle) handle = meta.handle;
      if (meta.name) name = meta.name;
    }

    // Fallback to /about if primary channel page didn't expose externalId or title
    if (!channelId || !name) {
      const aboutHtml = await fetchYouTubeHtml(`${parsed.targetUrl}/about`);
      if (aboutHtml) {
        const aboutMeta = extractMetaFromHtml(aboutHtml);
        if (!channelId && aboutMeta.channelId) channelId = aboutMeta.channelId;
        if (!handle && aboutMeta.handle) handle = aboutMeta.handle;
        if (!name && aboutMeta.name) name = aboutMeta.name;
      }
    }
  }

  if (!channelId && !name && !handle) {
    return null;
  }

  const suggestedSource = channelId || handle || rawInput.trim();
  const defaultHeadline =
    videoTitle || (name ? `${name} | Live News Broadcast` : null);

  const result: ChannelMetaResult = {
    ok: true,
    channelId,
    handle,
    name,
    suggestedSource,
    defaultHeadline,
  };

  setCachedMeta(cacheKey, result);
  return result;
}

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

    if (!CHANNEL_ID_RE.test(rawChannelId) && !HANDLE_RE.test(rawChannelId)) {
      res.status(400).json({
        error: 'Invalid channelId. Provide a 24-character UC... Channel ID or @handle.',
        isLive: false,
        videoId: null,
        title: null,
        viewersText: null,
        embedBlocked: false,
      });
      return;
    }

    try {
      const result = await resolveSingleWithCache(rawChannelId, rawChannelName, bypassCache);
      res.setHeader('Cache-Control', bypassCache ? 'no-store' : 'public, max-age=60');
      res.json(result);
    } catch {
      res.status(502).json({
        isLive: false,
        videoId: null,
        title: null,
        viewersText: null,
        embedBlocked: false,
      });
    }
  });

  // Single-Roundtrip Batch Live Resolver (shares cache & in-flight deduplication pool)
  app.post('/api/resolve-live-batch', async (req: Request, res: Response) => {
    const body = req.body as {
      items?: Array<{ channelId?: unknown; channelName?: unknown }>;
      refresh?: unknown;
    } | null;

    if (!body || !Array.isArray(body.items)) {
      res.status(400).json({ error: 'Expected JSON body with an "items" array.', results: {} });
      return;
    }

    const bypassCache = body.refresh === true || body.refresh === '1' || body.refresh === 'true';
    const validItems: Array<{ channelId: string; channelName: string }> = [];
    const seenRequested = new Set<string>();

    for (const entry of body.items.slice(0, 40)) {
      if (!entry || typeof entry !== 'object') continue;
      const chId = typeof entry.channelId === 'string' ? entry.channelId.trim() : '';
      if (!CHANNEL_ID_RE.test(chId) && !HANDLE_RE.test(chId)) continue;
      if (seenRequested.has(chId)) continue;
      seenRequested.add(chId);
      const chName =
        typeof entry.channelName === 'string' ? entry.channelName.trim().slice(0, 80) : '';
      validItems.push({ channelId: chId, channelName: chName });
    }

    const results: Record<string, ResolvedLiveResponse> = {};
    const BATCH_CONCURRENCY = 5;

    for (let i = 0; i < validItems.length; i += BATCH_CONCURRENCY) {
      const slice = validItems.slice(i, i + BATCH_CONCURRENCY);
      await Promise.all(
        slice.map(async (item) => {
          try {
            results[item.channelId] = await resolveSingleWithCache(
              item.channelId,
              item.channelName,
              bypassCache,
            );
          } catch {
            results[item.channelId] = {
              isLive: false,
              videoId: null,
              title: null,
              viewersText: null,
              embedBlocked: false,
            };
          }
        }),
      );
    }

    res.setHeader('Cache-Control', bypassCache ? 'no-store' : 'public, max-age=60');
    res.json({ results });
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
      const meta = await resolveChannelMetadata(rawInput);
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
