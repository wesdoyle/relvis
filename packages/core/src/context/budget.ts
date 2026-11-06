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
 * Everything removed is reported in `omitted`, stripped detail lines included, so an answer that lost anything says
 * which budget returns it whole. The first measurement is of the whole answer, which is how that budget is known.
 *
 * Without an injected clock the document's own extraction instant stands in for "now", so a missing clock reads as
 * "age unknown, assume fresh" rather than inventing a date.
 */
export function finalize(draft: Draft, doc: SchemaDocument, o: ContextOptions & { budget: number }): ContextAnswer {
  const sections: Section[] = draft.sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, ...(i.detail ? { detail: [...i.detail] } : {}) })) }));
  let query = draft.fullQuery;
  let length = 0;
  const stripped = new Map<Item, number>();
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
    answer.omitted = omissions(sections, stripped, query);
    const text = renderText(answer);
    length = text.length;
    answer.tokens = tokensOf(text);
    return answer.tokens <= o.budget;
  };
  if (measure()) return answer;
  query = `${draft.fullQuery} --budget ${Math.ceil(answer.tokens / BUDGET_HINT_STEP) * BUDGET_HINT_STEP}`;
  for (const step of draft.truncation) {
    const s = sections.find((x) => x.id === step.section);
    if (!s) throw new Error(`truncation step names unknown section "${step.section}"`);
    if (step.drop === 'detail') {
      const before = length;
      const undo: Array<() => void> = [];
      for (let i = s.items.length - 1; i >= 0; i--) {
        const it: Item = s.items[i]!;
        const { text, detail } = it;
        if (!detail?.length) continue;
        // A short detail block can be shorter than the note that replaces it; stripping it would lengthen the answer.
        const suffix = omittedSuffix(detail.length);
        if (detailChars(detail) <= suffix.length) continue;
        undo.push(() => {
          it.text = text;
          it.detail = detail;
          stripped.delete(it);
        });
        stripped.set(it, detail.length);
        it.text = `${text}${suffix}`;
        delete it.detail;
        if (measure()) return answer;
      }
      // Reporting the stripped lines costs a footer entry, which a few short blocks do not pay for. A pass that leaves
      // the answer no shorter is undone, so truncation never returns more text than it started with.
      if (undo.length && length >= before) {
        for (const restore of undo) restore();
        measure();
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

/**
 * What the footer reports, in section order so it is as stable as the sections: for each section the items it lost,
 * then the detail lines stripped from the items it kept (a dropped item's detail is covered by the item count).
 */
function omissions(sections: Section[], stripped: Map<Item, number>, query: string): Omission[] {
  return sections.flatMap((s) => {
    const lines = s.items.reduce((n, i) => n + (stripped.get(i) ?? 0), 0);
    return [
      ...(s.dropped ? [{ what: `${s.dropped} more ${s.noun}`, query }] : []),
      ...(lines ? [{ what: `${lines} detail ${lines === 1 ? 'line' : 'lines'} for ${s.noun}`, query }] : []),
    ];
  });
}
