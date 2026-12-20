export function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Presentation-layer sanitizer ensuring engine prose renders without em dashes while preserving engine/CLI parity. */
export function cleanUiText(v: unknown): string {
  return String(v ?? "")
    .replace(/:\s*\u2014\s*/g, ": ")
    .replace(/\s*\u2014\s*/g, ": ");
}

export function escUi(v: unknown): string {
  return esc(cleanUiText(v));
}

/** A safe external link (https only). */
export function link(url: string | undefined | null, label: string, cls = "pf-link"): string {
  if (!url || !/^https:\/\//.test(url)) return esc(label);
  return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="${cls}">${esc(label)}&nbsp;&nearr;</a>`;
}

export function card(id: string, title: string, badge: string, open: unknown, body: string): string {
  return `<details class="pf-card" data-section="${esc(id)}"${open ? " open" : ""}>
    <summary><span>${esc(title)}</span><span class="pf-badge">${esc(badge)}</span></summary>
    <div class="pf-card-body">${body}</div>
  </details>`;
}

export function checkbox(action: string, checked: boolean, label: string, extra = ""): string {
  return `<label class="pf-check"><input type="checkbox" data-act="${esc(action)}"${checked ? " checked" : ""} ${extra}/> <span>${label}</span></label>`;
}

const SEG_LABELS: Record<string, string> = {
  base: "Base filing route",
  ro: "Receiving office",
  "disclosure-kind": "Disclosure timing",
  entity: "Entity status",
  "dl-view": "Deadline view",
  "tl-span": "Timeline span",
  "grace-scope": "Grace periods to show",
};

export function seg(action: string, options: [string, string][], current: string, extra = ""): string {
  return `<div class="pf-seg" role="group" aria-label="${esc(SEG_LABELS[action] ?? action)}">${options
    .map(
      ([v, l]) =>
        `<button type="button" data-act="${esc(action)}" data-v="${esc(v)}" ${extra} class="${v === current ? "on" : ""}" aria-pressed="${v === current}">${esc(l)}</button>`
    )
    .join("")}</div>`;
}
