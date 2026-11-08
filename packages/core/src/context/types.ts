export type QueryKind = 'overview' | 'focus' | 'path' | 'search' | 'findings';
export type OutputFormat = 'text' | 'md' | 'json';

export interface Provenance {
  database: string;
  extractedAt: string;
  source: 'live' | 'dump';
  /** read: stats present and no stats query was denied; partial: present with a denied part; none: no stats block. */
  stats: 'read' | 'partial' | 'none';
  fingerprint: string | null;
  stale: boolean;
  ageDays: number;
}

export interface Item {
  text: string;
  detail?: string[];
  data?: Record<string, unknown>;
}

export interface Section {
  id: string;
  title: string;
  items: Item[];
  /** Plural noun for the omitted footer ("clusters"). */
  noun: string;
  /** Fewest items kept under truncation (default 0). */
  min?: number;
  /** Items the budget removed from the end of this section; set only on an answer, and only when some were removed. */
  dropped?: number;
}

export interface Omission {
  what: string;
  query: string;
}

export interface TruncationStep {
  section: string;
  drop: 'detail' | 'items';
}

/** What a query produces before the budget is applied. Items in every section are in importance order, most important first. */
export interface Draft {
  kind: QueryKind;
  args: Record<string, unknown>;
  sections: Section[];
  explorerUrl: string;
  /** The command for this query without a budget; the omitted footer appends the budget that returns the full answer. */
  fullQuery: string;
  truncation: TruncationStep[];
  /** Query-specific structured data, carried into the JSON answer untouched. */
  data?: unknown;
}

export interface ContextAnswer {
  provenance: Provenance;
  query: { kind: QueryKind; args: Record<string, unknown> };
  sections: Section[];
  omitted: Omission[];
  explorerUrl: string;
  tokens: number;
  data?: unknown;
}

export interface ContextOptions {
  budget?: number;
  /** ISO instant used for staleness; injected so answers are reproducible. */
  now?: string;
  staleDays?: number;
  /** Absolute site URL (ending in /) the explorer link is made absolute to; relative when absent. */
  siteUrl?: string | null;
}

export class ContextError extends Error {
  constructor(
    message: string,
    public code: 'unknown-table' | 'unknown-subject' | 'bad-argument',
    public nearest: string[] = [],
    /** True when the message itself already names every id in `nearest`, so a caller need not repeat them. */
    public listed = false,
  ) {
    super(message);
    this.name = 'ContextError';
  }
}
