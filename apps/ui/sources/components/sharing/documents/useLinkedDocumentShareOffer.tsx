import * as React from 'react';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { CREW_ARTIFACT_KIND_V1, LAUNCH_PROFILE_ARTIFACT_KIND_V1, ROLE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { publishLaunchProfileForShare, type LaunchProfileSharePublication } from '@/components/settings/profiles/publishLaunchProfileForShare';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import type { DocumentShareKind } from './documentShareAdapter';
import { sharePrincipalKey } from '../sharePrincipalPresentation';
import type { ShareGrantRowModel } from '../shareSheetTypes';
import {
  presentDocumentShareActionFailure,
  useDocumentShareController,
  type DocumentAudienceShareResult,
  type DocumentShareIssue,
  type LinkedDocument,
} from './useDocumentShareController';

type LinkedRead = NonNullable<
  ReturnType<typeof useDocumentShareController>['linked']
>;
type Runs = Readonly<{
  audienceKey: string;
  /** Shared one at a time; the first is being shared now. */
  queue: readonly string[];
  outcomes: Readonly<Record<string, DocumentAudienceShareResult>>;
}>;

/** One linked document, as the share sheet offers it to the new recipients. */
export type LinkedDocumentChoice = Readonly<{
  ref: string;
  title: string;
  /** What it is, when the offer mixes kinds. */
  kindLabel?: string;
  sharing: boolean;
  shared: boolean;
  issue?: DocumentShareIssue;
  /** Absent while another document is being shared or once this one is shared. */
  share?: () => void;
}>;

export type LinkedDocumentOffer = Readonly<{
  testID: 'linked-workflow' | 'linked-document';
  title: string;
  /** What the recipients miss without these. */
  description?: string;
  choices: readonly LinkedDocumentChoice[];
  /** Present while more than one document is still to share. */
  shareAll?: () => void;
  /** Why the documents could not be listed. */
  failure?: string;
  retry(): void;
  loadMore?: () => void;
  dismiss(): void;
}>;

const NO_AUDIENCE: readonly PrincipalRefV1[] = [];
const NO_DOCUMENTS: readonly LinkedDocument[] = [];
const NO_REFS: readonly string[] = [];

const newRuns = (audienceKey: string): Runs => ({ audienceKey, queue: [], outcomes: {} });

/**
 * Shares one document with the reviewed audience through that document's own grant owner: the owner
 * decides who is still missing and grants only them "Can use", so an existing higher grant never drops.
 */
function LinkedDocumentShareRun(
  props: Readonly<{
    scope: ServerAccountScope;
    artifactId: string;
    kind: DocumentShareKind;
    audience: readonly PrincipalRefV1[];
    /** Asked before each person: somebody removed since Share was pressed gets nothing. */
    stillWanted(principal: PrincipalRefV1): boolean;
    onSettled(outcome: DocumentAudienceShareResult): void;
  }>,
): null {
  const review = useDocumentShareController({
    scope: props.scope,
    artifactId: props.artifactId,
    kind: props.kind,
    requestedAudience: props.audience,
  });
  const settled = React.useRef(props.onSettled);
  settled.current = props.onSettled;
  const stillWanted = React.useRef(props.stillWanted);
  stillWanted.current = props.stillWanted;
  const started = React.useRef(false);
  const { missingAudience, shareMissingAudience, issue, loading } = review;
  React.useEffect(() => {
    if (started.current) return;
    if (missingAudience !== undefined) {
      started.current = true;
      void shareMissingAudience((principal) => stillWanted.current(principal)).then((result) => settled.current(result));
    } else if (issue && !loading) {
      started.current = true;
      settled.current({ ok: false, shared: NO_AUDIENCE, error: issue });
    }
  }, [missingAudience, shareMissingAudience, issue, loading]);
  return null;
}

/** An inline Session preset becomes its own document before it can be shared. */
function LinkedPresetPublishRun(
  props: Readonly<{
    scope: ServerAccountScope;
    presetId: string;
    onPublished(artifactId: string): void;
    onRefused(error: DocumentShareIssue): void;
  }>,
): null {
  const latest = React.useRef(props);
  latest.current = props;
  const started = React.useRef(false);
  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    const { presetId, scope } = latest.current;
    void publishLaunchProfileForShare(presetId, scope)
      .catch((): LaunchProfileSharePublication => ({ kind: 'failed' }))
      .then((publication) => {
        const { onPublished, onRefused } = latest.current;
        if (publication.kind === 'published') return onPublished(publication.artifactId);
        onRefused(
          publication.kind === 'failed'
            ? presentDocumentShareActionFailure(publication.failure)
            : {
                code: publication.kind,
                message: t(
                  publication.kind === 'secretValues'
                    ? 'roles.profiles.shareNeedsSavedSecrets'
                    : 'roles.profiles.shareAwaitingApproval',
                ),
                retryable: true,
              },
        );
      });
  }, []);
  return null;
}

function linkedKindLabel(kind: DocumentShareKind): string | undefined {
  switch (kind) {
    case ROLE_ARTIFACT_KIND_V1:
      return t('artifacts.browser.kindOne.role');
    case LAUNCH_PROFILE_ARTIFACT_KIND_V1:
      return t('artifacts.browser.kindOne.launchProfile');
    case CREW_ARTIFACT_KIND_V1:
      return t('crews.crew');
    default:
      return undefined;
  }
}

/**
 * After an approval profile or a Crew is shared, what belongs with it (the sharer's own Workflows linked to the
 * profile; the Roles, Session presets and Crews the Crew uses) is offered to the same new recipients. Each Share
 * is the person's explicit choice; Not now changes nothing. The sheet's controller supplies the rows and
 * audience; this only presents them and runs one share at a time.
 */
export function useLinkedDocumentShareOffer(
  input: Readonly<{
    scope: ServerAccountScope;
    kind: DocumentShareKind;
    linked: LinkedRead | undefined;
    grants: readonly ShareGrantRowModel[];
  }>,
): Readonly<{
  offer: LinkedDocumentOffer | null;
  run: React.ReactElement | null;
}> {
  const { scope, linked, grants } = input;
  const audience = linked?.audience ?? NO_AUDIENCE;
  const audienceKey = React.useMemo(
    () => JSON.stringify(audience.map(sharePrincipalKey)),
    [audience],
  );
  const latestAudience = React.useRef(audience);
  latestAudience.current = audience;
  const ofCrew = input.kind === CREW_ARTIFACT_KIND_V1;
  const rows = linked?.rows ?? NO_DOCUMENTS;
  const workflowRefs = React.useMemo(
    () => (ofCrew ? NO_REFS : rows.map((row) => row.ref)),
    [ofCrew, rows],
  );
  const offered =
    linked !== undefined &&
    audience.length > 0 &&
    (rows.length > 0 || Boolean(linked.nextCursor) || linked.status === 'failed');
  const { binding } = useServerCredentialAccountScopeBinding(
    offered && !ofCrew ? scope.serverId : '',
  );
  const titleOf = useWorkflowReferenceTitles(
    workflowRefs,
    offered && workflowRefs.length > 0,
    binding?.scope.accountId === scope.accountId ? binding : null,
  );
  const [runs, setRuns] = React.useState<Runs>(() => newRuns(audienceKey));
  // Inline Session presets that became documents here: a Retry, or another recipient, shares the same one.
  const [published, setPublished] = React.useState<Readonly<Record<string, string>>>({});
  const current = runs.audienceKey === audienceKey ? runs : newRuns(audienceKey);
  const share = React.useCallback(
    (refs: readonly string[]) =>
      setRuns((previous) => {
        const base = previous.audienceKey === audienceKey ? previous : newRuns(audienceKey);
        if (base.queue.length > 0) return base;
        const outcomes = Object.entries(base.outcomes).filter(([ref]) => !refs.includes(ref));
        return { ...base, queue: refs, outcomes: Object.fromEntries(outcomes) };
      }),
    [audienceKey],
  );
  const settle = (ref: string, outcome: DocumentAudienceShareResult) =>
    setRuns((previous) =>
      previous.audienceKey !== audienceKey
        ? previous
        : {
            ...previous,
            queue: previous.queue.filter((queued) => queued !== ref),
            outcomes: { ...previous.outcomes, [ref]: outcome },
          },
    );

  const audienceLabel = audience
    .map(
      (principal) =>
        grants.find((row) => row.principal.key === sharePrincipalKey(principal))
          ?.principal.displayName,
    )
    .filter((name): name is string => Boolean(name))
    .join(', ');
  const offer = React.useMemo<LinkedDocumentOffer | null>(() => {
    if (!offered || !linked) return null;
    const idle = current.queue.length === 0;
    const left = rows.filter((row) => current.outcomes[row.ref]?.ok !== true).map((row) => row.ref);
    return {
      testID: ofCrew ? 'linked-document' : 'linked-workflow',
      title: t(
        ofCrew ? 'shareSheet.documents.usedByCrew.title' : 'shareSheet.documents.linkedWorkflows.title',
        { audience: audienceLabel },
      ),
      ...(ofCrew ? { description: t('shareSheet.documents.usedByCrew.hint') } : {}),
      choices: rows.map((row) => {
        const outcome = current.outcomes[row.ref];
        const shared = outcome?.ok === true;
        const kindLabel = linkedKindLabel(row.kind);
        return {
          ref: row.ref,
          title: row.title ?? titleOf(row.ref) ?? t('tools.workflowActivityView.untitled'),
          ...(kindLabel ? { kindLabel } : {}),
          sharing: current.queue[0] === row.ref,
          shared,
          ...(outcome?.ok === false ? { issue: outcome.error } : {}),
          ...(!shared && idle ? { share: () => share([row.ref]) } : {}),
        };
      }),
      ...(ofCrew && idle && left.length > 1 ? { shareAll: () => share(left) } : {}),
      ...(linked.status === 'failed'
        ? {
            failure: t(
              ofCrew
                ? 'shareSheet.documents.usedByCrew.loadFailed'
                : 'shareSheet.documents.linkedWorkflows.loadFailed',
            ),
          }
        : {}),
      retry: linked.retry,
      ...(linked.nextCursor ? { loadMore: linked.loadMore } : {}),
      dismiss: linked.dismiss,
    };
  }, [offered, linked, ofCrew, audienceLabel, rows, current.outcomes, current.queue, titleOf, share]);

  const active = offered ? rows.find((row) => row.ref === current.queue[0]) : undefined;
  if (!active) return { offer, run: null };
  const artifactId = 'artifactId' in active ? active.artifactId : published[active.ref];
  const key = `${audienceKey}:${active.ref}`;
  const run =
    artifactId !== undefined ? (
      <LinkedDocumentShareRun
        key={key}
        scope={scope}
        artifactId={artifactId}
        kind={active.kind}
        audience={audience}
        stillWanted={(principal) => latestAudience.current.some((row) => sharePrincipalKey(row) === sharePrincipalKey(principal))}
        onSettled={(outcome) => settle(active.ref, outcome)}
      />
    ) : 'presetId' in active ? (
      <LinkedPresetPublishRun
        key={key}
        scope={scope}
        presetId={active.presetId}
        onPublished={(id) => setPublished((previous) => ({ ...previous, [active.ref]: id }))}
        onRefused={(error) => settle(active.ref, { ok: false, shared: NO_AUDIENCE, error })}
      />
    ) : null;
  return { offer, run };
}
