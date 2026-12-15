// Office-list normalisation (ProjectDeadlinesImpl.normalizeOffices / the service's normalizeOffices).

export function normalizeOffices(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const o of raw) {
    const clean = o.trim().toUpperCase();
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}
