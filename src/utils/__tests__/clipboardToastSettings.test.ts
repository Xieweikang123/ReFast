import { describe, expect, it } from "vitest";
import {
  clampClipboardToastSeconds,
  readClipboardToastSettings,
  shouldShowClipboardToast,
} from "../clipboardToastSettings";

describe("clipboardToastSettings", () => {
  it("缺省时默认开启，停留 6 秒", () => {
    expect(readClipboardToastSettings({})).toEqual({
      enabled: true,
      urls: true,
      paths: true,
      seconds: 6,
    });
  });

  it("停留秒数限制在 2 到 30", () => {
    expect(clampClipboardToastSeconds(1)).toBe(2);
    expect(clampClipboardToastSeconds(99)).toBe(30);
    expect(clampClipboardToastSeconds(8.4)).toBe(8);
    expect(clampClipboardToastSeconds("x")).toBe(6);
  });

  it("总开关关闭或对应类型关闭时不提示", () => {
    const allOn = readClipboardToastSettings({});
    expect(shouldShowClipboardToast("url", allOn)).toBe(true);
    expect(shouldShowClipboardToast("path", allOn)).toBe(true);

    expect(
      shouldShowClipboardToast(
        "url",
        readClipboardToastSettings({ clipboard_toast_enabled: false })
      )
    ).toBe(false);
    expect(
      shouldShowClipboardToast(
        "url",
        readClipboardToastSettings({ clipboard_toast_urls: false })
      )
    ).toBe(false);
    expect(
      shouldShowClipboardToast(
        "path",
        readClipboardToastSettings({ clipboard_toast_paths: false })
      )
    ).toBe(false);
    expect(shouldShowClipboardToast("json", allOn)).toBe(false);
  });
});
