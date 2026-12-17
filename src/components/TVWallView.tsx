import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  ArrowUpLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GripVertical,
  Maximize2,
  Minimize2,
  Radio,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  NewsChannel,
  ResolvedLiveMap,
  ResolvedLiveState,
  WallPreset,
  WallScaleMode,
} from '../types/channel';
import {
  buildChannelLiveFallbackEmbedUrl,
  buildChannelStreamsTabUrl,
  buildDirectYouTubeUrl,
  buildResolvedVideoEmbedUrl,
  parseYouTubeSource,
  sendYouTubeCommand,
  sendYouTubeListening,
  sendYouTubeSeekToLive,
  sendYouTubeVolume,
} from '../utils/youtube';
import { useIsStandalonePWA } from '../utils/pwa';
import { ChannelAvatar } from './ChannelAvatar';

export const WALL_AUTO_PAGE_SIZE = 12;

const VIDEO_ASPECT = 16 / 9;
const MAX_FILL_CROP_SCALE = 1.18;
const HIBERNATION_GRACE_MS = 2500;

export interface TVWallController {
  applySoloAudioSync: (channelId: string | null) => void;
}

interface TVWallViewProps {
  visibleChannels: NewsChannel[];
  wallPreset: WallPreset;
  wallScaleMode: WallScaleMode;
  wallVolume: number;
  isPointerShielded: boolean;
  isWallFilterOpen?: boolean;
  wallPage: number;
  totalWallPages: number;
  onPageChange: (page: number) => void;
  resolvedMap: ResolvedLiveMap;
  soloAudioChannelId: string | null;
  onSoloAudioChange: (channelId: string | null) => void;
  maximizedChannelId: string | null;
  onMaximizedChange: (channelId: string | null) => void;
  isFullscreenWall: boolean;
  onExitFullscreen: () => void;
  onSelectAllWallChannels: () => void;
  onRetryChannel: (channelId: string) => void;
  onReorderWallChannels: (sourceId: string, targetId: string) => void;
  onPromoteToMainStage: (channelId: string) => void;
  syncLiveNonce: number;
  tileReloadNonces: Record<string, number>;
  controllerRef?: React.RefObject<TVWallController | null>;
}

interface SlotPlacement {
  gridColumn: string;
  gridRow: string;
  cellWidth: number;
  cellHeight: number;
}

interface ComputedWallLayout {
  gridStyle: CSSProperties;
  slots: SlotPlacement[];
  isPortraitScrollable: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function getStandardGridDimensions(
  count: number,
  preset: WallPreset,
  isPortraitViewport: boolean,
): { cols: number; rows: number } {
  if (count <= 1) return { cols: 1, rows: 1 };
  if (count === 2) {
    return isPortraitViewport ? { cols: 1, rows: 2 } : { cols: 2, rows: 1 };
  }
  if (preset === '2x2') {
    return { cols: 2, rows: 2 };
  }
  if (preset === '3x3') {
    if (count <= 4) return { cols: 2, rows: 2 };
    if (count <= 6) return isPortraitViewport ? { cols: 2, rows: 3 } : { cols: 3, rows: 2 };
    return { cols: 3, rows: 3 };
  }
  // Auto-Fit All (max 12 per page)
  if (count <= 4) return { cols: 2, rows: 2 };
  if (count <= 6) return isPortraitViewport ? { cols: 2, rows: 3 } : { cols: 3, rows: 2 };
  if (count <= 9) return { cols: 3, rows: 3 };
  return isPortraitViewport ? { cols: 3, rows: 4 } : { cols: 4, rows: 3 };
}

/**
 * Computes a single flat CSS Grid layout for all presets (2x2, 3x3, Focus 1+N, Auto-Fit All).
 * Every tile stays a direct child of the same grid container so preset switches,
 * drag-and-drop swaps, and Main Stage promotions NEVER reparent or reload YouTube iframes.
 */
function computeWallLayout(
  count: number,
  preset: WallPreset,
  containerWidth: number,
  containerHeight: number,
): ComputedWallLayout {
  const width = Math.max(1, containerWidth);
  const height = Math.max(1, containerHeight);
  const isPortraitViewport = width < 768 && height > width;

  if (count <= 1) {
    return {
      gridStyle: {
        gridTemplateColumns: 'minmax(0, 1fr)',
        gridTemplateRows: 'minmax(0, 1fr)',
      },
      slots: [
        {
          gridColumn: '1 / 2',
          gridRow: '1 / 2',
          cellWidth: width,
          cellHeight: height,
        },
      ],
      isPortraitScrollable: false,
    };
  }

  // Fluid Portrait Phone / Narrow Tablet Adaptation when > 4 tiles are visible:
  // Clean 16:9 scrollable rows (1 col < 480px, 2 cols 480-767px) instead of squished strips.
  if (isPortraitViewport && count > 4) {
    const cols = width < 480 ? 1 : 2;
    const cellWidth = Math.max(1, width / cols);
    const rowHeight = Math.max(135, Math.round(cellWidth * (9 / 16)));
    const rows = Math.ceil(count / cols);
    const slots: SlotPlacement[] = [];

    for (let idx = 0; idx < count; idx += 1) {
      const row = Math.floor(idx / cols) + 1;
      const col = (idx % cols) + 1;
      slots.push({
        gridColumn: `${col} / ${col + 1}`,
        gridRow: `${row} / ${row + 1}`,
        cellWidth,
        cellHeight: rowHeight,
      });
    }

    return {
      gridStyle: {
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, ${rowHeight}px)`,
      },
      slots,
      isPortraitScrollable: true,
    };
  }

  // Dynamic 1+N Focus Layout (Zero Top/Bottom Gaps + Zero Empty Black Cells)
  if (preset === 'focus') {
    const N = count - 1;
    const isMobile = width < 768;

    if (isMobile) {
      const secondaryRows = Math.ceil(N / 2);
      const stageHeight = clamp(
        Math.round(width * (9 / 16)),
        Math.round(height * 0.34),
        Math.round(height * 0.52),
      );
      const secRowHeight = Math.max(1, (height - stageHeight) / secondaryRows);
      const slots: SlotPlacement[] = [
        {
          gridColumn: '1 / 3',
          gridRow: '1 / 2',
          cellWidth: width,
          cellHeight: stageHeight,
        },
      ];

      for (let i = 1; i <= N; i += 1) {
        const secIdx = i - 1;
        const row = 2 + Math.floor(secIdx / 2);
        const col = (secIdx % 2) + 1;
        const spanBoth = i === N && N % 2 === 1;
        slots.push({
          gridColumn: spanBoth ? '1 / 3' : `${col} / ${col + 1}`,
          gridRow: `${row} / ${row + 1}`,
          cellWidth: spanBoth ? width : width / 2,
          cellHeight: secRowHeight,
        });
      }

      return {
        gridStyle: {
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gridTemplateRows: `${stageHeight}px repeat(${secondaryRows}, minmax(0, 1fr))`,
        },
        slots,
        isPortraitScrollable: false,
      };
    }

    // Desktop / Landscape Case A (N = 1..4): Main Stage + exact 16:9 Right Rail
    if (N <= 4) {
      const railWidth = clamp(
        Math.round((height / N) * VIDEO_ASPECT),
        Math.round(width * 0.2),
        Math.round(width * 0.44),
      );
      const mainWidth = Math.max(1, width - railWidth);
      const railCellHeight = Math.max(1, height / N);

      const slots: SlotPlacement[] = [
        {
          gridColumn: '1 / 2',
          gridRow: `1 / ${N + 1}`,
          cellWidth: mainWidth,
          cellHeight: height,
        },
      ];

      for (let i = 1; i <= N; i += 1) {
        slots.push({
          gridColumn: '2 / 3',
          gridRow: `${i} / ${i + 1}`,
          cellWidth: railWidth,
          cellHeight: railCellHeight,
        });
      }

      return {
        gridStyle: {
          gridTemplateColumns: `minmax(0, 1fr) ${railWidth}px`,
          gridTemplateRows: `repeat(${N}, minmax(0, 1fr))`,
        },
        slots,
        isPortraitScrollable: false,
      };
    }

    // Desktop / Landscape Case B (N = 5..11): L-Shape Control Room Wrap (Right Rail + Bottom Strip)
    // Guarantees (R - 1) + C === N for every N in 5..11 -> zero empty black cells.
    const C = Math.ceil((N + 1) / 2);
    const R = Math.max(2, N - C + 1);
    const rightRailCount = R - 1;
    const mainColCount = C - 1;

    const bottomHeight = clamp(
      Math.round((width / C) * (9 / 16)),
      Math.round(height * 0.18),
      Math.round(height * 0.34),
    );
    const mainHeight = Math.max(1, height - bottomHeight);
    const rightWidth = clamp(
      Math.round((mainHeight / rightRailCount) * VIDEO_ASPECT),
      Math.round(width * 0.18),
      Math.round(width * 0.34),
    );
    const mainWidth = Math.max(1, width - rightWidth);
    const rightCellHeight = Math.max(1, mainHeight / rightRailCount);
    const bottomLeftColWidth = Math.max(1, mainWidth / mainColCount);

    const slots: SlotPlacement[] = [
      {
        gridColumn: `1 / ${C}`,
        gridRow: `1 / ${R}`,
        cellWidth: mainWidth,
        cellHeight: mainHeight,
      },
    ];

    // Right rail tiles: column C, rows 1..(R - 1)
    for (let i = 1; i <= rightRailCount; i += 1) {
      slots.push({
        gridColumn: `${C} / ${C + 1}`,
        gridRow: `${i} / ${i + 1}`,
        cellWidth: rightWidth,
        cellHeight: rightCellHeight,
      });
    }

    // Bottom strip tiles: row R, columns 1..C (final tile spans to C + 1 as safety guard)
    for (let i = R; i <= N; i += 1) {
      const col = i - R + 1;
      const isLast = i === N;
      const colEnd = isLast ? C + 1 : col + 1;
      const cellW = isLast
        ? col === C
          ? rightWidth
          : (C - col) * bottomLeftColWidth + rightWidth
        : col < C
          ? bottomLeftColWidth
          : rightWidth;

      slots.push({
        gridColumn: `${col} / ${colEnd}`,
        gridRow: `${R} / ${R + 1}`,
        cellWidth: cellW,
        cellHeight: bottomHeight,
      });
    }

    return {
      gridStyle: {
        gridTemplateColumns: `repeat(${mainColCount}, minmax(0, 1fr)) ${rightWidth}px`,
        gridTemplateRows: `repeat(${rightRailCount}, minmax(0, 1fr)) ${bottomHeight}px`,
      },
      slots,
      isPortraitScrollable: false,
    };
  }

  // Standard 2x2, 3x3, or Auto-Fit All uniform grid
  const { cols, rows } = getStandardGridDimensions(count, preset, isPortraitViewport);
  const cellWidth = Math.max(1, width / cols);
  const cellHeight = Math.max(1, height / rows);
  const slots: SlotPlacement[] = [];

  for (let idx = 0; idx < count; idx += 1) {
    const row = Math.floor(idx / cols) + 1;
    const col = (idx % cols) + 1;
    slots.push({
      gridColumn: `${col} / ${col + 1}`,
      gridRow: `${row} / ${row + 1}`,
      cellWidth,
      cellHeight,
    });
  }

  return {
    gridStyle: {
      gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
      gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
    },
    slots,
    isPortraitScrollable: false,
  };
}

/**
 * Computes a gentle GPU-composited scale factor (capped at 1.18x) in Fill mode
 * to eliminate thin letterbox/pillarbox bars without cutting off broadcast ticker text
 * or triggering iframe layout reflows.
 */
function computeFillScale(
  scaleMode: WallScaleMode,
  cellWidth: number,
  cellHeight: number,
): number {
  if (scaleMode === 'fit' || cellWidth <= 0 || cellHeight <= 0) {
    return 1;
  }
  const cellAspect = cellWidth / cellHeight;
  const rawCoverRatio =
    cellAspect > VIDEO_ASPECT ? cellAspect / VIDEO_ASPECT : VIDEO_ASPECT / cellAspect;

  if (rawCoverRatio <= 1.008) {
    return 1;
  }

  const clamped = Math.min(Math.max(rawCoverRatio, 1.02), MAX_FILL_CROP_SCALE);
  return Math.round(clamped * 1000) / 1000;
}

interface TVWallTileProps {
  channel: NewsChannel;
  visualIndex: number;
  gridColumn: string;
  gridRow: string;
  fillScale: number;
  isFocusMode: boolean;
  wallVolume: number;
  resolved?: ResolvedLiveState;
  isSoloAudio: boolean;
  isMaximized: boolean;
  isBeingDragged: boolean;
  isDropTarget: boolean;
  isDragging: boolean;
  isPortraitScrollable: boolean;
  isFullscreenWall: boolean;
  reloadNonce: number;
  onRegisterIframe: (channelId: string, el: HTMLIFrameElement | null) => void;
  onSoloAudioClick: (channelId: string) => void;
  onToggleMaximize: (channelId: string) => void;
  onPromoteToMainStage: (channelId: string) => void;
  onRetryChannel: (channelId: string) => void;
  onTouchRevealTile: (tileEl: HTMLDivElement) => void;
  onDragStart: (e: React.DragEvent, channelId: string) => void;
  onDragOver: (e: React.DragEvent, channelId: string) => void;
  onDragLeave: (e: React.DragEvent, channelId: string) => void;
  onDrop: (e: React.DragEvent, channelId: string) => void;
  onDragEnd: () => void;
}

const TVWallTile = memo(function TVWallTile({
  channel,
  visualIndex,
  gridColumn,
  gridRow,
  fillScale,
  isFocusMode,
  wallVolume,
  resolved,
  isSoloAudio,
  isMaximized,
  isBeingDragged,
  isDropTarget,
  isDragging,
  isPortraitScrollable,
  isFullscreenWall,
  reloadNonce,
  onRegisterIframe,
  onSoloAudioClick,
  onToggleMaximize,
  onPromoteToMainStage,
  onRetryChannel,
  onTouchRevealTile,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}: TVWallTileProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const isSoloAudioRef = useRef(isSoloAudio);
  const wallVolumeRef = useRef(wallVolume);
  const unmuteRetryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    isSoloAudioRef.current = isSoloAudio;
  }, [isSoloAudio]);

  useEffect(() => {
    wallVolumeRef.current = wallVolume;
  }, [wallVolume]);

  useEffect(() => {
    return () => {
      if (unmuteRetryTimerRef.current !== null) {
        window.clearTimeout(unmuteRetryTimerRef.current);
      }
    };
  }, []);

  const slotNumber = visualIndex + 1;
  const isFocusMainStage = isFocusMode && visualIndex === 0 && !isMaximized;
  const isFocusSecondary = isFocusMode && visualIndex > 0 && !isMaximized;

  const parsedSource = useMemo(
    () => parseYouTubeSource(channel.sourceInput),
    [channel.sourceInput],
  );
  const needsServerResolve = parsedSource.kind === 'channel' || parsedSource.kind === 'handle';

  const activeVideoId =
    parsedSource.kind === 'video'
      ? parsedSource.id
      : (resolved?.status === 'live' || resolved?.status === 'loading') && resolved.videoId
        ? resolved.videoId
        : null;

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
  const hasActiveStream = Boolean(activeVideoId || isFallbackLive);
  const effectiveSoloAudio = isSoloAudio && !isOffline && !isEmbedBlocked && hasActiveStream;

  const viewerCount = resolved?.viewersText || null;
  const displayTitle = resolved?.title || channel.defaultHeadline;

  const embedUrl = useMemo(() => {
    if (activeVideoId && !isEmbedBlocked) {
      return buildResolvedVideoEmbedUrl(activeVideoId);
    }
    if (isFallbackLive) {
      return buildChannelLiveFallbackEmbedUrl(parsedSource.id);
    }
    return null;
  }, [activeVideoId, isEmbedBlocked, isFallbackLive, parsedSource.id]);
  const directUrl = useMemo(
    () => buildDirectYouTubeUrl(channel.sourceInput, activeVideoId),
    [channel.sourceInput, activeVideoId],
  );
  const streamsTabUrl = useMemo(
    () => buildChannelStreamsTabUrl(channel.sourceInput),
    [channel.sourceInput],
  );

  const handleIframeRef = useCallback(
    (el: HTMLIFrameElement | null) => {
      iframeRef.current = el;
      onRegisterIframe(channel.id, el);
    },
    [channel.id, onRegisterIframe],
  );

  // Eliminate late-loading iframe Solo Audio & volume desync:
  // Send listening handshake on load, then enforce unMute + setVolume + playVideo with 450ms retry.
  const handleIframeLoad = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    sendYouTubeListening(iframe);

    if (unmuteRetryTimerRef.current !== null) {
      window.clearTimeout(unmuteRetryTimerRef.current);
      unmuteRetryTimerRef.current = null;
    }

    if (isSoloAudioRef.current) {
      sendYouTubeCommand(iframe, 'unMute');
      sendYouTubeVolume(iframe, wallVolumeRef.current);
      sendYouTubeCommand(iframe, 'playVideo');
      unmuteRetryTimerRef.current = window.setTimeout(() => {
        if (isSoloAudioRef.current && iframeRef.current) {
          sendYouTubeListening(iframeRef.current);
          sendYouTubeCommand(iframeRef.current, 'unMute');
          sendYouTubeVolume(iframeRef.current, wallVolumeRef.current);
          sendYouTubeCommand(iframeRef.current, 'playVideo');
        }
        unmuteRetryTimerRef.current = null;
      }, 450);
    } else {
      sendYouTubeCommand(iframe, 'mute');
    }
  }, []);

  const handleOverlayDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('button, a')) return;
      if (isFocusSecondary) {
        onPromoteToMainStage(channel.id);
      } else {
        onToggleMaximize(channel.id);
      }
    },
    [channel.id, isFocusSecondary, onPromoteToMainStage, onToggleMaximize],
  );

  const placementStyle = useMemo<CSSProperties | undefined>(
    () => (isMaximized ? undefined : { gridColumn, gridRow }),
    [isMaximized, gridColumn, gridRow],
  );

  const iframeScaleStyle = useMemo<CSSProperties | undefined>(
    () => (fillScale > 1 ? { transform: `scale(${fillScale})` } : undefined),
    [fillScale],
  );

  const maximizedTilePositionClass = isMaximized
    ? isPortraitScrollable
      ? isFullscreenWall
        ? 'fixed inset-0 z-40 h-dvh w-screen'
        : 'fixed inset-x-0 bottom-0 top-[var(--header-h,64px)] z-40'
      : 'absolute inset-0 z-40 h-full w-full'
    : 'relative h-full w-full';

  return (
    <div
      style={placementStyle}
      onPointerDown={(e) => {
        if (e.pointerType === 'touch') {
          onTouchRevealTile(e.currentTarget);
        }
      }}
      onDragOver={(e) => onDragOver(e, channel.id)}
      onDragEnter={(e) => onDragOver(e, channel.id)}
      onDragLeave={(e) => onDragLeave(e, channel.id)}
      onDrop={(e) => onDrop(e, channel.id)}
      className={`wall-tile group overflow-hidden bg-black transition-opacity duration-150 ${
        isBeingDragged ? 'opacity-55' : 'opacity-100'
      } ${maximizedTilePositionClass}`}
    >
      {/* Tile Body: Loading | Offline | Embed Blocked | Live YouTube Embed */}
      {isLoading ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-black p-4 text-center">
          <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="sm" />
          <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/90 px-3 py-1">
            <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#f91880]" />
            <span className="text-sm font-bold text-white">{channel.name}</span>
          </div>
          <p className="text-[11px] font-medium text-[#8b949e]">Resolving live broadcast…</p>
        </div>
      ) : isOffline ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-black p-4 text-center">
          <div
            draggable={!isMaximized}
            onDragStart={(e) => onDragStart(e, channel.id)}
            onDragEnd={onDragEnd}
            className="inline-flex cursor-grab items-center gap-2 rounded-full border border-white/15 bg-[#0d0e11] px-3 py-1 active:cursor-grabbing"
            title="Drag to reorder slot"
          >
            <GripVertical className="h-3.5 w-3.5 text-[#8b949e]" aria-hidden="true" />
            {slotNumber <= 9 && (
              <span className="text-[11px] font-bold tabular-nums text-[#8b949e]">
                #{slotNumber}
              </span>
            )}
            <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="xs" />
            <span className="text-sm font-bold text-white">{channel.name}</span>
          </div>

          <div className="flex items-center gap-1.5 text-xs font-bold text-[#8b949e]">
            <Radio className="h-3.5 w-3.5 text-[#6e7681]" aria-hidden="true" />
            <span>Currently Offline</span>
          </div>

          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            {isFocusSecondary && (
              <button
                type="button"
                onClick={() => onPromoteToMainStage(channel.id)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#26292e] bg-[#0d0e11] px-2.5 text-xs font-bold text-white transition-colors hover:border-[#f91880] whitespace-nowrap"
                title="Swap into Main Stage"
              >
                <span>Main ↖</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onRetryChannel(channel.id)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#f91880] px-3 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Retry Now</span>
            </button>
            <a
              href={streamsTabUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#26292e] bg-[#0d0e11] px-3 text-xs font-medium text-white transition-colors hover:border-white/40 hover:bg-[#16181d] whitespace-nowrap"
            >
              <span>Open Channel Live Tab ↗</span>
            </a>
          </div>
        </div>
      ) : isEmbedBlocked ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-black p-4 text-center">
          <div
            draggable={!isMaximized}
            onDragStart={(e) => onDragStart(e, channel.id)}
            onDragEnd={onDragEnd}
            className="inline-flex max-w-full cursor-grab items-center gap-2 rounded-full border border-white/15 bg-[#0d0e11] px-3 py-1 active:cursor-grabbing"
            title="Drag to reorder slot"
          >
            <GripVertical className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" aria-hidden="true" />
            {slotNumber <= 9 && (
              <span className="shrink-0 text-[11px] font-bold tabular-nums text-[#8b949e]">
                #{slotNumber}
              </span>
            )}
            <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="xs" />
            <span className="truncate text-sm font-bold text-white">{channel.name}</span>
            {viewerCount && (
              <span className="shrink-0 whitespace-nowrap border-l border-white/20 pl-2 text-xs font-bold tabular-nums text-[#ff6bb0]">
                {viewerCount}
              </span>
            )}
          </div>

          <p className="line-clamp-2 max-w-xs text-xs font-bold text-white/90">{displayTitle}</p>

          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#8b949e]">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[#f91880]" aria-hidden="true" />
            <span>Broadcaster disabled external embedding</span>
          </div>

          <div className="mt-0.5 flex flex-wrap items-center justify-center gap-2">
            <a
              href={directUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#f91880] px-3.5 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap"
            >
              <span>Watch Live on YouTube ↗</span>
            </a>
            <button
              type="button"
              onClick={() => onRetryChannel(channel.id)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#26292e] bg-[#0d0e11] px-2.5 text-xs font-medium text-[#8b949e] transition-colors hover:border-white/40 hover:text-white whitespace-nowrap"
              title="Re-check stream"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>
        </div>
      ) : embedUrl ? (
        <iframe
          ref={handleIframeRef}
          key={`${embedUrl}::${reloadNonce}`}
          src={embedUrl}
          onLoad={handleIframeLoad}
          title={`${channel.name} TV Wall live feed`}
          style={iframeScaleStyle}
          className="h-full w-full origin-center border-0 pointer-events-none"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center bg-black p-4 text-center">
          <p className="text-sm font-bold text-white">{channel.name}</p>
          <p className="mt-1 text-xs font-medium text-[#8b949e]">
            Invalid YouTube URL / Channel ID
          </p>
        </div>
      )}

      {/* Active Solo Audio Glowing #f91880 Border Frame */}
      {effectiveSoloAudio && !isDropTarget && (
        <div
          className="solo-audio-glow pointer-events-none absolute inset-0 z-20"
          aria-hidden="true"
        />
      )}

      {/* Crisp #f91880 Drop Target Highlight while Dragging */}
      {isDropTarget && (
        <div
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-[#f91880]/15 ring-2 ring-inset ring-[#f91880] shadow-[inset_0_0_32px_rgba(249,24,128,0.4)]"
          aria-hidden="true"
        >
          <span className="rounded-full border border-[#f91880] bg-black/95 px-3.5 py-1.5 text-xs font-bold text-white shadow-lg">
            Drop to swap with #{slotNumber} {channel.name}
          </span>
        </div>
      )}

      {/* Sleek Floating Overlay Bar on Hover / Touch Reveal (auto-hides after 2s idle cursor) */}
      {!isOffline && !isLoading && !isEmbedBlocked && (
        <div
          onDoubleClick={handleOverlayDoubleClick}
          className={`wall-overlay absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-b from-black/95 via-black/80 to-transparent px-3 pb-6 pt-2.5 transition-opacity duration-150 ${
            isMaximized || isDragging
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }`}
        >
          {/* Left: Drag Grip (⋮⋮) + #1–#9 Badge + Glowing LIVE Dot + Channel Name */}
          <div
            draggable={!isMaximized}
            onDragStart={(e) => onDragStart(e, channel.id)}
            onDragEnd={onDragEnd}
            className={`inline-flex min-w-0 items-center gap-1.5 rounded-full border bg-black/90 px-2.5 py-1 ${
              effectiveSoloAudio ? 'border-[#f91880]/80' : 'border-white/15'
            } ${!isMaximized ? 'cursor-grab hover:border-white/35 active:cursor-grabbing' : ''}`}
            title={!isMaximized ? 'Drag handle (⋮⋮) to rearrange slot' : undefined}
          >
            {!isMaximized && (
              <span
                className="inline-flex shrink-0 items-center text-[#8b949e] hover:text-white"
                aria-label={`Drag ${channel.name} to reorder`}
              >
                <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}
            {slotNumber <= 9 && (
              <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-white/90">
                #{slotNumber}
              </span>
            )}
            {isFocusMainStage && (
              <span className="shrink-0 rounded bg-[#f91880]/20 px-1.5 py-0.5 text-[9px] font-extrabold tracking-wider text-[#ff6bb0]">
                MAIN
              </span>
            )}
            <span
              className="live-dot-glow h-2 w-2 shrink-0 rounded-full"
              aria-label="Live stream active"
            />
            <span className="truncate text-sm font-bold tracking-tight text-white">
              {channel.name}
            </span>
            {viewerCount && (
              <span className="hidden shrink-0 whitespace-nowrap border-l border-white/20 pl-2 text-xs font-bold tabular-nums text-[#ff6bb0] sm:inline">
                {viewerCount}
              </span>
            )}
          </div>

          {/* Right: Main ↖ (Focus secondary) + Solo Audio 🔊 + Maximize ⤢ + Open on YouTube Fallback */}
          <div className="flex shrink-0 items-center gap-1.5">
            {isFocusSecondary && (
              <button
                type="button"
                onClick={() => onPromoteToMainStage(channel.id)}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/20 bg-black/90 px-2.5 text-xs font-bold text-white transition-colors hover:border-[#f91880] hover:bg-[#f91880]/20 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#f91880]"
                title={`Swap ${channel.name} into Main Stage & solo audio (or double-click bar)`}
              >
                <ArrowUpLeft className="h-3.5 w-3.5 text-[#f91880]" aria-hidden="true" />
                <span>Main ↖</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onSoloAudioClick(channel.id)}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-bold transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#f91880] ${
                effectiveSoloAudio
                  ? 'bg-[#f91880] text-white shadow-[0_0_16px_rgba(249,24,128,0.55)]'
                  : 'border border-white/20 bg-black/90 text-white hover:border-[#f91880] hover:bg-black'
              }`}
              title={
                effectiveSoloAudio
                  ? `Mute ${channel.name}`
                  : `Solo Audio for ${channel.name}${slotNumber <= 9 ? ` (Key ${slotNumber})` : ''}`
              }
            >
              {effectiveSoloAudio ? (
                <>
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>Audio On</span>
                </>
              ) : (
                <>
                  <VolumeX className="h-3.5 w-3.5 text-[#8b949e]" />
                  <span className={isFocusSecondary ? 'hidden md:inline' : ''}>Solo Audio 🔊</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => onToggleMaximize(channel.id)}
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs font-bold transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#f91880] ${
                isMaximized
                  ? 'border-white bg-white text-black hover:bg-white/90'
                  : 'border-white/20 bg-black/90 text-white hover:border-white/50 hover:bg-black'
              }`}
              title={
                isMaximized
                  ? 'Restore TV Wall Grid (Esc / Space)'
                  : `Maximize ${channel.name} (Space)`
              }
            >
              {isMaximized ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  <span>Restore Grid</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  {!isFocusSecondary && <span className="hidden sm:inline">Maximize ⤢</span>}
                </>
              )}
            </button>

            <a
              href={directUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-black/90 text-[#8b949e] transition-colors hover:border-white/50 hover:text-white focus-visible:outline-2 focus-visible:outline-[#f91880]"
              title="Stream blocked? Open directly on YouTube"
              aria-label={`Open ${channel.name} directly on YouTube`}
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
});

export function TVWallView({
  visibleChannels,
  wallPreset,
  wallScaleMode,
  wallVolume,
  isPointerShielded: _isPointerShielded,
  isWallFilterOpen = false,
  wallPage,
  totalWallPages,
  onPageChange,
  resolvedMap,
  soloAudioChannelId,
  onSoloAudioChange,
  maximizedChannelId,
  onMaximizedChange,
  isFullscreenWall,
  onExitFullscreen,
  onSelectAllWallChannels,
  onRetryChannel,
  onReorderWallChannels,
  onPromoteToMainStage,
  syncLiveNonce,
  tileReloadNonces,
  controllerRef,
}: TVWallViewProps) {
  const isPWA = useIsStandalonePWA();
  const iframeMapRef = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const wallSectionRef = useRef<HTMLElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const lastHandledSyncNonceRef = useRef<number>(syncLiveNonce);

  const [draggedChannelId, setDraggedChannelId] = useState<string | null>(null);
  const [dragOverChannelId, setDragOverChannelId] = useState<string | null>(null);
  const isDragging = draggedChannelId !== null;

  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height:
      typeof window !== 'undefined'
        ? Math.max(320, window.innerHeight - (isFullscreenWall ? 0 : 64))
        : 720,
  }));

  // Frame-synced ResizeObserver (rAF-throttled, >= 2px threshold) for pixel-exact 1+N Focus & Fill ratios
  useEffect(() => {
    const el = wallSectionRef.current;
    if (!el) return;

    let rafId: number | null = null;
    const measureAndUpdate = (rawW: number, rawH: number) => {
      const nextW = Math.round(rawW);
      const nextH = Math.round(rawH);
      if (nextW <= 0 || nextH <= 0) return;
      setContainerSize((prev) =>
        Math.abs(prev.width - nextW) >= 2 || Math.abs(prev.height - nextH) >= 2
          ? { width: nextW, height: nextH }
          : prev,
      );
    };

    const initialRect = el.getBoundingClientRect();
    measureAndUpdate(initialRect.width, initialRect.height);

    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measureAndUpdate(width, height);
      });
    });

    observer.observe(el);
    return () => {
      observer.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [isFullscreenWall, visibleChannels.length]);

  // Keep mounted DOM array sorted stably by channel.id so swapping CSS grid placement
  // never moves DOM nodes or reloads/re-buffers active YouTube iframes.
  const mountedChannels = useMemo(
    () => [...visibleChannels].sort((a, b) => a.id.localeCompare(b.id)),
    [visibleChannels],
  );

  const visualIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    visibleChannels.forEach((ch, idx) => map.set(ch.id, idx));
    return map;
  }, [visibleChannels]);

  const wallLayout = useMemo(
    () =>
      computeWallLayout(
        visibleChannels.length,
        wallPreset,
        containerSize.width,
        containerSize.height,
      ),
    [visibleChannels.length, wallPreset, containerSize.width, containerSize.height],
  );

  const soloAudioRef = useRef(soloAudioChannelId);
  soloAudioRef.current = soloAudioChannelId;

  const wallVolumeRef = useRef(wallVolume);
  wallVolumeRef.current = wallVolume;

  const maximizedRef = useRef(maximizedChannelId);
  maximizedRef.current = maximizedChannelId;

  const isHibernatedRef = useRef(false);
  const pausedByMaximizeRef = useRef(false);
  const maximizePauseTimerRef = useRef<number | null>(null);

  // Zero-Re-Render 2.0s Idle Cursor, YouTube Hover Chrome & Fullscreen Controls Auto-Hide
  const idleTimerRef = useRef<number | null>(null);
  const idleEnteredAtRef = useRef<number>(0);
  const lastTimerResetRef = useRef<number>(0);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const isDraggingRef = useRef(isDragging);
  isDraggingRef.current = isDragging;
  const isWallFilterOpenRef = useRef(isWallFilterOpen);
  isWallFilterOpenRef.current = isWallFilterOpen;
  const hasVisibleChannels = visibleChannels.length > 0;

  const setIdleDataset = useCallback((idle: boolean) => {
    const section = wallSectionRef.current;
    if (!section) return;
    const nextVal = idle ? 'true' : 'false';
    if (section.dataset.pointerIdle !== nextVal) {
      section.dataset.pointerIdle = nextVal;
      if (idle) {
        idleEnteredAtRef.current = performance.now();
      }
    }
    if (idle) {
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement && section.contains(activeEl)) {
        activeEl.blur();
      }
      section.querySelectorAll('[data-touch-revealed="true"]').forEach((node) => {
        node.removeAttribute('data-touch-revealed');
      });
    }
  }, []);

  const scheduleIdleTimeout = useCallback(
    (forceReset = false) => {
      if (isDraggingRef.current || isWallFilterOpenRef.current) {
        if (idleTimerRef.current !== null) {
          window.clearTimeout(idleTimerRef.current);
          idleTimerRef.current = null;
        }
        return;
      }
      const now = performance.now();
      if (!forceReset && idleTimerRef.current !== null && now - lastTimerResetRef.current < 120) {
        return;
      }
      lastTimerResetRef.current = now;
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
      idleTimerRef.current = window.setTimeout(() => {
        idleTimerRef.current = null;
        if (isDraggingRef.current || isWallFilterOpenRef.current) return;
        setIdleDataset(true);
      }, 2000);
    },
    [setIdleDataset],
  );

  const wakePointer = useCallback(() => {
    const section = wallSectionRef.current;
    const wasIdle = section?.dataset.pointerIdle === 'true';
    setIdleDataset(false);
    scheduleIdleTimeout(wasIdle);
  }, [setIdleDataset, scheduleIdleTimeout]);

  useEffect(() => {
    const section = wallSectionRef.current;
    if (!section || !hasVisibleChannels) return;

    section.dataset.pointerIdle = 'false';
    scheduleIdleTimeout(true);

    const handlePointerEnter = (e: PointerEvent) => {
      lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
    };

    const handlePointerMove = (e: PointerEvent) => {
      const prev = lastPointerPosRef.current;
      const dx = prev ? Math.abs(e.clientX - prev.x) : 999;
      const dy = prev ? Math.abs(e.clientY - prev.y) : 999;
      lastPointerPosRef.current = { x: e.clientX, y: e.clientY };

      if (e.movementX === 0 && e.movementY === 0 && dx <= 2 && dy <= 2) {
        return;
      }

      if (
        section.dataset.pointerIdle === 'true' &&
        performance.now() - idleEnteredAtRef.current < 80
      ) {
        const movedEnough = prev
          ? dx > 6 || dy > 6
          : Math.abs(e.movementX) > 2 || Math.abs(e.movementY) > 2;
        if (!movedEnough) {
          return;
        }
      }

      wakePointer();
    };

    const handleActivity = () => {
      wakePointer();
    };

    const handleDocumentMouseLeave = () => {
      if (isDraggingRef.current || isWallFilterOpenRef.current) return;
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      setIdleDataset(true);
    };

    section.addEventListener('pointerenter', handlePointerEnter, { passive: true });
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handleActivity, { passive: true });
    window.addEventListener('wheel', handleActivity, { passive: true });
    window.addEventListener('touchstart', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity, { passive: true });
    document.addEventListener('mouseleave', handleDocumentMouseLeave);

    return () => {
      section.removeEventListener('pointerenter', handlePointerEnter);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handleActivity);
      window.removeEventListener('wheel', handleActivity);
      window.removeEventListener('touchstart', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      document.removeEventListener('mouseleave', handleDocumentMouseLeave);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [hasVisibleChannels, scheduleIdleTimeout, setIdleDataset, wakePointer]);

  useEffect(() => {
    if (isDragging || isWallFilterOpen) {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      setIdleDataset(false);
    } else {
      scheduleIdleTimeout(true);
    }
  }, [isDragging, isWallFilterOpen, setIdleDataset, scheduleIdleTimeout]);

  const handleTouchRevealTile = useCallback(
    (tileEl: HTMLDivElement) => {
      const section = wallSectionRef.current;
      if (section) {
        section.querySelectorAll('[data-touch-revealed="true"]').forEach((node) => {
          if (node !== tileEl) node.removeAttribute('data-touch-revealed');
        });
      }
      tileEl.setAttribute('data-touch-revealed', 'true');
      wakePointer();
    },
    [wakePointer],
  );

  // Imperative synchronous Solo Audio helper so keyboard hotkeys (1-9, M/0) execute inside the user gesture window
  const applySoloAudioSync = useCallback((targetChannelId: string | null) => {
    soloAudioRef.current = targetChannelId;
    iframeMapRef.current.forEach((iframe, chId) => {
      if (targetChannelId && chId === targetChannelId) {
        sendYouTubeListening(iframe);
        sendYouTubeCommand(iframe, 'unMute');
        sendYouTubeVolume(iframe, wallVolumeRef.current);
        sendYouTubeCommand(iframe, 'playVideo');
      } else {
        sendYouTubeCommand(iframe, 'mute');
      }
    });
  }, []);

  useEffect(() => {
    if (!controllerRef) return;
    controllerRef.current = { applySoloAudioSync };
    return () => {
      if (controllerRef.current?.applySoloAudioSync === applySoloAudioSync) {
        controllerRef.current = null;
      }
    };
  }, [controllerRef, applySoloAudioSync]);

  // Sync YouTube IFrame mute/unMute & volume whenever soloAudioChannelId or visibleChannels changes
  useEffect(() => {
    applySoloAudioSync(soloAudioChannelId);
  }, [soloAudioChannelId, visibleChannels, applySoloAudioSync]);

  // Live master volume slider sync for the active Solo Audio tile
  useEffect(() => {
    if (!soloAudioChannelId) return;
    const activeIframe = iframeMapRef.current.get(soloAudioChannelId);
    if (activeIframe) {
      sendYouTubeVolume(activeIframe, wallVolume);
    }
  }, [wallVolume, soloAudioChannelId]);

  // Pause hidden sibling decoders 300ms after maximizing a tile; resume + snap to live edge on restore
  useEffect(() => {
    if (maximizePauseTimerRef.current !== null) {
      window.clearTimeout(maximizePauseTimerRef.current);
      maximizePauseTimerRef.current = null;
    }

    if (maximizedChannelId) {
      maximizePauseTimerRef.current = window.setTimeout(() => {
        maximizePauseTimerRef.current = null;
        const maxId = maximizedRef.current;
        if (!maxId || isHibernatedRef.current) return;
        pausedByMaximizeRef.current = true;
        iframeMapRef.current.forEach((iframe, chId) => {
          if (chId === maxId) {
            sendYouTubeListening(iframe);
            sendYouTubeCommand(iframe, 'playVideo');
            if (soloAudioRef.current === chId) {
              sendYouTubeCommand(iframe, 'unMute');
              sendYouTubeVolume(iframe, wallVolumeRef.current);
            } else {
              sendYouTubeCommand(iframe, 'mute');
            }
          } else {
            sendYouTubeCommand(iframe, 'pauseVideo');
          }
        });
      }, 250);
    } else if (pausedByMaximizeRef.current) {
      pausedByMaximizeRef.current = false;
      if (!isHibernatedRef.current) {
        iframeMapRef.current.forEach((iframe, chId) => {
          sendYouTubeListening(iframe);
          sendYouTubeCommand(iframe, 'playVideo');
          sendYouTubeSeekToLive(iframe);
          if (soloAudioRef.current && chId === soloAudioRef.current) {
            sendYouTubeCommand(iframe, 'unMute');
            sendYouTubeVolume(iframe, wallVolumeRef.current);
          } else {
            sendYouTubeCommand(iframe, 'mute');
          }
        });
      }
    }

    return () => {
      if (maximizePauseTimerRef.current !== null) {
        window.clearTimeout(maximizePauseTimerRef.current);
        maximizePauseTimerRef.current = null;
      }
    };
  }, [maximizedChannelId, visibleChannels]);

  // Tab-Hidden GPU Hibernation: pause all YouTube decoders after a 2.5s hidden grace period,
  // and cleanly resume + snap to live edge + restore Solo Audio when returning to the tab.
  useEffect(() => {
    let hibernationTimer: number | null = null;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (hibernationTimer !== null) {
          window.clearTimeout(hibernationTimer);
        }
        hibernationTimer = window.setTimeout(() => {
          hibernationTimer = null;
          if (document.visibilityState !== 'hidden') return;
          isHibernatedRef.current = true;
          iframeMapRef.current.forEach((iframe) => {
            sendYouTubeCommand(iframe, 'pauseVideo');
          });
        }, HIBERNATION_GRACE_MS);
      } else if (document.visibilityState === 'visible') {
        if (hibernationTimer !== null) {
          window.clearTimeout(hibernationTimer);
          hibernationTimer = null;
        }
        if (isHibernatedRef.current) {
          isHibernatedRef.current = false;
          const maxId = maximizedRef.current;
          if (maxId) {
            pausedByMaximizeRef.current = true;
          }
          iframeMapRef.current.forEach((iframe, chId) => {
            if (maxId && chId !== maxId) return;
            sendYouTubeListening(iframe);
            sendYouTubeCommand(iframe, 'playVideo');
            sendYouTubeSeekToLive(iframe);
            if (soloAudioRef.current && chId === soloAudioRef.current) {
              sendYouTubeCommand(iframe, 'unMute');
              sendYouTubeVolume(iframe, wallVolumeRef.current);
            } else {
              sendYouTubeCommand(iframe, 'mute');
            }
          });
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (hibernationTimer !== null) {
        window.clearTimeout(hibernationTimer);
      }
    };
  }, []);

  // Snap all playing YouTube tiles forward to the real-time live edge when "Sync Live ↻" is clicked
  useEffect(() => {
    if (syncLiveNonce === lastHandledSyncNonceRef.current) return;
    lastHandledSyncNonceRef.current = syncLiveNonce;
    const maxId = maximizedRef.current;
    iframeMapRef.current.forEach((iframe, chId) => {
      if (maxId && chId !== maxId) return;
      sendYouTubeSeekToLive(iframe);
    });
  }, [syncLiveNonce]);

  useEffect(() => {
    const visibleIds = new Set(visibleChannels.map((c) => c.id));
    if (soloAudioChannelId && !visibleIds.has(soloAudioChannelId)) {
      onSoloAudioChange(null);
    }
    if (maximizedChannelId && !visibleIds.has(maximizedChannelId)) {
      onMaximizedChange(null);
    }
  }, [
    visibleChannels,
    soloAudioChannelId,
    maximizedChannelId,
    onSoloAudioChange,
    onMaximizedChange,
  ]);

  const handleRegisterIframe = useCallback(
    (channelId: string, el: HTMLIFrameElement | null) => {
      if (el) {
        iframeMapRef.current.set(channelId, el);
      } else {
        iframeMapRef.current.delete(channelId);
      }
    },
    [],
  );

  const handleSoloAudioClick = useCallback(
    (channelId: string) => {
      const nextId = soloAudioRef.current === channelId ? null : channelId;
      applySoloAudioSync(nextId);
      onSoloAudioChange(nextId);
    },
    [onSoloAudioChange, applySoloAudioSync],
  );

  const handleToggleMaximize = useCallback(
    (channelId: string) => {
      onMaximizedChange(maximizedRef.current === channelId ? null : channelId);
    },
    [onMaximizedChange],
  );

  const draggedRef = useRef(draggedChannelId);
  draggedRef.current = draggedChannelId;

  const dragOverRef = useRef(dragOverChannelId);
  dragOverRef.current = dragOverChannelId;

  const handleDragStart = useCallback((e: React.DragEvent, channelId: string) => {
    setDraggedChannelId(channelId);
    setDragOverChannelId(null);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', channelId);
    } catch {
      // Ignore synthetic drag data restrictions
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (draggedRef.current && draggedRef.current !== targetId && dragOverRef.current !== targetId) {
      setDragOverChannelId(targetId);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent, channelId: string) => {
    if (
      dragOverRef.current === channelId &&
      !e.currentTarget.contains(e.relatedTarget as Node | null)
    ) {
      setDragOverChannelId(null);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent, targetId: string) => {
      e.preventDefault();
      const sourceId = draggedRef.current || e.dataTransfer.getData('text/plain');
      if (sourceId && sourceId !== targetId) {
        onReorderWallChannels(sourceId, targetId);
      }
      setDraggedChannelId(null);
      setDragOverChannelId(null);
    },
    [onReorderWallChannels],
  );

  const handleDragEnd = useCallback(() => {
    setDraggedChannelId(null);
    setDragOverChannelId(null);
  }, []);

  const containerHeightClass = isFullscreenWall
    ? 'h-dvh w-screen'
    : 'h-[calc(100dvh-var(--header-h,64px))] w-full';

  if (visibleChannels.length === 0) {
    return (
      <section
        className={`${containerHeightClass} flex flex-col items-center justify-center bg-black px-6 text-center`}
      >
        <SlidersHorizontal className="mb-3 h-9 w-9 text-[#8b949e]" aria-hidden="true" />
        <h2 className="text-lg font-extrabold text-white">No channels selected for TV Wall</h2>
        <p className="mt-1.5 max-w-md text-xs font-medium text-[#8b949e]">
          Pick channels from the Channels selector in the top bar or load all saved streams at once.
        </p>
        <button
          type="button"
          onClick={onSelectAllWallChannels}
          className="mt-5 rounded-lg bg-[#f91880] px-4 py-2.5 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap"
        >
          Show All Saved Channels
        </button>
      </section>
    );
  }

  const pageStart = wallPage * WALL_AUTO_PAGE_SIZE + 1;
  const pageEnd = pageStart + visibleChannels.length - 1;
  const isPaginatedPreset = wallPreset === 'auto' || wallPreset === 'focus';
  const isFocusMode = wallPreset === 'focus' && visibleChannels.length >= 2;
  const isScrollableMode = wallLayout.isPortraitScrollable && !maximizedChannelId;

  return (
    <section
      ref={wallSectionRef}
      data-pointer-idle="false"
      data-pwa={isPWA ? 'true' : 'false'}
      className={`relative ${containerHeightClass} ${
        isScrollableMode ? 'touch-scroll overflow-y-auto overflow-x-hidden' : 'overflow-hidden'
      } bg-[#1f2428] select-none`}
      aria-label="TV Wall Live Broadcast Multiviewer"
    >
      {/* Floating Fullscreen Exit + Page Controls in Fullscreen Wall mode */}
      {isFullscreenWall && (
        <div className="wall-fullscreen-controls pointer-events-none fixed right-4 top-[max(0.75rem,env(safe-area-inset-top))] z-50 flex items-center gap-2 transition-opacity duration-200">
          {isPaginatedPreset && totalWallPages > 1 && (
            <div
              className="pointer-events-auto inline-flex items-center rounded-full border border-white/20 bg-black/90 p-0.5 text-xs font-bold text-white"
              title={`Page ${wallPage + 1}/${totalWallPages} · Channels ${pageStart}–${pageEnd} ([ / ])`}
            >
              <button
                type="button"
                onClick={() => onPageChange((wallPage - 1 + totalWallPages) % totalWallPages)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white"
                aria-label="Previous wall page"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-1.5 tabular-nums whitespace-nowrap">
                {wallPage + 1}/{totalWallPages}
              </span>
              <button
                type="button"
                onClick={() => onPageChange((wallPage + 1) % totalWallPages)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white"
                aria-label="Next wall page"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onExitFullscreen}
            className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/90 px-3.5 py-1.5 text-xs font-bold text-white transition-colors hover:border-[#f91880] hover:bg-black focus-visible:outline-2 focus-visible:outline-[#f91880] whitespace-nowrap"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>Exit Fullscreen · Esc</span>
          </button>
        </div>
      )}

      {/* Single Flat Edge-to-Edge Pitch-Black CSS Grid (zero DOM reparenting, zero iframe reloads) */}
      <div
        ref={gridContainerRef}
        style={wallLayout.gridStyle}
        className={`grid w-full gap-px bg-[#1f2428] ${
          wallLayout.isPortraitScrollable ? 'min-h-full' : 'h-full'
        }`}
      >
        {mountedChannels.map((channel) => {
          const visualIndex = visualIndexMap.get(channel.id) ?? 0;
          const slot = wallLayout.slots[visualIndex] ?? {
            gridColumn: '1 / 2',
            gridRow: '1 / 2',
            cellWidth: containerSize.width,
            cellHeight: containerSize.height,
          };
          const isMaximized = maximizedChannelId === channel.id;
          const fillScale = computeFillScale(
            wallScaleMode,
            isMaximized ? containerSize.width : slot.cellWidth,
            isMaximized ? containerSize.height : slot.cellHeight,
          );

          return (
            <TVWallTile
              key={channel.id}
              channel={channel}
              visualIndex={visualIndex}
              gridColumn={slot.gridColumn}
              gridRow={slot.gridRow}
              fillScale={fillScale}
              isFocusMode={isFocusMode}
              wallVolume={wallVolume}
              resolved={resolvedMap[channel.id]}
              isSoloAudio={soloAudioChannelId === channel.id}
              isMaximized={isMaximized}
              isBeingDragged={draggedChannelId === channel.id}
              isDropTarget={dragOverChannelId === channel.id && draggedChannelId !== channel.id}
              isDragging={isDragging}
              isPortraitScrollable={wallLayout.isPortraitScrollable}
              isFullscreenWall={isFullscreenWall}
              reloadNonce={tileReloadNonces[channel.id] ?? 0}
              onRegisterIframe={handleRegisterIframe}
              onSoloAudioClick={handleSoloAudioClick}
              onToggleMaximize={handleToggleMaximize}
              onPromoteToMainStage={onPromoteToMainStage}
              onRetryChannel={onRetryChannel}
              onTouchRevealTile={handleTouchRevealTile}
              onDragStart={handleDragStart}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onDragEnd={handleDragEnd}
            />
          );
        })}
      </div>
    </section>
  );
}
