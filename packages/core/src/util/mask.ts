/**
 * Masks credentials in connection strings and error messages: URL userinfo (also when the password contains spaces),
 * and libpq `password=` / `sslpassword=` values, quoted (with backslash escapes) or bare.
 */
export function maskCredentials(message: string): string {
  return message
    .replace(/:\/\/[^\s]*@/g, '://***@')
    // userinfo with spaces: scheme://user:pass word@host. The user has no spaces; the password runs to the next @ and
    // has no /; a host followed by a path, query, space or the end must come next, so that
    // `postgres://h:5432 (user ro@corp)` is left alone.
    .replace(/:\/\/[^\s/@:]*:[^@\n/]*?@(?=[\w.%[\]:-]+(?:[/?\s]|$))/g, '://***@')
    .replace(/((?:ssl)?password\s*=\s*)'(?:\\.|[^'\\])*'?/gi, '$1***')
    // bare values may contain backslash-escaped characters, including spaces (password=Se\ cr)
    .replace(/((?:ssl)?password\s*=\s*)(?!\*\*\*)(?=[^\s&])(?:\\.|[^&\s\\])*\\?/gi, '$1***');
}
