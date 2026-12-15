// Live exchange rates for Benchwork Patent Planner: GET /api/fx?to=CAD&from=EUR,USD
//
// Sources checked in order:
//   1) Bank of Canada Valet (pairs quoted in CAD, observation <= 14 days old)
//   2) Frankfurter (ECB reference rates)
//   3) Open ER-API (covers the remaining currencies)
// Rates are passed on as the providers' own decimal text (never via floats),
// in the engine's FXRate shape. Provider responses are cached for 6 hours.

const CODE = /^[A-Z]{3}$/;
const MAX_CURRENCIES = 64;
const CACHE_SECONDS = 6 * 60 * 60;
const BOC_MAX_AGE_DAYS = 14;

/**
 * Pure string-based decimal expansion for scientific notation tokens (zero floats).
 * Converts e.g. "1e-5" -> "0.00001", "1.25E-5" -> "0.0000125", "1.2e3" -> "1200".
 * Returns null for malformed tokens or exponents outside [-30, 30].
 */
export function expandDecimal(token) {
  const m = /^([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(String(token ?? "").trim());
  if (!m) return null;
  const intPart = m[1];
  const fracPart = m[2] ?? "";
  const exp = m[3] ? Number.parseInt(m[3], 10) : 0;
  if (!Number.isFinite(exp) || Math.abs(exp) > 30) return null;
  if (exp === 0) {
    const trimmedInt = intPart.replace(/^0+(?=\d)/, "");
    return fracPart ? `${trimmedInt}.${fracPart}` : trimmedInt;
  }
  const digits = intPart + fracPart;
  if (/^0+$/.test(digits)) return "0";
  const decimalPos = intPart.length + exp;
  let out;
  if (decimalPos <= 0) {
    out = `0.${"0".repeat(-decimalPos)}${digits}`;
  } else if (decimalPos >= digits.length) {
    out = `${digits}${"0".repeat(decimalPos - digits.length)}`;
  } else {
    out = `${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
  }
  // Normalize redundant leading/trailing zeros while keeping non-zero decimals crisp.
  const [lhs, rhs] = out.split(".");
  const cleanLhs = lhs.replace(/^0+(?=\d)/, "") || "0";
  if (rhs === undefined) return cleanLhs;
  const cleanRhs = rhs.replace(/0+$/, "");
  return cleanRhs ? `${cleanLhs}.${cleanRhs}` : cleanLhs;
}

async function cachedText(url) {
  const cache = caches.default;
  const key = new Request(url);
  let res = await cache.match(key);
  if (!res) {
    const upstream = await fetch(url, { headers: { Accept: "application/json" }, cf: { cacheTtl: CACHE_SECONDS } });
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const body = await upstream.text();
    if (body.length > 256 * 1024) throw new Error("response too large");
    res = new Response(body, { headers: { "Cache-Control": `max-age=${CACHE_SECONDS}` } });
    await cache.put(key, res.clone());
  }
  return res.text();
}

// The verbatim number token for "key": <number> inside the object named `objectKey`,
// expanding scientific notation (e.g. 1e-5) without passing through IEEE-754 floats.
export function rawNumber(text, objectKey, key) {
  const start = text.indexOf(`"${objectKey}"`);
  if (start < 0) return null;
  const m = text
    .slice(start)
    .match(new RegExp(`"${key}"\\s*:\\s*(?:\\{\\s*"v"\\s*:\\s*)?"?([0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)"?(?=[\\s,}\\]])`));
  return m ? expandDecimal(m[1]) : null;
}

function rate(source, base, quote, value, rateDate, retrievedAt) {
  return { source, base, quote, rate: value, rateDate, retrievedAt, kind: "fetched" };
}

async function bankOfCanada(base, now) {
  const series = `FX${base}CAD`;
  const text = await cachedText(`https://www.bankofcanada.ca/valet/observations/${series}/json?recent=1`);
  const date = (text.match(/"d"\s*:\s*"(\d{4}-\d{2}-\d{2})"/) || [])[1];
  const value = rawNumber(text, "observations", series);
  if (!date || !value) throw new Error(`no observation for ${series}`);
  const age = (now - Date.parse(`${date}T00:00:00Z`)) / 86400000;
  if (age > BOC_MAX_AGE_DAYS) throw new Error(`stale observation dated ${date}`);
  return rate("Bank of Canada Valet", base, "CAD", value, date, new Date(now).toISOString());
}

async function frankfurter(base, quote, now) {
  const text = await cachedText(`https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${quote}`);
  const date = (text.match(/"date"\s*:\s*"(\d{4}-\d{2}-\d{2})"/) || [])[1];
  const value = rawNumber(text, "rates", quote);
  if (!date || !value) throw new Error(`no ${base}/${quote} rate`);
  return rate("Frankfurter (ECB)", base, quote, value, date, new Date(now).toISOString());
}

async function openERAPI(base, quote, now) {
  const text = await cachedText(`https://open.er-api.com/v6/latest/${base}`);
  const value = rawNumber(text, "rates", quote);
  if (!value) throw new Error(`no ${base}/${quote} rate`);
  const header = (text.match(/"time_last_update_utc"\s*:\s*"([^"]+)"/) || [])[1];
  const parsed = header ? new Date(header) : new Date(now);
  const date = isNaN(parsed) ? new Date(now).toISOString().slice(0, 10) : parsed.toISOString().slice(0, 10);
  return rate("Open ER-API", base, quote, value, date, new Date(now).toISOString());
}

async function lookup(base, quote, now) {
  const errors = [];
  if (quote === "CAD") {
    try { return { rate: await bankOfCanada(base, now) }; } catch (e) { errors.push(`Bank of Canada Valet: ${e.message}`); }
  }
  try { return { rate: await frankfurter(base, quote, now) }; } catch (e) { errors.push(`Frankfurter (ECB): ${e.message}`); }
  try { return { rate: await openERAPI(base, quote, now) }; } catch (e) { errors.push(`Open ER-API: ${e.message}`); }
  return { error: errors.join("; ") };
}

export async function handleFX(request) {
  if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
  const url = new URL(request.url);
  const to = (url.searchParams.get("to") || "CAD").toUpperCase();
  const from = [...new Set((url.searchParams.get("from") || "").toUpperCase().split(",").filter(Boolean))];
  if (!CODE.test(to) || from.length === 0 || from.length > MAX_CURRENCIES || !from.every((c) => CODE.test(c))) {
    return json({ error: "Use ?to=CAD&from=EUR,USD (three-letter currency codes)." }, 400);
  }
  const now = Date.now();
  const rates = {};
  const errors = {};
  await Promise.all(
    from.filter((c) => c !== to).map(async (base) => {
      const r = await lookup(base, to, now);
      if (r.rate) rates[base] = r.rate;
      else errors[base] = r.error;
    })
  );
  return json({ to, rates, errors }, 200, { "Cache-Control": "public, max-age=600" });
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}
