/** Presentation facts; decision meaning, scope and eligibility are resolved by the caller. */
export type OfferedChoice = Readonly<{
  id: string;
  label: string;
  refusal: boolean;
  available: boolean;
  description?: string | null;
  allowsFeedback?: boolean;
  /**
   * Where the row places it, decided by the caller from the decision's meaning (never inferred here): `start`
   * stands alone on the row's start edge (stopping the turn); `standing` is a grant that outlives this request and
   * folds behind the host's one standing trigger ("Always…") when the host supplies one.
   */
  placement?: 'start' | 'standing';
  /** The caller's own shorter words for a narrow row ("No" where the composer takes the feedback). */
  compactLabel?: string;
}>;

/**
 * Row or list. A phone (a narrow column) always lists; otherwise the decisions share one line only when their
 * measured natural width fits the column. The row ends on the primary only when the primary is the agent's
 * first or last approval: otherwise it lists, since the agent's order is never rearranged. Before both
 * widths are known the row is the first paint, like every other page row.
 */
export function resolveOfferedChoiceLayout(
  input: Readonly<{
    narrow: boolean;
    primaryLeadsApprovals: boolean;
    rowNaturalWidthPx: number | null;
    containerWidthPx: number | null;
  }>,
): 'row' | 'list' {
  if (input.narrow || !input.primaryLeadsApprovals) return 'list';
  if (input.rowNaturalWidthPx === null || input.containerWidthPx === null)
    return 'row';
  return input.rowNaturalWidthPx > input.containerWidthPx ? 'list' : 'row';
}

/**
 * The row keeps the agent's order and ends on the primary, with refusals at the start: it reads inward from its
 * end edge when the primary is the first approval, and in reading order when the primary is the last one (an
 * agent that offers its broadest choice first). The list keeps the agent's order exactly; refusals that all come
 * after the approvals sit after a hairline.
 */
export function arrangeOfferedChoices(
  choices: readonly OfferedChoice[],
  primaryId: string | null = null,
): Readonly<{
  rowStart: readonly OfferedChoice[];
  rowEnd: readonly OfferedChoice[];
  refusalsTrail: boolean;
}> {
  const refusals = choices.filter(choice => choice.refusal);
  const approvals = choices.filter(
    (choice) => !choice.refusal,
  );
  const firstRefusal = choices.findIndex(choice => choice.refusal);
  const refusalsTrail =
    refusals.length > 0 &&
    approvals.length > 0 &&
    choices.slice(firstRefusal).every(choice => choice.refusal);
  const primaryLast = approvals.length > 1 && approvals[approvals.length - 1]!.id === primaryId;
  return {
    rowStart: refusals,
    rowEnd: primaryLast ? approvals : [...approvals].reverse(),
    refusalsTrail,
  };
}

/**
 * The folded row: one line at every width. The `start` choice stands
 * alone on the start edge; the end edge reads, inward from its edge, the approval the agent offers for this request
 * (the primary on the edge), the standing trigger, then the refusals. Standing grants fold behind the trigger in the
 * agent's order. Nothing is reordered within a group.
 */
export function arrangeFoldedOfferedChoices(
  choices: readonly OfferedChoice[],
  primaryId: string | null = null,
): Readonly<{
  start: readonly OfferedChoice[];
  refusals: readonly OfferedChoice[];
  standing: readonly OfferedChoice[];
  approvals: readonly OfferedChoice[];
}> {
  const start = choices.filter(choice => choice.placement === 'start');
  const standing = choices.filter(choice => choice.placement === 'standing');
  const rest = choices.filter(choice => choice.placement === undefined);
  const approvals = rest.filter(choice => !choice.refusal);
  const primary = approvals.find(choice => choice.id === primaryId);
  return {
    start,
    refusals: rest.filter(choice => choice.refusal),
    standing,
    approvals: primary ? [...approvals.filter(choice => choice !== primary), primary] : approvals,
  };
}
