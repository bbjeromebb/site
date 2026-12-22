export interface FetchOptions extends RequestInit { timeout?: number }

/** fetch met timeout en foutmeldingen die de gebruiker kan plaatsen. */
export async function fetchChecked(url: string, opts: FetchOptions = {}): Promise<Response> {
  const { timeout = 45000, signal, ...init } = opts;
  const signals = [AbortSignal.timeout(timeout)];
  if (signal) signals.push(signal);
  const host = safeHost(url);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.any(signals) });
  } catch (e) {
    if (signal?.aborted) throw e;
    if (e instanceof DOMException && e.name === 'TimeoutError') throw new Error(`${host} antwoordt niet binnen ${Math.round(timeout / 1000)} s.`);
    throw new Error(`${host} is niet bereikbaar of laat geen oproepen vanuit de browser toe (CORS).`);
  }
  if (!res.ok) throw new Error(`${host} gaf fout ${res.status}.`);
  return res;
}

function safeHost(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** Voegt parameters toe en vervangt bestaande, ongeacht hoofdletters. */
export function withParams(base: string, params: Record<string, string>): string {
  const u = new URL(base);
  const names = new Set(Object.keys(params).map((k) => k.toLowerCase()));
  for (const k of [...u.searchParams.keys()]) if (names.has(k.toLowerCase())) u.searchParams.delete(k);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

/** Verwijdert OGC-verzoekparameters zodat enkel het basisadres overblijft. */
export function stripOgcParams(url: string): string {
  const u = new URL(url);
  for (const k of [...u.searchParams.keys()]) {
    if (/^(service|request|version|acceptversions|layers?|typenames?|styles?|crs|srs|srsname|bbox|width|height|format|outputformat|transparent|tilematrix(set)?|tilerow|tilecol|f)$/i.test(k)) u.searchParams.delete(k);
  }
  return u.toString();
}
