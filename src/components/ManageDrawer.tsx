import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Download,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { CUSTOM_ACCENT_PRESETS } from '../data/defaultChannels';
import {
  DEFAULT_CHANNEL_GROUPS,
  type BrandMark,
  type ChannelCategory,
  type NewsChannel,
  type SavedWallPreset,
  type WallPreset,
} from '../types/channel';
import { fetchChannelMetaViaServer, parseYouTubeSource } from '../utils/youtube';
import { useIsStandalonePWA } from '../utils/pwa';
import { ChannelAvatar } from './ChannelAvatar';

export interface SetupBackupPayload {
  version: 1;
  exportedAt: string;
  channels: NewsChannel[];
  channelGroups?: string[];
  customGroups?: string[];
  wallPresets: SavedWallPreset[];
  wallChannelIds?: string[];
  wallPreset?: WallPreset;
}

export interface GroupActionResult {
  ok: boolean;
  name?: string;
  error?: string;
}

interface ManageDrawerProps {
  isOpen: boolean;
  editingChannelId?: string | null;
  channels: NewsChannel[];
  channelGroups: string[];
  wallPresets: SavedWallPreset[];
  wallChannelIds: string[];
  wallPreset: WallPreset;
  onClose: () => void;
  onSaveChannel: (channel: NewsChannel, isNew: boolean) => void;
  onDeleteChannel: (channelId: string) => void;
  onMoveChannel: (channelId: string, direction: 'up' | 'down') => void;
  onAddChannelGroup: (name: string) => GroupActionResult;
  onRenameChannelGroup: (oldName: string, newName: string) => GroupActionResult;
  onDeleteChannelGroup: (name: string) => void;
  onAssignChannelsToGroup: (groupName: string, nextMemberIds: string[]) => void;
  onResetDefaults: () => void;
  onImportSetup: (payload: {
    channels: NewsChannel[];
    channelGroups?: string[];
    customGroups?: string[];
    wallPresets?: SavedWallPreset[];
    wallChannelIds?: string[];
    wallPreset?: WallPreset;
  }) => void;
}

const CREATE_NEW_GROUP_SENTINEL = '__create_new_group__';
const VALID_WALL_PRESETS = new Set<string>(['2x2', '3x3', 'focus', 'auto']);
const VALID_BRAND_STYLES = new Set<string>([
  'al-jazeera',
  'reuters',
  'wion',
  'cnbc',
  'ndtv',
  'dd',
  'times-now',
  'polimer',
  'news7',
  'custom',
]);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024; // 2 MB safety limit
const MAX_GROUP_NAME_LEN = 28;

interface ChannelFormState {
  id: string;
  name: string;
  handle: string;
  category: ChannelCategory;
  sourceInput: string;
  defaultHeadline: string;
  accentIndex: number;
}

function makeEmptyForm(defaultCategory: string): ChannelFormState {
  return {
    id: '',
    name: '',
    handle: '',
    category: defaultCategory,
    sourceInput: '',
    defaultHeadline: '',
    accentIndex: 1,
  };
}

function cleanGroupLabel(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_GROUP_NAME_LEN);
}

function sanitizeImportedGroupList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = cleanGroupLabel(item);
    const key = cleaned.toLowerCase();
    if (!cleaned || key === 'all' || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function sanitizeImportedChannel(
  raw: unknown,
  idx: number,
  fallbackGroup: string,
): NewsChannel | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 80) : '';
  const sourceInput = typeof obj.sourceInput === 'string' ? obj.sourceInput.trim().slice(0, 240) : '';
  if (!name || parseYouTubeSource(sourceInput).kind === 'invalid') return null;

  const id =
    typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(obj.id.trim())
      ? obj.id.trim()
      : `imported-${Date.now().toString(36)}-${idx}`;

  const rawCategory = typeof obj.category === 'string' ? cleanGroupLabel(obj.category) : '';
  const category: ChannelCategory =
    rawCategory && rawCategory.toLowerCase() !== 'all' ? rawCategory : fallbackGroup;

  const rawHandle = typeof obj.handle === 'string' ? obj.handle.trim().slice(0, 64) : '';
  const handle = rawHandle
    ? rawHandle.startsWith('@')
      ? rawHandle
      : `@${rawHandle}`
    : `@${name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'channel'}`;

  const defaultHeadline =
    typeof obj.defaultHeadline === 'string' && obj.defaultHeadline.trim()
      ? obj.defaultHeadline.trim().slice(0, 180)
      : `${name} | Live News Broadcast`;

  const rawMark =
    obj.brandMark && typeof obj.brandMark === 'object'
      ? (obj.brandMark as Record<string, unknown>)
      : {};
  const fallbackPreset = CUSTOM_ACCENT_PRESETS[idx % CUSTOM_ACCENT_PRESETS.length];
  const shortCode =
    typeof rawMark.shortCode === 'string' && rawMark.shortCode.trim()
      ? rawMark.shortCode.trim().slice(0, 4).toUpperCase()
      : name
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0]?.toUpperCase() || '')
          .join('')
          .slice(0, 2) || 'TV';

  const brandMark: BrandMark = {
    shortCode,
    bg:
      typeof rawMark.bg === 'string' && HEX_COLOR_RE.test(rawMark.bg.trim())
        ? rawMark.bg.trim()
        : fallbackPreset.bg,
    fg:
      typeof rawMark.fg === 'string' && HEX_COLOR_RE.test(rawMark.fg.trim())
        ? rawMark.fg.trim()
        : fallbackPreset.fg,
    accent:
      typeof rawMark.accent === 'string' && HEX_COLOR_RE.test(rawMark.accent.trim())
        ? rawMark.accent.trim()
        : fallbackPreset.accent,
    style:
      typeof rawMark.style === 'string' && VALID_BRAND_STYLES.has(rawMark.style)
        ? (rawMark.style as BrandMark['style'])
        : 'custom',
  };

  return {
    id,
    name,
    handle,
    category,
    sourceInput,
    defaultHeadline,
    verified: obj.verified !== false,
    brandMark,
  };
}

function sanitizeImportedPresets(raw: unknown, validChannelIds: Set<string>): SavedWallPreset[] {
  if (!Array.isArray(raw)) return [];
  const results: SavedWallPreset[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 40) : '';
    if (!name || !Array.isArray(obj.channelIds)) continue;

    const channelIds = Array.from(
      new Set(
        obj.channelIds.filter(
          (id): id is string => typeof id === 'string' && validChannelIds.has(id),
        ),
      ),
    );
    if (channelIds.length === 0) continue;

    const presetId =
      typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(obj.id.trim())
        ? obj.id.trim()
        : `preset-${Date.now().toString(36)}-${i}`;
    if (seenIds.has(presetId)) continue;
    seenIds.add(presetId);

    const wallPreset: WallPreset =
      typeof obj.wallPreset === 'string' && VALID_WALL_PRESETS.has(obj.wallPreset)
        ? (obj.wallPreset as WallPreset)
        : '2x2';

    results.push({ id: presetId, name, channelIds, wallPreset });
  }

  return results;
}

interface GroupChannelCheckRowProps {
  channel: NewsChannel;
  isMember: boolean;
  disableUncheck: boolean;
  onToggle: (channelId: string) => void;
}

const GroupChannelCheckRow = memo(function GroupChannelCheckRow({
  channel,
  isMember,
  disableUncheck,
  onToggle,
}: GroupChannelCheckRowProps) {
  const isDisabled = isMember && disableUncheck;
  return (
    <button
      type="button"
      disabled={isDisabled}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(channel.id);
      }}
      title={isDisabled ? 'At least one group is required' : undefined}
      className="flex w-full items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[#16181d] disabled:cursor-not-allowed disabled:opacity-60"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <ChannelAvatar name={channel.name} brandMark={channel.brandMark} size="xs" />
        <div className="min-w-0">
          <p className="truncate text-xs font-bold text-white">{channel.name}</p>
          <p className="truncate text-[10px] font-medium text-[#8b949e]">{channel.category}</p>
        </div>
      </div>
      <span
        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
          isMember
            ? 'border-[#f91880] bg-[#f91880] text-white'
            : 'border-[#30363d] bg-black'
        }`}
      >
        {isMember && <Check className="h-3.5 w-3.5" />}
      </span>
    </button>
  );
});

export function ManageDrawer({
  isOpen,
  editingChannelId = null,
  channels,
  channelGroups,
  wallPresets,
  wallChannelIds,
  wallPreset,
  onClose,
  onSaveChannel,
  onDeleteChannel,
  onMoveChannel,
  onAddChannelGroup,
  onRenameChannelGroup,
  onDeleteChannelGroup,
  onAssignChannelsToGroup,
  onResetDefaults,
  onImportSetup,
}: ManageDrawerProps) {
  const isPWA = useIsStandalonePWA();
  const shouldAutoFocusPickerSearch = !isPWA;

  const defaultCategory = channelGroups[0] ?? DEFAULT_CHANNEL_GROUPS[0];

  const [formOpen, setFormOpen] = useState(false);
  const [isNewChannel, setIsNewChannel] = useState(true);
  const [form, setForm] = useState<ChannelFormState>(() => makeEmptyForm(defaultCategory));
  const [formError, setFormError] = useState<string | null>(null);

  // Seamless 1-Click Auto-Fill state
  const [isAutoFilling, setIsAutoFilling] = useState(false);
  const [autoFillStatus, setAutoFillStatus] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  // Inline "+ Create New Group..." inside Channel Form
  const [creatingInlineGroup, setCreatingInlineGroup] = useState(false);
  const [inlineGroupDraft, setInlineGroupDraft] = useState('');

  // Channel Groups section state
  const [newGroupDraft, setNewGroupDraft] = useState('');
  const [groupFeedback, setGroupFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Fast "+" Multi-Channel Checkbox Popover state
  const [pickerGroup, setPickerGroup] = useState<string | null>(null);
  const [pickerSearch, setPickerSearch] = useState('');
  const groupsCardRef = useRef<HTMLDivElement | null>(null);
  const pickerPanelRef = useRef<HTMLDivElement | null>(null);
  const channelsRef = useRef<NewsChannel[]>(channels);
  channelsRef.current = channels;
  const prevOpenRef = useRef(false);
  const prevEditingChannelIdRef = useRef<string | null>(null);

  // Backup / Restore status
  const [backupStatus, setBackupStatus] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Single O(N) pass for all per-group channel counts
  const channelCountByGroup = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ch of channels) {
      counts.set(ch.category, (counts.get(ch.category) ?? 0) + 1);
    }
    return counts;
  }, [channels]);

  const pickerFilteredChannels = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (ch) =>
        ch.name.toLowerCase().includes(q) ||
        ch.category.toLowerCase().includes(q) ||
        ch.handle.toLowerCase().includes(q),
    );
  }, [channels, pickerSearch]);

  const pickerMemberIds = useMemo(() => {
    if (!pickerGroup) return new Set<string>();
    const set = new Set<string>();
    for (const ch of channels) {
      if (ch.category === pickerGroup) set.add(ch.id);
    }
    return set;
  }, [channels, pickerGroup]);

  const pickerGroupRef = useRef(pickerGroup);
  pickerGroupRef.current = pickerGroup;
  const pickerMemberIdsRef = useRef(pickerMemberIds);
  pickerMemberIdsRef.current = pickerMemberIds;
  const onlyOneGroupLeft = channelGroups.length <= 1;
  const onlyOneGroupLeftRef = useRef(onlyOneGroupLeft);
  onlyOneGroupLeftRef.current = onlyOneGroupLeft;

  const handleToggleChannelInPicker = useCallback(
    (channelId: string) => {
      const targetGroup = pickerGroupRef.current;
      if (!targetGroup) return;
      const currentMembers = pickerMemberIdsRef.current;
      const isCurrentlyMember = currentMembers.has(channelId);

      if (isCurrentlyMember) {
        if (onlyOneGroupLeftRef.current) return;
        const nextIds: string[] = [];
        currentMembers.forEach((id) => {
          if (id !== channelId) nextIds.push(id);
        });
        onAssignChannelsToGroup(targetGroup, nextIds);
      } else {
        const nextIds = Array.from(currentMembers);
        nextIds.push(channelId);
        onAssignChannelsToGroup(targetGroup, nextIds);
      }
    },
    [onAssignChannelsToGroup],
  );

  const handleSelectAllFilteredInPicker = useCallback(() => {
    if (!pickerGroup) return;
    const next = new Set(pickerMemberIds);
    for (const ch of pickerFilteredChannels) {
      next.add(ch.id);
    }
    onAssignChannelsToGroup(pickerGroup, Array.from(next));
  }, [pickerGroup, pickerMemberIds, pickerFilteredChannels, onAssignChannelsToGroup]);

  const handleClearFilteredInPicker = useCallback(() => {
    if (!pickerGroup || onlyOneGroupLeft) return;
    const filteredIdSet = new Set(pickerFilteredChannels.map((c) => c.id));
    const nextIds: string[] = [];
    pickerMemberIds.forEach((id) => {
      if (!filteredIdSet.has(id)) nextIds.push(id);
    });
    onAssignChannelsToGroup(pickerGroup, nextIds);
  }, [pickerGroup, onlyOneGroupLeft, pickerFilteredChannels, pickerMemberIds, onAssignChannelsToGroup]);

  // Close "+" channel picker cleanly on genuine outside click/touch or Escape (without closing the drawer)
  useEffect(() => {
    if (!pickerGroup) return;

    const handleOutsidePress = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (
        (groupsCardRef.current &&
          (groupsCardRef.current.contains(target) || path.includes(groupsCardRef.current))) ||
        (pickerPanelRef.current &&
          (pickerPanelRef.current.contains(target) || path.includes(pickerPanelRef.current)))
      ) {
        return;
      }
      setPickerGroup(null);
      setPickerSearch('');
    };

    const handleEscapeCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPickerGroup(null);
        setPickerSearch('');
      }
    };

    document.addEventListener('mousedown', handleOutsidePress);
    document.addEventListener('touchstart', handleOutsidePress, { passive: true });
    window.addEventListener('keydown', handleEscapeCapture, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsidePress);
      document.removeEventListener('touchstart', handleOutsidePress);
      window.removeEventListener('keydown', handleEscapeCapture, true);
    };
  }, [pickerGroup]);

  // If the open pickerGroup is deleted, close picker cleanly
  useEffect(() => {
    if (pickerGroup && !channelGroups.includes(pickerGroup)) {
      setPickerGroup(null);
      setPickerSearch('');
    }
  }, [pickerGroup, channelGroups]);

  // Decoupled drawer initialization: ONLY runs when drawer opens/closes or editingChannelId changes,
  // NEVER when `channels` or group counts mutate while ticking checkboxes.
  useEffect(() => {
    if (!isOpen) {
      prevOpenRef.current = false;
      prevEditingChannelIdRef.current = null;
      setPickerGroup(null);
      setPickerSearch('');
      setRenamingGroup(null);
      return;
    }

    const justOpened = !prevOpenRef.current;
    const editingTargetChanged = prevEditingChannelIdRef.current !== editingChannelId;
    if (!justOpened && !editingTargetChanged) {
      return;
    }

    prevOpenRef.current = true;
    prevEditingChannelIdRef.current = editingChannelId;

    setBackupStatus(null);
    setGroupFeedback(null);
    setAutoFillStatus(null);
    setRenamingGroup(null);
    setPickerGroup(null);
    setPickerSearch('');
    setCreatingInlineGroup(false);
    setInlineGroupDraft('');

    if (editingChannelId) {
      const target = channelsRef.current.find((c) => c.id === editingChannelId);
      if (target) {
        const matchedAccentIdx = CUSTOM_ACCENT_PRESETS.findIndex(
          (p) => p.accent.toLowerCase() === target.brandMark.accent.toLowerCase(),
        );
        setForm({
          id: target.id,
          name: target.name,
          handle: target.handle,
          category: target.category,
          sourceInput: target.sourceInput,
          defaultHeadline: target.defaultHeadline,
          accentIndex: matchedAccentIdx >= 0 ? matchedAccentIdx : 0,
        });
        setIsNewChannel(false);
        setFormOpen(true);
        setFormError(null);
      }
    } else {
      setFormOpen(false);
      setFormError(null);
    }
  }, [isOpen, editingChannelId]);

  if (!isOpen) return null;

  const parsedPreview = parseYouTubeSource(form.sourceInput);

  const openAddForm = () => {
    setForm(makeEmptyForm(defaultCategory));
    setIsNewChannel(true);
    setFormOpen(true);
    setFormError(null);
    setAutoFillStatus(null);
    setCreatingInlineGroup(false);
    setInlineGroupDraft('');
  };

  const openEditForm = (channel: NewsChannel) => {
    const matchedAccentIdx = CUSTOM_ACCENT_PRESETS.findIndex(
      (p) => p.accent.toLowerCase() === channel.brandMark.accent.toLowerCase(),
    );
    setForm({
      id: channel.id,
      name: channel.name,
      handle: channel.handle,
      category: channel.category,
      sourceInput: channel.sourceInput,
      defaultHeadline: channel.defaultHeadline,
      accentIndex: matchedAccentIdx >= 0 ? matchedAccentIdx : 0,
    });
    setIsNewChannel(false);
    setFormOpen(true);
    setFormError(null);
    setAutoFillStatus(null);
    setCreatingInlineGroup(false);
    setInlineGroupDraft('');
  };

  const handleAutoFill = async () => {
    const raw = form.sourceInput.trim();
    if (!raw || isAutoFilling) return;
    setIsAutoFilling(true);
    setAutoFillStatus(null);
    setFormError(null);

    try {
      const meta = await fetchChannelMetaViaServer(raw);
      if (!meta.ok || !meta.name) {
        setAutoFillStatus({
          kind: 'error',
          message: meta.error || 'Could not auto-fill details for this YouTube source.',
        });
        return;
      }

      setForm((prev) => ({
        ...prev,
        name: meta.name || prev.name,
        handle: meta.handle || prev.handle,
        sourceInput: meta.suggestedSource || prev.sourceInput,
        defaultHeadline: prev.defaultHeadline.trim()
          ? prev.defaultHeadline
          : `${meta.name} | Live News Broadcast`,
      }));

      const handleNote = meta.handle ? ` (${meta.handle})` : '';
      const idNote = meta.channelId ? ' · Permanent Channel ID locked' : '';
      setAutoFillStatus({
        kind: 'success',
        message: `Auto-filled ${meta.name}${handleNote}${idNote}`,
      });
    } catch {
      setAutoFillStatus({
        kind: 'error',
        message: 'Could not reach the Auto-Fill endpoint. Check your input and try again.',
      });
    } finally {
      setIsAutoFilling(false);
    }
  };

  const handleCommitInlineGroup = () => {
    const res = onAddChannelGroup(inlineGroupDraft);
    if (!res.ok || !res.name) {
      setFormError(res.error || 'Enter a valid unique group name.');
      return;
    }
    setForm((prev) => ({ ...prev, category: res.name! }));
    setCreatingInlineGroup(false);
    setInlineGroupDraft('');
    setFormError(null);
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      setFormError('Channel name is required.');
      return;
    }

    const parsed = parseYouTubeSource(form.sourceInput);
    if (parsed.kind === 'invalid') {
      setFormError(
        'Enter a valid YouTube watch/live URL, 11-character Video ID, 24-character UC Channel ID, or @handle.',
      );
      return;
    }

    let resolvedCategory = form.category;
    if (creatingInlineGroup) {
      const candidate = cleanGroupLabel(inlineGroupDraft);
      if (!candidate) {
        setFormError('Enter a name for the new group or pick an existing group.');
        return;
      }
      const existingMatch = channelGroups.find(
        (g) => g.toLowerCase() === candidate.toLowerCase(),
      );
      if (existingMatch) {
        resolvedCategory = existingMatch;
      } else {
        const res = onAddChannelGroup(candidate);
        if (!res.ok || !res.name) {
          setFormError(res.error || 'Could not create new group.');
          return;
        }
        resolvedCategory = res.name;
      }
      setCreatingInlineGroup(false);
      setInlineGroupDraft('');
    } else if (!channelGroups.includes(resolvedCategory)) {
      resolvedCategory = defaultCategory;
    }

    const existing = channels.find((c) => c.id === form.id);
    const preset = CUSTOM_ACCENT_PRESETS[form.accentIndex] ?? CUSTOM_ACCENT_PRESETS[0];
    const generatedShortCode =
      trimmedName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() || '')
        .join('')
        .slice(0, 2) || 'TV';

    const cleanHandle = form.handle.trim()
      ? form.handle.trim().startsWith('@')
        ? form.handle.trim()
        : `@${form.handle.trim()}`
      : `@${trimmedName.toLowerCase().replace(/[^a-z0-9]/g, '')}`;

    const nextChannel: NewsChannel = {
      id: isNewChannel
        ? `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        : form.id,
      name: trimmedName,
      handle: cleanHandle,
      category: resolvedCategory,
      sourceInput: form.sourceInput.trim(),
      defaultHeadline: form.defaultHeadline.trim() || `${trimmedName} | Live News Broadcast`,
      verified: existing ? existing.verified : true,
      brandMark: existing
        ? {
            ...existing.brandMark,
            shortCode: existing.brandMark.shortCode || generatedShortCode,
            bg:
              existing.brandMark.style && existing.brandMark.style !== 'custom'
                ? existing.brandMark.bg
                : preset.bg,
            fg:
              existing.brandMark.style && existing.brandMark.style !== 'custom'
                ? existing.brandMark.fg
                : preset.fg,
            accent:
              existing.brandMark.style && existing.brandMark.style !== 'custom'
                ? existing.brandMark.accent
                : preset.accent,
          }
        : {
            shortCode: generatedShortCode,
            bg: preset.bg,
            fg: preset.fg,
            accent: preset.accent,
            style: 'custom',
          },
    };

    onSaveChannel(nextChannel, isNewChannel);
    setFormOpen(false);
    setFormError(null);
    setAutoFillStatus(null);
  };

  const handleAddGroupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = onAddChannelGroup(newGroupDraft);
    if (!res.ok) {
      setGroupFeedback({
        kind: 'error',
        message: res.error || 'Could not add group.',
      });
      return;
    }
    setNewGroupDraft('');
    setGroupFeedback({
      kind: 'success',
      message: `Added group "${res.name}".`,
    });
  };

  const handleCommitRenameGroup = (oldName: string) => {
    const res = onRenameChannelGroup(oldName, renameDraft);
    if (!res.ok) {
      setGroupFeedback({
        kind: 'error',
        message: res.error || 'Could not rename group.',
      });
      return;
    }
    if (form.category === oldName && res.name) {
      setForm((prev) => ({ ...prev, category: res.name! }));
    }
    if (pickerGroup === oldName && res.name) {
      setPickerGroup(res.name);
    }
    setRenamingGroup(null);
    setRenameDraft('');
    setGroupFeedback({
      kind: 'success',
      message: `Renamed "${oldName}" to "${res.name}".`,
    });
  };

  const handleDeleteGroupClick = (groupName: string) => {
    if (onlyOneGroupLeft) return;
    const fallbackGroup = channelGroups.find((g) => g !== groupName) ?? defaultCategory;
    onDeleteChannelGroup(groupName);
    if (form.category === groupName) {
      setForm((prev) => ({ ...prev, category: fallbackGroup }));
    }
    if (renamingGroup === groupName) {
      setRenamingGroup(null);
      setRenameDraft('');
    }
    if (pickerGroup === groupName) {
      setPickerGroup(null);
      setPickerSearch('');
    }
    setGroupFeedback({
      kind: 'success',
      message: `Deleted "${groupName}". Any assigned channels moved to ${fallbackGroup}.`,
    });
  };

  const handleExportJson = () => {
    try {
      const payload: SetupBackupPayload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        channels,
        channelGroups,
        wallPresets,
        wallChannelIds,
        wallPreset,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const dateSlug = new Date().toISOString().slice(0, 10);
      anchor.href = url;
      anchor.download = `live-channels-setup-${dateSlug}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBackupStatus({
        kind: 'success',
        message: `Exported ${channels.length} channels, ${channelGroups.length} groups & ${wallPresets.length} presets.`,
      });
    } catch {
      setBackupStatus({
        kind: 'error',
        message: 'Could not generate JSON backup file.',
      });
    }
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > MAX_IMPORT_BYTES) {
      setBackupStatus({
        kind: 'error',
        message: 'Backup file is too large (max 2 MB).',
      });
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Invalid JSON structure.');
      }

      const obj = parsed as Record<string, unknown>;
      const rawChannels = Array.isArray(parsed)
        ? parsed
        : Array.isArray(obj.channels)
          ? obj.channels
          : null;

      if (!rawChannels) {
        throw new Error('Backup JSON must include a "channels" array.');
      }

      const importedChannelGroups =
        !Array.isArray(parsed) && Array.isArray(obj.channelGroups)
          ? sanitizeImportedGroupList(obj.channelGroups)
          : undefined;

      const importedCustomGroups =
        !Array.isArray(parsed) && Array.isArray(obj.customGroups)
          ? sanitizeImportedGroupList(obj.customGroups)
          : undefined;

      const fallbackGroup =
        (importedChannelGroups && importedChannelGroups[0]) || DEFAULT_CHANNEL_GROUPS[0];

      const dedupIds = new Set<string>();
      const validChannels: NewsChannel[] = [];
      for (let i = 0; i < rawChannels.length; i += 1) {
        const clean = sanitizeImportedChannel(rawChannels[i], i, fallbackGroup);
        if (clean && !dedupIds.has(clean.id)) {
          dedupIds.add(clean.id);
          validChannels.push(clean);
        }
      }

      if (validChannels.length === 0) {
        throw new Error('No valid YouTube channels found in this JSON file.');
      }

      const validIdSet = new Set(validChannels.map((c) => c.id));
      const importedPresets =
        !Array.isArray(parsed) && Array.isArray(obj.wallPresets)
          ? sanitizeImportedPresets(obj.wallPresets, validIdSet)
          : undefined;

      const importedWallIds =
        !Array.isArray(parsed) && Array.isArray(obj.wallChannelIds)
          ? Array.from(
              new Set(
                obj.wallChannelIds.filter(
                  (id): id is string => typeof id === 'string' && validIdSet.has(id),
                ),
              ),
            )
          : undefined;

      const importedWallPreset: WallPreset | undefined =
        !Array.isArray(parsed) &&
        typeof obj.wallPreset === 'string' &&
        VALID_WALL_PRESETS.has(obj.wallPreset)
          ? (obj.wallPreset as WallPreset)
          : undefined;

      onImportSetup({
        channels: validChannels,
        channelGroups:
          importedChannelGroups && importedChannelGroups.length > 0
            ? importedChannelGroups
            : undefined,
        customGroups: importedCustomGroups,
        wallPresets: importedPresets,
        wallChannelIds:
          importedWallIds && importedWallIds.length > 0 ? importedWallIds : undefined,
        wallPreset: importedWallPreset,
      });

      const presetSummary =
        importedPresets !== undefined
          ? ` & ${importedPresets.length} wall preset${importedPresets.length === 1 ? '' : 's'}`
          : '';
      setBackupStatus({
        kind: 'success',
        message: `Restored ${validChannels.length} channels${presetSummary}.`,
      });
    } catch (err) {
      setBackupStatus({
        kind: 'error',
        message:
          err instanceof Error ? err.message : 'Invalid JSON file. Please pick a valid backup.',
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/85"
      role="dialog"
      aria-modal="true"
      aria-label="Manage Channels"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-lg flex-col border-l border-[#1f2428] bg-[#0b0c0e] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-[#1f2428] px-5 py-4">
          <div>
            <h2 className="text-base font-extrabold tracking-tight text-white">
              Manage Channels ({channels.length})
            </h2>
            <p className="mt-0.5 text-xs font-medium text-[#8b949e]">
              100% Zero-API · Saved locally in your browser
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white"
            aria-label="Close drawer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="touch-scroll flex-1 overflow-y-auto px-5 py-5">
          <div className="space-y-4">
            {/* Compact Backup / Restore Setup (JSON) Bar */}
            <div className="rounded-xl border border-[#1f2428] bg-black p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-white">Backup / Restore Setup (JSON)</p>
                  <p className="text-[11px] font-medium text-[#8b949e]">
                    Export or import channels, groups &amp; presets
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#26292e] bg-[#0d0e11] px-2.5 text-xs font-bold text-white transition-colors hover:border-[#f91880] hover:bg-[#16181d] whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5 text-[#f91880]" aria-hidden="true" />
                    <span>Export</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#26292e] bg-[#0d0e11] px-2.5 text-xs font-bold text-white transition-colors hover:border-white/40 hover:bg-[#16181d] whitespace-nowrap"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#8b949e]" aria-hidden="true" />
                    <span>Import</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={(e) => void handleImportFileChange(e)}
                    className="hidden"
                    aria-label="Import setup JSON file"
                  />
                </div>
              </div>

              {backupStatus && (
                <div
                  role="status"
                  className={`mt-2.5 flex items-center gap-2 rounded-lg border px-2.5 py-2 text-[11px] font-medium ${
                    backupStatus.kind === 'success'
                      ? 'border-emerald-500/30 bg-emerald-950/25 text-emerald-300'
                      : 'border-rose-500/30 bg-rose-950/30 text-rose-300'
                  }`}
                >
                  {backupStatus.kind === 'success' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="flex-1">{backupStatus.message}</span>
                </div>
              )}
            </div>

            {/* Unified Editable Channel Groups Section (All Groups Editable + Hover-Revealed Actions + Bulk Assign Popover) */}
            <div
              ref={groupsCardRef}
              className="relative rounded-xl border border-[#1f2428] bg-black p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-extrabold text-white">Channel Groups</p>
                  <p className="text-[11px] font-medium text-[#8b949e]">
                    {isPWA
                      ? 'Tap a group name to rename, or use +, edit, and delete'
                      : 'Hover any group to assign channels, rename, or delete'}
                  </p>
                </div>
                <span className="text-[11px] font-bold tabular-nums text-[#8b949e]">
                  {channelGroups.length} {channelGroups.length === 1 ? 'group' : 'groups'}
                </span>
              </div>

              <div
                className={`mt-3 grid gap-2 ${
                  isPWA ? 'grid-cols-1 min-[440px]:grid-cols-2' : 'grid-cols-2'
                }`}
              >
                {channelGroups.map((group) => {
                  const count = channelCountByGroup.get(group) ?? 0;
                  const isRenaming = renamingGroup === group;
                  const isPickerOpen = pickerGroup === group;
                  const actionBtnSizeClass = isPWA ? 'h-7 w-7' : 'h-5 w-5';

                  if (isRenaming) {
                    return (
                      <form
                        key={group}
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleCommitRenameGroup(group);
                        }}
                        className={`flex min-w-0 items-center justify-between gap-1 rounded-xl border border-[#f91880] bg-[#0d0e11] px-2.5 ${
                          isPWA ? 'min-h-10 py-1' : 'h-9'
                        }`}
                      >
                        <input
                          type="text"
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          maxLength={MAX_GROUP_NAME_LEN}
                          autoFocus
                          aria-label={`Rename group ${group}`}
                          className="min-w-0 flex-1 bg-transparent text-xs font-bold text-white outline-none"
                        />
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="submit"
                            className={`inline-flex ${actionBtnSizeClass} items-center justify-center rounded-full text-emerald-400 transition-colors hover:bg-white/10`}
                            title="Save group name"
                            aria-label="Save renamed group"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingGroup(null);
                              setRenameDraft('');
                            }}
                            className={`inline-flex ${actionBtnSizeClass} items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white`}
                            title="Cancel rename"
                            aria-label="Cancel rename"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </form>
                    );
                  }

                  const startRenameGroup = () => {
                    setRenamingGroup(group);
                    setRenameDraft(group);
                    setGroupFeedback(null);
                    setPickerGroup(null);
                  };

                  const toggleGroupPicker = () => {
                    setGroupFeedback(null);
                    setRenamingGroup(null);
                    if (isPickerOpen) {
                      setPickerGroup(null);
                      setPickerSearch('');
                    } else {
                      setPickerGroup(group);
                      setPickerSearch('');
                    }
                  };

                  return (
                    <div
                      key={group}
                      className={`group/pill flex min-w-0 items-center justify-between gap-2 rounded-xl border px-3 text-xs font-bold text-white transition-colors duration-150 ${
                        isPWA ? 'min-h-10 py-1' : 'h-9'
                      } ${
                        isPickerOpen
                          ? 'border-[#f91880] bg-[#160a12]'
                          : 'border-[#26292e] bg-[#0d0e11] hover:border-[#f91880]/70'
                      }`}
                    >
                      {isPWA ? (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            startRenameGroup();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              startRenameGroup();
                            }
                          }}
                          title={`Tap to rename ${group}`}
                          aria-label={`Rename ${group} (${count} channels)`}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded py-1 focus-visible:outline-2 focus-visible:outline-[#f91880]"
                        >
                          <span className="truncate text-xs font-bold text-white">{group}</span>
                          <span className="shrink-0 text-xs font-bold tabular-nums text-[#ff6bb0]">
                            ({count})
                          </span>
                        </span>
                      ) : (
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-xs font-bold text-white">{group}</span>
                          <span className="shrink-0 text-xs font-bold tabular-nums text-[#ff6bb0]">
                            ({count})
                          </span>
                        </span>
                      )}

                      <span
                        className={`flex shrink-0 items-center ${
                          isPWA ? 'gap-1' : 'gap-0.5'
                        } transition-opacity duration-150 ${
                          isPWA || isPickerOpen
                            ? 'pointer-events-auto opacity-100'
                            : 'pointer-events-none opacity-0 group-hover/pill:pointer-events-auto group-hover/pill:opacity-100 group-focus-within/pill:pointer-events-auto group-focus-within/pill:opacity-100'
                        }`}
                      >
                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleGroupPicker();
                          }}
                          className={`inline-flex ${actionBtnSizeClass} shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/10 ${
                            isPickerOpen
                              ? 'text-[#f91880]'
                              : 'text-[#8b949e] hover:text-[#f91880]'
                          }`}
                          title={`Add / assign channels to ${group}`}
                          aria-label={`Add / assign channels to ${group}`}
                          aria-expanded={isPickerOpen}
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            startRenameGroup();
                          }}
                          className={`inline-flex ${actionBtnSizeClass} shrink-0 items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white`}
                          title={`Rename ${group}`}
                          aria-label={`Rename ${group}`}
                        >
                          <Pencil className="h-3 w-3" />
                        </button>

                        <button
                          type="button"
                          disabled={onlyOneGroupLeft}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteGroupClick(group);
                          }}
                          className={`inline-flex ${actionBtnSizeClass} shrink-0 items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-rose-500/15 hover:text-rose-400 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-[#8b949e]`}
                          title={
                            onlyOneGroupLeft
                              ? 'At least one group is required'
                              : `Delete ${group}`
                          }
                          aria-label={`Delete ${group}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>

              <form onSubmit={handleAddGroupSubmit} className="mt-3 flex items-center gap-1.5">
                <input
                  type="text"
                  value={newGroupDraft}
                  onChange={(e) => setNewGroupDraft(e.target.value)}
                  placeholder="+ New Group (e.g. Tamil, Markets, Sports)…"
                  maxLength={MAX_GROUP_NAME_LEN}
                  aria-label="New channel group name"
                  className="h-8 min-w-0 flex-1 rounded-lg border border-[#26292e] bg-[#0d0e11] px-2.5 text-xs font-medium text-white placeholder-[#6e7681] outline-none transition-colors focus:border-[#f91880]"
                />
                <button
                  type="submit"
                  disabled={!newGroupDraft.trim()}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[#26292e] bg-[#0d0e11] px-3 text-xs font-bold text-white transition-colors hover:border-[#f91880] hover:bg-[#16181d] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-[#f91880]" aria-hidden="true" />
                  <span>Add</span>
                </button>
              </form>

              {groupFeedback && (
                <p
                  role="status"
                  className={`mt-2 text-[11px] font-medium ${
                    groupFeedback.kind === 'success' ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {groupFeedback.message}
                </p>
              )}

              {/* Anchored Pitch-Black "+" Multi-Channel Checkbox Popover */}
              {pickerGroup && (
                <div
                  ref={pickerPanelRef}
                  role="dialog"
                  aria-label={`Assign channels to ${pickerGroup}`}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  className="absolute inset-x-0 top-full z-50 mt-2 overflow-hidden rounded-xl border border-[#26292e] bg-[#0b0c0e] shadow-[0_18px_48px_rgba(0,0,0,0.92)]"
                >
                  {/* Popover Header */}
                  <div className="flex items-center justify-between gap-2 border-b border-[#1f2428] px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-xs font-extrabold text-white">
                        Assign to {pickerGroup}
                      </span>
                      <span className="shrink-0 rounded-full border border-[#f91880]/40 bg-[#f91880]/15 px-2 py-0.5 text-[10px] font-bold tabular-nums text-[#ff6bb0]">
                        {pickerMemberIds.size} selected
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPickerGroup(null);
                          setPickerSearch('');
                        }}
                        className="inline-flex h-6 items-center rounded-md border border-[#26292e] bg-[#0d0e11] px-2 text-[11px] font-bold text-white transition-colors hover:border-[#f91880] hover:bg-[#16181d]"
                      >
                        Done
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPickerGroup(null);
                          setPickerSearch('');
                        }}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white"
                        aria-label="Close channel picker"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Instant Search + Quick Bulk Actions */}
                  <div className="border-b border-[#1f2428] bg-[#060708] px-3 py-2">
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b949e]"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        value={pickerSearch}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setPickerSearch(e.target.value)}
                        placeholder="Filter channels…"
                        autoFocus={shouldAutoFocusPickerSearch}
                        aria-label={`Filter channels to assign to ${pickerGroup}`}
                        className="h-8 w-full rounded-lg border border-[#26292e] bg-black pl-8 pr-7 text-xs font-medium text-white placeholder-[#6e7681] outline-none transition-colors focus:border-[#f91880]"
                      />
                      {pickerSearch && (
                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setPickerSearch('');
                          }}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#8b949e] hover:text-white"
                          aria-label="Clear filter"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>

                    <div className="mt-2 flex items-center justify-between text-[11px]">
                      <span className="font-medium tabular-nums text-[#8b949e]">
                        Showing {pickerFilteredChannels.length} of {channels.length}
                      </span>
                      <div className="flex items-center gap-2 font-bold">
                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectAllFilteredInPicker();
                          }}
                          disabled={pickerFilteredChannels.length === 0}
                          className="text-white transition-colors hover:text-[#f91880] disabled:opacity-40"
                        >
                          Select All
                        </button>
                        <span className="text-[#30363d]">·</span>
                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleClearFilteredInPicker();
                          }}
                          disabled={onlyOneGroupLeft || pickerFilteredChannels.length === 0}
                          title={onlyOneGroupLeft ? 'At least one group is required' : undefined}
                          className="text-[#8b949e] transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Fast Scrollable Multi-Channel Checklist */}
                  <div className="touch-scroll max-h-60 divide-y divide-[#1f2428]/70 overflow-y-auto">
                    {pickerFilteredChannels.length === 0 ? (
                      <div className="px-3 py-5 text-center text-xs font-medium text-[#8b949e]">
                        No matching channels.
                      </div>
                    ) : (
                      pickerFilteredChannels.map((channel) => (
                        <GroupChannelCheckRow
                          key={channel.id}
                          channel={channel}
                          isMember={pickerMemberIds.has(channel.id)}
                          disableUncheck={onlyOneGroupLeft}
                          onToggle={handleToggleChannelInPicker}
                        />
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Add / Edit Channel Form */}
            {formOpen ? (
              <form
                onSubmit={handleFormSubmit}
                className="space-y-4 rounded-xl border border-[#26292e] bg-black p-4"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-white">
                    {isNewChannel ? 'Add Live Channel' : `Edit ${form.name || 'Channel'}`}
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setFormOpen(false);
                      setFormError(null);
                      setAutoFillStatus(null);
                    }}
                    className="text-xs font-medium text-[#8b949e] hover:text-white"
                  >
                    Cancel
                  </button>
                </div>

                {/* YouTube Source Input + Seamless 1-Click Auto-Fill */}
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#8b949e]">
                    YouTube Live URL, Video ID, Channel ID (UC…), or @handle *
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={form.sourceInput}
                      onChange={(e) => {
                        setForm({ ...form, sourceInput: e.target.value });
                        if (autoFillStatus) setAutoFillStatus(null);
                      }}
                      placeholder="https://youtube.com/@Channel, watch?v=..., or UC..."
                      className="h-10 min-w-0 flex-1 rounded-lg border border-[#26292e] bg-[#0d0e11] px-3 text-xs font-medium text-white placeholder-[#6e7681] focus:border-[#f91880] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAutoFill()}
                      disabled={!form.sourceInput.trim() || isAutoFilling}
                      className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-[#f91880]/60 bg-[#1a0b14] px-3 text-xs font-bold text-white transition-colors hover:border-[#f91880] hover:bg-[#f91880]/25 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
                      title="Auto-detect Channel Name, @handle & permanent UC Channel ID"
                    >
                      {isAutoFilling ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#f91880]" />
                      ) : (
                        <Wand2 className="h-3.5 w-3.5 text-[#f91880]" aria-hidden="true" />
                      )}
                      <span>{isAutoFilling ? 'Fetching…' : 'Auto-Fill'}</span>
                    </button>
                  </div>

                  {autoFillStatus ? (
                    <p
                      role="status"
                      className={`mt-1.5 text-[11px] font-medium ${
                        autoFillStatus.kind === 'success' ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {autoFillStatus.message}
                    </p>
                  ) : (
                    form.sourceInput.trim() && (
                      <p
                        className={`mt-1.5 text-[11px] font-medium ${
                          parsedPreview.kind === 'invalid' ? 'text-amber-400' : 'text-emerald-400'
                        }`}
                      >
                        {parsedPreview.kind === 'invalid'
                          ? parsedPreview.label
                          : `Detected: ${parsedPreview.label}`}
                      </p>
                    )
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#8b949e]">
                      Channel Name *
                    </label>
                    <input
                      type="text"
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="e.g. BBC News"
                      className="h-10 w-full rounded-lg border border-[#26292e] bg-[#0d0e11] px-3 text-xs font-medium text-white placeholder-[#6e7681] focus:border-[#f91880] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#8b949e]">Handle</label>
                    <input
                      type="text"
                      value={form.handle}
                      onChange={(e) => setForm({ ...form, handle: e.target.value })}
                      placeholder="@BBCNews"
                      className="h-10 w-full rounded-lg border border-[#26292e] bg-[#0d0e11] px-3 text-xs font-medium text-white placeholder-[#6e7681] focus:border-[#f91880] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#8b949e]">
                    Fallback Stream Headline
                  </label>
                  <input
                    type="text"
                    value={form.defaultHeadline}
                    onChange={(e) => setForm({ ...form, defaultHeadline: e.target.value })}
                    placeholder="Live Breaking News & Global Coverage"
                    className="h-10 w-full rounded-lg border border-[#26292e] bg-[#0d0e11] px-3 text-xs font-medium text-white placeholder-[#6e7681] focus:border-[#f91880] focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#8b949e]">
                      Category / Group
                    </label>
                    <select
                      value={creatingInlineGroup ? CREATE_NEW_GROUP_SENTINEL : form.category}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === CREATE_NEW_GROUP_SENTINEL) {
                          setCreatingInlineGroup(true);
                          setInlineGroupDraft('');
                        } else {
                          setCreatingInlineGroup(false);
                          setInlineGroupDraft('');
                          setForm({ ...form, category: val });
                        }
                      }}
                      className="h-10 w-full rounded-lg border border-[#26292e] bg-[#0d0e11] px-3 text-xs font-medium text-white focus:border-[#f91880] focus:outline-none"
                    >
                      {channelGroups.map((group) => (
                        <option key={group} value={group}>
                          {group}
                        </option>
                      ))}
                      <option value={CREATE_NEW_GROUP_SENTINEL}>+ Create New Group…</option>
                    </select>

                    {creatingInlineGroup && (
                      <div className="mt-2 flex items-center gap-1.5">
                        <input
                          type="text"
                          value={inlineGroupDraft}
                          onChange={(e) => setInlineGroupDraft(e.target.value)}
                          placeholder="New group name…"
                          maxLength={MAX_GROUP_NAME_LEN}
                          autoFocus
                          className="h-9 min-w-0 flex-1 rounded-lg border border-[#f91880] bg-[#0d0e11] px-2.5 text-xs font-medium text-white placeholder-[#6e7681] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleCommitInlineGroup}
                          disabled={!inlineGroupDraft.trim()}
                          className="inline-flex h-9 shrink-0 items-center rounded-lg bg-[#f91880] px-2.5 text-xs font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                        >
                          Create
                        </button>
                      </div>
                    )}
                  </div>

                  {isNewChannel && (
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[#8b949e]">
                        Badge Accent
                      </label>
                      <div className="flex h-10 items-center gap-2">
                        {CUSTOM_ACCENT_PRESETS.map((preset, idx) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => setForm({ ...form, accentIndex: idx })}
                            className={`h-6 w-6 rounded-full border-2 transition-transform ${
                              form.accentIndex === idx
                                ? 'scale-110 border-white'
                                : 'border-transparent opacity-75 hover:opacity-100'
                            }`}
                            style={{ backgroundColor: preset.accent }}
                            title={preset.label}
                            aria-label={`Select ${preset.label} accent`}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {formError && <p className="text-xs font-medium text-rose-400">{formError}</p>}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setFormOpen(false);
                      setFormError(null);
                      setAutoFillStatus(null);
                    }}
                    className="rounded-lg border border-[#26292e] px-3.5 py-2 text-xs font-medium text-[#8b949e] hover:text-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-[#f91880] px-4 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90"
                  >
                    {isNewChannel ? 'Add Channel' : 'Save Changes'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={openAddForm}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#f91880] px-3.5 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Channel</span>
                </button>

                <button
                  type="button"
                  onClick={onResetDefaults}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#26292e] bg-black px-3 py-2 text-xs font-medium text-[#8b949e] transition-colors hover:border-white/30 hover:text-white whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset Defaults</span>
                </button>
              </div>
            )}

            {/* Saved Channel List with Reorder, Edit, Delete */}
            <div className="divide-y divide-[#1f2428] overflow-hidden rounded-xl border border-[#1f2428] bg-black">
              {channels.map((channel, index) => {
                const parsed = parseYouTubeSource(channel.sourceInput);
                return (
                  <div
                    key={channel.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-3"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <ChannelAvatar
                        name={channel.name}
                        brandMark={channel.brandMark}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-white">{channel.name}</p>
                        <p className="mt-0.5 truncate text-[11px] font-medium text-[#8b949e]">
                          {channel.category} ·{' '}
                          {parsed.kind === 'channel'
                            ? `Channel ${parsed.id.slice(0, 10)}…`
                            : parsed.kind === 'handle'
                              ? parsed.id
                              : parsed.kind === 'video'
                                ? `Video ${parsed.id}`
                                : 'Invalid source'}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => onMoveChannel(channel.id, 'up')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white disabled:opacity-25"
                        title="Move up"
                        aria-label={`Move ${channel.name} up`}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={index === channels.length - 1}
                        onClick={() => onMoveChannel(channel.id, 'down')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#8b949e] transition-colors hover:bg-white/10 hover:text-white disabled:opacity-25"
                        title="Move down"
                        aria-label={`Move ${channel.name} down`}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditForm(channel)}
                        className="rounded-lg border border-[#26292e] px-2.5 py-1.5 text-[11px] font-bold text-white transition-colors hover:border-white/40 hover:bg-white/5"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteChannel(channel.id)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#8b949e] transition-colors hover:bg-rose-500/15 hover:text-rose-400"
                        title={`Delete ${channel.name}`}
                        aria-label={`Delete ${channel.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
