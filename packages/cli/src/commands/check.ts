import { defineCommand } from 'citty';
import { checkConnection, type CheckReport } from '@verdant/core';
import { CliError, guarded } from '../io.ts';
import { connectionArgs, connectionFailure, connectionFromArgs, connectionRequested, printNotice } from '../connection.ts';

const yesNo = (b: boolean) => (b ? 'yes' : 'no');

/** The report as aligned lines, plus warnings. Never contains the password (the report has none). */
export function formatCheck(r: CheckReport): { lines: string[]; warnings: string[] } {
  const tls = r.tls.inUse
    ? `${r.tls.protocol ?? 'TLS'}${r.tls.cipher ? ` (${r.tls.cipher})` : ''}, ${r.tls.verified ? `${r.tls.verified} verified` : 'certificate not verified'} (sslmode=${r.tls.sslmode})`
    : `not in use (sslmode=${r.tls.sslmode})`;
  const rows: [string, string][] = [
    ['server version', r.serverVersion],
    ['database', r.database],
    ['current user', r.currentUser],
    ['superuser', yesNo(r.superuser)],
    ['write access', r.writeAccess.length ? r.writeAccess.join('; ') : 'none'],
    ['read-only', `${yesNo(r.sessionReadOnly)} (verdant's session); role default: ${r.roleReadOnly ? 'read-only' : 'read-write'}`],
    ['replica', yesNo(r.inRecovery)],
    ['TLS', tls],
    ['session limits', `statement_timeout ${r.session.statementTimeout}, lock_timeout ${r.session.lockTimeout}, idle_in_transaction_session_timeout ${r.session.idleInTransactionSessionTimeout}, application_name ${r.session.applicationName}`],
    ['catalog reads', r.denied.length ? `denied: ${r.denied.join(', ')}` : 'all readable'],
    ['usage stats', r.statsDenied.length ? `denied: ${r.statsDenied.join(', ')}` : 'all readable'],
  ];
  const width = Math.max(...rows.map(([k]) => k.length)) + 2;
  const lines = [`connected to ${r.target.host}, database ${r.target.database}`, ...rows.map(([k, v]) => `  ${k.padEnd(width)}${v}`)];
  const warnings: string[] = [];
  if (r.canWrite) warnings.push('this role can modify data; verdant only reads, but a read-only role is recommended');
  if (r.publicCreateSchemas.length) {
    const list = r.publicCreateSchemas.join(', ');
    warnings.push(`every role (PUBLIC) can create objects in schema ${list} (the default for public before PostgreSQL 15); to remove it: REVOKE CREATE ON SCHEMA ${list} FROM PUBLIC`);
  }
  if (!r.tls.inUse) warnings.push('the connection is not encrypted; for a hosted database use --sslmode verify-full with --sslrootcert');
  else if (!r.tls.verified) warnings.push('the server certificate was not verified; for a hosted database pass --sslrootcert <CA bundle> and --sslmode verify-full');
  for (const w of r.warnings) warnings.push(w.message);
  return { lines, warnings };
}

export default defineCommand({
  meta: { name: 'check', description: 'Connect as extract would and report the server, role, TLS and which catalog reads are allowed' },
  args: { ...connectionArgs('port') },
  run: guarded(async (args: Record<string, unknown>) => {
    if (!connectionRequested(args, process.env)) throw new CliError('provide --url (or DATABASE_URL) or connection flags such as --host (or PG* variables)');
    const conn = await connectionFromArgs(args, process.env, 'port');
    let report: CheckReport;
    try { report = await checkConnection(conn, { onNotice: printNotice }); }
    catch (e) { throw connectionFailure(e); }
    const { lines, warnings } = formatCheck(report);
    process.stdout.write(lines.join('\n') + '\n');
    for (const w of warnings) process.stdout.write(`warning: ${w}\n`);
  }),
});
