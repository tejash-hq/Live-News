import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  Radio,
  RefreshCw,
  ShieldAlert,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { NewsChannel, ResolvedLiveState } from '../types/channel';
import {
  buildChannelLiveFallbackEmbedUrl,
  buildChannelStreamsTabUrl,
  buildDirectYouTubeUrl,
  buildResolvedVideoEmbedUrl,
  parseYouTubeSource,
  sendYouTubeCommand,
  sendYouTubeListening,
} from '../utils/youtube';
import { ChannelAvatar } from './ChannelAvatar';

interface InlinePlayerCardProps {
  channel: NewsChannel;
  resolved?: ResolvedLiveState;
  onClose: () => void;
  onRetryResolve: () => void;
  onOpenInWall: (channelId: string) => void;
}

export const InlinePlayerCard = memo(function InlinePlayerCard({
  channel,
  resolved,
  onClose,
  onRetryResolve,
  onOpenInWall,
}: InlinePlayerCardProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [isMuted, setIsMuted] = useState(true);
  const isMutedRef = useRef(true);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  const parsedSource = useMemo(
    () => parseYouTubeSource(channel.sourceInput),
    [channel.sourceInput],
  );

  const needsServerResolve = parsedSource.kind === 'channel' || parsedSource.kind === 'handle';

  // Determine active 11-character videoId purely from direct source or Zero-API server resolver
  const activeVideoId = useMemo(() => {
    if (parsedSource.kind === 'video') return parsedSource.id;
    if ((resolved?.status === 'live' || resolved?.status === 'loading') && resolved.videoId) {
      return resolved.videoId;
    }
    return null;
  }, [parsedSource, resolved?.status, resolved?.videoId]);

  const isFallbackLive =
    parsedSource.kind === 'channel' && !activeVideoId && resolved?.status === 'fallback';

  const isLoading =
    needsServerResolve &&
    !activeVideoId &&
    !isFallbackLive &&
    (!resolved || resolved.status === 'idle' || resolved.status === 'loading');

  const isOffline =
    needsServerResolve && !activeVideoId && !isFallbackLive && resolved?.status === 'offline';
  const isEmbedBlocked = Boolean(activeVideoId && resolved?.embedBlocked);

  // Exact required embed format when live videoId is resolved or UC fallback live embed is active
  const embedUrl = useMemo(() => {
    if (activeVideoId && !isEmbedBlocked) {
      return buildResolvedVideoEmbedUrl(activeVideoId);
    }
    if (isFallbackLive) {
      return buildChannelLiveFallbackEmbedUrl(parsedSource.id);
    }
    return null;
  }, [activeVideoId, isEmbedBlocked, isFallbackLive, parsedSource.id]);

  const directYouTubeUrl = useMemo(
    () => buildDirectYouTubeUrl(channel.sourceInput, activeVideoId),
    [channel.sourceInput, activeVideoId],
  );

  const streamsTabUrl = useMemo(
    () => buildChannelStreamsTabUrl(channel.sourceInput),
    [channel.sourceInput],
  );

  const displayTitle = resolved?.title || channel.defaultHeadline;
  const formattedViewers = resolved?.viewersText || null;

  useEffect(() => {
    setIsMuted(true);
    isMutedRef.current = true;
  }, [channel.id, embedUrl]);

  const handleIframeLoad = () => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    sendYouTubeListening(iframe);
    if (!isMutedRef.current) {
      sendYouTubeCommand(iframe, 'unMute');
      sendYouTubeCommand(iframe, 'playVideo');
    } else {
      sendYouTubeCommand(iframe, 'mute');
    }
  };

  const handleToggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    isMutedRef.current = nextMuted;
    sendYouTubeListening(iframeRef.current);
    sendYouTubeCommand(iframeRef.current, nextMuted ? 'mute' : 'unMute');
    if (!nextMuted) {
      sendYouTubeCommand(iframeRef.current, 'playVideo');
    }
  };

  return (
    <div
      className="mt-3 overflow-hidden rounded-2xl border border-[#26292e] bg-[#0b0c0e] shadow-[0_16px_48px_rgba(0,0,0,0.85)] transition-opacity duration-200"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Dark Card Header Bar (matching Screenshot 2) */}
      <div className="flex items-center justify-between gap-3 border-b border-[#1f2428] bg-[#0d0e11] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="sm" />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-extrabold tracking-tight text-white sm:text-[15px]">
              {displayTitle}
            </h3>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-[#8b949e]">
              {isOffline ? (
                <span className="inline-flex items-center gap-1.5 font-bold text-[#8b949e]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#484f58]" aria-hidden="true" />
                  OFFLINE
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 font-bold text-white">
                  <span className="h-1.5 w-1.5 rounded-full live-dot-glow" aria-hidden="true" />
                  LIVE
                </span>
              )}
              <span aria-hidden="true">·</span>
              <span className="truncate font-medium">{channel.name}</span>
              {formattedViewers && !isOffline && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-bold tabular-nums text-white/90">
                    {formattedViewers} watching
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Right Action Icons: TV Wall, Pop-out to YouTube, Mute/Unmute, Close X */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onOpenInWall(channel.id)}
            className="hidden h-9 items-center rounded-lg px-2.5 text-xs font-medium text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-[#f91880] sm:inline-flex whitespace-nowrap shrink-0"
            title="Watch in TV Wall View"
          >
            TV Wall
          </button>

          <a
            href={directYouTubeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-[#f91880]"
            title="Pop-out / Open directly on YouTube"
            aria-label={`Open ${channel.name} directly on YouTube`}
          >
            <ExternalLink className="h-4 w-4" />
          </a>

          {embedUrl && !isOffline && !isEmbedBlocked && (
            <button
              type="button"
              onClick={handleToggleMute}
              className={`inline-flex h-9 items-center gap-1.5 rounded-full px-2.5 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-[#f91880] ${
                isMuted
                  ? 'bg-[#f91880]/15 text-[#f91880] hover:bg-[#f91880]/25'
                  : 'text-[#8b949e] hover:bg-white/10 hover:text-white'
              }`}
              title={isMuted ? 'Unmute stream' : 'Mute stream'}
              aria-label={isMuted ? `Unmute ${channel.name}` : `Mute ${channel.name}`}
            >
              {isMuted ? (
                <>
                  <VolumeX className="h-4 w-4" />
                  <span className="hidden sm:inline">Unmute</span>
                </>
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-[#f91880]"
            title="Close player"
            aria-label={`Close ${channel.name} player`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Fallback Notice Strip inside Player Header Area */}
      {!isEmbedBlocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1f2428] bg-black/70 px-4 py-2 text-xs font-medium text-[#8b949e]">
          <span className="inline-flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" aria-hidden="true" />
            <span>Stream blocked from embedding?</span>
          </span>
          <a
            href={directYouTubeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-white/90 underline decoration-white/30 underline-offset-4 transition-colors hover:text-[#f91880] hover:decoration-[#f91880] whitespace-nowrap shrink-0"
          >
            Open directly on YouTube ↗
          </a>
        </div>
      )}

      {/* 16:9 Video Stage */}
      <div className="relative aspect-video w-full bg-black">
        {isLoading ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
            <RefreshCw className="h-6 w-6 animate-spin text-[#f91880]" aria-hidden="true" />
            <p className="text-sm font-bold text-white">Finding active live stream…</p>
            <p className="text-xs font-medium text-[#8b949e]">
              Checking {channel.name} live &amp; streams channels
            </p>
          </div>
        ) : isOffline ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[#1f2428] bg-[#0d0e11]">
              <Radio className="h-5 w-5 text-[#8b949e]" aria-hidden="true" />
            </div>
            <div>
              <p className="text-base font-extrabold text-white">Currently Offline</p>
              <p className="mt-1 max-w-sm text-xs font-medium text-[#8b949e]">
                {channel.name} does not have an active YouTube live stream right now or only has a
                scheduled premiere.
              </p>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={onRetryResolve}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#f91880] px-4 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Retry Now</span>
              </button>
              <a
                href={streamsTabUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#26292e] bg-[#0d0e11] px-4 py-2 text-xs font-medium text-white transition-colors hover:border-white/40 hover:bg-[#16181d] whitespace-nowrap"
              >
                <span>Open Channel Live Tab ↗</span>
              </a>
            </div>
          </div>
        ) : isEmbedBlocked ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-6 text-center">
            <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="md" />
            <div className="max-w-md space-y-1.5">
              <div className="flex flex-wrap items-center justify-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#f91880]/60 bg-[#0d080c] px-2.5 py-0.5 text-[11px] font-bold text-white">
                  <span className="h-1.5 w-1.5 rounded-full live-dot-glow" aria-hidden="true" />
                  LIVE
                </span>
                {formattedViewers && (
                  <span className="rounded-full border border-[#26292e] bg-[#0d0e11] px-2.5 py-0.5 text-[11px] font-bold tabular-nums text-[#ff6bb0]">
                    {formattedViewers} watching
                  </span>
                )}
              </div>
              <p className="line-clamp-2 text-sm font-extrabold text-white">{displayTitle}</p>
              <p className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#8b949e]">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[#f91880]" aria-hidden="true" />
                <span>Broadcaster disabled external embedding</span>
              </p>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2.5">
              <a
                href={directYouTubeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#f91880] px-4 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap"
              >
                <span>Watch Live on YouTube ↗</span>
              </a>
              <button
                type="button"
                onClick={onRetryResolve}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#26292e] bg-[#0d0e11] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:border-white/40 hover:bg-[#16181d] whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Re-check</span>
              </button>
            </div>
          </div>
        ) : embedUrl ? (
          <iframe
            ref={iframeRef}
            key={embedUrl}
            src={embedUrl}
            onLoad={handleIframeLoad}
            title={`${channel.name} live stream`}
            className="h-full w-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-sm font-bold text-white">Invalid YouTube source configured</p>
            <p className="max-w-sm text-xs font-medium text-[#8b949e]">
              Edit this channel to paste a valid YouTube watch URL, /live/ URL, 11-character Video
              ID, 24-character UC Channel ID, or @handle.
            </p>
          </div>
        )}
      </div>
    </div>
  );
});
