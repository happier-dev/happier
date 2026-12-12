/**
 * The public log of Happier Cloud limit changes, rendered on /open#limits. A limit change gets 30 days' notice in the
 * app and one entry here, in the same commit as the catalog change (plan 06 U9). Newest first. Empty until the first
 * change is announced; the page says so rather than inventing a past.
 */
export interface LimitChange {
  /** The day the notice went up, `YYYY-MM-DD`. */
  readonly announced: string;
  /** The day the new limits apply, `YYYY-MM-DD`. */
  readonly effective: string;
  /** One paragraph: what changed, from when, and what a person with an affected session or plan sees. */
  readonly text: string;
}

export const LIMIT_CHANGES: readonly LimitChange[] = [];
