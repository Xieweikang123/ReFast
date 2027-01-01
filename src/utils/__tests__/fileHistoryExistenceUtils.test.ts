import { describe, it, expect, vi, beforeEach } from "vitest";
import type { MutableRefObject } from "react";
import type { FileHistoryItem } from "../../types";
import {
  FILE_HISTORY_EXISTENCE_CHECK_LIMIT,
  shouldVerifyFileHistoryPath,
  pickFileHistoryPathsToVerify,
  removePathsFromFileHistoryCache,
  scheduleVerifyTopFileHistoryPaths,
} from "../fileHistoryExistenceUtils";

vi.mock("../../api/tauri", () => ({
  tauriApi: {
    purgeMissingFileHistoryPaths: vi.fn(),
  },
}));

import { tauriApi } from "../../api/tauri";

function item(path: string): FileHistoryItem {
  return {
    path,
    name: path.split(/[/\\]/).pop() || path,
    last_used: 1,
    use_count: 1,
  };
}

describe("fileHistoryExistenceUtils", () => {
  describe("shouldVerifyFileHistoryPath", () => {
    it("本地路径应验活", () => {
      expect(shouldVerifyFileHistoryPath("D:\\a\\b.exe")).toBe(true);
      expect(shouldVerifyFileHistoryPath("C:/Users/x/file.txt")).toBe(true);
    });

    it("URL / shell / UNC 应跳过", () => {
      expect(shouldVerifyFileHistoryPath("https://example.com")).toBe(false);
      expect(shouldVerifyFileHistoryPath("http://example.com/a")).toBe(false);
      expect(shouldVerifyFileHistoryPath("shell:AppsFolder\\Foo")).toBe(false);
      expect(shouldVerifyFileHistoryPath("ms-settings:display")).toBe(false);
      expect(shouldVerifyFileHistoryPath("\\\\server\\share\\a.exe")).toBe(false);
      expect(shouldVerifyFileHistoryPath("")).toBe(false);
      expect(shouldVerifyFileHistoryPath("   ")).toBe(false);
    });
  });

  describe("pickFileHistoryPathsToVerify", () => {
    it("保序、限 N、跳过不可验路径并去重", () => {
      const results = [
        item("https://skip.me"),
        item("D:\\a\\one.exe"),
        item("D:/a/one.exe"), // 同路径不同斜杠，应去重
        item("\\\\server\\share\\x"),
        item("D:\\a\\two.exe"),
        item("D:\\a\\three.exe"),
      ];
      expect(pickFileHistoryPathsToVerify(results, 2)).toEqual([
        "D:\\a\\one.exe",
        "D:\\a\\two.exe",
      ]);
    });

    it("默认上限与常量一致", () => {
      const results = Array.from({ length: 30 }, (_, i) =>
        item(`D:\\f\\${i}.exe`)
      );
      expect(pickFileHistoryPathsToVerify(results)).toHaveLength(
        FILE_HISTORY_EXISTENCE_CHECK_LIMIT
      );
    });
  });

  describe("removePathsFromFileHistoryCache", () => {
    it("按规范化路径从缓存移除", () => {
      const cacheRef: MutableRefObject<FileHistoryItem[]> = {
        current: [
          item("D:\\a\\keep.exe"),
          item("D:\\a\\gone.exe"),
          item("D:/a/gone.exe"),
        ],
      };
      removePathsFromFileHistoryCache(cacheRef, ["D:\\a\\gone.exe"]);
      expect(cacheRef.current.map((x) => x.path)).toEqual(["D:\\a\\keep.exe"]);
    });
  });

  describe("scheduleVerifyTopFileHistoryPaths", () => {
    beforeEach(() => {
      vi.mocked(tauriApi.purgeMissingFileHistoryPaths).mockReset();
    });

    it("无候选路径时不调用后端", () => {
      scheduleVerifyTopFileHistoryPaths({
        results: [item("https://x.com")],
        searchQuery: "x",
        getCurrentQuery: () => "x",
        setFilteredFiles: vi.fn(),
        allFileHistoryCacheRef: { current: [] },
      });
      expect(tauriApi.purgeMissingFileHistoryPaths).not.toHaveBeenCalled();
    });

    it("查询未变时删除缺失项并更新列表", async () => {
      vi.mocked(tauriApi.purgeMissingFileHistoryPaths).mockResolvedValue([
        "D:\\a\\gone.exe",
      ]);
      const setFilteredFiles = vi.fn((updater) => {
        if (typeof updater === "function") {
          return updater([
            item("D:\\a\\keep.exe"),
            item("D:\\a\\gone.exe"),
          ]);
        }
        return updater;
      });
      const cacheRef: MutableRefObject<FileHistoryItem[]> = {
        current: [item("D:\\a\\keep.exe"), item("D:\\a\\gone.exe")],
      };

      scheduleVerifyTopFileHistoryPaths({
        results: [item("D:\\a\\keep.exe"), item("D:\\a\\gone.exe")],
        searchQuery: "a",
        getCurrentQuery: () => "a",
        setFilteredFiles,
        allFileHistoryCacheRef: cacheRef,
      });

      await vi.waitFor(() => {
        expect(tauriApi.purgeMissingFileHistoryPaths).toHaveBeenCalledWith([
          "D:\\a\\keep.exe",
          "D:\\a\\gone.exe",
        ]);
        expect(cacheRef.current.map((x) => x.path)).toEqual(["D:\\a\\keep.exe"]);
        expect(setFilteredFiles).toHaveBeenCalled();
      });

      const updater = setFilteredFiles.mock.calls[0][0] as (
        prev: FileHistoryItem[]
      ) => FileHistoryItem[];
      expect(updater([item("D:\\a\\keep.exe"), item("D:\\a\\gone.exe")]).map((x) => x.path)).toEqual([
        "D:\\a\\keep.exe",
      ]);
    });

    it("查询已变时只清缓存不改 UI", async () => {
      vi.mocked(tauriApi.purgeMissingFileHistoryPaths).mockResolvedValue([
        "D:\\a\\gone.exe",
      ]);
      const setFilteredFiles = vi.fn();
      const cacheRef: MutableRefObject<FileHistoryItem[]> = {
        current: [item("D:\\a\\gone.exe")],
      };

      scheduleVerifyTopFileHistoryPaths({
        results: [item("D:\\a\\gone.exe")],
        searchQuery: "old",
        getCurrentQuery: () => "new",
        setFilteredFiles,
        allFileHistoryCacheRef: cacheRef,
      });

      await vi.waitFor(() => {
        expect(cacheRef.current).toEqual([]);
      });
      expect(setFilteredFiles).not.toHaveBeenCalled();
    });
  });
});
