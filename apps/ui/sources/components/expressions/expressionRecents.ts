import {
  PackAssetExpressionRefV1Schema,
  type PackAssetExpressionRefV1,
} from '@happier-dev/protocol/expressions/expressionRefV1';

import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import {
  serverAccountScopeKeySuffix,
  type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import {
  createPersistentUiState,
  UiStatePersistenceError,
  usePersistentUiStateValue,
} from '@/sync/domains/state/persistentUiState';

/**
 * "Frequently used" is device history, not an Account preference. It is partitioned by Home/Account, because a
 * pack pick names a private pack and its authored label: another Account on this device never reads it.
 */
export type ExpressionRecent =
  | Readonly<{ kind: 'unicode'; emoji: string }>
  | PackAssetExpressionRefV1;

/** The picker's "Frequently used" section shows two rows of eight cells (the 420 px popover's grid). */
export const EXPRESSION_RECENTS_SHOWN = 16;
const NO_RECENTS: readonly ExpressionRecent[] = Object.freeze([]);

function parseRecent(value: unknown): ExpressionRecent | null {
  if (
    value &&
    typeof value === 'object' &&
    (value as { kind?: unknown }).kind === 'unicode'
  ) {
    const emoji = (value as { emoji?: unknown }).emoji;
    return typeof emoji === 'string' && emoji.length > 0
      ? { kind: 'unicode', emoji }
      : null;
  }
  const ref = PackAssetExpressionRefV1Schema.safeParse(value);
  return ref.success ? ref.data : null;
}

export const expressionRecentsState = createPersistentUiState<
  readonly ExpressionRecent[]
>('expression-recents-v2', (value) =>
  Array.isArray(value)
    ? value.flatMap((entry) => parseRecent(entry) ?? [])
    : [],
);

function recentKey(recent: ExpressionRecent): string {
  return recent.kind === 'unicode'
    ? `unicode:${recent.emoji}`
    : packAssetKey(recent);
}

export function readExpressionRecents(
  scope: ServerAccountScope,
): readonly ExpressionRecent[] {
  return (
    expressionRecentsState.read(serverAccountScopeKeySuffix(scope)) ??
    NO_RECENTS
  );
}

export function useExpressionRecents(
  scope: ServerAccountScope | null,
): readonly ExpressionRecent[] {
  return (
    usePersistentUiStateValue(
      expressionRecentsState,
      scope ? serverAccountScopeKeySuffix(scope) : null,
    ) ?? NO_RECENTS
  );
}

/** Written on a real pick only, never on mount. A device that cannot persist keeps the pick working. */
export function recordExpressionRecent(
  scope: ServerAccountScope,
  recent: ExpressionRecent,
): void {
  const key = recentKey(recent);
  const next = [
    recent,
    ...readExpressionRecents(scope).filter(
      (existing) => recentKey(existing) !== key,
    ),
  ].slice(0, EXPRESSION_RECENTS_SHOWN);
  try {
    expressionRecentsState.set(serverAccountScopeKeySuffix(scope), next);
  } catch (error) {
    if (!(error instanceof UiStatePersistenceError)) throw error;
    console.warn('[expressions] Recent pick could not be persisted.');
  }
}
