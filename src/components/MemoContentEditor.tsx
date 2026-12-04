import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
} from "react";
import { tauriApi } from "../api/tauri";
import {
  findUnsavedMemoImages,
  persistUnsavedImagesInEditor,
  rewriteHtmlImagesForMemo,
  saveMemoImageFile,
} from "../utils/memoImageUtils";
import {
  applyMemoScrollAnchor,
  collectEditorSourceBlocks,
  extractMemoHeadings,
  findMemoHeadingIdAtOrBefore,
  getMemoHeadingOffsetTop,
  matchEditorHeadingElements,
  resolveActiveMemoHeadingId,
  scrollMemoHeadingIntoContainer,
  type MemoScrollAnchor,
} from "../utils/memoPreviewUtils";
import {
  editorRootToMarkdown,
  extractImageSrcsFromHtml,
  insertHtmlAtSelection,
  markdownToEditorHtml,
} from "../utils/memoWysiwygUtils";
import { MemoMiniToc } from "./MemoMiniToc";

interface MemoContentEditorProps {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  autoFocus?: boolean;
  /** 填满父级剩余高度（大窗/全屏编辑布局） */
  fillHeight?: boolean;
  className?: string;
  /** 从预览模式切过来时恢复滚动；用完后由 onRestoreScrollDone 清掉 */
  restoreScrollAnchor?: MemoScrollAnchor | null;
  onRestoreScrollDone?: () => void;
}

async function loadImageBlobs(root: HTMLElement) {
  const imgs = root.querySelectorAll<HTMLImageElement>("img[data-memo-src]");
  await Promise.all(
    Array.from(imgs).map(async (img) => {
      const src = img.getAttribute("data-memo-src");
      if (!src || (img.getAttribute("src") || "").startsWith("blob:")) return;
      try {
        const data = await tauriApi.getMemoImageData(src);
        const bytes =
          data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy], { type: "image/png" });
        const url = URL.createObjectURL(blob);
        const prev = img.dataset.blobUrl;
        if (prev) URL.revokeObjectURL(prev);
        img.dataset.blobUrl = url;
        img.src = url;
      } catch (e) {
        console.error("加载编辑区图片失败:", e);
      }
    })
  );
}

function revokeBlobUrls(root: HTMLElement) {
  root.querySelectorAll<HTMLImageElement>("img[data-memo-src]").forEach((img) => {
    const url = img.dataset.blobUrl;
    if (url) URL.revokeObjectURL(url);
  });
}

/** 同步读取剪贴板中的图片 File（须在 await 前调用，以便及时 preventDefault） */
function imageFilesFromClipboard(e: ClipboardEvent): File[] {
  const items = e.clipboardData?.items;
  if (!items) return [];
  const files: File[] = [];
  for (const item of Array.from(items)) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files;
}

function escapeForInsert(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** 所见即所得备忘录编辑：文字与图片内联显示，对外仍输出 Markdown */
export function MemoContentEditor({
  value,
  onChange,
  rows = 12,
  placeholder = "输入文字，可直接粘贴或拖入图片",
  autoFocus = false,
  fillHeight = false,
  className = "",
  restoreScrollAnchor = null,
  onRestoreScrollDone,
}: MemoContentEditorProps) {
  const ref = useRef<HTMLDivElement>(null);
  const lastEmitted = useRef(value);
  const composing = useRef(false);
  const mounted = useRef(false);
  /** 正在落盘外链图片时忽略 input，避免重复触发 */
  const persisting = useRef(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const ignoreSpyUntilRef = useRef(0);
  /** 点击目录后钉住高亮，避免末段标题滚不到顶时被 spy 打回 */
  const pinnedIdRef = useRef<string | null>(null);
  const headings = useMemo(() => extractMemoHeadings(value), [value]);

  const emitMarkdown = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const md = editorRootToMarkdown(el);
    lastEmitted.current = md;
    onChange(md);
  }, [onChange]);

  /** 先尽量把未落盘图片写入 images/，再序列化；失败会留下可见占位 */
  const emitMarkdownAfterPersist = useCallback(async () => {
    const el = ref.current;
    if (!el || persisting.current) return;
    persisting.current = true;
    try {
      const failed = await persistUnsavedImagesInEditor(el);
      emitMarkdown();
      if (failed > 0) {
        alert(`有 ${failed} 张图片保存失败，已标记为[未保存的图片]`);
      }
    } catch (err) {
      console.error("保存编辑区图片失败:", err);
      alert(`保存图片失败: ${err}`);
      emitMarkdown();
    } finally {
      persisting.current = false;
    }
  }, [emitMarkdown]);

  const resetFromMarkdown = useCallback(async (md: string) => {
    const el = ref.current;
    if (!el) return;
    revokeBlobUrls(el);
    el.innerHTML = markdownToEditorHtml(md);
    await loadImageBlobs(el);
    lastEmitted.current = md;
  }, []);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      void resetFromMarkdown(value);
      return;
    }
    if (value !== lastEmitted.current) {
      void resetFromMarkdown(value);
    }
  }, [value, resetFromMarkdown]);

  useEffect(() => {
    return () => {
      if (ref.current) revokeBlobUrls(ref.current);
    };
  }, []);

  useEffect(() => {
    if (autoFocus) {
      const t = window.setTimeout(
        () => ref.current?.focus({ preventScroll: true }),
        0
      );
      return () => window.clearTimeout(t);
    }
  }, [autoFocus]);

  /** 编辑区内容就位后按锚点恢复；多等一帧，避免 html 刚写入时高度未稳 */
  useEffect(() => {
    if (!restoreScrollAnchor) return;
    let cancelled = false;
    const applyNow = () => {
      const el = ref.current;
      if (!el) return null;
      const blocks = collectEditorSourceBlocks(el, value);
      const appliedOffset = applyMemoScrollAnchor(
        el,
        blocks,
        restoreScrollAnchor,
        16,
        0,
        value.length
      );
      if (appliedOffset != null) {
        const pinAt =
          restoreScrollAnchor.type === "source"
            ? restoreScrollAnchor.charOffset
            : appliedOffset;
        const headingId = findMemoHeadingIdAtOrBefore(headings, pinAt);
        if (headingId) {
          pinnedIdRef.current = headingId;
          ignoreSpyUntilRef.current = Date.now() + 400;
          setActiveId(headingId);
        }
      }
      return appliedOffset;
    };
    const id = window.requestAnimationFrame(() => {
      if (cancelled) return;
      applyNow();
      window.requestAnimationFrame(() => {
        if (cancelled) return;
        applyNow();
        onRestoreScrollDone?.();
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(id);
    };
  }, [headings, onRestoreScrollDone, restoreScrollAnchor, value]);

  const updateActiveFromScroll = useCallback(() => {
    if (Date.now() < ignoreSpyUntilRef.current) return;
    if (pinnedIdRef.current != null) return;
    const el = ref.current;
    if (!el || headings.length === 0) return;
    const matched = matchEditorHeadingElements(el, headings);
    if (matched.length === 0) return;
    const tops = matched.map(({ id, el: headingEl }) => ({
      id,
      top: getMemoHeadingOffsetTop(el, headingEl),
    }));
    setActiveId(
      resolveActiveMemoHeadingId(tops, el.scrollTop, 16, {
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }) ??
        matched[0]?.id ??
        null
    );
  }, [headings]);

  const releasePinnedActive = useCallback(() => {
    if (pinnedIdRef.current == null) return;
    pinnedIdRef.current = null;
    updateActiveFromScroll();
  }, [updateActiveFromScroll]);

  const skipPinClearOnceRef = useRef(true);
  useEffect(() => {
    if (skipPinClearOnceRef.current) {
      skipPinClearOnceRef.current = false;
      return;
    }
    pinnedIdRef.current = null;
  }, [value]);

  useEffect(() => {
    const el = ref.current;
    if (!el || headings.length < 1) {
      setActiveId(null);
      return;
    }
    updateActiveFromScroll();
    const onKeyRelease = (e: KeyboardEvent) => {
      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "PageUp" ||
        e.key === "PageDown" ||
        e.key === "Home" ||
        e.key === "End" ||
        e.key === " "
      ) {
        releasePinnedActive();
      }
    };
    el.addEventListener("scroll", updateActiveFromScroll, { passive: true });
    el.addEventListener("wheel", releasePinnedActive, { passive: true });
    el.addEventListener("touchmove", releasePinnedActive, { passive: true });
    el.addEventListener("keydown", onKeyRelease);
    window.addEventListener("resize", updateActiveFromScroll);
    return () => {
      el.removeEventListener("scroll", updateActiveFromScroll);
      el.removeEventListener("wheel", releasePinnedActive);
      el.removeEventListener("touchmove", releasePinnedActive);
      el.removeEventListener("keydown", onKeyRelease);
      window.removeEventListener("resize", updateActiveFromScroll);
    };
  }, [headings, releasePinnedActive, updateActiveFromScroll, value]);

  const onSelectHeading = useCallback(
    (id: string) => {
      const el = ref.current;
      if (!el) return;
      const matched = matchEditorHeadingElements(el, headings);
      const hit = matched.find((m) => m.id === id);
      if (!hit) return;
      pinnedIdRef.current = id;
      ignoreSpyUntilRef.current = Date.now() + 300;
      setActiveId(id);
      scrollMemoHeadingIntoContainer(el, hit.el, 12, 160);
      const range = document.createRange();
      range.selectNodeContents(hit.el);
      range.collapse(true);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      el.focus({ preventScroll: true });
    },
    [headings]
  );

  const insertImageFiles = async (files: File[]) => {
    const el = ref.current;
    if (!el || files.length === 0) return;
    el.focus();
    try {
      for (const file of files) {
        const rel = await saveMemoImageFile(file);
        const data = await file.arrayBuffer();
        const copy = new Uint8Array(data.byteLength);
        copy.set(new Uint8Array(data));
        const blob = new Blob([copy], { type: file.type || "image/png" });
        const url = URL.createObjectURL(blob);
        const html = `<div><img data-memo-src="${rel}" data-blob-url="${url}" src="${url}" alt="图片" class="memo-wysiwyg-img" /></div><div><br></div>`;
        insertHtmlAtSelection(html, el);
      }
      emitMarkdown();
    } catch (err) {
      console.error("插入图片失败:", err);
      alert(`插入图片失败: ${err}`);
    }
  };

  const onInput = (_e: FormEvent<HTMLDivElement>) => {
    if (composing.current || persisting.current) return;
    const el = ref.current;
    // 兜底：浏览器默认粘贴带入的外链图，在序列化前尽量落盘
    if (el && findUnsavedMemoImages(el).length > 0) {
      void emitMarkdownAfterPersist();
      return;
    }
    emitMarkdown();
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    // 必须在任何 await 之前同步判断并 preventDefault，否则浏览器会先把外链 img 写进编辑器
    const files = imageFilesFromClipboard(e);
    const html = e.clipboardData?.getData("text/html") ?? "";
    const htmlHasImages = extractImageSrcsFromHtml(html).length > 0;

    if (files.length > 0) {
      e.preventDefault();
      void insertImageFiles(files);
      return;
    }

    if (htmlHasImages) {
      e.preventDefault();
      void (async () => {
        const el = ref.current;
        if (!el) return;
        el.focus();
        try {
          const { html: prepared, failedCount } = await rewriteHtmlImagesForMemo(html);
          insertHtmlAtSelection(prepared, el);
          emitMarkdown();
          if (failedCount > 0) {
            alert(`有 ${failedCount} 张图片保存失败，已标记为[未保存的图片]`);
          }
        } catch (err) {
          console.error("粘贴图片失败:", err);
          alert(`粘贴图片失败: ${err}`);
        }
      })();
      return;
    }

    const text = e.clipboardData?.getData("text/plain");
    if (text != null && text !== "") {
      e.preventDefault();
      const el = ref.current;
      if (!el) return;
      insertHtmlAtSelection(
        text
          .split(/\r?\n/)
          .map((line) => `<div>${line ? escapeForInsert(line) : "<br>"}</div>`)
          .join(""),
        el
      );
      emitMarkdown();
    }
  };

  const onDrop = async (e: DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer?.files || []).filter((f) =>
      f.type.startsWith("image/")
    );
    if (files.length === 0) return;
    e.preventDefault();
    await insertImageFiles(files);
  };

  const minHeightRem = Math.max(rows, 8) * 1.5;
  const showPlaceholder = !value.trim();

  const showToc = headings.length >= 1;

  return (
    <div
      className={`${
        fillHeight
          ? `flex h-full min-h-0 flex-1 ${showToc ? "flex-col gap-2" : "flex-col"}`
          : showToc
            ? "flex flex-col gap-2"
            : "relative"
      } ${className}`.trim()}
    >
      {showToc && (
        <MemoMiniToc
          headings={headings}
          activeId={activeId}
          onSelect={onSelectHeading}
        />
      )}
      <div
        className={`relative min-w-0 ${
          fillHeight ? "flex h-full min-h-0 flex-1 flex-col" : "min-w-0 flex-1"
        }`}
      >
        {showPlaceholder && (
          <div className="pointer-events-none absolute left-6 top-5 z-0 text-[15px] leading-relaxed text-slate-400">
            {placeholder}
          </div>
        )}
        <div
          ref={ref}
          role="textbox"
          aria-multiline="true"
          contentEditable
          suppressContentEditableWarning
          onInput={onInput}
          onPaste={onPaste}
          onDrop={onDrop}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer?.types || []).includes("Files")) {
              e.preventDefault();
            }
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
            emitMarkdown();
          }}
          className={`memo-wysiwyg relative z-10 w-full overflow-y-auto rounded-[1.35rem] border border-slate-200/70 bg-white px-6 py-5 text-[15px] leading-[1.75] text-slate-800 shadow-[0_1px_0_rgba(255,255,255,0.9)_inset,0_10px_36px_rgba(15,23,42,0.06)] transition-[border-color,box-shadow] focus:border-sky-300/80 focus:outline-none focus:shadow-[0_1px_0_rgba(255,255,255,0.95)_inset,0_0_0_4px_rgba(14,165,233,0.12),0_14px_40px_rgba(15,23,42,0.08)] ${
            fillHeight ? "h-full min-h-0 flex-1" : ""
          }`}
          style={fillHeight ? undefined : { minHeight: `${minHeightRem}rem` }}
        />
      </div>
      <style>{`
        .memo-wysiwyg .memo-wysiwyg-img {
          display: block;
          max-width: 100%;
          max-height: 360px;
          height: auto;
          margin: 14px 0;
          border-radius: 14px;
          border: 1px solid rgba(226, 232, 240, 0.95);
          background: #fff;
          box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);
        }
        .memo-wysiwyg div { min-height: 1.5em; line-height: 1.75; }
      `}</style>
    </div>
  );
}
