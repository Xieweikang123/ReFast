/** 将 Markdown 图片语法收成 [图片]，便于列表摘要 */
export function stripMemoImages(content: string): string {
  return content.replace(/!\[[^\]]*\]\([^)]+\)/g, "[图片]");
}

/** 提取正文中的本地图片相对路径 `images/...` */
export function extractMemoImageRefs(content: string): string[] {
  const refs: string[] = [];
  const re = /!\[[^\]]*\]\((images\/[^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const rel = m[1];
    if (rel && !rel.includes("..") && !refs.includes(rel)) {
      refs.push(rel);
    }
  }
  return refs;
}

export function firstMemoImageRef(content: string): string | null {
  return extractMemoImageRefs(content)[0] ?? null;
}

/** 从正文移除某张图的 Markdown 引用 */
export function removeMemoImageRef(content: string, rel: string): string {
  const escaped = rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content
    .replace(new RegExp(`!\\[[^\\]]*\\]\\(${escaped}\\)\\n?`, "g"), "")
    .replace(/\n{3,}/g, "\n\n");
}

/** 是否有可保存的实质内容（文字或图片） */
export function hasMemoSubstance(
  title: string,
  content: string
): boolean {
  if (title.trim()) return true;
  const raw = content.trim();
  if (!raw) return false;
  if (extractMemoImageRefs(raw).length > 0) return true;
  return stripMemoImages(raw).replace(/\s+/g, "").length > 0;
}

/** 列表/搜索用的纯文本预览 */
export function getMemoContentPreview(
  content: string | null | undefined,
  maxLen = 80
): string {
  const raw = (content ?? "").trim();
  if (!raw) return "(无内容)";
  const stripped = stripMemoImages(raw).replace(/\s+/g, " ").trim();
  if (!stripped) return "[图片]";
  if (stripped.length <= maxLen) return stripped;
  return `${stripped.slice(0, maxLen)}...`;
}

/** 列表内本地过滤：匹配标题或正文预览（忽略大小写） */
export function filterMemosByQuery<
  T extends { title: string; content: string },
>(memos: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return memos;
  return memos.filter((m) => {
    if (m.title.toLowerCase().includes(q)) return true;
    const preview = getMemoContentPreview(m.content, 200).toLowerCase();
    if (preview.includes(q)) return true;
    return m.content.toLowerCase().includes(q);
  });
}

/** 迷你目录条目：h1–h3 */
export type MemoHeading = {
  id: string;
  level: 1 | 2 | 3;
  text: string;
  /** 源码中标题行起始 offset（与 remark/hast position 对齐，抗 StrictMode 双调用） */
  sourceOffset: number;
};

/** 生成稳定、可作 DOM id 的 slug（中文保留） */
export function slugifyMemoHeading(text: string): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}\-_]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return base || "section";
}

/**
 * 匹配 ATX 标题行：只认 `# 标题`（# 后必须有空格），与 CommonMark / ReactMarkdown 一致。
 */
export const MEMO_HEADING_LINE_RE = /^(#{1,3})\s+(.+?)\s*$/;

/**
 * 从 Markdown 提取 h1–h3（跳过 fenced code）。
 * id 同文去重加 -2、-3…；带 sourceOffset 供预览 DOM 稳定挂 id。
 */
export function extractMemoHeadings(
  content: string | null | undefined
): MemoHeading[] {
  const raw = content ?? "";
  if (!raw.trim()) return [];

  const headings: MemoHeading[] = [];
  const used = new Map<string, number>();
  let inFence = false;
  let offset = 0;

  while (offset <= raw.length) {
    const nextNl = raw.indexOf("\n", offset);
    const lineEnd = nextNl === -1 ? raw.length : nextNl;
    let line = raw.slice(offset, lineEnd);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    const sourceOffset = offset;

    const fence = line.trimStart().match(/^```/);
    if (fence) {
      inFence = !inFence;
    } else if (!inFence) {
      const m = line.match(MEMO_HEADING_LINE_RE);
      if (m) {
        const level = m[1].length as 1 | 2 | 3;
        const text = m[2].replace(/\s+#+\s*$/, "").trim();
        if (text) {
          const base = slugifyMemoHeading(text);
          const n = (used.get(base) ?? 0) + 1;
          used.set(base, n);
          const id = n === 1 ? base : `${base}-${n}`;
          headings.push({ id, level, text, sourceOffset });
        }
      }
    }

    if (nextNl === -1) break;
    offset = nextNl + 1;
  }

  return headings;
}

/** 按 hast 源码 offset 查找标题 id（双渲染时同一 node 仍稳定） */
export function findMemoHeadingIdBySourceOffset(
  headings: MemoHeading[],
  sourceOffset: number | undefined
): string | undefined {
  if (sourceOffset == null || !Number.isFinite(sourceOffset)) return undefined;
  return headings.find((h) => h.sourceOffset === sourceOffset)?.id;
}

/** 标题相对滚动容器内容顶部的偏移 */
export function getMemoHeadingOffsetTop(
  scrollRoot: HTMLElement,
  el: HTMLElement
): number {
  const rootRect = scrollRoot.getBoundingClientRect();
  return el.getBoundingClientRect().top - rootRect.top + scrollRoot.scrollTop;
}

const scrollAnimByRoot = new WeakMap<HTMLElement, number>();

/** 短动画滚到目标 scrollTop（默认约 160ms；同容器连点会取消上一段动画） */
export function animateScrollTop(
  scrollRoot: HTMLElement,
  targetTop: number,
  durationMs = 160
): void {
  const prev = scrollAnimByRoot.get(scrollRoot);
  if (prev != null) cancelAnimationFrame(prev);

  const start = scrollRoot.scrollTop;
  const delta = targetTop - start;
  if (Math.abs(delta) < 1 || durationMs <= 0) {
    scrollRoot.scrollTop = targetTop;
    scrollAnimByRoot.delete(scrollRoot);
    return;
  }
  const t0 = performance.now();
  const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
  const step = (now: number) => {
    const p = Math.min(1, (now - t0) / durationMs);
    scrollRoot.scrollTop = start + delta * easeOutCubic(p);
    if (p < 1) {
      const id = requestAnimationFrame(step);
      scrollAnimByRoot.set(scrollRoot, id);
    } else {
      scrollAnimByRoot.delete(scrollRoot);
    }
  };
  const id = requestAnimationFrame(step);
  scrollAnimByRoot.set(scrollRoot, id);
}

/**
 * 将标题滚到容器顶部（只动指定 scrollRoot，避免 scrollIntoView 连带外层）。
 * offset：标题距视口顶的留白；默认短动画约 160ms。
 */
export function scrollMemoHeadingIntoContainer(
  scrollRoot: HTMLElement,
  el: HTMLElement,
  offset = 12,
  durationMs = 160
): void {
  const top = Math.max(0, getMemoHeadingOffsetTop(scrollRoot, el) - offset);
  animateScrollTop(scrollRoot, top, durationMs);
}

/**
 * 滚动容器内根据标题元素位置推算当前章节 id。
 * `top` 为标题相对 scrollRoot 内容顶部的偏移。
 * offset 宜小：取「视口顶部附近」最后一条已越过的标题。
 * 接近底部时直接取最后一章（末段标题往往滚不到吸顶线）。
 */
export function resolveActiveMemoHeadingId(
  headingEls: Array<{ id: string; top: number }>,
  scrollTop: number,
  offset = 16,
  scrollMetrics?: { scrollHeight: number; clientHeight: number }
): string | null {
  if (headingEls.length === 0) return null;
  if (
    scrollMetrics &&
    scrollMetrics.scrollHeight > scrollMetrics.clientHeight &&
    scrollTop + scrollMetrics.clientHeight >= scrollMetrics.scrollHeight - 2
  ) {
    return headingEls[headingEls.length - 1].id;
  }
  let active = headingEls[0].id;
  const threshold = scrollTop + offset;
  for (const h of headingEls) {
    if (h.top <= threshold + 0.5) active = h.id;
    else break;
  }
  return active;
}

/**
 * 在 WYSIWYG 根节点里按 extract 顺序匹配标题行。
 * 对不上的「伪标题」（如代码块里的 # 行）会跳过，避免错位。
 */
export function matchEditorHeadingElements(
  root: HTMLElement,
  headings: MemoHeading[]
): Array<{ id: string; el: HTMLElement }> {
  if (headings.length === 0) return [];
  const blocks = Array.from(root.children) as HTMLElement[];
  const out: Array<{ id: string; el: HTMLElement }> = [];
  let bi = 0;
  for (const expected of headings) {
    while (bi < blocks.length) {
      const el = blocks[bi++];
      const text = (el.textContent ?? "").trim();
      const m = text.match(MEMO_HEADING_LINE_RE);
      if (!m) continue;
      const level = m[1].length as 1 | 2 | 3;
      const title = m[2].replace(/\s+#+\s*$/, "").trim();
      if (level === expected.level && title === expected.text) {
        out.push({ id: expected.id, el });
        break;
      }
    }
  }
  return out;
}
