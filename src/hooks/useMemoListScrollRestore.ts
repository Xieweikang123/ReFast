import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * 备忘录列表 ↔ 详情共用同一 overflow 容器时，进出详情会冲掉列表滚动位置。
 * 离开列表前 capture，回到列表后 restore。
 */
export function useMemoListScrollRestore(isListMode: boolean) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const listScrollTopRef = useRef(0);
  const pendingRestoreRef = useRef(false);

  const captureListScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) listScrollTopRef.current = el.scrollTop;
  }, []);

  const markRestoreListScroll = useCallback(() => {
    pendingRestoreRef.current = true;
  }, []);

  useLayoutEffect(() => {
    if (!isListMode || !pendingRestoreRef.current) return;
    pendingRestoreRef.current = false;
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = listScrollTopRef.current;
  }, [isListMode]);

  return { scrollContainerRef, captureListScroll, markRestoreListScroll };
}
