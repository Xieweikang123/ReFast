/**
 * 文件历史「顶 N 条」异步验活：搜索结果先展示，再后台确认本地路径是否仍存在。
 * 不存在则从 open_history / UI 缓存摘掉，避免点开才弹「启动失败」。
 */

import type { MutableRefObject } from "react";
import type { FileHistoryItem } from "../types";
import { normalizePathForHistory } from "./launcherUtils";
import { tauriApi } from "../api/tauri";

/** 每次搜索最多验活条数（与图标异步抽取的 top-10 同量级） */
export const FILE_HISTORY_EXISTENCE_CHECK_LIMIT = 15;

/**
 * 是否应对该历史路径做本地存在性检查。
 * URL / UWP shell / UNC 网络路径跳过（避免误删或卡住）。
 */
export function shouldVerifyFileHistoryPath(path: string): boolean {
  const trimmed = (path || "").trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  if (/^shell:/i.test(trimmed) || /^ms-settings:/i.test(trimmed)) return false;
  // UNC（\\server\share）上 Path::exists 可能长时间阻塞
  if (trimmed.startsWith("\\\\")) return false;
  return true;
}

/**
 * 从搜索结果里挑出即将展示、需要验活的路径（保序、去重、限 N）。
 */
export function pickFileHistoryPathsToVerify(
  results: FileHistoryItem[],
  limit: number = FILE_HISTORY_EXISTENCE_CHECK_LIMIT
): string[] {
  if (!results.length || limit <= 0) return [];

  const seen = new Set<string>();
  const paths: string[] = [];

  for (const item of results) {
    if (!shouldVerifyFileHistoryPath(item.path)) continue;
    const key = normalizePathForHistory(item.path);
    if (seen.has(key)) continue;
    seen.add(key);
    paths.push(item.path);
    if (paths.length >= limit) break;
  }

  return paths;
}

export function removePathsFromFileHistoryCache(
  cacheRef: MutableRefObject<FileHistoryItem[]>,
  missingPaths: string[]
): void {
  if (!missingPaths.length) return;
  const missing = new Set(missingPaths.map((p) => normalizePathForHistory(p)));
  cacheRef.current = cacheRef.current.filter(
    (item) => !missing.has(normalizePathForHistory(item.path))
  );
}

/**
 * 搜索出文件历史后调度：异步验顶 N 条，缺失则删库并更新列表。
 * 不 await 在搜索热路径上；查询已变则只保证库侧清理、不强行改 UI。
 */
export function scheduleVerifyTopFileHistoryPaths(options: {
  results: FileHistoryItem[];
  searchQuery: string;
  getCurrentQuery: () => string;
  setFilteredFiles: (
    value:
      | FileHistoryItem[]
      | ((prev: FileHistoryItem[]) => FileHistoryItem[])
  ) => void;
  allFileHistoryCacheRef: MutableRefObject<FileHistoryItem[]>;
  limit?: number;
}): void {
  const {
    results,
    searchQuery,
    getCurrentQuery,
    setFilteredFiles,
    allFileHistoryCacheRef,
    limit = FILE_HISTORY_EXISTENCE_CHECK_LIMIT,
  } = options;

  const paths = pickFileHistoryPathsToVerify(results, limit);
  if (paths.length === 0) return;

  void (async () => {
    let purged: string[] = [];
    try {
      purged = await tauriApi.purgeMissingFileHistoryPaths(paths);
    } catch (error) {
      console.warn("[文件历史验活] 批量检查失败:", error);
      return;
    }

    if (!purged.length) return;

    removePathsFromFileHistoryCache(allFileHistoryCacheRef, purged);

    // 查询已变：库已清即可，勿用旧结果覆盖新列表
    if (getCurrentQuery().trim() !== searchQuery.trim()) return;

    const missing = new Set(purged.map((p) => normalizePathForHistory(p)));
    setFilteredFiles((prev) =>
      prev.filter((item) => !missing.has(normalizePathForHistory(item.path)))
    );
  })();
}
