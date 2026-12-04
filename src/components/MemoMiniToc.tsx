import type { MemoHeading } from "../utils/memoPreviewUtils";

const MIN_HEADINGS = 1;

interface MemoMiniTocProps {
  headings: MemoHeading[];
  activeId: string | null;
  onSelect: (id: string) => void;
  className?: string;
}

/**
 * 顶部胶囊目录（常驻展开）。
 */
export function MemoMiniToc({
  headings,
  activeId,
  onSelect,
  className = "",
}: MemoMiniTocProps) {
  if (headings.length < MIN_HEADINGS) return null;

  return (
    <nav
      aria-label="目录"
      className={`w-full shrink-0 ${className}`.trim()}
    >
      <ul className="flex flex-wrap gap-1">
        {headings.map((h) => {
          const active = activeId === h.id;
          return (
            <li key={h.id}>
              <button
                type="button"
                title={h.text}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onSelect(h.id);
                }}
                className={`max-w-[10rem] truncate rounded-full px-2.5 py-1 text-left text-[13px] leading-snug transition-colors ${
                  active
                    ? "bg-sky-500 font-medium text-white"
                    : "bg-white/90 text-slate-600 ring-1 ring-slate-200/80 hover:bg-white hover:text-slate-900"
                }`}
              >
                {h.text}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
