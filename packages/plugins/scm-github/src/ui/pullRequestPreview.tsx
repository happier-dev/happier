import * as React from 'react';
import {
  Action,
  Item,
  PullRequestPreviewSection,
  usePluginTranslation,
  useExecutePluginAction,
  projectPluginActionControlExecutionV1,
  isPluginActionConfirmationDeclined,
  useSurfaceContext,
  useTabPanelActivity,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import {
  describeTriageSourceFailureV1,
  type TriageDetailSurfaceInputV1,
  type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import { useTriageDetailRequest } from '@happier-dev/triage-sources/ui';
import { useLivePluginResourceProjection, type PluginUiResourceProjection, type PluginUiResourceProjectionSnapshot } from '@happier-dev/plugin-ui/hostApi';
import { selectCurrentPreviewEnvironmentsV1 } from '@happier-dev/plugin-sdk/protocol';
import { buildGithubPreviewEnvironmentQueryV1 } from '../triage/previewQuery.js';
import { parseGithubRoutingToken } from '../triage/locator.js';

import { GITHUB_PLUGIN_ID } from '../observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1, GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } from '../triage/contribution.js';
import { GithubPullRequestPreviewStatusResultV1Schema } from '../triage/mutations/contracts.js';
import {
  GithubPreviewResultV1Schema,
  type GithubPreviewResultV1,
} from '../triage/detail/contracts.js';
import {
  dispatchFailure,
  UNREADABLE_RESULT,
  type ExecuteResult,
} from './detail/readBoundary.js';
import { GithubReadFailureDetails } from './detail/readFailure.js';

type PreviewResult = Extract<GithubPreviewResultV1, { kind: 'preview' }>;
type PreviewChild = PreviewResult['previews'][number];
type PreviewItem = Extract<PreviewChild, { kind: 'preview' }>;
type PreviewCollectionSnapshot = Readonly<{
  digest: string;
  environmentIds?: readonly string[];
  nativePreviewAvailable?: true;
}>;
const previewCollectionProjection: PluginUiResourceProjection<PreviewCollectionSnapshot> = {
  decode: (content) => {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(content.bytes)) as {
        coverage?: unknown;
        hasNextPage?: unknown;
        items?: unknown;
        nativePreviewAvailable?: unknown;
      };
      if (
        parsed?.coverage === 'complete'
        && parsed.hasNextPage === false
        && Array.isArray(parsed.items)
      ) {
        type PreviewEnvironmentItem = Parameters<typeof selectCurrentPreviewEnvironmentsV1>[0][number] & Readonly<{ id: string }>;
        const rows = parsed.items as readonly Readonly<{ environment: PreviewEnvironmentItem }>[];
        const current = selectCurrentPreviewEnvironmentsV1(rows.map(row => row.environment));
        return Object.freeze({
          digest: content.digest,
          environmentIds: Object.freeze(current.map((item) => item.id)),
          ...(parsed.nativePreviewAvailable === true ? { nativePreviewAvailable: true as const } : {}),
        });
      }
    } catch {
      // Fall back to digest-only wake semantics when resource bytes do not carry a complete page.
    }
    return Object.freeze({ digest: content.digest });
  },
};
const selectPreviewCollection = (snapshot: PluginUiResourceProjectionSnapshot<PreviewCollectionSnapshot>) =>
  snapshot.value ?? (snapshot.error ? 'unavailable' : undefined);

function failureText(
  text: PluginTranslate,
  failure: TriageSourceFailureV1,
): string {
  return describeTriageSourceFailureV1(
    failure,
    text(
      'plugins.github.ui.readFailed',
      'GitHub could not complete this read.',
    ),
    text,
  );
}

/**
 * The existing deployment collection wakes the same canonical PR read when receipts or cleanup change.
 * Its first snapshot precedes the initial Action, so a change during mounting cannot become a stale baseline.
 */
function useGithubPullRequestPreview(
  input: TriageDetailSurfaceInputV1,
  closed: boolean,
  pullRequestId: string | null | undefined,
): Readonly<{
  result: GithubPreviewResultV1 | null;
  serverId: string | null;
  retry: () => void;
}> {
  const surface = useSurfaceContext();
  const serverId = surface.accountScope?.serverId ?? null;
  const pullRequest = input.observation.entryRef.kindId === 'pull-request';
  const action = React.useMemo(
    () => ({
      pluginId: GITHUB_PLUGIN_ID,
      localId: GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readPreview,
    }),
    [],
  );
  const { execute } = useExecutePluginAction(action);
  const { instance, localRef } = useTriageDetailRequest(input);
  const routingToken = input.observation.locator.routingToken ?? null;
  const observedHead =
    input.observation.snapshot.reviewRevision?.headSha ?? null;
  const { active, activeSignal } = useTabPanelActivity();
  const [attempt, setAttempt] = React.useState(0);
  const authority = React.useMemo(
    () => ({ instance, localRef, pullRequestId, routingToken, serverId, observedHead, attempt, closed }),
    [instance, localRef, pullRequestId, routingToken, serverId, observedHead, attempt, closed],
  );
  const [settled, setSettled] = React.useState<Readonly<{
    authority: typeof authority;
    collectionDigest: string | undefined;
    pullRequestId: string | null | undefined;
    result: GithubPreviewResultV1;
  }> | null>(null);
  // The standalone panel's Overview remains manual; its first Preview read already observed this ID.
  const readPullRequestId = pullRequestId === null && settled !== null && settled.authority.instance === instance && settled.authority.localRef === localRef
    && settled.authority.routingToken === routingToken && settled.authority.serverId === serverId
    ? settled.pullRequestId ?? null
    : pullRequestId;
  const query = React.useMemo(() => {
    const route = routingToken === null ? null : parseGithubRoutingToken(routingToken);
    return serverId !== null && route !== null && typeof readPullRequestId === 'string'
      ? { ...buildGithubPreviewEnvironmentQueryV1(serverId, route, [readPullRequestId]),
          ...(closed ? {} : { includeNativePreviewAvailability: true as const }) }
      : null;
  }, [closed, serverId, routingToken, readPullRequestId]);
  const observedCollection = useLivePluginResourceProjection({ hostRead: 'deployments.environments.list', input: query ?? { serverId: serverId ?? '' } },
    previewCollectionProjection, selectPreviewCollection, { enabled: pullRequest && query !== null && active }).value;
  const collection = pullRequestId === undefined ? undefined : query === null ? 'unavailable' : observedCollection;
  const collectionDigest = collection === 'unavailable' ? 'unavailable' : collection?.digest;
  const knownEnvironmentIds = collection !== 'unavailable' && collection !== undefined
    ? collection.environmentIds
    : undefined;
  const canReadNativePreview = !closed && collection !== 'unavailable' && collection?.nativePreviewAvailable === true;
  const knownEmpty = knownEnvironmentIds !== undefined && knownEnvironmentIds.length === 0 && observedHead !== null && !canReadNativePreview;
  const readable = pullRequest && serverId !== null && routingToken !== null;
  const alreadyRead = settled?.authority === authority && settled.collectionDigest === collectionDigest;
  React.useEffect(() => {
    if (
      !readable ||
      collection === undefined ||
      knownEmpty ||
      !active ||
      activeSignal.aborted ||
      alreadyRead
    )
      return undefined;
    const controller = new AbortController();
    const abort = () => controller.abort();
    activeSignal.addEventListener('abort', abort);
    void execute(
      {
        v: 1,
        instance,
        localRef,
        routingToken,
        serverId,
        ...(knownEnvironmentIds !== undefined ? { environmentIds: knownEnvironmentIds } : {}),
        ...(canReadNativePreview ? { nativePreviewAvailable: true } : {}),
      },
      { signal: controller.signal },
    ).then((execution: ExecuteResult) => {
      if (controller.signal.aborted) return;
      const parsed =
        execution.status === 'success'
          ? GithubPreviewResultV1Schema.safeParse(execution.result)
          : null;
      const failure = (value: TriageSourceFailureV1) =>
        dispatchFailure(execution, 'github-preview-read-failed', value);
      const result: GithubPreviewResultV1 =
        execution.status !== 'success'
          ? {
              kind: 'unavailable',
              failure: dispatchFailure(execution, 'github-preview-read-failed'),
            }
          : parsed?.success
            ? parsed.data.kind === 'unavailable'
              ? { ...parsed.data, failure: failure(parsed.data.failure) }
              : { ...parsed.data, providerFailures: parsed.data.providerFailures?.map(row => ({ ...row, failure: failure(row.failure) })),
                  previews: parsed.data.previews.map(child =>
                  child.kind === 'unavailable'
                    ? { ...child, failure: failure(child.failure) }
                    : child.publication?.kind === 'unavailable'
                      ? { ...child, publication: { ...child.publication,
                          failure: failure(child.publication.failure) } }
                      : child) }
            : { kind: 'unavailable', failure: failure(UNREADABLE_RESULT) };
      setSettled({ authority, collectionDigest, result,
        pullRequestId: (result.kind === 'preview' ? result.pullRequestId : undefined) ?? readPullRequestId });
    });
    return () => {
      activeSignal.removeEventListener('abort', abort);
      controller.abort();
    };
  }, [
    readable,
    collection,
    collectionDigest,
    readPullRequestId,
    knownEmpty,
    knownEnvironmentIds,
    canReadNativePreview,
    active,
    activeSignal,
    authority,
    alreadyRead,
    execute,
    instance,
    localRef,
    routingToken,
    serverId,
  ]);
  const retry = React.useCallback(() => setAttempt((value) => value + 1), []);
  const emptyResult = React.useMemo<GithubPreviewResultV1 | null>(
    () => (knownEmpty && observedHead !== null ? { kind: 'preview', headSha: observedHead, previews: [] } : null),
    [knownEmpty, observedHead],
  );
  // Own Server cleanup remains visible across a head advance. Provider links belong to the exact read.
  const previous = settled?.result ?? null;
  const result = (!closed && alreadyRead) || previous?.kind !== 'preview'
    || (!previous.providerPreviews && !previous.providerFailures && !previous.providerGitAccess)
    ? previous
    : { ...previous, providerPreviews: undefined, providerFailures: undefined, providerGitAccess: undefined };
  return {
    result: readable ? (emptyResult ?? result) : null,
    serverId,
    retry,
  };
}

/** The Forge adapter owns the admitted read and GitHub's publication control. */
export function GithubPullRequestPreviewStep({
  input, closed, pullRequestId,
}: Readonly<{ input: TriageDetailSurfaceInputV1; closed: boolean; pullRequestId: string | null | undefined }>): React.ReactElement {
  const text = usePluginTranslation();
  const { result, serverId, retry } = useGithubPullRequestPreview(input, closed, pullRequestId);
  const number = input.observation.entryRef.entryId;
  const branch = input.observation.snapshot.branches?.head ?? null;
  const pullRequest = React.useMemo(() => ({ number, branch }), [number, branch]);
  return <PullRequestPreviewSection<TriageSourceFailureV1, PreviewChild>
    result={result?.kind === 'preview' ? { ...result, providerPreviews: result.providerPreviews?.filter(row => row.kind === 'matched') } : result}
    serverId={serverId} retry={retry} closed={closed} pullRequest={pullRequest}
    text={(key, fallback, params) => text(`plugins.github.ui.${key}`, fallback, params)}
    describeFailure={failure => failureText(text, failure)}
    renderFailureDetails={failure => <GithubReadFailureDetails failures={[failure]} />}
    renderPublication={child => child.kind === 'preview' && child.publication
      ? <PreviewPublication key={`${child.deploymentId}:${child.state}`} publication={child.publication} /> : null}
  />;
}

/** A failed PR update never changes the receipt's readiness or starts another deploy. */
function PreviewPublication({ publication }: Readonly<{ publication: NonNullable<PreviewItem['publication']> }>): React.ReactElement {
  const text = usePluginTranslation();
  const action = React.useMemo(() => ({ pluginId: GITHUB_PLUGIN_ID,
    localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestPreviewStatus }), []);
  const { activeSignal } = useTabPanelActivity();
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<ReturnType<typeof GithubPullRequestPreviewStatusResultV1Schema.parse> | null>(null);
  const current = publication.kind === 'current' || result?.kind === 'applied';
  const failure = result?.kind === 'failed' || result?.kind === 'uncertain' ? result.failure
    : publication.kind === 'unavailable' ? publication.failure : undefined;
  const retryControl = React.useMemo(() => ({
    prepare: ({ signal }) => {
      if (signal.aborted || publication.kind === 'current') return null;
      setBusy(true);
      return { input: publication.input };
    },
    onSettled: settlement => {
      setBusy(false);
      const execution = projectPluginActionControlExecutionV1(settlement, text);
      if (isPluginActionConfirmationDeclined(execution) || execution.status === 'idle' || execution.status === 'pending') return;
      if (execution.status === 'success') {
        const parsed = GithubPullRequestPreviewStatusResultV1Schema.safeParse(execution.result);
        setResult(parsed.success ? parsed.data : { kind: 'failed', failure: UNREADABLE_RESULT });
      } else {
        const failure = dispatchFailure(execution, 'github-preview-status-failed');
        setResult(execution.status === 'outcomeUnknown' ? { kind: 'uncertain', failure } : { kind: 'failed', failure });
      }
    },
  } satisfies PluginUiActionControlController), [publication, text]);
  return <><Item title={current ? text('plugins.github.ui.preview.prUpdated', 'PR updated')
    : result?.kind === 'uncertain' ? text('plugins.github.ui.preview.prUpdateUnconfirmed', 'PR update not confirmed')
    : failure || result?.kind === 'refused' ? text('plugins.github.ui.preview.prUpdateUnavailable', 'PR update unavailable')
    : text('plugins.github.ui.preview.prUpdatePending', 'PR update pending')}
    {...(failure ? { subtitle: failureText(text, failure) } : result?.kind === 'refused' ? { subtitle: result.reason } : {})}
    accessory={current ? undefined : <Action.Control action={action} controller={retryControl} signal={activeSignal}
      variant="plain" disabled={busy}
      title={busy ? text('plugins.github.ui.preview.prUpdating', 'Updating PR…') : text('plugins.github.ui.preview.retryPrUpdate', 'Retry PR update')} />} />
    {failure ? <GithubReadFailureDetails failures={[failure]} /> : null}
  </>;
}
