/**
 * Masks credentials in connection strings and error messages: URL userinfo (also when the password contains spaces),
 * and libpq `password=` / `sslpassword=` values, quoted (with backslash escapes) or bare.
 */
export function maskCredentials(message: string): string {
  return message
    .replace(/:\/\/[^\s]*@/g, '://***@')
    // userinfo with spaces: scheme://user:pass word@host (user has no spaces; the password runs to the next @ and has no /)
    .replace(/:\/\/[^\s/@:]*:[^@\n/]*?@/g, '://***@')
    .replace(/((?:ssl)?password\s*=\s*)'(?:\\.|[^'\\])*'?/gi, '$1***')
    .replace(/((?:ssl)?password\s*=\s*)(?!\*\*\*)(?=[^\s&])[^&\s]*/gi, '$1***');
}
