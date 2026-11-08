import { provenanceLine, staleLine } from './provenance.ts';
import type { ContextAnswer, OutputFormat, Section } from './types.ts';

/** What an empty section shows: "(none)" only when it had nothing to begin with, never when the budget emptied it. */
const emptyLine = (s: Section): string => (s.dropped ? `- (${s.dropped} omitted)` : '- (none)');

function header(a: ContextAnswer): string[] {
  const out = [provenanceLine(a.provenance)];
  const stale = staleLine(a.provenance);
  if (stale) out.push(stale);
  return out;
}

/** Omissions that share a query are listed together with the query printed once after them. */
function omittedList(a: ContextAnswer): string {
  const byQuery = new Map<string, string[]>();
  for (const o of a.omitted) byQuery.set(o.query, [...(byQuery.get(o.query) ?? []), o.what]);
  return [...byQuery].map(([query, whats]) => `${whats.join('; ')} → ${query}`).join('; ');
}

/** In Markdown the two footer lines are separated by a blank line, or a renderer joins them into one paragraph. */
function footer(a: ContextAnswer, md: boolean): string[] {
  const out: string[] = [];
  if (a.omitted.length) out.push(`${md ? '**Omitted:**' : 'Omitted:'} ${omittedList(a)}`, ...(md ? [''] : []));
  out.push(md ? `Explorer: [open this view](${a.explorerUrl})` : `Explorer: ${a.explorerUrl}`);
  return out;
}

/** The plain-text rendering; the budget is measured on this form whatever format is finally emitted. */
export function renderText(a: ContextAnswer): string {
  const out = [...header(a), ''];
  for (const s of a.sections) {
    out.push(s.title);
    for (const i of s.items) {
      out.push(`- ${i.text}`);
      for (const d of i.detail ?? []) out.push(`    ${d}`);
    }
    if (!s.items.length) out.push(emptyLine(s));
    out.push('');
  }
  return [...out, ...footer(a, false), ''].join('\n');
}

export function renderMarkdown(a: ContextAnswer): string {
  // The italic header lines are separated by a blank line, or a renderer joins them into one paragraph.
  const out = [`# ${a.query.kind} — ${a.provenance.database}`, '', ...header(a).flatMap((l) => [`_${l}_`, ''])];
  for (const s of a.sections) {
    out.push(`## ${s.title}`, '');
    for (const i of s.items) {
      out.push(`- ${i.text}`);
      for (const d of i.detail ?? []) out.push(`  - ${d}`);
    }
    if (!s.items.length) out.push(emptyLine(s));
    out.push('');
  }
  return [...out, ...footer(a, true), ''].join('\n');
}

export const renderJson = (a: ContextAnswer): string => JSON.stringify(a, null, 2) + '\n';

export function render(a: ContextAnswer, format: OutputFormat): string {
  return format === 'json' ? renderJson(a) : format === 'md' ? renderMarkdown(a) : renderText(a);
}
