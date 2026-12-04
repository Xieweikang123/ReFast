import type { MemoItem } from "../types";

/** 丢弃未保存备忘录编辑时的确认文案 */
export const MEMO_DISCARD_CONFIRM_MESSAGE = "有未保存的修改，确定丢弃吗？";

/** 删除备忘录时的确认文案 */
export const MEMO_DELETE_CONFIRM_MESSAGE = "确定要删除这条备忘录吗？";

/** 全局：上次打开备忘录用的编辑/预览模式（localStorage） */
export type MemoViewMode = "edit" | "preview";

const MEMO_VIEW_MODE_KEY = "memo:view-mode";
/** 旧版按条记忆的 key，读到后清掉 */
const LEGACY_MEMO_VIEW_MODES_KEY = "memo:view-modes";

function clearLegacyMemoViewModes(): void {
  try {
    if (localStorage.getItem(LEGACY_MEMO_VIEW_MODES_KEY) != null) {
      localStorage.removeItem(LEGACY_MEMO_VIEW_MODES_KEY);
    }
  } catch {
    // ignore
  }
}

/** 读取全局上次模式；无记录则默认编辑 */
export function getMemoViewMode(): MemoViewMode {
  clearLegacyMemoViewModes();
  try {
    const raw = localStorage.getItem(MEMO_VIEW_MODE_KEY);
    if (raw === "edit" || raw === "preview") return raw;
  } catch {
    // ignore
  }
  return "edit";
}

/** 记住全局编辑/预览模式 */
export function setMemoViewMode(mode: MemoViewMode): void {
  if (mode !== "edit" && mode !== "preview") return;
  try {
    clearLegacyMemoViewModes();
    if (localStorage.getItem(MEMO_VIEW_MODE_KEY) === mode) return;
    localStorage.setItem(MEMO_VIEW_MODE_KEY, mode);
  } catch {
    // 忽略无 localStorage / 配额满
  }
}

/** 备忘录独立窗口：刷新后恢复列表/详情位置（sessionStorage） */
export type MemoWindowRoute =
  | { view: "list" }
  | { view: "new" }
  | { view: "detail"; memoId: string; mode: MemoViewMode };

const MEMO_WINDOW_ROUTE_KEY = "memo:window-route";

/** 读取窗口路由；无效则回列表 */
export function readMemoWindowRoute(): MemoWindowRoute {
  try {
    const raw = sessionStorage.getItem(MEMO_WINDOW_ROUTE_KEY);
    if (!raw) return { view: "list" };
    const parsed = JSON.parse(raw) as Partial<MemoWindowRoute> & {
      memoId?: unknown;
      mode?: unknown;
    };
    if (parsed?.view === "list" || parsed?.view === "new") {
      return { view: parsed.view };
    }
    if (
      parsed?.view === "detail" &&
      typeof parsed.memoId === "string" &&
      parsed.memoId &&
      (parsed.mode === "edit" || parsed.mode === "preview")
    ) {
      return {
        view: "detail",
        memoId: parsed.memoId,
        mode: parsed.mode,
      };
    }
  } catch {
    // ignore
  }
  return { view: "list" };
}

/** 写入窗口路由（刷新可恢复） */
export function writeMemoWindowRoute(route: MemoWindowRoute): void {
  try {
    sessionStorage.setItem(MEMO_WINDOW_ROUTE_KEY, JSON.stringify(route));
  } catch {
    // ignore
  }
}

/**
 * 编辑中的标题/正文相对基线是否有未保存改动。
 * 新建时基线为空串；编辑时基线为原备忘录的 title/content。
 */
export function isMemoEditDirty(
  editTitle: string,
  editContent: string,
  baselineTitle = "",
  baselineContent = ""
): boolean {
  return editTitle !== baselineTitle || editContent !== baselineContent;
}

/** 快速复制优先用标题（列表主行），标题空则退到正文 */
export function getMemoPrimaryCopyText(
  memo: Pick<MemoItem, "title" | "content">
): string {
  const title = memo.title?.trim() ?? "";
  if (title) return title;
  return memo.content?.trim() ?? "";
}

export function getMemoTitleText(
  memo: Pick<MemoItem, "title">
): string {
  return memo.title?.trim() ?? "";
}

export function getMemoContentText(
  memo: Pick<MemoItem, "content">
): string {
  return memo.content?.trim() ?? "";
}

/** 复制 AI 提示词成功后的短反馈文案 */
export const MEMO_AI_PROMPT_COPIED_MESSAGE = "已复制提示词";

/** 复制备忘录 .md 路径成功后的短反馈文案 */
export const MEMO_PATH_COPIED_MESSAGE = "已复制路径";

/** 拼接备忘录 Markdown 绝对路径：`{root}/{id}.md`（兼容 / 与 \） */
export function joinMemoMdPath(root: string, memoId: string): string {
  const trimmed = root.replace(/[/\\]+$/, "");
  const sep = trimmed.includes("\\") || /^[a-zA-Z]:/.test(trimmed) ? "\\" : "/";
  return `${trimmed}${sep}${memoId}.md`;
}

/** 全局：让 AI 阅读整个备忘录目录 */
export function buildMemosRootAiPrompt(absolutePath: string): string {
  return `请阅读我的 ReFast 备忘录目录下的 Markdown 笔记（含 images 相对路径图片），目录：${absolutePath}。先列出笔记再按我的问题回答。`;
}

/** 单条：让 AI 阅读指定备忘录 .md 文件 */
export function buildMemoFileAiPrompt(filePath: string): string {
  return `请阅读这篇备忘录并回答我的问题：${filePath}`;
}
