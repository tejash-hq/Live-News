import type { BrandMark } from '../types/channel';

interface ChannelAvatarProps {
  name: string;
  brandMark: BrandMark;
  size?: 'xs' | 'sm' | 'md';
}

export function ChannelAvatar({ name, brandMark, size = 'md' }: ChannelAvatarProps) {
  const sizeClass =
    size === 'xs'
      ? 'h-5 w-5 text-[9px]'
      : size === 'sm'
        ? 'h-7 w-7 text-[10px]'
        : 'h-9 w-9 text-[11px]';

  return (
    <div
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/15 font-extrabold tracking-tight select-none ${sizeClass}`}
      style={{
        backgroundColor: brandMark.bg,
        color: brandMark.fg,
      }}
      aria-label={`${name} logo`}
    >
      {/* Subtle brand accent ring / motif */}
      {brandMark.style === 'reuters' ? (
        <svg viewBox="0 0 36 36" className="h-full w-full" aria-hidden="true">
          <rect width="36" height="36" fill={brandMark.bg} />
          <g fill={brandMark.accent}>
            <circle cx="18" cy="7" r="2.1" />
            <circle cx="25.8" cy="10.2" r="2.1" />
            <circle cx="29" cy="18" r="2.1" />
            <circle cx="25.8" cy="25.8" r="2.1" />
            <circle cx="18" cy="29" r="2.1" />
            <circle cx="10.2" cy="25.8" r="2.1" />
            <circle cx="7" cy="18" r="2.1" />
            <circle cx="10.2" cy="10.2" r="2.1" />
            <circle cx="18" cy="12" r="1.4" opacity="0.8" />
            <circle cx="23.2" cy="15" r="1.4" opacity="0.8" />
            <circle cx="23.2" cy="21" r="1.4" opacity="0.8" />
            <circle cx="18" cy="24" r="1.4" opacity="0.8" />
            <circle cx="12.8" cy="21" r="1.4" opacity="0.8" />
            <circle cx="12.8" cy="15" r="1.4" opacity="0.8" />
          </g>
        </svg>
      ) : brandMark.style === 'cnbc' ? (
        <div className="relative flex h-full w-full flex-col items-center justify-center">
          <div className="mb-0.5 flex items-center gap-[1.5px]" aria-hidden="true">
            <span className="h-1 w-1 rounded-full bg-amber-400" />
            <span className="h-1 w-1 rounded-full bg-rose-500" />
            <span className="h-1 w-1 rounded-full bg-purple-400" />
            <span className="h-1 w-1 rounded-full bg-sky-400" />
            <span className="h-1 w-1 rounded-full bg-emerald-400" />
          </div>
          <span className="leading-none font-extrabold">{brandMark.shortCode}</span>
        </div>
      ) : brandMark.style === 'al-jazeera' ? (
        <div className="relative flex h-full w-full items-center justify-center">
          <span
            className="absolute inset-1 rounded-full border opacity-35"
            style={{ borderColor: brandMark.accent }}
            aria-hidden="true"
          />
          <span className="relative leading-none font-extrabold">{brandMark.shortCode}</span>
        </div>
      ) : brandMark.style === 'wion' ? (
        <div className="relative flex h-full w-full items-center justify-center">
          <span
            className="absolute inset-[3px] rounded-full border border-dashed opacity-45"
            style={{ borderColor: brandMark.accent }}
            aria-hidden="true"
          />
          <span className="relative leading-none font-extrabold">{brandMark.shortCode}</span>
        </div>
      ) : brandMark.style === 'dd' ? (
        <div className="relative flex h-full w-full items-center justify-center">
          <span
            className="absolute inset-0 opacity-20"
            style={{
              background: 'linear-gradient(135deg, #f97316 0%, transparent 50%, #22c55e 100%)',
            }}
            aria-hidden="true"
          />
          <span className="relative leading-none font-extrabold">{brandMark.shortCode}</span>
        </div>
      ) : (
        <div className="relative flex h-full w-full items-center justify-center">
          <span
            className="absolute bottom-0 inset-x-0 h-[3px]"
            style={{ backgroundColor: brandMark.accent }}
            aria-hidden="true"
          />
          <span className="relative leading-none font-extrabold">{brandMark.shortCode}</span>
        </div>
      )}
    </div>
  );
}

export function VerifiedBadge() {
  return (
    <svg
      viewBox="0 0 22 22"
      className="h-4 w-4 shrink-0 text-[#1d9bf0]"
      fill="currentColor"
      aria-label="Verified broadcaster"
    >
      <path d="M20.396 11c-.018-.646-.215-1.275-.57-1.816-.354-.54-.852-.972-1.438-1.246.223-.607.27-1.264.14-1.897-.131-.634-.437-1.218-.882-1.687-.47-.445-1.053-.75-1.687-.882-.633-.13-1.29-.083-1.897.14-.273-.587-.704-1.086-1.245-1.44S11.647 1.62 11 1.604c-.646.017-1.273.213-1.813.568s-.969.854-1.24 1.44c-.608-.223-1.267-.272-1.902-.14-.635.13-1.22.436-1.69.882-.445.47-.749 1.055-.878 1.688-.13.633-.08 1.29.144 1.896-.587.274-1.087.705-1.443 1.245-.356.54-.555 1.17-.574 1.817.02.647.218 1.276.574 1.817.356.54.856.972 1.443 1.245-.224.606-.274 1.263-.144 1.896.13.634.433 1.218.877 1.688.47.443 1.054.747 1.687.878.633.132 1.29.084 1.897-.136.274.586.705 1.084 1.246 1.439.54.354 1.17.551 1.816.569.647-.016 1.276-.213 1.817-.567s.972-.854 1.245-1.44c.604.239 1.266.296 1.903.164.636-.132 1.22-.447 1.68-.907.46-.46.776-1.044.908-1.681s.075-1.299-.165-1.903c.586-.274 1.084-.705 1.439-1.246.354-.54.551-1.17.569-1.816zM9.662 14.85l-3.429-3.428 1.293-1.302 2.072 2.072 4.4-4.794 1.347 1.246z" />
    </svg>
  );
}
