import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type {
  ConnectedAccountMetadataList,
  ConnectedAccountsService,
} from '@happier-dev/plugin-sdk/connected-accounts';

/** The listing carries the host's decision for the purpose's current target. */
export type TriageSourceAccountListerV1 = Pick<ConnectedAccountsService, 'listAccounts'>;

export type TriageSourceAccountListingOutcomeV1 =
  /** The host answered for the purpose's exact current target. */
  | Readonly<{ kind: 'listed'; listing: ConnectedAccountMetadataList }>
  /** Confirmed: this purpose has no selected account. Not a failure — an empty set. */
  | Readonly<{ kind: 'unbound' }>
  /** The listing refused, carrying both the shared classification and its original throw. */
  | Readonly<{
    kind: 'failed';
    reason: TriageSourceAccountListingFailureReasonV1;
    error: unknown;
  }>;

export type TriageSourceAccountListingFailureReasonV1 = 'cancelled' | 'deadline' | 'failed';

function errorName(error: unknown): unknown {
  return typeof error === 'object' && error !== null
    ? (error as Readonly<{ name?: unknown }>).name
    : undefined;
}

function classifyListingFailure(
  error: unknown,
  signal: AbortSignal | undefined,
): TriageSourceAccountListingFailureReasonV1 {
  if (signal?.aborted === true) {
    return errorName(signal.reason) === 'TimeoutError' ? 'deadline' : 'cancelled';
  }
  if (errorName(error) === 'TimeoutError') return 'deadline';
  if (errorName(error) === 'AbortError') return 'cancelled';
  return 'failed';
}

export async function readTriageSourceAccountListingV1(input: Readonly<{
  connectedAccounts: TriageSourceAccountListerV1;
  purpose: string;
  limit?: number;
  signal?: AbortSignal;
}>): Promise<TriageSourceAccountListingOutcomeV1> {
  const options = input.signal === undefined ? {} : { signal: input.signal };
  let listing: ConnectedAccountMetadataList;
  try {
    listing = await input.connectedAccounts.listAccounts(
      { purpose: input.purpose, ...(input.limit === undefined ? {} : { limit: input.limit }) },
      options,
    );
  } catch (error) {
    const reason = classifyListingFailure(error, input.signal);
    if (reason === 'failed' && isPluginError(error)
      && error.code === 'plugin_connected_account_binding_unavailable'
      && error.details !== null && typeof error.details === 'object'
      && Reflect.get(error.details, 'reasonCode') === 'unselected') {
      return Object.freeze({ kind: 'unbound' as const });
    }
    return Object.freeze({ kind: 'failed' as const, reason, error });
  }
  return Object.freeze({ kind: 'listed' as const, listing });
}
