import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Filter,
  Grid2x2,
  HelpCircle,
  LayoutList,
  Maximize,
  RefreshCw,
  SlidersHorizontal,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { ChannelAvatar } from './components/ChannelAvatar';
import { FeedView } from './components/FeedView';
import { ManageDrawer, type GroupActionResult } from './components/ManageDrawer';
import {
  TVWallView,
  WALL_AUTO_PAGE_SIZE,
  type TVWallController,
} from './components/TVWallView';
import { DEFAULT_CHANNELS, mergeMissingDefaultChannels } from './data/defaultChannels';
import {
  DEFAULT_CHANNEL_GROUPS,
  type CategoryFilter,
  type NewsChannel,
  type ResolvedLiveMap,
  type SavedWallPreset,
  type ViewMode,
  type WallPreset,
  type WallScaleMode,
} from './types/channel';
import {
  parseYouTubeSource,
  resolveLiveBatchViaServer,
  resolveLiveViaServer,
} from './utils/youtube';

const STORAGE_KEYS = {
  // Bumped to v3 with automatic migration/merge from v2/v1 so all 27 verified channels appear across browsers without losing custom edits
  channels: 'live_channels_roster_v3',
  legacyChannelsV2: 'live_channels_roster_v2',
  legacyChannelsV1: 'live_channels_roster_v1',
  channelGroups: 'live_channels_all_groups_v1',
  legacyCustomGroups: 'live_channels_custom_groups_v1',
  viewMode: 'live_channels_view_mode_v1',
  wallPreset: 'live_channels_wall_preset_v1',
  wallScaleMode: 'live_channels_wall_scale_v1',
  wallVolume: 'live_channels_wall_volume_v1',
  wallChannelIds: 'live_channels_wall_ids_v3',
  legacyWallChannelIdsV2: 'live_channels_wall_ids_v2',
  legacyWallChannelIdsV1: 'live_channels_wall_ids_v1',
  wallPresets: 'live_channels_wall_presets_v1',
  resolvedSessionCache: 'live_channels_resolved_cache_v1',
};

const STARTER_WALL_PRESETS: SavedWallPreset[] = [
  {
    id: 'starter-business-2x2',
    name: 'Business 2×2',
    channelIds: ['cnbc-tv18', 'bloomberg-television', 'et-now', 'ndtv-profit'],
    wallPreset: '2x2',
  },
  {
    id: 'starter-tamil-2x2',
    name: 'Tamil 2×2',
    channelIds: ['polimer-news', 'thanthi-tv', 'puthiyathalaimurai-tv', 'sun-news'],
    wallPreset: '2x2',
  },
  {
    id: 'starter-global-india-3x3',
    name: 'Global + India 3×3',
    channelIds: [
      'al-jazeera-english',
      'reuters',
      'sky-news',
      'wion',
      'cnbc-tv18',
      'bloomberg-television',
      'ndtv-24x7',
      'india-today',
      'polimer-news',
    ],
    wallPreset: '3x3',
  },
];

const MAX_GROUP_NAME_LEN = 28;
const MAX_BATCH_SIZE = 40;

const RESOLVE_CLIENT_TTL_MS = 5 * 60 * 1000; // Matches 5-minute server cache
const SILENT_ROTATION_CHECK_MS = 10 * 60 * 1000; // 10-minute silent live rotation check

function normalizeGroupName(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_GROUP_NAME_LEN);
}

function buildUnifiedChannelGroups(seedLists: unknown[], channelList: NewsChannel[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const pushIfValid = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const cleaned = normalizeGroupName(raw);
    const key = cleaned.toLowerCase();
    if (!cleaned || key === 'all' || seen.has(key)) return;
    seen.add(key);
    result.push(cleaned);
  };

  for (const list of seedLists) {
    if (Array.isArray(list)) {
      for (const item of list) pushIfValid(item);
    }
  }
  for (const ch of channelList) {
    pushIfValid(ch.category);
  }

  return result.length > 0 ? result : [...DEFAULT_CHANNEL_GROUPS];
}

function loadInitialChannelGroups(channelList: NewsChannel[]): string[] {
  const savedAll = readStorageJson<unknown>(STORAGE_KEYS.channelGroups, null);
  if (Array.isArray(savedAll) && savedAll.length > 0) {
    return buildUnifiedChannelGroups([savedAll], channelList);
  }
  // Seamless first-time migration from v2.2 customGroups + default groups + existing channel categories
  const legacyCustom = readStorageJson<unknown>(STORAGE_KEYS.legacyCustomGroups, []);
  return buildUnifiedChannelGroups([[...DEFAULT_CHANNEL_GROUPS], legacyCustom], channelList);
}

function readStorageJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const pendingStorageWrites = new Map<string, () => void>();
let flushListenerAttached = false;

function ensureFlushListener(): void {
  if (flushListenerAttached || typeof window === 'undefined') return;
  flushListenerAttached = true;
  const flushAll = () => {
    pendingStorageWrites.forEach((writeFn, storageKey) => {
      pendingStorageWrites.delete(storageKey);
      writeFn();
    });
  };
  window.addEventListener('pagehide', flushAll);
}

function useDebouncedStorageWrite(
  storageKind: 'local' | 'session',
  key: string,
  getValue: () => unknown,
  deps: readonly unknown[],
  delayMs = 150,
): void {
  const isFirstRenderRef = useRef(true);
  const getValueRef = useRef(getValue);
  getValueRef.current = getValue;

  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }

    ensureFlushListener();
    const compositeKey = `${storageKind}:${key}`;
    let timerId: number | null = null;
    let idleId: number | null = null;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    const commitWrite = () => {
      pendingStorageWrites.delete(compositeKey);
      try {
        const serialized = JSON.stringify(getValueRef.current());
        if (storageKind === 'session') {
          sessionStorage.setItem(key, serialized);
        } else {
          localStorage.setItem(key, serialized);
        }
      } catch {
        // Ignore storage quota or private browsing errors
      }
    };

    pendingStorageWrites.set(compositeKey, commitWrite);

    timerId = window.setTimeout(() => {
      timerId = null;
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(
          () => {
            idleId = null;
            commitWrite();
          },
          { timeout: 250 },
        );
      } else {
        commitWrite();
      }
    }, delayMs);

    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

function loadInitialWallPresets(): SavedWallPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.wallPresets);
    // Only seed starter presets on first visit when key has never been set;
    // preserve [] if the user explicitly deleted all presets.
    if (raw === null) {
      return STARTER_WALL_PRESETS;
    }
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SavedWallPreset[]) : [];
  } catch {
    return STARTER_WALL_PRESETS;
  }
}

function loadInitialChannels(): { channels: NewsChannel[]; newlyAddedIds: string[] } {
  const savedV3 = readStorageJson<NewsChannel[] | null>(STORAGE_KEYS.channels, null);
  if (Array.isArray(savedV3) && savedV3.length > 0) {
    const { merged, addedIds } = mergeMissingDefaultChannels(savedV3);
    return { channels: merged, newlyAddedIds: addedIds };
  }

  const savedV2 = readStorageJson<NewsChannel[] | null>(STORAGE_KEYS.legacyChannelsV2, null);
  if (Array.isArray(savedV2) && savedV2.length > 0) {
    const { merged, addedIds } = mergeMissingDefaultChannels(savedV2);
    return { channels: merged, newlyAddedIds: addedIds };
  }

  const savedV1 = readStorageJson<NewsChannel[] | null>(STORAGE_KEYS.legacyChannelsV1, null);
  if (Array.isArray(savedV1) && savedV1.length > 0) {
    const { merged, addedIds } = mergeMissingDefaultChannels(savedV1);
    return { channels: merged, newlyAddedIds: addedIds };
  }

  return { channels: DEFAULT_CHANNELS, newlyAddedIds: [] };
}

function loadInitialResolvedMap(channelList: NewsChannel[]): ResolvedLiveMap {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEYS.resolvedSessionCache);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};

    const validIds = new Set(channelList.map((c) => c.id));
    const hydrated: ResolvedLiveMap = {};

    for (const [chId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!validIds.has(chId) || !entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const status = obj.status;
      if (status !== 'live' && status !== 'fallback' && status !== 'offline') continue;
      const videoId = typeof obj.videoId === 'string' && obj.videoId ? obj.videoId : null;
      if (status === 'live' && !videoId) continue;

      hydrated[chId] = {
        status,
        videoId,
        title: typeof obj.title === 'string' ? obj.title : null,
        viewersText: typeof obj.viewersText === 'string' ? obj.viewersText : null,
        embedBlocked: Boolean(obj.embedBlocked),
        resolvedAt: typeof obj.resolvedAt === 'number' ? obj.resolvedAt : null,
      };
    }

    return hydrated;
  } catch {
    return {};
  }
}

export default function App() {
  const initialBootstrapRef = useRef<{ channels: NewsChannel[]; newlyAddedIds: string[] } | null>(
    null,
  );
  if (!initialBootstrapRef.current) {
    initialBootstrapRef.current = loadInitialChannels();
  }

  const [channels, setChannels] = useState<NewsChannel[]>(
    () => initialBootstrapRef.current!.channels,
  );

  const [channelGroups, setChannelGroups] = useState<string[]>(() =>
    loadInitialChannelGroups(initialBootstrapRef.current!.channels),
  );
  const previousGroupMapRef = useRef<Map<string, string>>(new Map());

  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const saved = readStorageJson<ViewMode>(STORAGE_KEYS.viewMode, 'feed');
    return saved === 'wall' ? 'wall' : 'feed';
  });

  const [wallPreset, setWallPreset] = useState<WallPreset>(() => {
    const saved = readStorageJson<WallPreset>(STORAGE_KEYS.wallPreset, '2x2');
    return saved === '2x2' || saved === '3x3' || saved === 'focus' || saved === 'auto'
      ? saved
      : '2x2';
  });

  const [wallScaleMode, setWallScaleMode] = useState<WallScaleMode>(() => {
    const saved = readStorageJson<WallScaleMode>(STORAGE_KEYS.wallScaleMode, 'fill');
    return saved === 'fit' ? 'fit' : 'fill';
  });

  const [wallVolume, setWallVolume] = useState<number>(() => {
    const saved = readStorageJson<unknown>(STORAGE_KEYS.wallVolume, 80);
    if (typeof saved === 'number' && Number.isFinite(saved)) {
      return Math.min(100, Math.max(0, Math.round(saved)));
    }
    return 80;
  });

  const [isAdjustingVolume, setIsAdjustingVolume] = useState(false);

  const [wallChannelIds, setWallChannelIds] = useState<string[]>(() => {
    const added = initialBootstrapRef.current!.newlyAddedIds;
    const savedV3 = readStorageJson<string[] | null>(STORAGE_KEYS.wallChannelIds, null);
    if (Array.isArray(savedV3)) {
      return Array.from(new Set([...savedV3, ...added]));
    }
    const savedV2 = readStorageJson<string[] | null>(STORAGE_KEYS.legacyWallChannelIdsV2, null);
    if (Array.isArray(savedV2)) {
      return Array.from(new Set([...savedV2, ...added]));
    }
    const savedV1 = readStorageJson<string[] | null>(STORAGE_KEYS.legacyWallChannelIdsV1, null);
    if (Array.isArray(savedV1)) {
      return Array.from(new Set([...savedV1, ...added]));
    }
    return initialBootstrapRef.current!.channels.map((c) => c.id);
  });

  // Server-side Zero-API Live Resolver state (hydrated from sessionStorage for 0ms first-paint)
  const [resolvedMap, setResolvedMap] = useState<ResolvedLiveMap>(() =>
    loadInitialResolvedMap(initialBootstrapRef.current!.channels),
  );
  const [isSyncingLive, setIsSyncingLive] = useState(false);
  const resolvedMapRef = useRef<ResolvedLiveMap>(resolvedMap);
  const resolvingIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    resolvedMapRef.current = resolvedMap;
  }, [resolvedMap]);

  useDebouncedStorageWrite(
    'session',
    STORAGE_KEYS.resolvedSessionCache,
    () => {
      const snapshot: ResolvedLiveMap = {};
      for (const [id, entry] of Object.entries(resolvedMapRef.current)) {
        if (
          entry &&
          (entry.status === 'live' || entry.status === 'fallback' || entry.status === 'offline')
        ) {
          snapshot[id] = entry;
        }
      }
      return snapshot;
    },
    [resolvedMap],
  );

  // Feed View state
  const [activeCategory, setActiveCategory] = useState<CategoryFilter>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedChannelId, setExpandedChannelId] = useState<string | null>(null);

  // TV Wall View state
  const [wallPage, setWallPage] = useState(0);
  const [soloAudioChannelId, setSoloAudioChannelId] = useState<string | null>(null);
  const [maximizedChannelId, setMaximizedChannelId] = useState<string | null>(null);
  const [isFullscreenWall, setIsFullscreenWall] = useState(false);
  const [wallFilterOpen, setWallFilterOpen] = useState(false);
  const [wallCategoryFilter, setWallCategoryFilter] = useState<string>('All');
  const [savedWallPresets, setSavedWallPresets] = useState<SavedWallPreset[]>(
    loadInitialWallPresets,
  );
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [syncLiveNonce, setSyncLiveNonce] = useState(0);
  const [tileReloadNonces, setTileReloadNonces] = useState<Record<string, number>>({});

  // Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);

  const wallFilterRef = useRef<HTMLDivElement | null>(null);
  const wallControllerRef = useRef<TVWallController | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(64);

  useEffect(() => {
    if (isFullscreenWall) return;
    const el = headerRef.current;
    if (!el) return;

    const updateHeight = () => {
      const measured = Math.round(el.getBoundingClientRect().height);
      if (measured > 0) {
        setHeaderHeight((prev) => (Math.abs(prev - measured) >= 1 ? measured : prev));
      }
    };

    updateHeight();
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(updateHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isFullscreenWall, viewMode]);

  // Release volume pointer shield cleanly on global pointerup/cancel
  useEffect(() => {
    if (!isAdjustingVolume) return;
    const stopAdjusting = () => setIsAdjustingVolume(false);
    window.addEventListener('pointerup', stopAdjusting);
    window.addEventListener('pointercancel', stopAdjusting);
    return () => {
      window.removeEventListener('pointerup', stopAdjusting);
      window.removeEventListener('pointercancel', stopAdjusting);
    };
  }, [isAdjustingVolume]);

  // Persist user preferences to localStorage (debounced 150ms + flushed on pagehide)
  useDebouncedStorageWrite('local', STORAGE_KEYS.channels, () => channels, [channels]);
  useDebouncedStorageWrite('local', STORAGE_KEYS.channelGroups, () => channelGroups, [channelGroups]);
  useDebouncedStorageWrite('local', STORAGE_KEYS.viewMode, () => viewMode, [viewMode]);
  useDebouncedStorageWrite('local', STORAGE_KEYS.wallPreset, () => wallPreset, [wallPreset]);
  useDebouncedStorageWrite('local', STORAGE_KEYS.wallScaleMode, () => wallScaleMode, [wallScaleMode]);
  useDebouncedStorageWrite('local', STORAGE_KEYS.wallVolume, () => wallVolume, [wallVolume]);
  useDebouncedStorageWrite('local', STORAGE_KEYS.wallChannelIds, () => wallChannelIds, [wallChannelIds]);
  useDebouncedStorageWrite('local', STORAGE_KEYS.wallPresets, () => savedWallPresets, [savedWallPresets]);

  /**
   * Resolves a list of channels via single-roundtrip `POST /api/resolve-live-batch`
   * (or `GET /api/resolve-live` for a single channel) and applies atomic state updates.
   * When `refresh` is true, bypasses the 5-minute server cache.
   * When `silent` is true, avoids loading flashes and only mutates state if stream data changed.
   */
  const resolveChannelsBatch = useCallback(
    async (
      targetChannels: NewsChannel[],
      options: { refresh?: boolean; showGlobalSpinner?: boolean; silent?: boolean } = {},
    ) => {
      const { refresh = false, showGlobalSpinner = false, silent = false } = options;
      const now = Date.now();

      const eligible = targetChannels.filter((ch) => {
        const parsed = parseYouTubeSource(ch.sourceInput);
        if (parsed.kind !== 'channel' && parsed.kind !== 'handle') return false;
        if (resolvingIdsRef.current.has(ch.id) && (!refresh || silent)) return false;
        if (!refresh) {
          const existing = resolvedMapRef.current[ch.id];
          if (
            existing &&
            existing.status !== 'idle' &&
            existing.resolvedAt &&
            now - existing.resolvedAt < RESOLVE_CLIENT_TTL_MS
          ) {
            return false;
          }
        }
        return true;
      });

      if (eligible.length === 0) return;

      if (showGlobalSpinner) setIsSyncingLive(true);

      if (silent) {
        for (const ch of eligible) {
          resolvingIdsRef.current.add(ch.id);
        }
      } else {
        // Mark channels as loading cleanly while preserving any active videoId
        setResolvedMap((prev) => {
          const next = { ...prev };
          for (const ch of eligible) {
            resolvingIdsRef.current.add(ch.id);
            const cur = prev[ch.id];
            next[ch.id] = {
              status: 'loading',
              videoId: cur?.videoId ?? null,
              title: cur?.title ?? null,
              viewersText: cur?.viewersText ?? null,
              embedBlocked: cur?.embedBlocked ?? false,
              resolvedAt: cur?.resolvedAt ?? null,
            };
          }
          return next;
        });
      }

      try {
        if (eligible.length === 1) {
          const ch = eligible[0];
          const parsed = parseYouTubeSource(ch.sourceInput);
          const result = await resolveLiveViaServer(parsed.id, ch.name, refresh);
          const nextStatus =
            result.isLive && result.videoId
              ? 'live'
              : result.resolverBlocked && parsed.kind === 'channel'
                ? 'fallback'
                : 'offline';
          const nextEmbedBlocked = Boolean(result.embedBlocked);

          setResolvedMap((prev) => {
            const cur = prev[ch.id];
            if (
              silent &&
              cur &&
              cur.status === nextStatus &&
              cur.videoId === result.videoId &&
              cur.title === result.title &&
              cur.viewersText === result.viewersText &&
              Boolean(cur.embedBlocked) === nextEmbedBlocked
            ) {
              return prev;
            }
            return {
              ...prev,
              [ch.id]: {
                status: nextStatus,
                videoId: result.videoId,
                title: result.title,
                viewersText: result.viewersText,
                embedBlocked: nextEmbedBlocked,
                resolvedAt: Date.now(),
              },
            };
          });
        } else {
          // Single-roundtrip batch resolution (chunked safely at MAX_BATCH_SIZE = 40)
          for (let i = 0; i < eligible.length; i += MAX_BATCH_SIZE) {
            const slice = eligible.slice(i, i + MAX_BATCH_SIZE);
            const parsedSlice = slice.map((ch) => parseYouTubeSource(ch.sourceInput));
            const batchItems = slice.map((ch, idx) => ({
              channelId: parsedSlice[idx].id,
              channelName: ch.name,
            }));

            const batchResponse = await resolveLiveBatchViaServer(batchItems, refresh);
            const resolvedAt = Date.now();

            setResolvedMap((prev) => {
              let mutated = false;
              const next = { ...prev };

              for (let idx = 0; idx < slice.length; idx += 1) {
                const ch = slice[idx];
                const parsed = parsedSlice[idx];
                const parsedId = parsed.id;
                const matchedResult = batchResponse.ok
                  ? (batchResponse.results[parsedId] ??
                    batchResponse.results[parsedId.toLowerCase()])
                  : undefined;

                const result = matchedResult ?? {
                  isLive: false,
                  videoId: null,
                  title: null,
                  viewersText: null,
                  embedBlocked: false,
                  resolverBlocked: true,
                };

                const nextStatus =
                  result.isLive && result.videoId
                    ? 'live'
                    : result.resolverBlocked && parsed.kind === 'channel'
                      ? 'fallback'
                      : 'offline';
                const nextEmbedBlocked = Boolean(result.embedBlocked);
                const cur = prev[ch.id];

                if (
                  silent &&
                  cur &&
                  cur.status === nextStatus &&
                  cur.videoId === result.videoId &&
                  cur.title === result.title &&
                  cur.viewersText === result.viewersText &&
                  Boolean(cur.embedBlocked) === nextEmbedBlocked
                ) {
                  continue;
                }

                mutated = true;
                next[ch.id] = {
                  status: nextStatus,
                  videoId: result.videoId,
                  title: result.title,
                  viewersText: result.viewersText,
                  embedBlocked: nextEmbedBlocked,
                  resolvedAt,
                };
              }

              return mutated ? next : prev;
            });
          }
        }
      } finally {
        for (const ch of eligible) {
          resolvingIdsRef.current.delete(ch.id);
        }
        if (showGlobalSpinner) setIsSyncingLive(false);
      }
    },
    [],
  );

  // Full ordered wall channel list following custom drag-and-drop wallChannelIds order
  const orderedWallChannels = useMemo(() => {
    const channelById = new Map(channels.map((ch) => [ch.id, ch]));
    const ordered: NewsChannel[] = [];
    for (const id of wallChannelIds) {
      const ch = channelById.get(id);
      if (ch) ordered.push(ch);
    }
    return ordered;
  }, [channels, wallChannelIds]);

  const isPaginatedWallPreset = wallPreset === 'auto' || wallPreset === 'focus';

  const totalWallPages = useMemo(() => {
    if (!isPaginatedWallPreset) return 1;
    return Math.max(1, Math.ceil(orderedWallChannels.length / WALL_AUTO_PAGE_SIZE));
  }, [isPaginatedWallPreset, orderedWallChannels.length]);

  // Reset wallPage to 0 whenever preset changes or selection shrinks below current page bounds
  useEffect(() => {
    setWallPage(0);
  }, [wallPreset]);

  useEffect(() => {
    const maxPage = Math.max(0, Math.ceil(orderedWallChannels.length / WALL_AUTO_PAGE_SIZE) - 1);
    if (wallPage > maxPage) {
      setWallPage(0);
    }
  }, [orderedWallChannels.length, wallPage]);

  const safeWallPage = isPaginatedWallPreset ? Math.min(wallPage, totalWallPages - 1) : 0;

  // Currently mounted TV Wall channels (max 4 in 2x2, max 9 in 3x3, max 12 per page in Focus 1+N & Auto-Fit All)
  const visibleWallChannels = useMemo(() => {
    if (wallPreset === '2x2') return orderedWallChannels.slice(0, 4);
    if (wallPreset === '3x3') return orderedWallChannels.slice(0, 9);
    const start = safeWallPage * WALL_AUTO_PAGE_SIZE;
    return orderedWallChannels.slice(start, start + WALL_AUTO_PAGE_SIZE);
  }, [orderedWallChannels, wallPreset, safeWallPage]);

  const visibleWallChannelsRef = useRef<NewsChannel[]>(visibleWallChannels);
  visibleWallChannelsRef.current = visibleWallChannels;

  const wallDropdownCategories = useMemo(
    () => ['All', ...channelGroups],
    [channelGroups],
  );

  // Channels currently shown inside the Wall Channels dropdown popover after applying category tag filter
  const filteredWallDropdownChannels = useMemo(() => {
    if (wallCategoryFilter === 'All') return channels;
    return channels.filter((ch) => ch.category === wallCategoryFilter);
  }, [channels, wallCategoryFilter]);

  const visibleFeedChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return channels.filter((ch) => {
      if (activeCategory !== 'All' && ch.category !== activeCategory) return false;
      if (!q) return true;
      const title = resolvedMap[ch.id]?.title || ch.defaultHeadline;
      return (
        ch.name.toLowerCase().includes(q) ||
        ch.handle.toLowerCase().includes(q) ||
        ch.category.toLowerCase().includes(q) ||
        title.toLowerCase().includes(q)
      );
    });
  }, [channels, activeCategory, searchQuery, resolvedMap]);

  // Automatically resolve visible TV Wall channels whenever entering TV Wall or changing preset/page/selection
  useEffect(() => {
    if (viewMode !== 'wall' || visibleWallChannels.length === 0) return;
    void resolveChannelsBatch(visibleWallChannels, { refresh: false });
  }, [viewMode, visibleWallChannels, resolveChannelsBatch]);

  // Automatically resolve expanded channel in Feed View immediately
  useEffect(() => {
    if (viewMode !== 'feed' || !expandedChannelId) return;
    const target = channels.find((c) => c.id === expandedChannelId);
    if (target) {
      void resolveChannelsBatch([target], { refresh: false });
    }
  }, [viewMode, expandedChannelId, channels, resolveChannelsBatch]);

  // Auto-resolve visible Feed View channels in background reliably on view/category/source changes
  const feedAutoResolveTargets = useMemo(() => {
    if (activeCategory === 'All') return channels;
    return channels.filter((ch) => ch.category === activeCategory);
  }, [channels, activeCategory]);

  const feedAutoResolveTargetsRef = useRef<NewsChannel[]>(feedAutoResolveTargets);
  feedAutoResolveTargetsRef.current = feedAutoResolveTargets;

  const feedAutoResolveSignature = useMemo(
    () => feedAutoResolveTargets.map((ch) => `${ch.id}:${ch.sourceInput}`).join('|'),
    [feedAutoResolveTargets],
  );

  useEffect(() => {
    if (viewMode !== 'feed' || feedAutoResolveTargetsRef.current.length === 0) return;
    void resolveChannelsBatch(feedAutoResolveTargetsRef.current, { refresh: false });
  }, [viewMode, feedAutoResolveSignature, resolveChannelsBatch]);

  // Silent 10-minute background live stream rotation check (only while tab is visible)
  const visibleTargetsRef = useRef<NewsChannel[]>([]);
  visibleTargetsRef.current = viewMode === 'wall' ? visibleWallChannels : visibleFeedChannels;

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const targets = visibleTargetsRef.current;
      if (targets.length === 0) return;
      void resolveChannelsBatch(targets, {
        refresh: true,
        showGlobalSpinner: false,
        silent: true,
      });
    }, SILENT_ROTATION_CHECK_MS);

    return () => window.clearInterval(timer);
  }, [resolveChannelsBatch]);

  // Top bar "Sync Live ↻" button: triggers ?refresh=1 AND snaps playing TV Wall tiles forward to live edge
  const handleSyncLiveNow = async () => {
    if (viewMode === 'wall') {
      setSyncLiveNonce((n) => n + 1);
    }
    const targets = viewMode === 'wall' ? visibleWallChannels : visibleFeedChannels;
    await resolveChannelsBatch(targets, { refresh: true, showGlobalSpinner: true });
  };

  // Single-channel "Retry Now" or keyboard 'R' force re-resolve + iframe reload
  const handleRetryChannel = useCallback(
    (channelId: string) => {
      setTileReloadNonces((prev) => ({
        ...prev,
        [channelId]: (prev[channelId] ?? 0) + 1,
      }));
      const target = channels.find((c) => c.id === channelId);
      if (target) {
        void resolveChannelsBatch([target], { refresh: true });
      }
    },
    [channels, resolveChannelsBatch],
  );

  // Close Wall Channel Filter popover on outside click
  useEffect(() => {
    if (!wallFilterOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (wallFilterRef.current && !wallFilterRef.current.contains(e.target as Node)) {
        setWallFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [wallFilterOpen]);

  // Sync native browser Fullscreen API exits with isFullscreenWall
  useEffect(() => {
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreenWall(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const handleEnterFullscreenWall = useCallback(() => {
    setWallFilterOpen(false);
    setIsFullscreenWall(true);
    if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }, []);

  const handleExitFullscreenWall = useCallback(() => {
    setIsFullscreenWall(false);
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  // Keyboard shortcuts (Esc globally; 1-9, M/0, Space, R, [/], F strictly in TV Wall View and disabled inside form inputs)
  useEffect(() => {
    const isEditableElement = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (target.isContentEditable) return true;
      return Boolean(target.closest('[contenteditable="true"]'));
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (drawerOpen) {
          setDrawerOpen(false);
        } else if (wallFilterOpen) {
          setWallFilterOpen(false);
        } else if (maximizedChannelId) {
          setMaximizedChannelId(null);
        } else if (isFullscreenWall) {
          handleExitFullscreenWall();
        }
        return;
      }

      if (viewMode !== 'wall' || drawerOpen) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableElement(e.target)) return;

      // 1–9: Toggle Solo Audio synchronously inside keydown user gesture window
      if (e.key >= '1' && e.key <= '9') {
        const slotIndex = Number(e.key) - 1;
        const targetChannel = visibleWallChannels[slotIndex];
        if (!targetChannel) return;
        e.preventDefault();
        const nextSoloId = soloAudioChannelId === targetChannel.id ? null : targetChannel.id;
        wallControllerRef.current?.applySoloAudioSync(nextSoloId);
        setSoloAudioChannelId(nextSoloId);
        return;
      }

      // M or 0: Mute all tiles synchronously inside keydown user gesture window
      if (e.key === 'm' || e.key === 'M' || e.key === '0') {
        e.preventDefault();
        wallControllerRef.current?.applySoloAudioSync(null);
        setSoloAudioChannelId(null);
        return;
      }

      // Space: Toggle Maximize / Restore on active soloAudioChannelId tile
      if (e.key === ' ' || e.code === 'Space') {
        if (maximizedChannelId) {
          e.preventDefault();
          setMaximizedChannelId(null);
        } else if (soloAudioChannelId) {
          e.preventDefault();
          setMaximizedChannelId(soloAudioChannelId);
        }
        return;
      }

      // R: Force re-resolve & reload active soloAudioChannelId or maximizedChannelId tile
      if (e.key === 'r' || e.key === 'R') {
        const activeTargetId = maximizedChannelId || soloAudioChannelId;
        if (!activeTargetId) return;
        e.preventDefault();
        handleRetryChannel(activeTargetId);
        return;
      }

      // [ and ]: Cycle pages when Focus 1+N or Auto-Fit All has >12 channels
      if (e.key === '[' && isPaginatedWallPreset && totalWallPages > 1) {
        e.preventDefault();
        setMaximizedChannelId(null);
        setWallPage((prev) => (prev - 1 + totalWallPages) % totalWallPages);
        return;
      }

      if (e.key === ']' && isPaginatedWallPreset && totalWallPages > 1) {
        e.preventDefault();
        setMaximizedChannelId(null);
        setWallPage((prev) => (prev + 1) % totalWallPages);
        return;
      }

      // F: Toggle Fullscreen Wall mode
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        if (isFullscreenWall) {
          handleExitFullscreenWall();
        } else {
          handleEnterFullscreenWall();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    viewMode,
    drawerOpen,
    wallFilterOpen,
    soloAudioChannelId,
    maximizedChannelId,
    isFullscreenWall,
    visibleWallChannels,
    isPaginatedWallPreset,
    totalWallPages,
    handleEnterFullscreenWall,
    handleExitFullscreenWall,
    handleRetryChannel,
  ]);

  const handleSwitchViewMode = (nextMode: ViewMode) => {
    if (nextMode === viewMode) return;
    setViewMode(nextMode);
    setWallFilterOpen(false);
    if (nextMode === 'wall') {
      setExpandedChannelId(null);
    } else {
      setSoloAudioChannelId(null);
      setMaximizedChannelId(null);
      if (isFullscreenWall) {
        handleExitFullscreenWall();
      }
    }
  };

  const handleToggleWallChannel = (channelId: string) => {
    setWallChannelIds((prev) =>
      prev.includes(channelId) ? prev.filter((id) => id !== channelId) : [...prev, channelId],
    );
  };

  const handleSelectShownWallChannels = () => {
    const shownIds = filteredWallDropdownChannels.map((c) => c.id);
    setWallChannelIds((prev) => {
      const existing = new Set(prev);
      const next = [...prev];
      for (const id of shownIds) {
        if (!existing.has(id)) next.push(id);
      }
      return next;
    });
  };

  const handleClearShownWallChannels = () => {
    const shownSet = new Set(filteredWallDropdownChannels.map((c) => c.id));
    setWallChannelIds((prev) => prev.filter((id) => !shownSet.has(id)));
  };

  // Swap two tiles' positions inside wallChannelIds (persisted to localStorage, zero iframe reload)
  const handleReorderWallChannels = useCallback((sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    setWallChannelIds((prev) => {
      const srcIdx = prev.indexOf(sourceId);
      const tgtIdx = prev.indexOf(targetId);
      if (srcIdx < 0 || tgtIdx < 0) return prev;
      const copy = [...prev];
      [copy[srcIdx], copy[tgtIdx]] = [copy[tgtIdx], copy[srcIdx]];
      return copy;
    });
  }, []);

  // 1-Click Promote to Main Stage in Focus 1+N: swaps channel into Slot #1 of the current page + activates Solo Audio
  const handlePromoteToMainStage = useCallback((channelId: string) => {
    const slot1Channel = visibleWallChannelsRef.current[0];
    if (slot1Channel && slot1Channel.id !== channelId) {
      setWallChannelIds((prev) => {
        const srcIdx = prev.indexOf(channelId);
        const mainIdx = prev.indexOf(slot1Channel.id);
        if (srcIdx < 0 || mainIdx < 0) return prev;
        const copy = [...prev];
        [copy[srcIdx], copy[mainIdx]] = [copy[mainIdx], copy[srcIdx]];
        return copy;
      });
    }
    setSoloAudioChannelId(channelId);
  }, []);

  const handleSaveWallPreset = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = presetNameDraft.trim();
    if (!trimmed || wallChannelIds.length === 0) return;

    const existingIds = new Set(channels.map((c) => c.id));
    const cleanChannelIds = wallChannelIds.filter((id) => existingIds.has(id));
    if (cleanChannelIds.length === 0) return;

    const newPreset: SavedWallPreset = {
      id: `preset-${Date.now().toString(36)}`,
      name: trimmed,
      channelIds: cleanChannelIds,
      wallPreset,
    };

    setSavedWallPresets((prev) => [
      newPreset,
      ...prev.filter((p) => p.name.toLowerCase() !== trimmed.toLowerCase()),
    ]);
    setPresetNameDraft('');
  };

  const handleLoadWallPreset = (preset: SavedWallPreset) => {
    const validIds = new Set(channels.map((c) => c.id));
    const filtered = preset.channelIds.filter((id) => validIds.has(id));
    setWallChannelIds(filtered);
    setWallPreset(preset.wallPreset);
    setWallPage(0);
    setMaximizedChannelId(null);
  };

  const handleDeleteWallPreset = (presetId: string) => {
    setSavedWallPresets((prev) => prev.filter((p) => p.id !== presetId));
  };

  const handleToggleFeedChannel = useCallback((id: string) => {
    setExpandedChannelId((prev) => (prev === id ? null : id));
  }, []);

  const handleEditChannelFromFeed = useCallback((id: string) => {
    setEditingChannelId(id);
    setDrawerOpen(true);
  }, []);

  const handleOpenManageDrawer = useCallback(() => {
    setEditingChannelId(null);
    setDrawerOpen(true);
  }, []);

  const handleOpenChannelInWall = useCallback((channelId: string) => {
    setExpandedChannelId(null);
    setWallChannelIds((prev) => (prev.includes(channelId) ? prev : [channelId, ...prev]));
    setWallPage(0);
    setViewMode('wall');
    setSoloAudioChannelId(channelId);
  }, []);

  const handleSelectAllWallChannels = useCallback(() => {
    setWallChannelIds(channels.map((c) => c.id));
    setWallPreset('auto');
    setWallPage(0);
  }, [channels]);

  const handlePageChange = useCallback((nextPage: number) => {
    setMaximizedChannelId(null);
    setWallPage(nextPage);
  }, []);

  const handleSaveChannel = (channel: NewsChannel, isNew: boolean) => {
    setChannels((prev) =>
      isNew ? [...prev, channel] : prev.map((c) => (c.id === channel.id ? channel : c)),
    );
    if (isNew) {
      setWallChannelIds((prev) => (prev.includes(channel.id) ? prev : [...prev, channel.id]));
    }
    // Clear stale resolved entry and immediately re-resolve the updated channel
    setResolvedMap((prev) => {
      const next = { ...prev };
      delete next[channel.id];
      return next;
    });
    void resolveChannelsBatch([channel], { refresh: true });
    setEditingChannelId(null);
  };

  const handleDeleteChannel = (channelId: string) => {
    setChannels((prev) => prev.filter((c) => c.id !== channelId));
    setWallChannelIds((prev) => prev.filter((id) => id !== channelId));
    if (expandedChannelId === channelId) setExpandedChannelId(null);
    if (soloAudioChannelId === channelId) setSoloAudioChannelId(null);
    if (maximizedChannelId === channelId) setMaximizedChannelId(null);
  };

  const handleMoveChannel = (channelId: string, direction: 'up' | 'down') => {
    setChannels((prev) => {
      const idx = prev.findIndex((c) => c.id === channelId);
      if (idx < 0) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
  };

  // Unified Editable Channel Groups CRUD & Bulk Assignment (all groups editable/deletable, synced everywhere)
  const channelGroupsRef = useRef<string[]>(channelGroups);
  channelGroupsRef.current = channelGroups;

  const handleAddChannelGroup = useCallback((rawName: string): GroupActionResult => {
    const cleaned = normalizeGroupName(rawName);
    if (!cleaned) {
      return { ok: false, error: 'Group name cannot be empty.' };
    }
    const key = cleaned.toLowerCase();
    if (key === 'all') {
      return { ok: false, error: '"All" is reserved for the master filter tab.' };
    }
    if (channelGroupsRef.current.some((g) => g.toLowerCase() === key)) {
      return { ok: false, error: `Group "${cleaned}" already exists.` };
    }
    setChannelGroups((prev) => [...prev, cleaned]);
    return { ok: true, name: cleaned };
  }, []);

  const handleRenameChannelGroup = useCallback(
    (oldName: string, rawNewName: string): GroupActionResult => {
      const cleaned = normalizeGroupName(rawNewName);
      if (!cleaned) {
        return { ok: false, error: 'Group name cannot be empty.' };
      }
      const key = cleaned.toLowerCase();
      if (key === 'all') {
        return { ok: false, error: '"All" is reserved for the master filter tab.' };
      }
      if (
        key !== oldName.toLowerCase() &&
        channelGroupsRef.current.some((g) => g.toLowerCase() === key)
      ) {
        return { ok: false, error: `Group "${cleaned}" already exists.` };
      }

      setChannelGroups((prev) => prev.map((g) => (g === oldName ? cleaned : g)));
      setChannels((prev) =>
        prev.map((ch) => (ch.category === oldName ? { ...ch, category: cleaned } : ch)),
      );
      setActiveCategory((prev) => (prev === oldName ? cleaned : prev));
      setWallCategoryFilter((prev) => (prev === oldName ? cleaned : prev));
      previousGroupMapRef.current.forEach((prevCat, chId) => {
        if (prevCat === oldName) {
          previousGroupMapRef.current.set(chId, cleaned);
        }
      });
      return { ok: true, name: cleaned };
    },
    [],
  );

  const handleDeleteChannelGroup = useCallback((groupName: string) => {
    const currentGroups = channelGroupsRef.current;
    if (currentGroups.length <= 1) return;
    const remaining = currentGroups.filter((g) => g !== groupName);
    if (remaining.length === 0) return;
    const fallbackGroup = remaining[0];

    setChannelGroups(remaining);
    setChannels((prev) =>
      prev.map((ch) => (ch.category === groupName ? { ...ch, category: fallbackGroup } : ch)),
    );
    setActiveCategory((prev) => (prev === groupName ? 'All' : prev));
    setWallCategoryFilter((prev) => (prev === groupName ? 'All' : prev));
    previousGroupMapRef.current.forEach((prevCat, chId) => {
      if (prevCat === groupName) {
        previousGroupMapRef.current.delete(chId);
      }
    });
  }, []);

  const handleAssignChannelsToGroup = useCallback(
    (groupName: string, nextMemberIds: string[]) => {
      const memberSet = new Set(nextMemberIds);
      const currentGroups = channelGroupsRef.current;
      const validGroupSet = new Set(currentGroups);
      const fallbackGroup = currentGroups.find((g) => g !== groupName) ?? groupName;

      setChannels((prev) => {
        let changed = false;
        const next = prev.map((ch) => {
          if (memberSet.has(ch.id)) {
            if (ch.category !== groupName) {
              previousGroupMapRef.current.set(ch.id, ch.category);
              changed = true;
              return { ...ch, category: groupName };
            }
            return ch;
          }

          if (ch.category === groupName && fallbackGroup !== groupName) {
            const remembered = previousGroupMapRef.current.get(ch.id);
            const targetFallback =
              remembered && remembered !== groupName && validGroupSet.has(remembered)
                ? remembered
                : fallbackGroup;
            changed = true;
            return { ...ch, category: targetFallback };
          }

          return ch;
        });

        return changed ? next : prev;
      });
    },
    [],
  );

  const handleResetDefaults = () => {
    setChannels(DEFAULT_CHANNELS);
    setChannelGroups([...DEFAULT_CHANNEL_GROUPS]);
    previousGroupMapRef.current.clear();
    setWallChannelIds(DEFAULT_CHANNELS.map((c) => c.id));
    setActiveCategory('All');
    setWallCategoryFilter('All');
    setWallPage(0);
    setExpandedChannelId(null);
    setSoloAudioChannelId(null);
    setMaximizedChannelId(null);
    setResolvedMap({});
  };

  const handleImportSetup = (payload: {
    channels: NewsChannel[];
    channelGroups?: string[];
    customGroups?: string[];
    wallPresets?: SavedWallPreset[];
    wallChannelIds?: string[];
    wallPreset?: WallPreset;
  }) => {
    setChannels(payload.channels);
    const nextGroups =
      payload.channelGroups && payload.channelGroups.length > 0
        ? buildUnifiedChannelGroups([payload.channelGroups], payload.channels)
        : buildUnifiedChannelGroups(
            [[...DEFAULT_CHANNEL_GROUPS], payload.customGroups ?? []],
            payload.channels,
          );
    setChannelGroups(nextGroups);
    previousGroupMapRef.current.clear();
    setWallChannelIds(payload.wallChannelIds ?? payload.channels.map((c) => c.id));
    if (payload.wallPresets !== undefined) {
      setSavedWallPresets(payload.wallPresets);
    }
    if (payload.wallPreset) {
      setWallPreset(payload.wallPreset);
    }
    setActiveCategory('All');
    setWallCategoryFilter('All');
    setWallPage(0);
    setExpandedChannelId(null);
    setSoloAudioChannelId(null);
    setMaximizedChannelId(null);
    setResolvedMap({});
  };

  const activeWallCount = orderedWallChannels.length;
  const pageRangeStart = safeWallPage * WALL_AUTO_PAGE_SIZE + 1;
  const pageRangeEnd = pageRangeStart + visibleWallChannels.length - 1;

  return (
    <div
      style={{ '--header-h': `${isFullscreenWall ? 0 : headerHeight}px` } as CSSProperties}
      className={`min-h-dvh bg-black text-white ${
        viewMode === 'wall' ? 'h-dvh overflow-hidden' : ''
      }`}
    >
      {/* Top Adaptive Navigation Bar (Hidden completely in Fullscreen Wall mode) */}
      {!isFullscreenWall && (
        <header
          ref={headerRef}
          className="sticky top-0 z-40 w-full border-b border-[#1f2428] bg-black/95 pt-[env(safe-area-inset-top)]"
        >
          <div
            className={`mx-auto flex min-h-16 flex-wrap items-center justify-between gap-x-2 gap-y-2 py-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] sm:flex-nowrap sm:gap-2.5 sm:pl-[max(1.25rem,env(safe-area-inset-left))] sm:pr-[max(1.25rem,env(safe-area-inset-right))] ${
              viewMode === 'feed' ? 'max-w-3xl' : 'max-w-full'
            }`}
          >
            {/* Left: Main Brand Title in Montserrat ExtraBold (800) */}
            <h1 className="text-base font-extrabold tracking-tight text-white sm:text-xl whitespace-nowrap shrink-0">
              Live Channels
            </h1>

            {/* Center: Top View Switcher Toggle in Montserrat Bold (700) */}
            <div
              className="inline-flex items-center rounded-xl border border-[#1f2428] bg-[#0d0e11] p-1"
              role="tablist"
              aria-label="Dashboard view mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'feed'}
                onClick={() => handleSwitchViewMode('feed')}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#f91880] sm:px-3 ${
                  viewMode === 'feed'
                    ? 'bg-white text-black shadow-xs'
                    : 'text-[#8b949e] hover:text-white'
                }`}
              >
                <LayoutList className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sm:hidden">Feed</span>
                <span className="hidden sm:inline">Feed View</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'wall'}
                onClick={() => handleSwitchViewMode('wall')}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#f91880] sm:px-3 ${
                  viewMode === 'wall'
                    ? 'bg-[#f91880] text-white shadow-[0_0_16px_rgba(249,24,128,0.45)]'
                    : 'text-[#8b949e] hover:text-white'
                }`}
              >
                <Grid2x2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sm:hidden">TV Wall</span>
                <span className="hidden sm:inline">TV Wall View</span>
              </button>
            </div>

            {/* Right: Sync Live ↻ + Contextual TV Wall Controls + Manage */}
            <div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap sm:gap-2 shrink-0">
              {/* Sync Live ↻ button (Montserrat Bold, triggers ?refresh=1 + live-edge seek) */}
              <button
                type="button"
                onClick={() => void handleSyncLiveNow()}
                disabled={isSyncingLive}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#1f2428] bg-[#0d0e11] px-2.5 text-xs font-bold text-white transition-colors hover:border-[#f91880] hover:bg-[#16181d] disabled:opacity-60 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#f91880]"
                title="Force refresh live stream URLs and snap active streams to live edge"
                aria-label="Sync Live"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-[#f91880] ${isSyncingLive ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">Sync Live ↻</span>
              </button>

              {viewMode === 'wall' && (
                <>
                  {/* Grid Preset Pills: 2x2 (4), 3x3 (9), Focus 1+N, Auto-Fit All */}
                  <div
                    className="hidden items-center rounded-lg border border-[#1f2428] bg-[#0d0e11] p-0.5 lg:inline-flex"
                    role="group"
                    aria-label="TV Wall grid presets"
                  >
                    {(
                      [
                        { id: '2x2', label: '2×2' },
                        { id: '3x3', label: '3×3' },
                        { id: 'focus', label: 'Focus 1+N' },
                        { id: 'auto', label: 'Auto-Fit All' },
                      ] as const
                    ).map((preset) => {
                      const active = wallPreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setWallPreset(preset.id);
                            setMaximizedChannelId(null);
                          }}
                          className={`h-8 rounded-md px-2.5 text-xs font-bold tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                            active ? 'bg-white text-black' : 'text-[#8b949e] hover:text-white'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Gapless Video Scale Toggle: Fill (max 1.18x GPU crop) vs Fit (100% uncropped) */}
                  <div
                    className="hidden items-center rounded-lg border border-[#1f2428] bg-[#0d0e11] p-0.5 xl:inline-flex"
                    role="group"
                    aria-label="Video frame scaling"
                    title="Fill removes black bars (capped at 1.18×) · Fit shows full uncropped 16:9 frame"
                  >
                    {(
                      [
                        { id: 'fill', label: 'Fill' },
                        { id: 'fit', label: 'Fit' },
                      ] as const
                    ).map((mode) => {
                      const active = wallScaleMode === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setWallScaleMode(mode.id)}
                          className={`h-8 rounded-md px-2 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                            active ? 'bg-white text-black' : 'text-[#8b949e] hover:text-white'
                          }`}
                        >
                          {mode.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Compact Master Volume Slider (0–100%) */}
                  <div
                    className="hidden h-9 items-center gap-1.5 rounded-lg border border-[#1f2428] bg-[#0d0e11] px-2.5 xl:inline-flex"
                    title={`Solo Audio volume: ${wallVolume}%`}
                  >
                    {wallVolume === 0 || !soloAudioChannelId ? (
                      <VolumeX className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" aria-hidden="true" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#f91880]" aria-hidden="true" />
                    )}
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={wallVolume}
                      onPointerDown={() => setIsAdjustingVolume(true)}
                      onPointerUp={() => setIsAdjustingVolume(false)}
                      onBlur={() => setIsAdjustingVolume(false)}
                      onChange={(e) => setWallVolume(Number(e.target.value))}
                      aria-label="TV Wall master volume"
                      className="h-1 w-16 cursor-pointer accent-[#f91880]"
                    />
                    <span className="w-7 text-right text-[11px] font-bold tabular-nums text-[#8b949e]">
                      {wallVolume}%
                    </span>
                  </div>

                  {/* Max-12 Decoder Page Guard Controls in Focus 1+N & Auto-Fit All */}
                  {isPaginatedWallPreset && totalWallPages > 1 && (
                    <div
                      className="inline-flex h-9 items-center rounded-lg border border-[#1f2428] bg-[#0d0e11] p-0.5 text-xs font-bold text-white shrink-0"
                      title={`Page ${safeWallPage + 1}/${totalWallPages} · Channels ${pageRangeStart}–${pageRangeEnd} ([ / ])`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          handlePageChange((safeWallPage - 1 + totalWallPages) % totalWallPages)
                        }
                        className="inline-flex h-8 w-7 items-center justify-center rounded-md text-[#8b949e] transition-colors hover:bg-[#16181d] hover:text-white"
                        aria-label="Previous TV Wall page"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <span className="px-1.5 tabular-nums whitespace-nowrap">
                        {safeWallPage + 1}/{totalWallPages}
                      </span>
                      <button
                        type="button"
                        onClick={() => handlePageChange((safeWallPage + 1) % totalWallPages)}
                        className="inline-flex h-8 w-7 items-center justify-center rounded-md text-[#8b949e] transition-colors hover:bg-[#16181d] hover:text-white"
                        aria-label="Next TV Wall page"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Quick Wall Channels Filter Popover */}
                  <div className="relative" ref={wallFilterRef}>
                    <button
                      type="button"
                      onClick={() => setWallFilterOpen((prev) => !prev)}
                      className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                        wallFilterOpen
                          ? 'border-[#f91880] bg-[#0d0e11] text-white'
                          : 'border-[#1f2428] bg-[#0d0e11] text-white hover:border-white/30'
                      }`}
                      aria-expanded={wallFilterOpen}
                      aria-label="Filter channels shown in TV Wall"
                    >
                      <Filter className="h-3.5 w-3.5 text-[#8b949e]" />
                      <span className="hidden md:inline">Channels</span>
                      <span className="tabular-nums text-[#ff6bb0]">({activeWallCount})</span>
                    </button>

                    {wallFilterOpen && (
                      <div className="touch-scroll fixed inset-x-3 top-[calc(var(--header-h,64px)+0.5rem)] z-50 max-h-[calc(100dvh-var(--header-h,64px)-1rem)] overflow-y-auto rounded-xl border border-[#26292e] bg-[#0b0c0e] shadow-[0_18px_48px_rgba(0,0,0,0.92)] sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-80">
                        {/* Mobile/Tablet Preset Selector inside popover */}
                        <div className="border-b border-[#1f2428] p-2.5 lg:hidden">
                          <p className="mb-1.5 text-[11px] font-medium text-[#8b949e]">
                            Grid Preset
                          </p>
                          <div className="grid grid-cols-2 gap-1">
                            {(
                              [
                                { id: '2x2', label: '2×2' },
                                { id: '3x3', label: '3×3' },
                                { id: 'focus', label: 'Focus 1+N' },
                                { id: 'auto', label: 'Auto-Fit All' },
                              ] as const
                            ).map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                onClick={() => {
                                  setWallPreset(preset.id);
                                  setMaximizedChannelId(null);
                                }}
                                className={`h-8 rounded-md text-xs font-bold ${
                                  wallPreset === preset.id
                                    ? 'bg-white text-black'
                                    : 'bg-[#16181d] text-[#8b949e] hover:text-white'
                                }`}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Compact Fill/Fit & Volume controls on < xl screens */}
                        <div className="flex items-center justify-between gap-2 border-b border-[#1f2428] px-3 py-2 xl:hidden">
                          <div className="inline-flex items-center rounded-md border border-[#26292e] bg-black p-0.5">
                            {(['fill', 'fit'] as const).map((mode) => (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => setWallScaleMode(mode)}
                                className={`h-6 rounded px-2 text-[11px] font-bold capitalize ${
                                  wallScaleMode === mode
                                    ? 'bg-white text-black'
                                    : 'text-[#8b949e] hover:text-white'
                                }`}
                              >
                                {mode}
                              </button>
                            ))}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Volume2 className="h-3.5 w-3.5 text-[#f91880]" aria-hidden="true" />
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={1}
                              value={wallVolume}
                              onPointerDown={() => setIsAdjustingVolume(true)}
                              onPointerUp={() => setIsAdjustingVolume(false)}
                              onBlur={() => setIsAdjustingVolume(false)}
                              onChange={(e) => setWallVolume(Number(e.target.value))}
                              aria-label="TV Wall volume"
                              className="h-1 w-20 cursor-pointer accent-[#f91880]"
                            />
                            <span className="w-7 text-right text-[10px] font-bold tabular-nums text-[#8b949e]">
                              {wallVolume}%
                            </span>
                          </div>
                        </div>

                        {/* Popover Header + Quick Grid Actions */}
                        <div className="flex items-center justify-between border-b border-[#1f2428] px-3 py-2.5">
                          <span className="text-xs font-bold text-white">Wall Channels</span>
                          <div className="flex items-center gap-1.5 text-[11px] font-medium">
                            <button
                              type="button"
                              onClick={() => {
                                setWallChannelIds(channels.slice(0, 4).map((c) => c.id));
                                setWallPreset('2x2');
                              }}
                              className="text-[#8b949e] hover:text-white"
                            >
                              Top 4
                            </button>
                            <span className="text-[#30363d]">·</span>
                            <button
                              type="button"
                              onClick={() => {
                                setWallChannelIds(channels.slice(0, 9).map((c) => c.id));
                                setWallPreset('3x3');
                              }}
                              className="text-[#8b949e] hover:text-white"
                            >
                              Top 9
                            </button>
                            <span className="text-[#30363d]">·</span>
                            <button
                              type="button"
                              onClick={() => {
                                setWallChannelIds(channels.map((c) => c.id));
                                setWallPreset('auto');
                              }}
                              className="text-[#f91880] hover:underline"
                            >
                              All
                            </button>
                          </div>
                        </div>

                        {/* Category Filter Tags (Built-in + Custom Groups) + Select Shown / Clear Shown */}
                        <div className="border-b border-[#1f2428] bg-[#060708] px-3 py-2.5">
                          <div
                            className="flex flex-wrap items-center gap-1.5"
                            role="tablist"
                            aria-label="Filter wall channels by category"
                          >
                            {wallDropdownCategories.map((tag) => {
                              const active = wallCategoryFilter === tag;
                              return (
                                <button
                                  key={tag}
                                  type="button"
                                  role="tab"
                                  aria-selected={active}
                                  onClick={() => setWallCategoryFilter(tag)}
                                  className={`rounded-full px-2.5 py-1 text-xs font-bold transition-colors whitespace-nowrap ${
                                    active
                                      ? 'bg-[#f91880] text-white'
                                      : 'border border-[#1f2428] bg-[#0d0e11] text-[#8b949e] hover:border-white/25 hover:text-white'
                                  }`}
                                >
                                  {tag}
                                </button>
                              );
                            })}
                          </div>

                          <div className="mt-2 flex items-center justify-between text-[11px]">
                            <span className="font-medium tabular-nums text-[#8b949e]">
                              Showing {filteredWallDropdownChannels.length}
                            </span>
                            <div className="flex items-center gap-2 font-bold">
                              <button
                                type="button"
                                onClick={handleSelectShownWallChannels}
                                className="text-white transition-colors hover:text-[#f91880]"
                              >
                                Select Shown
                              </button>
                              <span className="text-[#30363d]">·</span>
                              <button
                                type="button"
                                onClick={handleClearShownWallChannels}
                                className="text-[#8b949e] transition-colors hover:text-white"
                              >
                                Clear Shown
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Filtered Channel Checklist */}
                        <div className="touch-scroll max-h-60 divide-y divide-[#1f2428]/70 overflow-y-auto">
                          {filteredWallDropdownChannels.length === 0 ? (
                            <div className="px-3 py-5 text-center text-xs font-medium text-[#8b949e]">
                              No channels in {wallCategoryFilter}.
                            </div>
                          ) : (
                            filteredWallDropdownChannels.map((channel) => {
                              const checked = wallChannelIds.includes(channel.id);
                              return (
                                <button
                                  key={channel.id}
                                  type="button"
                                  onClick={() => handleToggleWallChannel(channel.id)}
                                  className="flex w-full items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[#16181d]"
                                >
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    <ChannelAvatar
                                      name={channel.name}
                                      brandMark={channel.brandMark}
                                      size="xs"
                                    />
                                    <div className="min-w-0">
                                      <p className="truncate text-xs font-bold text-white">
                                        {channel.name}
                                      </p>
                                      <p className="text-[10px] font-medium text-[#8b949e]">
                                        {channel.category}
                                      </p>
                                    </div>
                                  </div>
                                  <span
                                    className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
                                      checked
                                        ? 'border-[#f91880] bg-[#f91880] text-white'
                                        : 'border-[#30363d] bg-black'
                                    }`}
                                  >
                                    {checked && <Check className="h-3.5 w-3.5" />}
                                  </span>
                                </button>
                              );
                            })
                          )}
                        </div>

                        {/* Bottom: Compact Save Wall Preset Input & Saved Preset Pills */}
                        <div className="border-t border-[#1f2428] bg-[#060708] p-2.5">
                          <form onSubmit={handleSaveWallPreset} className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={presetNameDraft}
                              onChange={(e) => setPresetNameDraft(e.target.value)}
                              placeholder="Save Wall Preset…"
                              maxLength={28}
                              aria-label="Save Wall Preset name"
                              className="h-8 min-w-0 flex-1 rounded-lg border border-[#26292e] bg-black px-2.5 text-xs font-medium text-white placeholder-[#6e7681] outline-none transition-colors focus:border-[#f91880]"
                            />
                            <button
                              type="submit"
                              disabled={!presetNameDraft.trim() || wallChannelIds.length === 0}
                              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[#f91880] px-2.5 text-xs font-bold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                            >
                              <Bookmark className="h-3 w-3" aria-hidden="true" />
                              <span>Save</span>
                            </button>
                          </form>

                          {savedWallPresets.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {savedWallPresets.map((preset) => (
                                <div
                                  key={preset.id}
                                  className="inline-flex max-w-full items-center overflow-hidden rounded-full border border-[#26292e] bg-[#0d0e11] text-xs font-bold text-white transition-colors hover:border-[#f91880]"
                                >
                                  <button
                                    type="button"
                                    onClick={() => handleLoadWallPreset(preset)}
                                    className="truncate px-2.5 py-1 text-left transition-colors hover:text-[#ff6bb0]"
                                    title={`Load "${preset.name}" (${preset.channelIds.length} channels · ${preset.wallPreset})`}
                                  >
                                    {preset.name}
                                    <span className="ml-1 text-[10px] font-medium tabular-nums text-[#8b949e]">
                                      ({preset.channelIds.length})
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteWallPreset(preset.id)}
                                    className="border-l border-[#1f2428] px-1.5 py-1 text-[#8b949e] transition-colors hover:bg-[#16181d] hover:text-white"
                                    aria-label={`Delete preset ${preset.name}`}
                                    title="Delete saved preset"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Fullscreen Wall Button */}
                  <button
                    type="button"
                    onClick={handleEnterFullscreenWall}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#1f2428] bg-[#0d0e11] px-2.5 text-xs font-bold text-white transition-colors hover:border-[#f91880] hover:bg-[#16181d] whitespace-nowrap shrink-0"
                    title="Hide top bar and fill 100% of the screen (Key F)"
                  >
                    <Maximize className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">Fullscreen Wall</span>
                  </button>

                  {/* Compact Keyboard Shortcuts '?' Tooltip */}
                  <div className="group/shortcuts relative hidden sm:block">
                    <button
                      type="button"
                      aria-label="TV Wall keyboard shortcuts"
                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#1f2428] bg-[#0d0e11] text-[#8b949e] transition-colors hover:border-[#f91880] hover:text-white focus-visible:outline-2 focus-visible:outline-[#f91880]"
                    >
                      <HelpCircle className="h-4 w-4" aria-hidden="true" />
                    </button>

                    <div
                      role="tooltip"
                      className="pointer-events-none invisible absolute right-0 top-11 z-50 w-72 rounded-xl border border-[#26292e] bg-[#0b0c0e] p-3 opacity-0 shadow-[0_18px_48px_rgba(0,0,0,0.92)] transition-opacity duration-150 group-hover/shortcuts:visible group-hover/shortcuts:opacity-100 group-focus-within/shortcuts:visible group-focus-within/shortcuts:opacity-100"
                    >
                      <p className="mb-2 text-xs font-extrabold tracking-tight text-white">
                        TV Wall Shortcuts
                      </p>
                      <ul className="space-y-1.5 text-[11px] font-medium text-[#8b949e]">
                        <li className="flex items-center justify-between gap-2">
                          <span>Solo Audio (#1–#9)</span>
                          <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-white">
                            1 – 9
                          </kbd>
                        </li>
                        <li className="flex items-center justify-between gap-2">
                          <span>Mute all tiles</span>
                          <span className="flex items-center gap-1">
                            <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold text-white">
                              M
                            </kbd>
                            <span className="text-[#6e7681]">/</span>
                            <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold text-white">
                              0
                            </kbd>
                          </span>
                        </li>
                        <li className="flex items-center justify-between gap-2">
                          <span>Maximize / Restore Solo tile</span>
                          <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold text-white">
                            Space
                          </kbd>
                        </li>
                        <li className="flex items-center justify-between gap-2">
                          <span>Reload active tile</span>
                          <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold text-white">
                            R
                          </kbd>
                        </li>
                        <li className="flex items-center justify-between gap-2">
                          <span>Prev / Next page (Focus &amp; Auto)</span>
                          <span className="flex items-center gap-1">
                            <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold text-white">
                              [
                            </kbd>
                            <span className="text-[#6e7681]">/</span>
                            <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold text-white">
                              ]
                            </kbd>
                          </span>
                        </li>
                        <li className="flex items-center justify-between gap-2">
                          <span>Fullscreen Wall</span>
                          <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold text-white">
                            F
                          </kbd>
                        </li>
                        <li className="flex items-center justify-between gap-2">
                          <span>Exit Maximize / Fullscreen</span>
                          <kbd className="rounded border border-[#26292e] bg-black px-1.5 py-0.5 text-[10px] font-bold text-white">
                            Esc
                          </kbd>
                        </li>
                      </ul>
                      <p className="mt-2.5 border-t border-[#1f2428] pt-2 text-[10px] font-medium text-[#6e7681]">
                        Drag ⋮⋮ to swap tiles without reloading · In Focus 1+N, click Main ↖ or double-click a side bar to promote.
                      </p>
                    </div>
                  </div>
                </>
              )}

              {/* Manage Channels & Backup Drawer Button */}
              <button
                type="button"
                onClick={handleOpenManageDrawer}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#1f2428] bg-[#0d0e11] px-3 text-xs font-bold text-white transition-colors hover:border-white/30 hover:bg-[#16181d] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#f91880]"
                title="Manage Channels, Groups & Backup"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#8b949e]" />
                <span className="hidden sm:inline">Manage</span>
              </button>
            </div>
          </div>
        </header>
      )}

      {/* Main Content Stage: Feed View OR Edge-to-Edge TV Wall View */}
      {viewMode === 'feed' ? (
        <FeedView
          channels={channels}
          channelGroups={channelGroups}
          resolvedMap={resolvedMap}
          isSyncingLive={isSyncingLive}
          activeCategory={activeCategory}
          onCategoryChange={setActiveCategory}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          expandedChannelId={expandedChannelId}
          onToggleChannel={handleToggleFeedChannel}
          onRetryChannel={handleRetryChannel}
          onEditChannel={handleEditChannelFromFeed}
          onOpenManageDrawer={handleOpenManageDrawer}
          onOpenChannelInWall={handleOpenChannelInWall}
        />
      ) : (
        <TVWallView
          visibleChannels={visibleWallChannels}
          wallPreset={wallPreset}
          wallScaleMode={wallScaleMode}
          wallVolume={wallVolume}
          isPointerShielded={isAdjustingVolume}
          isWallFilterOpen={wallFilterOpen}
          wallPage={safeWallPage}
          totalWallPages={totalWallPages}
          onPageChange={handlePageChange}
          resolvedMap={resolvedMap}
          soloAudioChannelId={soloAudioChannelId}
          onSoloAudioChange={setSoloAudioChannelId}
          maximizedChannelId={maximizedChannelId}
          onMaximizedChange={setMaximizedChannelId}
          isFullscreenWall={isFullscreenWall}
          onExitFullscreen={handleExitFullscreenWall}
          onSelectAllWallChannels={handleSelectAllWallChannels}
          onRetryChannel={handleRetryChannel}
          onReorderWallChannels={handleReorderWallChannels}
          onPromoteToMainStage={handlePromoteToMainStage}
          syncLiveNonce={syncLiveNonce}
          tileReloadNonces={tileReloadNonces}
          controllerRef={wallControllerRef}
        />
      )}

      {/* Subtle Footer in Feed View Only */}
      {viewMode === 'feed' && (
        <footer className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 border-t border-[#1f2428] px-4 py-6 text-xs font-medium text-[#8b949e] sm:px-6">
          <div className="flex items-center gap-2">
            <Tv className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              <span className="font-bold tabular-nums text-white">{channels.length}</span> live
              channels saved locally
            </span>
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => handleSwitchViewMode('wall')}
              className="transition-colors hover:text-white"
            >
              Open TV Wall View
            </button>
            <button
              type="button"
              onClick={handleOpenManageDrawer}
              className="transition-colors hover:text-white"
            >
              Manage Channels &amp; Backup
            </button>
          </div>
        </footer>
      )}

      {/* Slide-Over Manage Channels, Groups & JSON Backup Drawer */}
      <ManageDrawer
        isOpen={drawerOpen}
        editingChannelId={editingChannelId}
        channels={channels}
        channelGroups={channelGroups}
        wallPresets={savedWallPresets}
        wallChannelIds={wallChannelIds}
        wallPreset={wallPreset}
        onClose={() => {
          setDrawerOpen(false);
          setEditingChannelId(null);
        }}
        onSaveChannel={handleSaveChannel}
        onDeleteChannel={handleDeleteChannel}
        onMoveChannel={handleMoveChannel}
        onAddChannelGroup={handleAddChannelGroup}
        onRenameChannelGroup={handleRenameChannelGroup}
        onDeleteChannelGroup={handleDeleteChannelGroup}
        onAssignChannelsToGroup={handleAssignChannelsToGroup}
        onResetDefaults={handleResetDefaults}
        onImportSetup={handleImportSetup}
      />
    </div>
  );
}
