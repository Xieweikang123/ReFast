/** 剪贴板右下角提示的可配置项 */

export const CLIPBOARD_TOAST_SECONDS_MIN = 2;
export const CLIPBOARD_TOAST_SECONDS_MAX = 30;
export const CLIPBOARD_TOAST_SECONDS_DEFAULT = 6;

export interface ClipboardToastSettings {
  enabled: boolean;
  urls: boolean;
  paths: boolean;
  seconds: number;
}

export function clampClipboardToastSeconds(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return CLIPBOARD_TOAST_SECONDS_DEFAULT;
  return Math.min(
    CLIPBOARD_TOAST_SECONDS_MAX,
    Math.max(CLIPBOARD_TOAST_SECONDS_MIN, Math.round(n))
  );
}

export function readClipboardToastSettings(settings: {
  clipboard_toast_enabled?: boolean;
  clipboard_toast_urls?: boolean;
  clipboard_toast_paths?: boolean;
  clipboard_toast_seconds?: number;
}): ClipboardToastSettings {
  return {
    enabled: settings.clipboard_toast_enabled ?? true,
    urls: settings.clipboard_toast_urls ?? true,
    paths: settings.clipboard_toast_paths ?? true,
    seconds: clampClipboardToastSeconds(
      settings.clipboard_toast_seconds ?? CLIPBOARD_TOAST_SECONDS_DEFAULT
    ),
  };
}

export function shouldShowClipboardToast(
  kind: "path" | "url" | string,
  config: ClipboardToastSettings
): boolean {
  if (!config.enabled) return false;
  if (kind === "url") return config.urls;
  if (kind === "path") return config.paths;
  return false;
}
