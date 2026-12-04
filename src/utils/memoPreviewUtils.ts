import { buildEditorBlockSourceOffsets } from "./memoWysiwygUtils";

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

/**
 * 预览 ↔ 编辑切换时的滚动锚点。
 * `charOffset` = 原文 UTF-16 下标；两边都滚到该字符附近，避免「一大段 vs 多行」错位。
 */
export type MemoScrollAnchor =
  | { type: "source"; charOffset: number }
  | { type: "ratio"; ratio: number };

/** 带源码 offset 的内容块（预览 hast 块 / 编辑行） */
export type MemoSourceBlock = { offset: number; el: HTMLElement };

/** 在预览 DOM 中按 id 收集已挂载的标题元素 */
export function findPreviewHeadingElements(
  scope: HTMLElement,
  content: string
): Array<{ id: string; el: HTMLElement }> {
  const out: Array<{ id: string; el: HTMLElement }> = [];
  for (const h of extractMemoHeadings(content)) {
    const el =
      scope.querySelector(`[id="${CSS.escape(h.id)}"]`) ??
      scope.querySelector(`#${CSS.escape(h.id)}`);
    if (el instanceof HTMLElement) out.push({ id: h.id, el });
  }
  return out;
}

/** 预览滚动容器内吸顶目录高度（作视口锚线） */
export function measureMemoStickyTocOffset(scrollRoot: HTMLElement): number {
  const toc = scrollRoot.querySelector('[aria-label="目录"]');
  if (!(toc instanceof HTMLElement)) return 0;
  return toc.offsetHeight;
}

/** 从预览 DOM 收集带 data-memo-source-offset 的块 */
export function collectPreviewSourceBlocks(
  scope: HTMLElement
): MemoSourceBlock[] {
  const nodes = scope.querySelectorAll("[data-memo-source-offset]");
  const out: MemoSourceBlock[] = [];
  for (const node of Array.from(nodes)) {
    if (!(node instanceof HTMLElement)) continue;
    const raw = node.getAttribute("data-memo-source-offset");
    const offset = raw != null ? Number(raw) : NaN;
    if (!Number.isFinite(offset)) continue;
    out.push({ offset, el: node });
  }
  out.sort((a, b) => a.offset - b.offset);
  return out;
}

/**
 * 编辑区子块 ↔ 源码 offset。
 * 用当前 markdown 重算 offset，避免编辑后 DOM 属性过期。
 */
export function collectEditorSourceBlocks(
  editorRoot: HTMLElement,
  content: string
): MemoSourceBlock[] {
  const offsets = buildEditorBlockSourceOffsets(content);
  const children = Array.from(editorRoot.children) as HTMLElement[];
  const n = Math.min(children.length, offsets.length);
  const out: MemoSourceBlock[] = [];
  for (let i = 0; i < n; i++) {
    out.push({ offset: offsets[i], el: children[i] });
  }
  const last = offsets[offsets.length - 1] ?? 0;
  for (let i = n; i < children.length; i++) {
    out.push({ offset: last, el: children[i] });
  }
  return out;
}

/** 源码位置处或之前最近的标题 id（恢复后钉 TOC） */
export function findMemoHeadingIdAtOrBefore(
  headings: MemoHeading[],
  offset: number
): string | undefined {
  let id: string | undefined;
  for (const h of headings) {
    if (h.sourceOffset <= offset) id = h.id;
    else break;
  }
  return id;
}

function sortBlocksByOffset(blocks: MemoSourceBlock[]): MemoSourceBlock[] {
  return [...blocks].sort((a, b) => a.offset - b.offset);
}

function blockSourceEnd(
  sorted: MemoSourceBlock[],
  index: number,
  contentLength: number
): number {
  if (index + 1 < sorted.length) return sorted[index + 1].offset;
  return Math.max(contentLength, sorted[index]?.offset ?? 0);
}

function findBlockContaining(
  blocks: MemoSourceBlock[],
  node: Node | null
): MemoSourceBlock | null {
  let cur: Node | null = node;
  while (cur) {
    if (cur instanceof HTMLElement) {
      for (const b of blocks) {
        if (b.el === cur) return b;
      }
    }
    cur = cur.parentNode;
  }
  return null;
}

function textOffsetWithinElement(
  el: HTMLElement,
  targetNode: Node,
  targetOffset: number
): number {
  try {
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    range.setEnd(targetNode, targetOffset);
    return range.toString().length;
  } catch {
    return 0;
  }
}

/** 在元素文本第 n 个字符处取视口矩形（用于精确滚到字符） */
export function getClientRectAtTextOffset(
  el: HTMLElement,
  textOffset: number
): DOMRect | null {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, textOffset);
  let node = walker.nextNode() as Text | null;
  while (node) {
    const len = node.length;
    if (remaining <= len) {
      const range = doc.createRange();
      const at = Math.min(len, Math.max(0, remaining));
      range.setStart(node, at);
      range.collapse(true);
      const rects =
        typeof range.getClientRects === "function"
          ? range.getClientRects()
          : null;
      if (rects && rects.length > 0) return rects[0];
      if (typeof range.getBoundingClientRect === "function") {
        const box = range.getBoundingClientRect();
        if (box.height > 0 || box.width > 0) return box;
      }
      break;
    }
    remaining -= len;
    node = walker.nextNode() as Text | null;
  }
  return el.getBoundingClientRect();
}

function caretRangeAtReadingLine(
  scrollRoot: HTMLElement,
  spyOffset: number
): Range | null {
  const doc = scrollRoot.ownerDocument;
  const rect = scrollRoot.getBoundingClientRect();
  const x = rect.left + Math.min(Math.max(rect.width / 2, 32), rect.width - 8);
  const y = rect.top + spyOffset + 1;
  const extended = doc as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof extended.caretRangeFromPoint === "function") {
    return extended.caretRangeFromPoint(x, y);
  }
  if (typeof extended.caretPositionFromPoint === "function") {
    const pos = extended.caretPositionFromPoint(x, y);
    if (!pos) return null;
    try {
      const range = doc.createRange();
      range.setStart(pos.offsetNode, pos.offset);
      range.collapse(true);
      return range;
    } catch {
      return null;
    }
  }
  return null;
}

function mapDomOffsetToSourceChar(
  blockOffset: number,
  blockEnd: number,
  domOffset: number,
  domLength: number
): number {
  const span = Math.max(1, blockEnd - blockOffset);
  const domLen = Math.max(1, domLength);
  if (Math.abs(span - domLen) <= 2) {
    return blockOffset + Math.min(span, Math.max(0, domOffset));
  }
  return (
    blockOffset + Math.round((Math.min(domLen, Math.max(0, domOffset)) / domLen) * span)
  );
}

function mapSourceCharToDomOffset(
  blockOffset: number,
  blockEnd: number,
  charOffset: number,
  domLength: number
): number {
  const span = Math.max(1, blockEnd - blockOffset);
  const local = Math.min(span, Math.max(0, charOffset - blockOffset));
  const domLen = Math.max(1, domLength);
  if (Math.abs(span - domLen) <= 2) {
    return Math.min(domLen, local);
  }
  return Math.round((local / span) * domLen);
}

/**
 * 在视口锚线处抓取原文字符下标。
 * 优先 caretRangeFromPoint；失败则按块顶 + 高度比例估算。
 */
export function captureMemoScrollAnchor(
  scrollRoot: HTMLElement,
  blocks: MemoSourceBlock[],
  spyOffset = 24,
  contentLength = 0
): MemoScrollAnchor {
  const contentLen = Math.max(0, contentLength);
  if (blocks.length === 0) {
    const max = Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight);
    return {
      type: "ratio",
      ratio: max > 0 ? scrollRoot.scrollTop / max : 0,
    };
  }

  const sorted = sortBlocksByOffset(blocks);
  const caret = caretRangeAtReadingLine(scrollRoot, spyOffset);
  if (caret) {
    const hit = findBlockContaining(blocks, caret.startContainer);
    if (hit) {
      const idx = sorted.findIndex((b) => b.el === hit.el);
      const end = blockSourceEnd(sorted, Math.max(0, idx), contentLen);
      const domOff = textOffsetWithinElement(
        hit.el,
        caret.startContainer,
        caret.startOffset
      );
      const domLen = (hit.el.textContent ?? "").length;
      const charOffset = mapDomOffsetToSourceChar(
        hit.offset,
        end,
        domOff,
        domLen
      );
      const clamped = Math.max(0, charOffset);
      return {
        type: "source",
        charOffset: contentLen > 0 ? Math.min(contentLen, clamped) : clamped,
      };
    }
  }

  // 回退：视觉上压在锚线下的块 + 高度比例
  const mark = scrollRoot.scrollTop + spyOffset;
  const visual = sorted
    .map((b) => ({
      ...b,
      top: getMemoHeadingOffsetTop(scrollRoot, b.el),
      height: Math.max(1, b.el.getBoundingClientRect().height),
    }))
    .sort((a, b) => a.top - b.top || a.offset - b.offset);
  let hit = visual[0];
  for (const b of visual) {
    if (b.top <= mark + 0.5) hit = b;
    else break;
  }
  const idx = sorted.findIndex((b) => b.el === hit.el);
  const end = blockSourceEnd(sorted, Math.max(0, idx), contentLen);
  const progress = Math.min(1, Math.max(0, (mark - hit.top) / hit.height));
  const charOffset =
    hit.offset + Math.round(progress * Math.max(1, end - hit.offset));
  const clamped = Math.max(0, charOffset);
  return {
    type: "source",
    charOffset: contentLen > 0 ? Math.min(contentLen, clamped) : clamped,
  };
}

/**
 * 滚到原文字符位置。
 * 返回命中块的 source offset（便于映射标题 id）。
 */
export function applyMemoScrollAnchor(
  scrollRoot: HTMLElement,
  blocks: MemoSourceBlock[],
  anchor: MemoScrollAnchor,
  offset = 12,
  durationMs = 0,
  contentLength = 0
): number | null {
  if (anchor.type === "source" && blocks.length > 0) {
    const contentLen = Math.max(0, contentLength);
    const sorted = sortBlocksByOffset(blocks);
    const S = Math.max(0, anchor.charOffset);
    let hitIdx = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].offset <= S) hitIdx = i;
      else break;
    }
    const hit = sorted[hitIdx];
    const end = blockSourceEnd(sorted, hitIdx, contentLen);
    const domLen = (hit.el.textContent ?? "").length;
    const domTarget = mapSourceCharToDomOffset(
      hit.offset,
      end,
      S,
      domLen
    );
    const marker = getClientRectAtTextOffset(hit.el, domTarget);
    if (marker) {
      const rootRect = scrollRoot.getBoundingClientRect();
      const top =
        marker.top - rootRect.top + scrollRoot.scrollTop;
      animateScrollTop(scrollRoot, Math.max(0, top - offset), durationMs);
      return hit.offset;
    }
    const progress =
      Math.max(1, end - hit.offset) > 0
        ? Math.min(1, Math.max(0, (S - hit.offset) / Math.max(1, end - hit.offset)))
        : 0;
    const top = getMemoHeadingOffsetTop(scrollRoot, hit.el);
    const height = Math.max(1, hit.el.getBoundingClientRect().height);
    animateScrollTop(
      scrollRoot,
      Math.max(0, top + height * progress - offset),
      durationMs
    );
    return hit.offset;
  }
  const ratio = anchor.type === "ratio" ? anchor.ratio : 0;
  const max = Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight);
  scrollRoot.scrollTop = max * Math.min(1, Math.max(0, ratio));
  return null;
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
