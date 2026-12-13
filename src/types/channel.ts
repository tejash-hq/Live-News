export const DEFAULT_CHANNEL_GROUPS = ['Global', 'India', 'Business', 'Regional'] as const;

export type ChannelCategory = string;

export type CategoryFilter = 'All' | string;

export type ViewMode = 'feed' | 'wall';

export type WallPreset = '2x2' | '3x3' | 'focus' | 'auto';

export type WallScaleMode = 'fill' | 'fit';

export interface BrandMark {
  shortCode: string;
  bg: string;
  fg: string;
  accent: string;
  style?:
    | 'al-jazeera'
    | 'reuters'
    | 'wion'
    | 'cnbc'
    | 'ndtv'
    | 'dd'
    | 'times-now'
    | 'polimer'
    | 'news7'
    | 'custom';
}

export interface NewsChannel {
  id: string;
  name: string;
  handle: string;
  category: ChannelCategory;
  /** Accepts YouTube video URL, /live/ URL, 11-char video ID, 24-char UC... Channel ID, or @handle */
  sourceInput: string;
  defaultHeadline: string;
  verified: boolean;
  brandMark: BrandMark;
}

export interface ParsedYouTubeSource {
  kind: 'video' | 'channel' | 'handle' | 'invalid';
  id: string;
  label: string;
}

export interface ResolvedLiveState {
  status: 'idle' | 'loading' | 'live' | 'fallback' | 'offline';
  videoId: string | null;
  title: string | null;
  viewersText: string | null;
  embedBlocked?: boolean;
  resolvedAt: number | null;
}

export type ResolvedLiveMap = Record<string, ResolvedLiveState>;

export interface SavedWallPreset {
  id: string;
  name: string;
  channelIds: string[];
  wallPreset: WallPreset;
}

export interface ChannelMetaResponse {
  ok: boolean;
  channelId: string | null;
  handle: string | null;
  name: string | null;
  suggestedSource: string;
  defaultHeadline: string | null;
  error?: string;
}
