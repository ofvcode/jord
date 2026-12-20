import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { MobileTab } from "./appHelpers";

export interface UseMobileDrawerSwipeParams {
  isDesktop: boolean;
  navOpen: boolean;
  setNavOpen: Dispatch<SetStateAction<boolean>>;
  mobileNavRef: RefObject<HTMLDialogElement | null>;
  controlsOpen: boolean;
  filesOpen: boolean;
  terminalOpen: boolean;
  addBotOpen: boolean;
  serverOpen: boolean;
  grokControlsOpen: boolean;
  confirmDeleteChat: unknown;
  chatMenu: unknown;
  tab: MobileTab;
}

export function useMobileDrawerSwipe({
  isDesktop,
  navOpen,
  setNavOpen,
  mobileNavRef,
  controlsOpen,
  filesOpen,
  terminalOpen,
  addBotOpen,
  serverOpen,
  grokControlsOpen,
  confirmDeleteChat,
  chatMenu,
  tab,
}: UseMobileDrawerSwipeParams): void {
  const navOpenRef = useRef(navOpen);
  navOpenRef.current = navOpen;
  const swipeRef = useRef<{
    startX: number;
    startY: number;
    lastX: number;
    lastT: number;
    vx: number;
    mode: "open" | "close";
    dragging: boolean;
    progress: number;
  } | null>(null);

  useEffect(() => {
    if (isDesktop) return;
    const anyModalOpen =
      controlsOpen ||
      filesOpen ||
      terminalOpen ||
      addBotOpen ||
      serverOpen ||
      grokControlsOpen ||
      Boolean(confirmDeleteChat) ||
      Boolean(chatMenu) ||
      tab === "screen";

    const getDrawer = () => {
      const dialog = mobileNavRef.current;
      const drawer = dialog?.querySelector<HTMLElement>(".astryx-mobile-nav-drawer") ?? null;
      return { dialog, drawer };
    };

    const applyDragTransform = (mode: "open" | "close", dx: number) => {
      const { dialog, drawer } = getDrawer();
      if (!dialog || !drawer) return 0;
      const width = drawer.getBoundingClientRect().width || Math.min(320, window.innerWidth * 0.85);
      const offset =
        mode === "open"
          ? Math.min(0, Math.max(-width, -width + dx))
          : Math.min(0, Math.max(-width, dx));
      const progress = Math.max(0, Math.min(1, 1 + offset / width));
      dialog.setAttribute("data-dragging", "true");
      drawer.setAttribute("data-dragging", "true");
      drawer.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
      dialog.style.setProperty("--jord-nav-backdrop", progress.toFixed(3));
      return progress;
    };

    const clearDragTransform = () => {
      const { dialog, drawer } = getDrawer();
      if (dialog) {
        dialog.removeAttribute("data-dragging");
        dialog.style.removeProperty("--jord-nav-backdrop");
      }
      if (drawer) {
        drawer.removeAttribute("data-dragging");
        drawer.style.removeProperty("transform");
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || anyModalOpen) {
        swipeRef.current = null;
        return;
      }
      const touch = e.touches[0];
      const now = performance.now();
      if (navOpenRef.current) {
        swipeRef.current = {
          startX: touch.clientX,
          startY: touch.clientY,
          lastX: touch.clientX,
          lastT: now,
          vx: 0,
          mode: "close",
          dragging: false,
          progress: 1,
        };
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest("pre, table, input, textarea, [role='slider'], svg, .jord-vnc-stage, .jord-usage-chart-wrap")) {
        swipeRef.current = null;
        return;
      }
      if (touch.clientX <= Math.min(84, window.innerWidth * 0.25)) {
        swipeRef.current = {
          startX: touch.clientX,
          startY: touch.clientY,
          lastX: touch.clientX,
          lastT: now,
          vx: 0,
          mode: "open",
          dragging: false,
          progress: 0,
        };
      } else {
        swipeRef.current = null;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const s = swipeRef.current;
      if (!s || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const now = performance.now();
      const dx = touch.clientX - s.startX;
      const dy = touch.clientY - s.startY;
      const dt = Math.max(1, now - s.lastT);
      s.vx = (touch.clientX - s.lastX) / dt;
      s.lastX = touch.clientX;
      s.lastT = now;

      if (!s.dragging) {
        if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
          swipeRef.current = null;
          return;
        }
        if (s.mode === "open" && dx > 12 && dx > Math.abs(dy) * 1.25) {
          s.dragging = true;
          setNavOpen(true);
          s.progress = applyDragTransform("open", dx);
          window.requestAnimationFrame(() => {
            if (swipeRef.current === s && s.dragging) {
              s.progress = applyDragTransform("open", s.lastX - s.startX);
            }
          });
        } else if (s.mode === "close" && dx < -10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          s.dragging = true;
          s.progress = applyDragTransform("close", dx);
        }
        return;
      }

      e.preventDefault();
      s.progress = applyDragTransform(s.mode, dx);
    };

    const onTouchEnd = () => {
      const s = swipeRef.current;
      swipeRef.current = null;
      if (!s || !s.dragging) return;

      const shouldOpen =
        s.vx > 0.3 ? true : s.vx < -0.3 ? false : s.progress > 0.35;

      window.requestAnimationFrame(() => {
        clearDragTransform();
        setNavOpen(shouldOpen);
      });
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [isDesktop, controlsOpen, filesOpen, terminalOpen, addBotOpen, serverOpen, grokControlsOpen, confirmDeleteChat, chatMenu, tab]);
}
