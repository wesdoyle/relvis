import type { SchemaDocument } from '../model/types.ts';
import { provenance } from './provenance.ts';
import { renderText } from './render.ts';
import type { ContextAnswer, ContextOptions, Draft, Item, Omission, Section } from './types.ts';

/** An ASCII-calibrated estimate (UTF-16 length / 4) by design: cheap, deterministic and the same in every runtime. */
export const tokensOf = (text: string): number => Math.ceil(text.length / 4);

/** The budget named in the omitted footer is the full answer's size rounded up to this step. */
const BUDGET_HINT_STEP = 100;

/** Marks an item whose detail block was stripped; the footer says how many lines went, so the item only flags it. */
const STRIPPED_MARK = ' …';

/**
 * Applies the budget to a draft, following `draft.truncation` in order: a `detail` step strips detail blocks (last
 * item first), an `items` step drops items from the end down to the section's `min`. The text is measured after every
 * removal, so an answer is never cut inside an item, and everything removed is reported in `omitted` with the budget
 * that returns the whole answer. Reporting a removal costs text of its own, so a step that leaves the text no shorter
 * is undone; no answer is ever longer than the untruncated one.
 *
 * Without an injected clock the document's extraction instant stands in for "now" (age unknown, assume fresh).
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
    const before = length;
    let undo: () => void;
    if (step.drop === 'detail') {
      const restores: Array<() => void> = [];
      undo = () => restores.forEach((restore) => restore());
      for (let i = s.items.length - 1; i >= 0; i--) {
        const it: Item = s.items[i]!;
        const { text, detail } = it;
        if (!detail?.length) continue;
        restores.push(() => {
          it.text = text;
          it.detail = detail;
          stripped.delete(it);
        });
        stripped.set(it, detail.length);
        it.text = `${text}${STRIPPED_MARK}`;
        delete it.detail;
        if (measure()) return answer;
      }
    } else {
      const { items, dropped } = s;
      const kept = [...items];
      undo = () => {
        items.splice(0, items.length, ...kept);
        if (dropped === undefined) delete s.dropped;
        else s.dropped = dropped;
      };
      while (items.length > (s.min ?? 0)) {
        items.pop();
        s.dropped = (s.dropped ?? 0) + 1;
        if (measure()) return answer;
      }
    }
    if (length >= before) {
      undo();
      measure();
    }
  }
  measure();
  return answer;
}

/** Nouns whose singular is not the plural less its final s. */
const IRREGULAR: Record<string, string> = { indexes: 'index', matches: 'match' };

/** The singular of a section noun: the first word ending in s is the counted one ("tables 2 hops away"). */
export function singular(noun: string): string {
  const words = noun.split(' ');
  const i = words.findIndex((w) => w.endsWith('s'));
  if (i >= 0) words[i] = IRREGULAR[words[i]!] ?? words[i]!.slice(0, -1);
  return words.join(' ');
}

/** Footer entries in section order: the items a section lost, then the detail lines stripped from the items it kept. */
function omissions(sections: Section[], stripped: Map<Item, number>, query: string): Omission[] {
  return sections.flatMap((s) => {
    const lines = s.items.reduce((n, i) => n + (stripped.get(i) ?? 0), 0);
    return [
      ...(s.dropped ? [{ what: `${s.dropped} more ${s.dropped === 1 ? singular(s.noun) : s.noun}`, query }] : []),
      ...(lines ? [{ what: `${lines} detail ${lines === 1 ? 'line' : 'lines'} for ${s.noun}`, query }] : []),
    ];
  });
}
