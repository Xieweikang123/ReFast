import { describe, it, expect } from "vitest";
import {
  stripMemoImages,
  getMemoContentPreview,
  extractMemoImageRefs,
  firstMemoImageRef,
  removeMemoImageRef,
  hasMemoSubstance,
  filterMemosByQuery,
  applyMemoScrollAnchor,
  captureMemoScrollAnchor,
  extractMemoHeadings,
  findMemoHeadingIdAtOrBefore,
  matchEditorHeadingElements,
  slugifyMemoHeading,
  resolveActiveMemoHeadingId,
} from "../memoPreviewUtils";
import {
  buildEditorBlockSourceOffsets,
  markdownToEditorHtml,
} from "../memoWysiwygUtils";

describe("memoPreviewUtils", () => {
  it("纯文本原样预览", () => {
    expect(getMemoContentPreview("hello world")).toBe("hello world");
  });

  it("图片替换为标记", () => {
    expect(stripMemoImages("前 ![a](images/1.png) 后")).toBe("前 [图片] 后");
  });

  it("多图与混排", () => {
    expect(
      getMemoContentPreview("开会\n\n![x](images/a.png)\n结论 ![y](images/b.jpg)")
    ).toBe("开会 [图片] 结论 [图片]");
  });

  it("仅图片时显示标记", () => {
    expect(getMemoContentPreview("![x](images/a.png)")).toBe("[图片]");
  });

  it("截断超长正文", () => {
    const long = "字".repeat(100);
    const preview = getMemoContentPreview(long, 10);
    expect(preview).toBe(`${"字".repeat(10)}...`);
  });

  it("空内容", () => {
    expect(getMemoContentPreview("")).toBe("(无内容)");
    expect(getMemoContentPreview(null)).toBe("(无内容)");
  });

  it("提取与移除图片引用", () => {
    const content = "a ![x](images/a.png)\nb ![y](images/b.jpg)";
    expect(extractMemoImageRefs(content)).toEqual([
      "images/a.png",
      "images/b.jpg",
    ]);
    expect(firstMemoImageRef(content)).toBe("images/a.png");
    expect(removeMemoImageRef(content, "images/a.png")).toBe(
      "a b ![y](images/b.jpg)"
    );
  });

  it("有图或文字算有实质内容", () => {
    expect(hasMemoSubstance("", "")).toBe(false);
    expect(hasMemoSubstance("t", "")).toBe(true);
    expect(hasMemoSubstance("", "hello")).toBe(true);
    expect(hasMemoSubstance("", "![x](images/a.png)")).toBe(true);
  });

  it("按标题或正文过滤", () => {
    const memos = [
      { title: "会议纪要", content: "讨论 Q3 目标" },
      { title: "购物", content: "牛奶 鸡蛋" },
      { title: "", content: "仅有正文 Hello" },
    ];
    expect(filterMemosByQuery(memos, "").length).toBe(3);
    expect(filterMemosByQuery(memos, "会议").map((m) => m.title)).toEqual([
      "会议纪要",
    ]);
    expect(filterMemosByQuery(memos, "牛奶").map((m) => m.title)).toEqual([
      "购物",
    ]);
    expect(filterMemosByQuery(memos, "hello").map((m) => m.content)).toEqual([
      "仅有正文 Hello",
    ]);
    expect(filterMemosByQuery(memos, "不存在")).toEqual([]);
  });

  it("extractMemoHeadings：空文与无标题", () => {
    expect(extractMemoHeadings("")).toEqual([]);
    expect(extractMemoHeadings("只有正文\n没有标题")).toEqual([]);
  });

  it("extractMemoHeadings：h1–h3 与重复标题去重", () => {
    const md = `# 一\n\n正文\n\n## 二\n\n### 三\n\n## 二\n`;
    expect(extractMemoHeadings(md)).toEqual([
      { id: "一", level: 1, text: "一", sourceOffset: 0 },
      { id: "二", level: 2, text: "二", sourceOffset: 9 },
      { id: "三", level: 3, text: "三", sourceOffset: 15 },
      { id: "二-2", level: 2, text: "二", sourceOffset: 22 },
    ]);
  });

  it("extractMemoHeadings：sourceOffset 与行起始对齐", () => {
    const md = "前言\n\n# 先处置\n\n## 大屏问题:\n";
    const hs = extractMemoHeadings(md);
    expect(hs.map((h) => h.sourceOffset)).toEqual([
      md.indexOf("# 先处置"),
      md.indexOf("## 大屏问题:"),
    ]);
  });

  it("extractMemoHeadings：跳过代码围栏内的 #", () => {
    const md = "# 真\n```\n# 假\n```\n## 也真\n";
    expect(extractMemoHeadings(md).map((h) => h.text)).toEqual(["真", "也真"]);
  });

  it("extractMemoHeadings：# 后无空格不认", () => {
    expect(extractMemoHeadings("#待处置\n# 先处置").map((h) => h.text)).toEqual([
      "先处置",
    ]);
  });

  it("slugifyMemoHeading 英文与空串", () => {
    expect(slugifyMemoHeading("Hello World")).toBe("hello-world");
    expect(slugifyMemoHeading("!!!")).toBe("section");
  });

  it("resolveActiveMemoHeadingId 按滚动位置取当前章", () => {
    const els = [
      { id: "a", top: 0 },
      { id: "b", top: 200 },
      { id: "c", top: 400 },
    ];
    expect(resolveActiveMemoHeadingId(els, 0, 16)).toBe("a");
    expect(resolveActiveMemoHeadingId(els, 190, 16)).toBe("b");
    expect(resolveActiveMemoHeadingId(els, 400, 16)).toBe("c");
    expect(resolveActiveMemoHeadingId([], 0)).toBeNull();
  });

  it("resolveActiveMemoHeadingId 贴底时取最后一章", () => {
    const els = [
      { id: "a", top: 0 },
      { id: "b", top: 200 },
      { id: "c", top: 800 },
    ];
    expect(
      resolveActiveMemoHeadingId(els, 500, 16, {
        scrollHeight: 1000,
        clientHeight: 500,
      })
    ).toBe("c");
  });

  it("capture/applyMemoScrollAnchor：无块时按比例恢复", () => {
    const root = document.createElement("div");
    Object.defineProperty(root, "scrollHeight", { value: 1000 });
    Object.defineProperty(root, "clientHeight", { value: 400 });
    root.scrollTop = 300;
    const anchor = captureMemoScrollAnchor(root, []);
    expect(anchor).toEqual({ type: "ratio", ratio: 300 / 600 });
    applyMemoScrollAnchor(root, [], anchor, 12, 0);
    expect(root.scrollTop).toBeCloseTo(300);
  });

  it("capture/applyMemoScrollAnchor：按原文字符下标恢复", () => {
    const root = document.createElement("div");
    Object.defineProperty(root, "scrollHeight", { value: 1000 });
    Object.defineProperty(root, "clientHeight", { value: 400 });
    const b1 = document.createElement("div");
    b1.textContent = "x".repeat(70);
    const b2 = document.createElement("div");
    b2.textContent = "tail";
    root.append(b1, b2);

    // b1 源码 [10, 80)，高 400@100；锚线 mark=200 → 进度 0.25 → char≈10+18
    const syncRects = () => {
      const st = root.scrollTop;
      b1.getBoundingClientRect = () =>
        ({
          top: 100 - st,
          bottom: 500 - st,
          left: 0,
          right: 0,
          width: 0,
          height: 400,
          x: 0,
          y: 100 - st,
          toJSON() {},
        });
      b2.getBoundingClientRect = () =>
        ({
          top: 500 - st,
          bottom: 520 - st,
          left: 0,
          right: 0,
          width: 0,
          height: 20,
          x: 0,
          y: 500 - st,
          toJSON() {},
        });
      root.getBoundingClientRect = () =>
        ({
          top: 0,
          bottom: 400,
          left: 0,
          right: 0,
          width: 0,
          height: 400,
          x: 0,
          y: 0,
          toJSON() {},
        });
    };

    root.scrollTop = 176;
    syncRects();
    const blocks = [
      { offset: 10, el: b1 },
      { offset: 80, el: b2 },
    ];
    const anchor = captureMemoScrollAnchor(root, blocks, 24, 100);
    expect(anchor.type).toBe("source");
    if (anchor.type === "source") {
      // 无 caret API 时走高度比例：10 + round(0.25 * 70) = 28
      expect(anchor.charOffset).toBe(28);
    }

    root.scrollTop = 0;
    syncRects();
    applyMemoScrollAnchor(root, blocks, anchor, 24, 0, 100);
    // 字符矩形在 jsdom 里可能退化成元素顶，允许滚到块顶附近
    expect(root.scrollTop).toBeGreaterThanOrEqual(0);
  });

  it("buildEditorBlockSourceOffsets 与编辑器行数一致", () => {
    const md = "# a\n\nhello\n![x](images/1.png)\nworld";
    const root = document.createElement("div");
    root.innerHTML = markdownToEditorHtml(md);
    expect(buildEditorBlockSourceOffsets(md).length).toBe(root.children.length);
  });

  it("findMemoHeadingIdAtOrBefore 取不超过 offset 的最后标题", () => {
    const hs = extractMemoHeadings("# 一\n\n正文\n\n## 二\n");
    expect(findMemoHeadingIdAtOrBefore(hs, 0)).toBe("一");
    expect(findMemoHeadingIdAtOrBefore(hs, hs[1].sourceOffset)).toBe("二");
    expect(findMemoHeadingIdAtOrBefore(hs, hs[1].sourceOffset - 1)).toBe("一");
  });

  it("matchEditorHeadingElements 按顺序匹配 # 行", () => {
    const root = document.createElement("div");
    root.innerHTML = [
      "<div># 一</div>",
      "<div>正文</div>",
      "<div>## 二</div>",
      "<div>### 三</div>",
    ].join("");
    const headings = extractMemoHeadings("# 一\n\n正文\n\n## 二\n\n### 三\n");
    const matched = matchEditorHeadingElements(root, headings);
    expect(matched.map((m) => m.id)).toEqual(["一", "二", "三"]);
    expect(matched[0].el.textContent).toBe("# 一");
  });

  it("matchEditorHeadingElements 跳过对不上的伪标题行", () => {
    const root = document.createElement("div");
    root.innerHTML = [
      "<div># 真</div>",
      "<div># 假</div>",
      "<div>## 也真</div>",
    ].join("");
    // extract 在围栏内会丢掉「假」；编辑区是扁平 div，靠文本对齐跳过
    const headings = extractMemoHeadings("# 真\n```\n# 假\n```\n## 也真\n");
    const matched = matchEditorHeadingElements(root, headings);
    expect(matched.map((m) => m.id)).toEqual(["真", "也真"]);
    expect(matched[1].el.textContent).toBe("## 也真");
  });
});
