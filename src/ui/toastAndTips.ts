// Extracted Floating Quick-Tip controller.
// Ensures floating coachmarks are suppressed whenever any modal <dialog open> is active
// and clamps horizontal/vertical placement inside the viewport so tips never clip or occlude chrome.

import type { Ctx } from "./ctx.ts";
import { renderQuickTipCard, resolveActiveTip } from "./tips.ts";

/** Returns true if any modal <dialog> is currently open on the page. */
export function hasAnyOpenModalDialog(doc: Document = document): boolean {
  return Boolean(doc.querySelector("dialog[open]"));
}

/**
 * Computes clamped coordinates for a floating toolbar quick tip so it stays inside the viewport
 * and clears the toolbar bottom edge cleanly (never clipping at the top edge).
 */
export function positionFloatingToolbarTip(
  toolbarEl: HTMLElement | null,
  tipEl: HTMLElement,
  anchorBtn: HTMLElement,
  tipId: "examples-collapsed" | "summary-email",
): void {
  if (!toolbarEl) return;
  const tbRect = toolbarEl.getBoundingClientRect();
  const btnRect = anchorBtn.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;
  const maxW = Math.max(220, Math.min(340, vw - 24));
  tipEl.style.width = `${maxW}px`;
  tipEl.style.maxWidth = `${maxW}px`;
  const tipWidth = tipEl.offsetWidth || maxW;
  const tipHeight = tipEl.offsetHeight || 110;
  const desiredLeft = tipId === "summary-email" ? btnRect.right - tipWidth : btnRect.left;
  const clampedViewportLeft = Math.max(12, Math.min(desiredLeft, vw - tipWidth - 12));
  const desiredViewportTop = Math.max(tbRect.bottom + 8, btnRect.bottom + 10);
  const clampedViewportTop = Math.min(desiredViewportTop, Math.max(tbRect.bottom + 8, vh - tipHeight - 12));
  tipEl.style.left = `${Math.round(clampedViewportLeft - tbRect.left)}px`;
  tipEl.style.top = `${Math.round(clampedViewportTop - tbRect.top)}px`;

  const btnCenter = btnRect.left + btnRect.width / 2;
  if (tipId === "summary-email") {
    const caretRight = Math.max(
      18,
      Math.min(tipWidth - 28, Math.round(clampedViewportLeft + tipWidth - btnCenter - 6)),
    );
    tipEl.style.setProperty("--caret-x", `${caretRight}px`);
  } else {
    const caretLeft = Math.max(
      18,
      Math.min(tipWidth - 28, Math.round(btnCenter - clampedViewportLeft - 6)),
    );
    tipEl.style.setProperty("--caret-x", `${caretLeft}px`);
  }
}

/**
 * Syncs toolbar-anchored floating tips, automatically hiding them whenever any modal dialog is open
 * so coachmarks never overlap the Splash, Notes, Summary, Feedback, or Command Palette dialogs.
 */
export function syncFloatingToolbarTip(toolbarEl: HTMLElement | null, ctx: Ctx): void {
  if (!toolbarEl) return;
  toolbarEl.querySelectorAll(".pf-qt-target-ring").forEach((el) => el.classList.remove("pf-qt-target-ring"));
  const existing = toolbarEl.querySelector<HTMLElement>(".pf-qt-float");
  if (hasAnyOpenModalDialog()) {
    existing?.remove();
    return;
  }
  const active = resolveActiveTip(ctx);
  if (active !== "examples-collapsed" && active !== "summary-email") {
    existing?.remove();
    return;
  }
  const anchorId = active === "examples-collapsed" ? "pf-examples-reveal" : "pf-summary-open";
  const anchorBtn = document.getElementById(anchorId);
  if (!anchorBtn || anchorBtn.hidden) {
    existing?.remove();
    return;
  }
  anchorBtn.classList.add("pf-qt-target-ring");
  let tipEl = existing;
  const newlyInserted = !tipEl || tipEl.dataset.tipId !== active;
  if (newlyInserted) {
    existing?.remove();
    toolbarEl.insertAdjacentHTML("beforeend", renderQuickTipCard(active, "pf-qt-float"));
    tipEl = toolbarEl.querySelector<HTMLElement>(".pf-qt-float");
  }
  if (tipEl) {
    positionFloatingToolbarTip(toolbarEl, tipEl, anchorBtn, active);
    if (newlyInserted && typeof requestAnimationFrame === "function") {
      const activeId = active;
      requestAnimationFrame(() => {
        if (hasAnyOpenModalDialog()) {
          toolbarEl.querySelector<HTMLElement>(".pf-qt-float")?.remove();
          return;
        }
        const liveTip = toolbarEl.querySelector<HTMLElement>(`.pf-qt-float[data-tip-id="${activeId}"]`);
        const liveBtn = document.getElementById(anchorId);
        if (liveTip && liveBtn && !liveBtn.hidden) {
          positionFloatingToolbarTip(toolbarEl, liveTip, liveBtn, activeId);
        }
      });
    }
  }
}
