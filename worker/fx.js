// Live exchange rates for Benchwork Patent Planner: GET /api/fx?to=CAD&from=EUR,USD
//
// Same sources and order as the patent toolbox (PTService FXLookupImpl):
//   1) Bank of Canada Valet (pairs quoted in CAD, observation <= 14 days old)
//   2) Frankfurter (ECB reference rates)
//   3) Open ER-API (covers the remaining currencies)
// Rates are passed on as the providers' own decimal text (never via floats),
// in the toolbox's FXRate shape. Provider responses are cached for 6 hours.

const CODE = /^[A-Z]{3}$/;
const MAX_CURRENCIES = 64;
const CACHE_SECONDS = 6 * 60 * 60;
const BOC_MAX_AGE_DAYS = 14;

async function cachedText(url) {
  const cache = caches.default;
  const key = new Request(url);
  let res = await cache.match(key);
  if (!res) {
    const upstream = await fetch(url, {
      headers: { Accept: "application/json" },
      redirect: "manual",
      cf: { cacheTtl: CACHE_SECONDS },
    });
    if ((upstream.status >= 300 && upstream.status < 400) || upstream.type === "opaqueredirect") {
      throw new Error(`redirect blocked (HTTP ${upstream.status})`);
    }
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const body = await upstream.text();
    if (body.length > 256 * 1024) throw new Error("response too large");
    res = new Response(body, { headers: { "Cache-Control": `max-age=${CACHE_SECONDS}` } });
    await cache.put(key, res.clone());
  }
  return res.text();
}

/** Expands a positive JSON number token (including scientific notation) to plain decimal text without floats. */
export function expandDecimal(token) {
  const m = /^([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(token);
  if (!m) return null;
  const [, intPart, fracPart = "", expStr] = m;
  if (!expStr) return token;
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 30) return null;
  const digits = intPart + fracPart;
  if (/^0+$/.test(digits)) return "0";
  const dotPos = intPart.length + exp;
  if (dotPos <= 0) {
    const frac = ("0".repeat(-dotPos) + digits).replace(/0+$/, "");
    return frac ? `0.${frac}` : "0";
  }
  if (dotPos >= digits.length) {
    return (digits + "0".repeat(dotPos - digits.length)).replace(/^0+(?=\d)/, "");
  }
  const whole = digits.slice(0, dotPos).replace(/^0+(?=\d)/, "") || "0";
  const frac = digits.slice(dotPos).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

// The verbatim number token for "key": <number> inside the object named `objectKey`.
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
  const allFailed = Object.keys(rates).length === 0 && Object.keys(errors).length > 0;
  return json(
    { to, rates, errors },
    allFailed ? 502 : 200,
    { "Cache-Control": allFailed ? "no-store" : "public, max-age=600" },
  );
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}
