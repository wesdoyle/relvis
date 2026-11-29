/** Masks URL userinfo (even with spaces in the password) and libpq `password=` / `sslpassword=` values. */
export function maskCredentials(message: string): string {
  return message
    .replace(/:\/\/[^\s]*@/g, '://***@')
    // userinfo with spaces (scheme://user:pass word@host): a host followed by a path, query, space or the end must
    // follow the @, so that `postgres://h:5432 (user ro@corp)` is left alone.
    .replace(/:\/\/[^\s/@:]*:[^@\n/]*?@(?=[\w.%[\]:-]+(?:[/?\s]|$))/g, '://***@')
    .replace(/((?:ssl)?password\s*=\s*)'(?:\\.|[^'\\])*'?/gi, '$1***')
    // bare values may contain backslash-escaped characters, including spaces (password=Se\ cr)
    .replace(/((?:ssl)?password\s*=\s*)(?!\*\*\*)(?=[^\s&])(?:\\.|[^&\s\\])*\\?/gi, '$1***');
}
