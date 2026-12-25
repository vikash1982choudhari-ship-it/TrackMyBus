import { BRAND } from '../config/brand.ts';

interface TrackMyBusLogoProps {
  size?: number;
  className?: string;
  withWordmark?: boolean;
  showTagline?: boolean;
  inverted?: boolean;
  wordmarkClassName?: string;
}

export function TrackMyBusLogo({
  size = 40,
  className = '',
  withWordmark = false,
  showTagline = false,
  inverted = false,
  wordmarkClassName = '',
}: TrackMyBusLogoProps) {
  const img = (
    <img
      src={BRAND.logoSrc}
      alt={BRAND.logoAlt}
      width={size}
      height={size}
      draggable={false}
      className={`shrink-0 object-contain select-none ${withWordmark ? '' : className}`}
      style={{ width: size, height: size }}
    />
  );

  if (!withWordmark) {
    return img;
  }

  return (
    <div className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      {img}
      <div className="min-w-0 leading-tight">
        <div
          className={`font-display font-bold tracking-tight truncate ${
            inverted ? 'text-white' : 'text-[#1E3A8A]'
          } ${wordmarkClassName || 'text-base'}`}
        >
          Track<span className={inverted ? 'text-[#FDE047]' : 'text-[#1D4ED8]'}>My</span>Bus
        </div>
        {showTagline && (
          <div
            className={`text-[11px] font-medium truncate ${
              inverted ? 'text-blue-100' : 'text-slate-500'
            }`}
          >
            {BRAND.tagline}
          </div>
        )}
      </div>
    </div>
  );
}
