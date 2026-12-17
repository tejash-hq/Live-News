import { memo, useMemo } from 'react';
import { Pencil, Search, Tv, X } from 'lucide-react';
import type {
  CategoryFilter,
  NewsChannel,
  ResolvedLiveMap,
  ResolvedLiveState,
} from '../types/channel';
import { ChannelAvatar, VerifiedBadge } from './ChannelAvatar';
import { InlinePlayerCard } from './InlinePlayerCard';

interface FeedChannelRowProps {
  channel: NewsChannel;
  resolved?: ResolvedLiveState;
  isExpanded: boolean;
  isSyncingLive: boolean;
  onToggleChannel: (channelId: string) => void;
  onRetryChannel: (channelId: string) => void;
  onEditChannel: (channelId: string) => void;
  onOpenChannelInWall: (channelId: string) => void;
}

const FeedChannelRow = memo(function FeedChannelRow({
  channel,
  resolved,
  isExpanded,
  isSyncingLive,
  onToggleChannel,
  onRetryChannel,
  onEditChannel,
  onOpenChannelInWall,
}: FeedChannelRowProps) {
  const isOffline = resolved?.status === 'offline';
  const headline = resolved?.title || channel.defaultHeadline;
  const viewerPill = resolved?.viewersText || null;

  return (
    <article
      className={`group transition-colors duration-150 ${
        isExpanded ? 'bg-[#07080a]' : 'feed-row-idle bg-black hover:bg-[#0d0e11]'
      }`}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        onClick={() => onToggleChannel(channel.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleChannel(channel.id);
          }
        }}
        className="cursor-pointer px-4 py-4 sm:px-5 sm:py-4.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#f91880]"
      >
        <div className="flex items-center justify-between gap-4">
          {/* Left Column: Avatar + Verified + "is hosting" + Bold Stream Title */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="sm" />
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px]">
                <span className="truncate font-bold text-white">{channel.name}</span>
                {channel.verified && <VerifiedBadge />}
                <span className="font-medium text-[#8b949e]">
                  {isOffline ? 'is offline' : 'is hosting'}
                </span>
              </div>

              {/* Quick Edit URL trigger */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEditChannel(channel.id);
                }}
                className="ml-1 inline-flex h-7 w-7 items-center justify-center rounded-full text-[#8b949e] opacity-0 transition-[opacity,background-color,color] hover:bg-white/10 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
                title={`Edit ${channel.name} URL`}
                aria-label={`Edit ${channel.name} live URL`}
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Bold Stream / Breaking Headline */}
            <h2
              className={`mt-2 text-[15px] leading-snug tracking-tight sm:text-base [text-wrap:balance] ${
                isOffline
                  ? 'font-bold text-white/65'
                  : isExpanded
                    ? 'font-extrabold text-white'
                    : 'font-bold text-white'
              }`}
            >
              {isSyncingLive && resolved?.status === 'loading' ? (
                <span className="inline-flex items-center gap-2">
                  <span>{headline}</span>
                  <span className="inline-block h-3 w-12 animate-pulse rounded bg-white/10 align-middle" />
                </span>
              ) : (
                headline
              )}
            </h2>

            {/* Clean Unboxed Metadata */}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-[#8b949e]">
              <span>{channel.category}</span>
              <span aria-hidden="true">·</span>
              <span>{channel.handle}</span>
              {viewerPill && !isOffline && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-bold tabular-nums text-white/85">
                    {viewerPill} watching
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Right Glowing #f91880 Rounded LIVE Pill Badge (or muted OFFLINE badge) */}
          <div className="shrink-0">
            {isOffline ? (
              <div className="inline-flex items-center gap-2 rounded-full border border-[#26292e] bg-[#0d0e11] px-3 py-1.5">
                <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="xs" />
                <span className="text-xs font-bold tracking-wide text-[#8b949e] whitespace-nowrap">
                  OFFLINE
                </span>
              </div>
            ) : (
              <div
                className={`live-pill-glow inline-flex items-center gap-2 rounded-full border-[1.5px] bg-[#0d080c] px-3 py-1.5 transition-colors duration-150 ${
                  isExpanded ? 'bg-[#f91880]/15' : ''
                }`}
              >
                <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="xs" />
                <span className="text-xs font-bold tracking-wide text-white whitespace-nowrap">
                  LIVE
                </span>
                {viewerPill && (
                  <span className="border-l border-white/20 pl-2 text-xs font-bold tabular-nums text-[#ff6bb0] whitespace-nowrap">
                    {viewerPill}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Inline Dark Card Player Expansion */}
        {isExpanded && (
          <InlinePlayerCard
            channel={channel}
            resolved={resolved}
            onClose={() => onToggleChannel(channel.id)}
            onRetryResolve={() => onRetryChannel(channel.id)}
            onOpenInWall={onOpenChannelInWall}
          />
        )}
      </div>
    </article>
  );
});

interface FeedViewProps {
  channels: NewsChannel[];
  channelGroups: string[];
  resolvedMap: ResolvedLiveMap;
  isSyncingLive: boolean;
  activeCategory: CategoryFilter;
  onCategoryChange: (cat: CategoryFilter) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  expandedChannelId: string | null;
  onToggleChannel: (channelId: string) => void;
  onRetryChannel: (channelId: string) => void;
  onEditChannel: (channelId: string) => void;
  onOpenManageDrawer: () => void;
  onOpenChannelInWall: (channelId: string) => void;
}

export function FeedView({
  channels,
  channelGroups,
  resolvedMap,
  isSyncingLive,
  activeCategory,
  onCategoryChange,
  searchQuery,
  onSearchChange,
  expandedChannelId,
  onToggleChannel,
  onRetryChannel,
  onEditChannel,
  onOpenManageDrawer,
  onOpenChannelInWall,
}: FeedViewProps) {
  const categoryTabs = useMemo<CategoryFilter[]>(
    () => ['All', ...channelGroups],
    [channelGroups],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredChannels = useMemo(
    () =>
      channels.filter((ch) => {
        if (activeCategory !== 'All' && ch.category !== activeCategory) {
          return false;
        }
        if (!normalizedQuery) return true;
        const liveTitle = resolvedMap[ch.id]?.title || ch.defaultHeadline;
        return (
          ch.name.toLowerCase().includes(normalizedQuery) ||
          ch.handle.toLowerCase().includes(normalizedQuery) ||
          ch.category.toLowerCase().includes(normalizedQuery) ||
          liveTitle.toLowerCase().includes(normalizedQuery)
        );
      }),
    [channels, activeCategory, normalizedQuery, resolvedMap],
  );

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-16 pt-5 sm:px-6">
      {/* Category Tabs + Search Row */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          className="flex items-center gap-1 overflow-x-auto pb-1 sm:pb-0"
          role="tablist"
          aria-label="Channel categories"
        >
          {categoryTabs.map((cat) => {
            const isActive = activeCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onCategoryChange(cat)}
                className={`h-9 rounded-lg px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#f91880] ${
                  isActive
                    ? 'bg-white text-black font-bold'
                    : 'text-[#8b949e] hover:bg-[#16181d] hover:text-white'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>

        {/* Instant Search Input */}
        <div className="relative w-full sm:w-56">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b949e]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search channels…"
            aria-label="Search live channels"
            className="h-9 w-full rounded-lg border border-[#1f2428] bg-[#0d0e11] pl-8 pr-8 text-xs font-medium text-white placeholder-[#6e7681] transition-colors focus:border-[#f91880] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#8b949e] hover:text-white"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Live Channels Feed List (matching Screenshot 1) */}
      <div className="overflow-hidden rounded-2xl border border-[#1f2428] bg-black">
        {filteredChannels.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <Tv className="mb-3 h-8 w-8 text-[#8b949e]" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-white">No matching channels</h2>
            <p className="mt-1 max-w-sm text-xs font-medium text-[#8b949e]">
              No saved channels match your current filter or search query.
            </p>
            <div className="mt-5 flex items-center gap-3">
              {(activeCategory !== 'All' || searchQuery) && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryChange('All');
                    onSearchChange('');
                  }}
                  className="rounded-lg border border-[#26292e] bg-[#0d0e11] px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-[#16181d] whitespace-nowrap shrink-0"
                >
                  Show All Channels
                </button>
              )}
              <button
                type="button"
                onClick={onOpenManageDrawer}
                className="rounded-lg bg-[#f91880] px-4 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
              >
                Add Channel
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[#1f2428]">
            {filteredChannels.map((channel) => (
              <FeedChannelRow
                key={channel.id}
                channel={channel}
                resolved={resolvedMap[channel.id]}
                isExpanded={expandedChannelId === channel.id}
                isSyncingLive={isSyncingLive}
                onToggleChannel={onToggleChannel}
                onRetryChannel={onRetryChannel}
                onEditChannel={onEditChannel}
                onOpenChannelInWall={onOpenChannelInWall}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
