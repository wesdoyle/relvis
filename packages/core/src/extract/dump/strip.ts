/** Blank psql meta-command lines (\restrict, \connect, \unrestrict, ...) keeping line numbers intact. */
export function stripPsql(sql: string): string {
  return sql.split('\n').map((line) => (line.startsWith('\\') ? '' : line)).join('\n');
}
