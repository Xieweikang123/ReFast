import { describe, it, expect, beforeEach } from "vitest";
import {
  buildMemoFileAiPrompt,
  buildMemosRootAiPrompt,
  getMemoPrimaryCopyText,
  getMemoTitleText,
  getMemoContentText,
  getMemoViewMode,
  isMemoEditDirty,
  joinMemoMdPath,
  readMemoWindowRoute,
  setMemoViewMode,
  writeMemoWindowRoute,
} from "../memoUtils";

describe("memoUtils", () => {
  it("快速复制优先标题", () => {
    expect(
      getMemoPrimaryCopyText({ title: "41010219951212007X", content: "备注" })
    ).toBe("41010219951212007X");
  });

  it("标题为空时用正文", () => {
    expect(getMemoPrimaryCopyText({ title: "  ", content: "hello" })).toBe(
      "hello"
    );
  });

  it("标题与正文皆空返回空串", () => {
    expect(getMemoPrimaryCopyText({ title: "", content: "" })).toBe("");
  });

  it("分别取标题与正文", () => {
    expect(getMemoTitleText({ title: " a " })).toBe("a");
    expect(getMemoContentText({ content: " b " })).toBe("b");
  });

  it("isMemoEditDirty：相对基线检测改动", () => {
    expect(isMemoEditDirty("", "", "", "")).toBe(false);
    expect(isMemoEditDirty("a", "", "", "")).toBe(true);
    expect(isMemoEditDirty("", "x", "", "")).toBe(true);
    expect(isMemoEditDirty("t", "c", "t", "c")).toBe(false);
    expect(isMemoEditDirty("t2", "c", "t", "c")).toBe(true);
  });

  it("joinMemoMdPath：Windows 根路径拼 .md", () => {
    expect(
      joinMemoMdPath("C:\\Users\\me\\Documents\\ReFast\\memos", "memo-1")
    ).toBe("C:\\Users\\me\\Documents\\ReFast\\memos\\memo-1.md");
    expect(
      joinMemoMdPath("C:\\Users\\me\\Documents\\ReFast\\memos\\", "memo-1")
    ).toBe("C:\\Users\\me\\Documents\\ReFast\\memos\\memo-1.md");
  });

  it("AI 提示词包含绝对路径", () => {
    const root = "C:\\Users\\me\\Documents\\ReFast\\memos";
    const rootPrompt = buildMemosRootAiPrompt(root);
    expect(rootPrompt).toContain(root);
    expect(rootPrompt).toContain("先列出笔记");

    const file = `${root}\\memo-1.md`;
    const filePrompt = buildMemoFileAiPrompt(file);
    expect(filePrompt).toContain(file);
    expect(filePrompt).toContain("请阅读这篇备忘录");
  });

  describe("memo view mode persistence", () => {
    beforeEach(() => {
      localStorage.clear();
    });

    it("无记录时默认 edit", () => {
      expect(getMemoViewMode()).toBe("edit");
    });

    it("全局记住并读回 preview", () => {
      setMemoViewMode("preview");
      expect(getMemoViewMode()).toBe("preview");
    });

    it("切换回 edit", () => {
      setMemoViewMode("preview");
      setMemoViewMode("edit");
      expect(getMemoViewMode()).toBe("edit");
    });

    it("旧版按条 key 会被清掉并回退默认", () => {
      localStorage.setItem("memo:view-modes", JSON.stringify({ a: "preview" }));
      expect(getMemoViewMode()).toBe("edit");
      expect(localStorage.getItem("memo:view-modes")).toBeNull();
    });
  });

  describe("memo window route persistence", () => {
    beforeEach(() => {
      sessionStorage.clear();
    });

    it("无记录时为 list", () => {
      expect(readMemoWindowRoute()).toEqual({ view: "list" });
    });

    it("读写 detail", () => {
      writeMemoWindowRoute({
        view: "detail",
        memoId: "m1",
        mode: "preview",
      });
      expect(readMemoWindowRoute()).toEqual({
        view: "detail",
        memoId: "m1",
        mode: "preview",
      });
    });

    it("损坏数据回退 list", () => {
      sessionStorage.setItem("memo:window-route", "{bad");
      expect(readMemoWindowRoute()).toEqual({ view: "list" });
    });
  });
});
