import { describe, expect, it } from "vitest";
import {
  detectClipboardSuggestion,
  detectMultilineCalcPad,
  extractFilesystemPathCandidates,
  fileUrlToWindowsPath,
  isClipboardQuickOpenSuggestion,
  resolveClipboardSuggestion,
  looksLikeAbsoluteWindowsPath,
  looksLikeFilesystemPath,
  looksLikeHexPayload,
  looksLikeUrl,
  normalizeClipboardFirstLine,
  truncatePreview,
  tryParseJsonSuggestion,
} from "../clipboardSuggestionUtils";

describe("clipboardSuggestionUtils", () => {
  describe("normalizeClipboardFirstLine", () => {
    it("去引号并取首行", () => {
      expect(normalizeClipboardFirstLine('"D:\\a\\b"\nother')).toBe("D:\\a\\b");
      expect(normalizeClipboardFirstLine("'C:/x'\r\ny")).toBe("C:/x");
    });
  });

  describe("looksLikeFilesystemPath", () => {
    it("识别盘符与斜杠", () => {
      expect(looksLikeFilesystemPath("D:\\project\\re-fast")).toBe(true);
      expect(looksLikeFilesystemPath("C:/Users/a")).toBe(true);
      expect(looksLikeFilesystemPath("\\\\server\\share")).toBe(true);
    });

    it("排除 URL 与普通句子", () => {
      expect(looksLikeFilesystemPath("https://example.com/a")).toBe(false);
      expect(looksLikeFilesystemPath("hello world")).toBe(false);
    });
  });

  describe("URL / JSON / hex", () => {
    it("looksLikeUrl", () => {
      expect(looksLikeUrl("https://example.com/x")).toBe(true);
      expect(looksLikeUrl("http://a")).toBe(true);
      expect(looksLikeUrl("ftp://a")).toBe(false);
    });

    it("合法 JSON 才通过", () => {
      expect(tryParseJsonSuggestion('{"a":1}')).toBe('{"a":1}');
      expect(tryParseJsonSuggestion("[1,2]")).toBe("[1,2]");
      expect(tryParseJsonSuggestion("{nope")).toBeNull();
      expect(tryParseJsonSuggestion("hello")).toBeNull();
    });

    it("hex 收紧：0x 或含字母的偶数长度串", () => {
      expect(looksLikeHexPayload("0xFF")).toBe(true);
      expect(looksLikeHexPayload("0xdead")).toBe(true);
      expect(looksLikeHexPayload("deadbeef")).toBe(true);
      expect(looksLikeHexPayload("12345678")).toBe(false);
      expect(looksLikeHexPayload("abc")).toBe(false);
      expect(looksLikeHexPayload("hello!!!")).toBe(false);
    });
  });

  describe("detectMultilineCalcPad", () => {
    it("至少两行可算", () => {
      expect(detectMultilineCalcPad("1+2\n3*4")).toContain("1+2");
      expect(detectMultilineCalcPad("1+2\nhello")).toBeNull();
      expect(detectMultilineCalcPad("1+2")).toBeNull();
    });
  });

  describe("detectClipboardSuggestion 优先级", () => {
    it("存在路径优先于公式/URL", () => {
      const hit = detectClipboardSuggestion({
        text: "1+2*3",
        existingPath: "D:\\project\\foo",
        existingPathIsFolder: true,
      });
      expect(hit?.kind).toBe("path");
      expect(hit?.actionLabel).toBe("打开文件夹");
      expect(hit?.isFolder).toBe(true);
      expect(hit?.message).toContain("文件夹");
    });

    it("文件路径提示打开所在文件夹", () => {
      const hit = detectClipboardSuggestion({
        existingPath: "D:\\project\\foo\\a.txt",
        existingPathIsFolder: false,
      });
      expect(hit?.kind).toBe("path");
      expect(hit?.actionLabel).toBe("打开文件夹");
      expect(hit?.isFolder).toBe(false);
      expect(hit?.message).toContain("文件");
    });

    it("URL 优先于公式", () => {
      const hit = detectClipboardSuggestion({
        text: "https://example.com/a",
      });
      expect(hit?.kind).toBe("url");
      expect(hit?.actionLabel).toBe("打开");
    });

    it("多行邀请文本里夹着链接也能提示打开", () => {
      const hit = detectClipboardSuggestion({
        text: [
          "1邀请您进行远程控制",
          "ToDesk设备代码：123 456 789",
          "临时密码:testdemo",
          "点击链接直接进行远程控制：",
          "https://wechat.todesk.com/invite-page?id=exampleInviteId",
        ].join("\n"),
      });
      expect(hit?.kind).toBe("url");
      expect(hit?.actionLabel).toBe("打开");
      expect(hit?.raw).toBe(
        "https://wechat.todesk.com/invite-page?id=exampleInviteId"
      );
    });

    it("合法 JSON", () => {
      const hit = detectClipboardSuggestion({
        text: '{\n  "x": 1\n}',
      });
      expect(hit?.kind).toBe("json");
      expect(hit?.actionLabel).toBe("格式化");
    });

    it("非法 JSON 不提示", () => {
      expect(
        detectClipboardSuggestion({ text: "{not json" })
      ).toBeNull();
    });

    it("单行公式", () => {
      const hit = detectClipboardSuggestion({ text: "1+2*3" });
      expect(hit?.kind).toBe("calc");
      expect(hit?.message).toContain("→ 7");
      expect(hit?.actionLabel).toBe("填入");
    });

    it("单位换算", () => {
      const hit = detectClipboardSuggestion({ text: "100 km to mi" });
      expect(hit?.kind).toBe("unit");
      expect(hit?.actionLabel).toBe("填入");
    });

    it("hex", () => {
      const hit = detectClipboardSuggestion({ text: "0xFF00" });
      expect(hit?.kind).toBe("hex");
      expect(hit?.actionLabel).toBe("转换");
    });

    it("多行算式走稿纸，不走单行 calc", () => {
      const hit = detectClipboardSuggestion({ text: "1+2\n3*4" });
      expect(hit?.kind).toBe("calc_pad");
      expect(hit?.actionLabel).toBe("稿纸");
    });

    it("普通句子无建议", () => {
      expect(detectClipboardSuggestion({ text: "hello world" })).toBeNull();
    });

    it("右下角提示只接受路径和链接", () => {
      expect(
        isClipboardQuickOpenSuggestion(
          detectClipboardSuggestion({
            existingPath: "D:\\project\\re-fast",
            existingPathIsFolder: true,
          })
        )
      ).toBe(true);
      expect(
        isClipboardQuickOpenSuggestion(
          detectClipboardSuggestion({ text: "https://example.com/a" })
        )
      ).toBe(true);
      expect(
        isClipboardQuickOpenSuggestion(
          detectClipboardSuggestion({ text: "{ \"a\": 1 }" })
        )
      ).toBe(false);
      expect(isClipboardQuickOpenSuggestion(null)).toBe(false);
    });

    it("路径形态但未确认存在时不提示 path，可落到其它类型", () => {
      const hit = detectClipboardSuggestion({
        text: "D:\\not\\really\\here",
        existingPath: null,
      });
      // 不像 URL/JSON/公式
      expect(hit).toBeNull();
    });
  });

  describe("extractFilesystemPathCandidates", () => {
    it("识别整行绝对路径", () => {
      expect(extractFilesystemPathCandidates("D:\\project\\re-fast")).toEqual([
        "D:\\project\\re-fast",
      ]);
      expect(looksLikeAbsoluteWindowsPath("C:/Users/a")).toBe(true);
    });

    it("从夹杂说明的文本里抽出路径", () => {
      expect(
        extractFilesystemPathCandidates("文件在 D:\\project\\re-fast 里")
      ).toEqual(["D:\\project\\re-fast"]);
      expect(
        extractFilesystemPathCandidates('打开 "D:\\Program Files\\App\\a.exe"')
      ).toEqual(["D:\\Program Files\\App\\a.exe"]);
    });

    it("路径后面跟全角括号体积说明时仍能抽出", () => {
      expect(
        extractFilesystemPathCandidates(
          "包还是这个路径：D:\\ganwei\\weitong\\weitong\\publish-linux-kylin-hot.zip（1276070 字节）。"
        )
      ).toContain(
        "D:\\ganwei\\weitong\\weitong\\publish-linux-kylin-hot.zip"
      );
    });

    it("识别 UNC 与 file 地址", () => {
      expect(
        extractFilesystemPathCandidates("共享 \\\\server\\share\\docs")
      ).toEqual(["\\\\server\\share\\docs"]);
      expect(fileUrlToWindowsPath("file:///D:/project/re-fast")).toBe(
        "D:\\project\\re-fast"
      );
      expect(
        extractFilesystemPathCandidates("file:///D:/project/re-fast")
      ).toEqual(["D:\\project\\re-fast"]);
    });

    it("网址和普通句子不当路径", () => {
      expect(
        extractFilesystemPathCandidates("https://example.com/a")
      ).toEqual([]);
      expect(extractFilesystemPathCandidates("hello world")).toEqual([]);
      expect(looksLikeAbsoluteWindowsPath("src/utils")).toBe(false);
    });
  });

  describe("resolveClipboardSuggestion", () => {
    it("夹杂路径且磁盘存在时给出打开文件夹建议", async () => {
      const hit = await resolveClipboardSuggestion({
        getClipboardText: async () => "文件在 D:\\project\\re-fast 里",
        getClipboardFilePath: async () => null,
        checkPathExists: async (path: string) =>
          path.toLowerCase() === "d:\\project\\re-fast"
            ? {
                path,
                name: "re-fast",
                last_used: 0,
                use_count: 0,
                is_folder: true,
              }
            : null,
      });
      expect(hit?.kind).toBe("path");
      expect(hit?.raw).toBe("D:\\project\\re-fast");
      expect(hit?.actionLabel).toBe("打开文件夹");
      expect(hit?.isFolder).toBe(true);
    });

    it("路径不存在时不提示", async () => {
      const hit = await resolveClipboardSuggestion({
        getClipboardText: async () => "D:\\not\\really\\here",
        getClipboardFilePath: async () => null,
        checkPathExists: async () => null,
      });
      expect(hit).toBeNull();
    });
  });

  describe("truncatePreview", () => {
    it("过长截断", () => {
      const long = "a".repeat(60);
      expect(truncatePreview(long, 10).endsWith("…")).toBe(true);
      expect(truncatePreview(long, 10).length).toBe(10);
    });
  });
});
