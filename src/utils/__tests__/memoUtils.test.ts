import { describe, it, expect, beforeEach } from "vitest";
import {
  buildMemoFileAiPrompt,
  buildMemosRootAiPrompt,
  clearMemoViewMode,
  getMemoPrimaryCopyText,
  getMemoTitleText,
  getMemoContentText,
  getMemoViewMode,
  isMemoEditDirty,
  joinMemoMdPath,
  setMemoViewMode,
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
      expect(getMemoViewMode("memo-1")).toBe("edit");
    });

    it("记住并读回 preview", () => {
      setMemoViewMode("memo-1", "preview");
      expect(getMemoViewMode("memo-1")).toBe("preview");
      expect(getMemoViewMode("memo-2")).toBe("edit");
    });

    it("clear 后回到默认 edit", () => {
      setMemoViewMode("memo-1", "preview");
      clearMemoViewMode("memo-1");
      expect(getMemoViewMode("memo-1")).toBe("edit");
    });

    it("损坏的 JSON 时安全回退", () => {
      localStorage.setItem("memo:view-modes", "{not-json");
      expect(getMemoViewMode("memo-1")).toBe("edit");
      setMemoViewMode("memo-1", "preview");
      expect(getMemoViewMode("memo-1")).toBe("preview");
    });
  });
});
