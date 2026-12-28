import {
  triagePagedPanelInitialState,
  triagePagedPanelReducer,
} from '@happier-dev/triage-protocol/v1';
import type {
  TriagePagedPanelEventV1,
  TriagePagedPanelPageV1,
  TriagePagedPanelStateV1,
  TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';

/**
 * GitLab's binding of the shared Triage paged-panel state machine.
 *
 * The four-outcome rule — provider-stated empty, first read failed, later page
 * failed over visible rows, walk stopped short — is one product contract for every
 * Triage source and lives at `@happier-dev/triage-protocol`. What GitLab
 * supplies is the vocabulary that is genuinely its own: its published failure
 * shape, and the single reason one of its walks can stop short. GitLab documents
 * no collection ceiling on these resources, so `pagination` — a next page this
 * build refused to follow — is the only member, and a ceiling arm here would be
 * a provider cap this product invented.
 */

/** A read that settles once for the lifetime that owns it. */
export type GitlabReadStateV1<T> =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; value: T }>
  | Readonly<{ kind: 'unavailable'; failure: TriageSourceFailureV1 }>;

/** The one reason a GitLab detail walk stops short of its whole collection. */
export type GitlabDetailIncompleteReasonV1 = 'pagination';

export type GitlabPagedStateV1<TRow> = TriagePagedPanelStateV1<
  TRow,
  TriageSourceFailureV1,
  GitlabDetailIncompleteReasonV1
>;
export type GitlabPagedPageV1<TRow> = TriagePagedPanelPageV1<TRow, GitlabDetailIncompleteReasonV1>;
export type GitlabPagedEventV1<TRow> = TriagePagedPanelEventV1<
  TRow,
  TriageSourceFailureV1,
  GitlabDetailIncompleteReasonV1
> | Readonly<{ kind: 'updateRows'; update: (rows: readonly TRow[]) => readonly TRow[] }>;

export function gitlabPagedInitialState<TRow>(): GitlabPagedStateV1<TRow> {
  return triagePagedPanelInitialState<TRow, TriageSourceFailureV1, GitlabDetailIncompleteReasonV1>();
}

export function gitlabPagedReducer<TRow>(
  state: GitlabPagedStateV1<TRow>,
  event: GitlabPagedEventV1<TRow>,
): GitlabPagedStateV1<TRow> {
  if (event.kind === 'updateRows') {
    const rows = event.update(state.rows);
    return rows === state.rows ? state : { ...state, rows };
  }
  return triagePagedPanelReducer<TRow, TriageSourceFailureV1, GitlabDetailIncompleteReasonV1>(
    state,
    event,
  );
}
