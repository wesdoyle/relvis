import type { SchemaDocument } from '../model/types.ts';
import { provenance } from './provenance.ts';
import { renderText } from './render.ts';
import type { ContextAnswer, ContextOptions, Draft, Item, Omission, Section } from './types.ts';

export const tokensOf = (text: string): number => Math.ceil(text.length / 4);

/**
 * Applies the budget to a draft. Truncation follows `draft.truncation` in order: a `detail` step strips detail blocks
 * from the section's items, last item first, each stripped item noting how many lines went; an `items` step removes
 * items from the end down to the section's `min`. After every removal the text rendering is measured again, so an
 * answer is never cut inside an item. Exhausting every step leaves the minimal form with `tokens` above the budget.
 *
 * Without an injected clock the document's own extraction instant stands in for "now", so a missing clock reads as
 * "age unknown, assume fresh" rather than inventing a date.
 */
export function finalize(draft: Draft, doc: SchemaDocument, o: ContextOptions & { budget: number }): ContextAnswer {
  const sections: Section[] = draft.sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, ...(i.detail ? { detail: [...i.detail] } : {}) })) }));
  const dropped = new Map<string, number>();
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
    answer.omitted = omissions(sections, dropped, draft.fullQuery);
    answer.tokens = tokensOf(renderText(answer));
    return answer.tokens <= o.budget;
  };
  if (measure()) return answer;
  for (const step of draft.truncation) {
    const s = sections.find((x) => x.id === step.section);
    if (!s) continue;
    if (step.drop === 'detail') {
      for (let i = s.items.length - 1; i >= 0; i--) {
        const it: Item = s.items[i]!;
        if (!it.detail?.length) continue;
        it.text = `${it.text} (+${it.detail.length} lines omitted)`;
        delete it.detail;
        if (measure()) return answer;
      }
    } else {
      while (s.items.length > (s.min ?? 0)) {
        s.items.pop();
        dropped.set(s.id, (dropped.get(s.id) ?? 0) + 1);
        if (measure()) return answer;
      }
    }
  }
  measure();
  return answer;
}

/** One footer entry per section that lost items, in section order so the footer is as stable as the sections. */
function omissions(sections: Section[], dropped: Map<string, number>, query: string): Omission[] {
  return sections.filter((s) => dropped.get(s.id)).map((s) => ({ what: `${dropped.get(s.id)} more ${s.noun}`, query }));
}
