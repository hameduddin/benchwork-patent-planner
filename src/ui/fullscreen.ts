// Fullscreen controller modeled on Drivewell Benchwork:
// Uses the native Fullscreen API on documentElement with a graceful CSS viewport-fill
// fallback (`html.pf-fullscreen`) so fullscreen works standalone, in headless browsers,
// and when embedded inside another page.

export const FULLSCREEN_CLASS = "pf-fullscreen";
export const FULLSCREEN_LABEL_ENTER = "Full screen";
export const FULLSCREEN_LABEL_EXIT = "Exit full screen";
export const FULLSCREEN_TIP_ENTER = "Expand to full screen";
export const FULLSCREEN_TIP_EXIT = "Exit full screen";

export interface FullscreenClassListLike {
  add(token: string): void;
  remove(token: string): void;
  toggle(token: string, force?: boolean): boolean;
  contains(token: string): boolean;
}

export interface FullscreenRootLike {
  classList?: FullscreenClassListLike;
  requestFullscreen?: () => Promise<void> | void;
}

export interface FullscreenButtonLike {
  setAttribute(name: string, value: string): void;
  title: string;
  querySelector?: (selector: string) => { textContent: string | null } | null;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface FullscreenDocumentLike {
  documentElement: FullscreenRootLike | null;
  fullscreenElement?: Element | null;
  fullscreenEnabled?: boolean;
  exitFullscreen?: () => Promise<void> | void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface FullscreenEscapeContext {
  dialogOpen: boolean;
  inlineEditActive?: boolean;
  hasOpenPopover: boolean;
  defaultPrevented?: boolean;
}

export interface FullscreenControllerOptions {
  doc: FullscreenDocumentLike;
  button: FullscreenButtonLike | null;
  appEl?: { scrollTop: number } | null;
  /** Set false when clicks are already routed via a delegated `[data-act]` listener. */
  bindButtonClick?: boolean;
  /** Start in CSS viewport-fill fullscreen mode on load (without needing a user gesture). */
  initialActive?: boolean;
  onLayoutChange?: (active: boolean) => void;
}

export interface FullscreenController {
  isActive(): boolean;
  enter(): void;
  exit(): void;
  toggle(): void;
  handleEscape(ctx: FullscreenEscapeContext): boolean;
  destroy(): void;
}

/** Pure Escape-precedence check: modals, inline edits, and popovers always take priority over exiting fullscreen. */
export function shouldEscapeExitFullscreen(active: boolean, ctx: FullscreenEscapeContext): boolean {
  if (!active) return false;
  if (ctx.defaultPrevented) return false;
  if (ctx.dialogOpen) return false;
  if (ctx.inlineEditActive) return false;
  if (ctx.hasOpenPopover) return false;
  return true;
}

function isPromiseLike(value: unknown): value is PromiseLike<void> {
  return Boolean(value && typeof (value as PromiseLike<void>).then === "function");
}

export function createFullscreenController(opts: FullscreenControllerOptions): FullscreenController {
  const { doc, button, appEl, onLayoutChange } = opts;
  const bindButtonClick = opts.bindButtonClick ?? true;

  let active = false;
  let nativeActive = false;

  const applyUi = (next: boolean, notify = true) => {
    const changed = active !== next;
    active = next;
    const root = doc.documentElement;
    if (root?.classList) {
      root.classList.toggle(FULLSCREEN_CLASS, active);
    }
    if (!active && appEl) {
      appEl.scrollTop = 0;
    }
    if (button) {
      button.setAttribute("aria-pressed", active ? "true" : "false");
      const tip = active ? FULLSCREEN_TIP_EXIT : FULLSCREEN_TIP_ENTER;
      button.setAttribute("aria-label", tip);
      button.title = tip;
      const lbl = button.querySelector?.(".pf-fs-label");
      if (lbl) lbl.textContent = active ? FULLSCREEN_LABEL_EXIT : FULLSCREEN_LABEL_ENTER;
    }
    if (notify && changed) {
      onLayoutChange?.(active);
    }
  };

  const enter = () => {
    const root = doc.documentElement;
    if (!root) return;
    if (
      active &&
      (doc.fullscreenEnabled === false || !root.requestFullscreen || Boolean(doc.fullscreenElement))
    ) {
      return;
    }
    // Apply CSS viewport-fill fullscreen immediately so re-entering fullscreen never hangs
    // in webviews, iframes, or browsers that restrict or defer native requestFullscreen().
    nativeActive = Boolean(doc.fullscreenElement);
    applyUi(true);
    if (doc.fullscreenEnabled !== false && typeof root.requestFullscreen === "function") {
      try {
        const res = root.requestFullscreen();
        if (isPromiseLike(res)) {
          Promise.resolve(res).then(
            () => {
              if (!active && Boolean(doc.fullscreenElement)) {
                nativeActive = false;
                try {
                  void doc.exitFullscreen?.();
                } catch {
                  // Ignore exit failure during race cleanup.
                }
                return;
              }
              nativeActive = Boolean(doc.fullscreenElement);
            },
            () => {
              nativeActive = false;
            },
          );
          return;
        }
        nativeActive = Boolean(doc.fullscreenElement);
      } catch {
        nativeActive = false;
      }
    }
  };

  const exit = () => {
    const hasNative = Boolean(doc.fullscreenElement);
    if (!active && !hasNative) return;
    if (hasNative && typeof doc.exitFullscreen === "function") {
      try {
        const res = doc.exitFullscreen();
        if (isPromiseLike(res)) {
          Promise.resolve(res).then(
            () => {
              nativeActive = false;
              applyUi(false);
            },
            () => {
              nativeActive = false;
              applyUi(false);
            },
          );
          return;
        }
      } catch {
        // Fall through to CSS cleanup.
      }
    }
    nativeActive = false;
    applyUi(false);
  };

  const toggle = () => {
    if (active || Boolean(doc.fullscreenElement)) exit();
    else enter();
  };

  const onFullscreenChange = () => {
    const hasNative = Boolean(doc.fullscreenElement);
    if (hasNative) {
      nativeActive = true;
      applyUi(true);
    } else if (nativeActive) {
      nativeActive = false;
      applyUi(false);
    }
  };

  const handleEscape = (ctx: FullscreenEscapeContext): boolean => {
    const currentlyActive = active || Boolean(doc.fullscreenElement);
    if (!shouldEscapeExitFullscreen(currentlyActive, ctx)) return false;
    exit();
    return true;
  };

  // Initialize button ARIA & class state cleanly.
  const initialNative = Boolean(doc.fullscreenElement);
  const initialViewport = Boolean(opts.initialActive || doc.documentElement?.classList?.contains(FULLSCREEN_CLASS));
  nativeActive = initialNative;
  applyUi(initialNative || initialViewport, false);

  if (bindButtonClick && button?.addEventListener) {
    button.addEventListener("click", toggle);
  }
  doc.addEventListener?.("fullscreenchange", onFullscreenChange);

  const destroy = () => {
    if (bindButtonClick && button?.removeEventListener) {
      button.removeEventListener("click", toggle);
    }
    doc.removeEventListener?.("fullscreenchange", onFullscreenChange);
    nativeActive = false;
    if (active) applyUi(false, false);
  };

  return {
    isActive: () => active || Boolean(doc.fullscreenElement),
    enter,
    exit,
    toggle,
    handleEscape,
    destroy,
  };
}
