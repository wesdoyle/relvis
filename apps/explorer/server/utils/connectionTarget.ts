export interface ConnectionTarget { host: string | null; database: string | null }

/**
 * Host (with port when given) and database name from a libpq connection string, for the live-mode error panel.
 * Only these two fields are read, so user names and passwords never leave this function. Accepts the URL form
 * (`postgres://` / `postgresql://`, where `host` and `dbname` query parameters override, as in libpq) and the
 * keyword form (`host=... dbname=...`, values optionally single-quoted with backslash escapes). Anything that does
 * not parse gives nulls.
 */
export function connectionTarget(conn: string): ConnectionTarget {
  return /^postgres(ql)?:\/\//i.test(conn.trim()) ? fromUrl(conn.trim()) : fromKeywords(conn);
}

function fromUrl(conn: string): ConnectionTarget {
  let url: URL;
  try { url = new URL(conn); } catch { return { host: null, database: null }; }
  const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  const host = url.searchParams.get('host') || (url.hostname ? url.host : '') || null;
  const path = decode(url.pathname.replace(/^\//, ''));
  const database = url.searchParams.get('dbname') || path || null;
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
