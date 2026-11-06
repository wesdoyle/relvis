import type { SchemaDocument } from '../model/types.ts';
import { provenance } from './provenance.ts';
import { renderText } from './render.ts';
import type { ContextAnswer, ContextOptions, Draft, Item, Omission, Section } from './types.ts';

/** An ASCII-calibrated estimate (UTF-16 length / 4) by design: cheap, deterministic and the same in every runtime. */
export const tokensOf = (text: string): number => Math.ceil(text.length / 4);

/** The budget named in the omitted footer is the full answer's size rounded up to this step. */
const BUDGET_HINT_STEP = 100;

/** The note left on an item whose detail block was stripped. */
const omittedSuffix = (lines: number): string => ` (+${lines} ${lines === 1 ? 'line' : 'lines'} omitted)`;

/** Characters the detail lines occupy in the text rendering: four spaces of indent, the line, a newline. */
const detailChars = (detail: string[]): number => detail.reduce((n, d) => n + 4 + d.length + 1, 0);

/**
 * Applies the budget to a draft. Truncation follows `draft.truncation` in order: a `detail` step strips detail blocks
 * from the section's items, last item first, each stripped item noting how many lines went; an `items` step removes
 * items from the end down to the section's `min`, counting them on the section's `dropped`. After every removal the
 * text rendering is measured again, so an answer is never cut inside an item. Exhausting every step leaves the minimal
 * form with `tokens` above the budget.
 *
 * The first measurement is of the whole answer, so the omitted footer can name a budget that is known to return all of it.
 *
 * Without an injected clock the document's own extraction instant stands in for "now", so a missing clock reads as
 * "age unknown, assume fresh" rather than inventing a date.
 */
export function finalize(draft: Draft, doc: SchemaDocument, o: ContextOptions & { budget: number }): ContextAnswer {
  const sections: Section[] = draft.sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, ...(i.detail ? { detail: [...i.detail] } : {}) })) }));
  let query = draft.fullQuery;
  const answer: ContextAnswer = {
    provenance: provenance(doc, o.now ?? doc.catalog.database.extractedAt, o.staleDays),
    query: { kind: draft.kind, args: draft.args },
    sections,
    omitted: [],
    explorerUrl: draft.explorerUrl,
    tokens: 0,
    ...(draft.data !== undefined ? { data: draft.data } : {}),
  };
  const measure = (): boolean => {
    answer.omitted = omissions(sections, query);
    answer.tokens = tokensOf(renderText(answer));
    return answer.tokens <= o.budget;
  };
  if (measure()) return answer;
  query = `${draft.fullQuery} --budget ${Math.ceil(answer.tokens / BUDGET_HINT_STEP) * BUDGET_HINT_STEP}`;
  for (const step of draft.truncation) {
    const s = sections.find((x) => x.id === step.section);
    if (!s) throw new Error(`truncation step names unknown section "${step.section}"`);
    if (step.drop === 'detail') {
      for (let i = s.items.length - 1; i >= 0; i--) {
        const it: Item = s.items[i]!;
        if (!it.detail?.length) continue;
        // A short detail block can be shorter than the note that replaces it; stripping it would lengthen the answer.
        const suffix = omittedSuffix(it.detail.length);
        if (detailChars(it.detail) <= suffix.length) continue;
        it.text = `${it.text}${suffix}`;
        delete it.detail;
        if (measure()) return answer;
      }
    } else {
      while (s.items.length > (s.min ?? 0)) {
        s.items.pop();
        s.dropped = (s.dropped ?? 0) + 1;
        if (measure()) return answer;
      }
    }
  }
  measure();
  return answer;
}

/** One footer entry per section that lost items, in section order so the footer is as stable as the sections. */
function omissions(sections: Section[], query: string): Omission[] {
  return sections.filter((s) => s.dropped).map((s) => ({ what: `${s.dropped} more ${s.noun}`, query }));
}
