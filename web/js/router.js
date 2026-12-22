// @ts-check
/** Hash-based SPA router with URL query parameter support (#/replay?match=...&t=...). */

/**
 * @returns {{ route: string, params: URLSearchParams }}
 */
export function parseHash() {
  const raw = window.location.hash.replace(/^#\/?/, "");
  if (!raw) return { route: "overview", params: new URLSearchParams() };
  const [pathPart, queryPart] = raw.split("?");
  const route = (pathPart || "overview").split("/")[0].toLowerCase();
  return { route, params: new URLSearchParams(queryPart || "") };
}

/**
 * Navigate to a hash route programmatically.
 * @param {string} route
 * @param {Record<string, string | number | null | undefined>} [params]
 */
export function navigate(route, params = {}) {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && String(v) !== "") usp.set(k, String(v));
  }
  const qs = usp.toString();
  window.location.hash = qs ? `#/${route}?${qs}` : `#/${route}`;
}
