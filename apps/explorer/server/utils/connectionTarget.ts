export interface ConnectionTarget { host: string | null; database: string | null }

/**
 * Host (with port when given) and database name from a libpq connection string, for the live-mode error panel.
 * Only these two fields are read, so user names and passwords never leave this function. Accepts any `scheme://` URL
 * (for `postgres://` / `postgresql://` the `host` and `dbname` query parameters override, as in libpq) and the
 * keyword form (`host=... dbname=...`, values optionally single-quoted with backslash escapes). Anything that does
 * not parse gives nulls.
 */
export function connectionTarget(conn: string): ConnectionTarget {
  // jdbc:postgresql://host:port/db reads like postgresql://host:port/db for these two fields.
  const c = conn.trim().replace(/^jdbc:(?=postgresql:\/\/)/i, '');
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(c) ? fromUrl(c) : fromKeywords(c);
}

/** Any scheme parses as a URL. Only `postgres(ql)://` honours the libpq `host`/`dbname` query overrides; other schemes give host and first path segment only. */
function fromUrl(conn: string): ConnectionTarget {
  let url: URL;
  try { url = new URL(conn); } catch { return { host: null, database: null }; }
  const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  const libpq = /^postgres(ql)?:$/i.test(url.protocol);
  // Percent-encoded socket directories (%2Fvar%2Frun%2Fpostgresql) are shown decoded.
  const host = (libpq ? url.searchParams.get('host') : null) || (url.hostname ? decode(url.host) : '') || null;
  const first = decode(url.pathname.replace(/^\//, '').split('/')[0] ?? '');
  const database = (libpq ? url.searchParams.get('dbname') : null) || first || null;
  return { host, database };
}

function fromKeywords(conn: string): ConnectionTarget {
  const kv = new Map<string, string>();
  const re = /([A-Za-z_]+)\s*=\s*(?:'((?:\\.|[^'\\])*)'|(\S*))/g;
  for (const m of conn.matchAll(re)) kv.set(m[1]!.toLowerCase(), m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3]!);
  const h = kv.get('host') || kv.get('hostaddr') || '';
  const port = kv.get('port');
  return { host: h ? (port ? `${h}:${port}` : h) : null, database: kv.get('dbname') || null };
}
