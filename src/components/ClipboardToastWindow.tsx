import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { tauriApi } from "../api/tauri";
import { resolveBrowserForUrl } from "../utils/browserRules";
import {
  isClipboardQuickOpenSuggestion,
  resolveClipboardSuggestion,
  type ClipboardSuggestion,
} from "../utils/clipboardSuggestionUtils";
import {
  readClipboardToastSettings,
  shouldShowClipboardToast,
  type ClipboardToastSettings,
} from "../utils/clipboardToastSettings";

const RESOLVE_DEBOUNCE_MS = 180;

function kindLabel(suggestion: ClipboardSuggestion): string {
  if (suggestion.kind === "url") return "链接";
  if (suggestion.isFolder) return "文件夹";
  return "文件";
}

export function ClipboardToastWindow() {
  const [suggestion, setSuggestion] = useState<ClipboardSuggestion | null>(null);
  const seqRef = useRef(0);
  const hideTimerRef = useRef<number | null>(null);
  const hoveringRef = useRef(false);
  const debounceRef = useRef<number | null>(null);
  const toastSettingsRef = useRef<ClipboardToastSettings>(
    readClipboardToastSettings({})
  );

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const hideToast = useCallback(async () => {
    clearHideTimer();
    hoveringRef.current = false;
    setSuggestion(null);
    try {
      await tauriApi.hideClipboardToast();
    } catch (error) {
      console.error("隐藏剪贴板提示失败:", error);
    }
  }, [clearHideTimer]);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    if (hoveringRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      void hideToast();
    }, toastSettingsRef.current.seconds * 1000);
  }, [clearHideTimer, hideToast]);

  const refreshFromClipboard = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const settings = readClipboardToastSettings(await tauriApi.getSettings());
      toastSettingsRef.current = settings;
      if (seq !== seqRef.current) return;
      if (!settings.enabled) {
        await hideToast();
        return;
      }
      const hit = await resolveClipboardSuggestion(tauriApi);
      if (seq !== seqRef.current) return;
      if (
        !isClipboardQuickOpenSuggestion(hit) ||
        !shouldShowClipboardToast(hit.kind, settings)
      ) {
        await hideToast();
        return;
      }
      hoveringRef.current = false;
      setSuggestion(hit);
      await tauriApi.showClipboardToast();
      if (seq !== seqRef.current) return;
      scheduleHide();
    } catch (error) {
      console.error("解析剪贴板快捷打开失败:", error);
    }
  }, [hideToast, scheduleHide]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void listen("clipboard-changed", () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      debounceRef.current = window.setTimeout(() => {
        void refreshFromClipboard();
      }, RESOLVE_DEBOUNCE_MS);
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
    });

    let unlistenSettings: (() => void) | undefined;
    void listen("settings:updated", () => {
      void refreshFromClipboard();
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlistenSettings = fn;
    });

    void tauriApi.getSettings().then((raw) => {
      toastSettingsRef.current = readClipboardToastSettings(raw);
    });

    return () => {
      cancelled = true;
      unlisten?.();
      unlistenSettings?.();
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      clearHideTimer();
    };
  }, [clearHideTimer, hideToast, refreshFromClipboard]);

  const handleOpen = useCallback(async () => {
    if (!suggestion) return;
    try {
      if (suggestion.kind === "path") {
        const item = await tauriApi.checkPathExists(suggestion.raw);
        if (!item) {
          throw new Error(`路径不存在：${suggestion.raw}`);
        }
        const target = item.path || suggestion.raw;
        if (item.is_folder) {
          await tauriApi.launchFile(target);
        } else {
          await tauriApi.revealInFolder(target);
        }
      } else if (suggestion.kind === "url") {
        const settings = await tauriApi.getSettings();
        const browser = resolveBrowserForUrl(
          suggestion.raw,
          settings.browser_rules
        );
        if (browser !== "default") {
          await tauriApi.openUrlWithBrowser(suggestion.raw, browser);
        } else {
          await tauriApi.openUrl(suggestion.raw);
        }
      }
    } catch (error) {
      console.error("剪贴板提示打开失败:", error);
    } finally {
      await hideToast();
    }
  }, [hideToast, suggestion]);

  if (!suggestion) {
    return <div className="h-full w-full bg-transparent" />;
  }

  return (
    <div
      className="box-border flex h-full w-full items-stretch bg-transparent p-2"
      onMouseEnter={() => {
        hoveringRef.current = true;
        clearHideTimer();
      }}
      onMouseLeave={() => {
        hoveringRef.current = false;
        scheduleHide();
      }}
    >
      <div className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-lg">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium text-slate-500">
            剪贴板 · {kindLabel(suggestion)}
          </div>
          <div
            className="truncate text-sm text-slate-800"
            title={suggestion.raw}
          >
            {suggestion.raw}
          </div>
        </div>
        <button
          type="button"
          data-testid="clipboard-toast-open-button"
          className="shrink-0 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700"
          onClick={() => {
            void handleOpen();
          }}
        >
          {suggestion.actionLabel}
        </button>
        <button
          type="button"
          aria-label="关闭"
          className="shrink-0 rounded-md px-1.5 py-1 text-sm text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          onClick={() => {
            void hideToast();
          }}
        >
          ×
        </button>
      </div>
    </div>
  );
}
