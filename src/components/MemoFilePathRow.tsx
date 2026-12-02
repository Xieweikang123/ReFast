/** 预览顶栏：备忘录 .md 绝对路径 + 一键复制 */
export function MemoFilePathRow({
  path,
  onCopy,
}: {
  path: string;
  onCopy: () => void | Promise<void>;
}) {
  return (
    <div className="mt-2.5 flex min-w-0 items-center gap-2">
      <p
        className="min-w-0 flex-1 truncate font-mono text-[11.5px] leading-snug text-slate-400"
        title={path}
      >
        {path}
      </p>
      <button
        type="button"
        data-memo-control
        onClick={() => void onCopy()}
        className="shrink-0 rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 shadow-sm transition-colors hover:border-slate-300 hover:bg-slate-50"
        title="复制文件路径"
      >
        复制路径
      </button>
    </div>
  );
}
