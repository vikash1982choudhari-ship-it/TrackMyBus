import type { LucideIcon } from 'lucide-react';

export interface BottomNavItem {
  id: string;
  label: string;
  icon: LucideIcon;
}

/**
 * Role-specific bottom navigation bar anchored in the thumb zone on mobile
 * and inside the desktop mobile-frame preview.
 */
export function RoleBottomNav({
  items,
  activeId,
  onSelect,
  mobilePreview = false,
}: {
  items: BottomNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  mobilePreview?: boolean;
}) {
  if (items.length === 0) return null;

  return (
    <nav
      aria-label="Role navigation"
      className={`${
        mobilePreview ? 'sticky bottom-0 z-30' : 'lg:hidden fixed bottom-0 left-0 right-0 z-30'
      } bg-[#0F172A] border-t border-slate-800 px-1 py-1`}
    >
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${Math.min(items.length, 5)}, minmax(0, 1fr))` }}
      >
        {items.slice(0, 5).map((item) => {
          const Icon = item.icon;
          const active = activeId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 transition-colors cursor-pointer ${
                active
                  ? 'text-amber-400 bg-white/10'
                  : 'text-slate-300 hover:text-white hover:bg-white/5'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="text-[10px] font-semibold truncate max-w-full leading-tight">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
