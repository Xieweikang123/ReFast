/**
 * 启动器剪贴板静默建议：路径 / URL / JSON / 公式 / 换算 / hex / 多行算式
 * 只产出建议，不自动改 query。路径建议用于一键打开对应文件夹。
 */

import type { tauriApi } from "../api/tauri";
import { extractUrls, isMathExpression } from "./launcherUtils";
import {
  convertUnit,
  evaluateMathExpression,
} from "./instantToolsUtils";

export type ClipboardSuggestionKind =
  | "path"
  | "url"
  | "json"
  | "calc"
  | "unit"
  | "hex"
  | "calc_pad";

export interface ClipboardSuggestion {
  kind: ClipboardSuggestionKind;
  /** 动作使用的完整内容 */
  raw: string;
  message: string;
  actionLabel: string;
  testId: string;
  /** 路径建议：目标是否为文件夹（文件夹直接打开；文件则打开所在目录并选中） */
  isFolder?: boolean;
}

/** 复制后右下角提示只针对能立刻打开的网址 / 本机路径 */
export function isClipboardQuickOpenSuggestion(
  suggestion: ClipboardSuggestion | null | undefined
): suggestion is ClipboardSuggestion {
  return suggestion?.kind === "path" || suggestion?.kind === "url";
}

const JSON_MAX_CHARS = 200_000;
const HEX_BARE_MIN = 8;
const HEX_BARE_MAX = 256;
const PREVIEW_MAX = 48;

export function truncatePreview(text: string, max = PREVIEW_MAX): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(0, max - 1))}…`;
}

/** 去首尾引号、统一取首行（路径/URL 用） */
export function normalizeClipboardFirstLine(text: string): string {
  let s = text.replace(/^\uFEFF/, "").trim();
  s = s.replace(/^["']|["']$/g, "");
  s = s.split(/\r?\n/)[0] ?? "";
  return s.trim().replace(/^["']|["']$/g, "");
}

export function looksLikeFilesystemPath(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s)) return false;
  return (
    s.includes("\\") ||
    s.includes("/") ||
    /^[A-Za-z]:/.test(s) ||
    s.startsWith("\\\\")
  );
}

/** Windows 绝对路径：盘符或 UNC。相对路径、网址不当作剪贴板路径候选。 */
export function looksLikeAbsoluteWindowsPath(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s)) return false;
  return /^[A-Za-z]:[\\/]/.test(s) || s.startsWith("\\\\");
}

/** `file:///D:/foo` → `D:\foo`；解不出则 null */
export function fileUrlToWindowsPath(url: string): string | null {
  const trimmed = url.trim();
  if (!/^file:/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    let pathname = decodeURIComponent(parsed.pathname || "");
    if (/^\/[A-Za-z]:/.test(pathname)) {
      pathname = pathname.slice(1);
    }
    if (!pathname) return null;
    return pathname.replace(/\//g, "\\");
  } catch {
    return null;
  }
}

function trimPathCandidate(raw: string): string {
  let s = raw
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/[，。；;,.、)）\]】>'":]+$/g, "")
    .trim();
  if (/^[A-Za-z]:[\\/]/.test(s)) {
    s = s.replace(/\//g, "\\");
  }
  return s;
}

/** 路径后面常跟中文说明、全角括号、体积备注，从这些字符起截断 */
const PATH_TAIL_CUT = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;

function expandPathCandidate(path: string): string[] {
  const variants: string[] = [];
  const add = (raw: string) => {
    const s = trimPathCandidate(raw);
    if (!s) return;
    if (variants.some((existing) => existing.toLowerCase() === s.toLowerCase())) {
      return;
    }
    variants.push(s);
  };

  add(path);
  const cut = path.search(PATH_TAIL_CUT);
  if (cut >= 3) {
    add(path.slice(0, cut));
  }
  const noTrailNote = path.replace(/\s*[\(（\[【].*$/u, "");
  if (noTrailNote !== path) {
    add(noTrailNote);
  }
  return variants;
}

const MAX_PATH_CANDIDATES = 8;

/**
 * 从剪贴板文本抽出 Windows 绝对路径候选（尚未检查是否存在）。
 * 覆盖：整行路径、引号包裹、file://、夹在一段话里的盘符/UNC 路径。
 */
export function extractFilesystemPathCandidates(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  const push = (raw: string | null | undefined) => {
    if (!raw) return;
    let s = trimPathCandidate(raw);
    if (/^file:/i.test(s)) {
      const converted = fileUrlToWindowsPath(s);
      if (!converted) return;
      s = converted;
    }
    for (const variant of expandPathCandidate(s)) {
      if (!looksLikeAbsoluteWindowsPath(variant)) continue;
      if (out.some((existing) => existing.toLowerCase() === variant.toLowerCase())) {
        continue;
      }
      out.push(variant);
    }
  };

  push(normalizeClipboardFirstLine(text));

  for (const match of text.matchAll(/["']([^"']+)["']/g)) {
    push(match[1]);
  }

  for (const match of text.matchAll(/file:[^\s"'<>]+/gi)) {
    push(match[0]);
  }

  // 夹在中文句子里时，路径停在汉字/全角标点前，避免把后面的说明吞进去。
  // 盘符必须在词边界，避免把 https://、file:/// 里的 s:/、e:/ 当成路径。
  for (const match of text.matchAll(
    /(?:^|[^A-Za-z0-9])(([A-Za-z]:[\\/]|\\\\)[^\r\n"'<>|*?\u3000-\u303f\u3400-\u9fff\uff00-\uffef]*)/g
  )) {
    push(match[1]);
  }

  return out.slice(0, MAX_PATH_CANDIDATES);
}

export function looksLikeUrl(text: string): boolean {
  return /^https?:\/\/\S+/i.test(text.trim());
}

export function tryParseJsonSuggestion(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.length > JSON_MAX_CHARS) return null;
  const head = trimmed[0];
  if (head !== "{" && head !== "[") return null;
  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    return null;
  }
}

/** 0x… 或收紧后的纯 hex 串 */
export function looksLikeHexPayload(text: string): boolean {
  const s = text.trim().replace(/\s+/g, "");
  if (!s) return false;

  if (/^0x[0-9a-fA-F]{2,}$/i.test(s)) {
    return true;
  }

  if (s.length < HEX_BARE_MIN || s.length > HEX_BARE_MAX) return false;
  if (s.length % 2 !== 0) return false;
  if (!/^[0-9a-fA-F]+$/.test(s)) return false;
  // 至少含一个 a-f，避免纯十进制电话/订单号误伤
  if (!/[a-fA-F]/.test(s)) return false;
  return true;
}

function nonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/** 多行且至少两行可算 */
export function detectMultilineCalcPad(text: string): string | null {
  const lines = nonEmptyLines(text);
  if (lines.length < 2) return null;
  let mathLines = 0;
  for (const line of lines) {
    if (evaluateMathExpression(line) !== null || isMathExpression(line)) {
      mathLines += 1;
    }
  }
  if (mathLines < 2) return null;
  return text.trim();
}

function pathSuggestion(raw: string, isFolder: boolean): ClipboardSuggestion {
  return {
    kind: "path",
    raw,
    isFolder,
    message: isFolder
      ? `剪贴板有文件夹：${truncatePreview(raw)}`
      : `剪贴板有文件：${truncatePreview(raw)}`,
    actionLabel: "打开文件夹",
    testId: "clipboard-suggest-path-button",
  };
}

/**
 * 在已拿到剪贴板文本 / HDROP / 路径是否存在 的前提下做优先级匹配（便于单测）。
 * pathExists 为 true 的候选路径才会出 path 建议。
 */
export function detectClipboardSuggestion(input: {
  text?: string | null;
  filePath?: string | null;
  /** 已确认存在的路径（text 抽出或 HDROP） */
  existingPath?: string | null;
  existingPathIsFolder?: boolean | null;
}): ClipboardSuggestion | null {
  const text = input.text ?? "";
  const existingPath = input.existingPath?.trim() || null;

  if (existingPath) {
    return pathSuggestion(existingPath, Boolean(input.existingPathIsFolder));
  }

  const firstLine = text ? normalizeClipboardFirstLine(text) : "";
  const embeddedUrl = text
    ? extractUrls(text)[0]?.replace(/[，。；;,.、)）\]】>'"]+$/g, "") ?? null
    : null;
  const url =
    firstLine && looksLikeUrl(firstLine) ? firstLine.trim() : embeddedUrl;

  if (url) {
    return {
      kind: "url",
      raw: url,
      message: `剪贴板有链接：${truncatePreview(url)}`,
      actionLabel: "打开",
      testId: "clipboard-suggest-url-button",
    };
  }

  const json = text ? tryParseJsonSuggestion(text) : null;
  if (json) {
    return {
      kind: "json",
      raw: json,
      message: "剪贴板是 JSON",
      actionLabel: "格式化",
      testId: "clipboard-suggest-json-button",
    };
  }

  const singleLine = nonEmptyLines(text).length <= 1;
  if (singleLine && firstLine) {
    const calcValue = evaluateMathExpression(firstLine);
    if (calcValue !== null) {
      return {
        kind: "calc",
        raw: firstLine,
        message: `剪贴板公式：${truncatePreview(firstLine)} → ${calcValue}`,
        actionLabel: "填入",
        testId: "clipboard-suggest-calc-button",
      };
    }

    const unit = convertUnit(firstLine);
    if (unit) {
      return {
        kind: "unit",
        raw: firstLine,
        message: `剪贴板换算：${truncatePreview(unit.displayName)}`,
        actionLabel: "填入",
        testId: "clipboard-suggest-unit-button",
      };
    }

    if (looksLikeHexPayload(firstLine)) {
      return {
        kind: "hex",
        raw: firstLine,
        message: `剪贴板像十六进制：${truncatePreview(firstLine)}`,
        actionLabel: "转换",
        testId: "clipboard-suggest-hex-button",
      };
    }
  }

  const pad = text ? detectMultilineCalcPad(text) : null;
  if (pad) {
    return {
      kind: "calc_pad",
      raw: pad,
      message: "剪贴板有多行算式",
      actionLabel: "稿纸",
      testId: "clipboard-suggest-calc-pad-button",
    };
  }

  // HDROP 未在 existingPath 里确认存在时不提示；无 text 也无建议
  void input.filePath;
  return null;
}

type ClipboardApi = Pick<
  typeof tauriApi,
  "getClipboardText" | "getClipboardFilePath" | "checkPathExists"
>;

/** 读系统剪贴板并解析出一条建议（或 null） */
export async function resolveClipboardSuggestion(
  api: ClipboardApi
): Promise<ClipboardSuggestion | null> {
  let text: string | null = null;
  let filePath: string | null = null;
  try {
    text = await api.getClipboardText();
  } catch {
    text = null;
  }
  try {
    filePath = await api.getClipboardFilePath();
  } catch {
    filePath = null;
  }

  let existingPath: string | null = null;
  let existingPathIsFolder = false;

  const candidates: string[] = [];
  if (filePath && filePath.trim()) {
    candidates.push(filePath.trim());
  }
  if (text) {
    for (const candidate of extractFilesystemPathCandidates(text)) {
      if (
        !candidates.some(
          (existing) => existing.toLowerCase() === candidate.toLowerCase()
        )
      ) {
        candidates.push(candidate);
      }
    }
  }

  for (const candidate of candidates) {
    try {
      const item = await api.checkPathExists(candidate);
      if (item) {
        existingPath = item.path || candidate;
        existingPathIsFolder = Boolean(item.is_folder);
        break;
      }
    } catch {
      // ignore
    }
  }

  return detectClipboardSuggestion({
    text,
    filePath,
    existingPath,
    existingPathIsFolder,
  });
}
