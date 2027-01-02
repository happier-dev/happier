import * as React from 'react';
import type { RenderContext, RenderSurface } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface } from '@happier-dev/plugin-ui';

import { buildTriageEntryDetailLaunchInput, parseTriageEntryDetailLaunchInput } from '../composer/entryDetailLaunchInput.js';
import { TriageListShell } from './shell/root.js';
import {
  defineProtocolObject, defineProtocolString, parsePluginUiOpenResourceRequestV1, PluginUiResourceIntentV1Schema,
  TriageTaskCreationDestinationV1Fields,
} from '@happier-dev/plugin-sdk/protocol';
import {
  INTERNAL_TASK_SOURCE_INSTANCE_ID_V1,
  readTriageDetailsTabAddressV1,
  readTriageResourceIntent,
  buildTriageResourceSubPathV1,
  readTriageResourceSubPathV1,
  TriageActionEditorLaunchInputV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { TriageEntryDetail, TriageResourceSurface } from './resourceSurface.js';
import { useTriageOwnTaskDeleteArrival, type TriageOwnTaskDeleteArrival } from './taskDraftHandoff.js';
import { admitTriagePageSubPathV1 } from './shell/settledLocation.js';
import { parseTriageRouteSubPathV1 } from './navigation/location.js';
import { useTriageTaskDraftLaunch } from './taskDraftLaunch.js';
import { openTriageEntryDetails, TRIAGE_TASKS_PAGE_LOCAL_ID_V1 } from '../composer/openEntryDetails.js';
import { TriageTaskDraftLaunchV1Schema } from '../actions/tasksProtocol.js';
import { readReviewDetailInput, ReviewDetail } from '../reviews/detail.js';

export function readTriageReviewPublicationLaunch(input: unknown) {
  if (typeof input !== 'object' || input === null || !('resource' in input)) return undefined;
  const intent = parsePluginUiOpenResourceRequestV1(input.resource)?.resource;
  if (intent?.kind !== 'pullRequest' || !('publishReview' in intent)) return undefined;
  const hints = 'reviewPublication' in input ? input.reviewPublication : undefined;
  const round = typeof hints === 'object' && hints !== null && 'roundOrdinal' in hints ? hints.roundOrdinal : undefined;
  const verdict = typeof hints === 'object' && hints !== null && 'verdict' in hints ? hints.verdict : undefined;
  return {
    resource: { kind: intent.kind, url: intent.url },
    publication: {
      open: true,
      initialReviewId: intent.publishReview.reviewId,
      initialCommentIds: intent.publishReview.commentIds,
      ...(typeof round === 'number' && Number.isSafeInteger(round) && round > 0 ? { initialRoundOrdinal: round } : {}),
      ...(verdict === 'requestChanges' ? { initialVerdict: 'requestChanges' as const } : {}),
    },
  } as const;
}

/**
 * The Triage list surface.
 *
 * Theme, locale, text scale, accessibility and safe-area all arrive through the
 * provider `defineUiSurface` installs, and the rows arrive through the one
 * mounted window. The entry exists to be the exact thing an ordinary declared
 * `app.page` mounts (`core/SURFACE.md` §1.2), so everything it forwards is a
 * host fact the published `RenderContext` already carries: the page's own
 * `subPath`, and the input the opener passed to `openSurface`.
 *
 * **The launch input is not a Triage-specific mount seam, and an earlier
 * revision of this comment was wrong to treat it as one.** `launchInput` is the
 * generic argument every destination receives; the two Composer surfaces of
 * this same plugin already read it (`composer/entryPicker.tsx`,
 * `composer/controlCompact.tsx`) to learn the scope they were mounted from.
 * Forwarding only `subPath` did not avoid a seam — it discarded the one the
 * host publishes, so **View details** navigated, reported `{ kind: 'opened' }`
 * and left the reader on the page's own prior location with no account of what
 * happened. `core/COMPOSER.md` §7 assigns exactly this consumption to this
 * file.
 *
 * The strict private shape is validated by its one existing owner, and an input
 * that is absent or that owner refuses is the app-origin open this page already
 * served: the reader lands on the location the host routed them to, which is
 * what a page opened without an argument is. There is no second parser here and
 * no Triage-local refusal state — a shape this build cannot honour is not a
 * different page.
 */
function TriageListSurface(context: RenderContext): React.ReactElement {
  const mount = context.surface.mount;
  const detailsAddress = React.useMemo(() => mount.kind === 'destination' && mount.container === 'detailsTab'
    ? readTriageDetailsTabAddressV1(mount.destination, mount.instanceKey) : null, [mount]);
  const publicationLaunch = React.useMemo(() => readTriageReviewPublicationLaunch(context.launchInput), [context.launchInput]);
  const resource = React.useMemo(() => {
    if (publicationLaunch !== undefined) return publicationLaunch.resource;
    const input = context.launchInput;
    const parsed = PluginUiResourceIntentV1Schema.safeParse(typeof input === 'object' && input !== null && 'resource' in input ? input.resource : undefined);
    if (parsed.success) return parsed.data;
    const restored = readTriageResourceSubPathV1(context.subPath);
    if (restored !== null) return restored;
    if (detailsAddress !== null) return detailsAddress.kind === 'resource' ? detailsAddress.resource : null;
    return mount.kind === 'destination' && mount.instanceKey !== undefined ? readTriageResourceIntent(mount.instanceKey) ?? null : null;
  }, [context.launchInput, context.subPath, detailsAddress, mount, publicationLaunch]);
  React.useEffect(() => {
    if (resource === null || context.surface.mount.kind !== 'destination' || context.surface.mount.container !== 'appPage') return;
    const subPath = buildTriageResourceSubPathV1(resource);
    if (context.subPath === subPath) return;
    void context.hostApi.replacePageLocation(subPath, { signal: context.signal }).catch(() => {
      if (!context.signal.aborted) return context.hostApi.openExternalLink(resource.url, { signal: context.signal });
    });
  }, [context.hostApi, context.signal, context.subPath, context.surface.mount, resource]);
  /**
   * Held across renders by the launch value's own identity: the host retains
   * one delivered open for as long as the page stays at the location it was
   * addressed to, so a stable parse is what lets the shell adopt it once
   * instead of on every render.
   */
  const launch = React.useMemo(() => {
    const parsed = parseTriageEntryDetailLaunchInput(context.launchInput);
    if (parsed.status === 'valid') return parsed.input;
    if (detailsAddress?.kind !== 'task') return undefined;
    const { entryRef } = detailsAddress;
    return buildTriageEntryDetailLaunchInput({
      entryRef,
      sourceInstance: { source: entryRef.source, sourceInstanceId: INTERNAL_TASK_SOURCE_INSTANCE_ID_V1 },
    });
  }, [context.launchInput, detailsAddress]);

  /** Held by the launch value's identity, like the entry launch: each Edit action… is one delivered open. */
  const actionEditor = React.useMemo(() => {
    const parsed = TriageActionEditorLaunchInputV1Schema.safeParse(context.launchInput);
    return parsed.success ? parsed.data : undefined;
  }, [context.launchInput]);

  // A task draft opened over a Session (a message's Create task) lands in this Session details tab: the Tasks lens
  // with the draft as its open detail, through the same draft adoption as the Tasks page.
  const tabDraftId = detailsAddress?.kind === 'transient' && mount.kind === 'destination' ? mount.instanceKey : undefined;
  const draft = useTriageTaskDraftLaunch(context.launchInput, tabDraftId);
  // That details instance exists only for its draft. When the draft ends (Cancel, or Create handing the task to its
  // source), the mount is settled so the pane owner returns the pane to what it showed before, and the whole Tasks
  // list never takes the draft's place. `cancelled` because the mount hands no input back to its opener.
  const [draftEnded, setDraftEnded] = React.useState(false);
  const draftClose = draft.status === 'ready' ? draft.shellProps.onCreateDraftClose : null;
  const endDraft = React.useCallback(() => {
    draftClose?.();
    setDraftEnded(true);
    void context.hostApi.settleEphemeralInput({ kind: 'cancelled' }, { signal: context.signal }).catch(() => {
      // A host that cannot settle this mount keeps its own close control; nothing else is drawn here.
    });
  }, [context.hostApi, context.signal, draftClose]);

  if (resource !== null) return <TriageResourceSurface resource={resource}
    {...(publicationLaunch === undefined ? {} : { publication: publicationLaunch.publication })} />;
  if (draftEnded) return <></>;
  if (draft.status === 'unavailable') return draft.notice;
  if (draft.status === 'ready') {
    const detailsTab = draft.shellProps.createDraft.originDiscussion && mount.kind === 'destination'
      && mount.container === 'detailsTab' && mount.instanceKey
      ? { destination: mount.destination, instanceKey: `${mount.instanceKey}:saved` }
      : undefined;
    const ownPage = mount.kind === 'destination' && mount.container === 'detailsTab';
    return <TriageListShell tasksPage {...(ownPage ? { draftPage: true as const } : {})} {...draft.shellProps} onCreateDraftClose={endDraft}
      onCreateDraftCreated={created => openTriageEntryDetails({ hostApi: context.hostApi,
        entryRef: created.entryRef,
        sourceInstance: { source: created.entryRef.source, sourceInstanceId: created.sourceInstanceId },
        detailsTab,
        signal: context.signal,
      })} />;
  }

  if (detailsAddress !== null) {
    // The host can deliver a staged launch after the first render.
    return launch ? <TriageEntryDetail key={JSON.stringify([launch.entryRef, launch.sourceInstance])} launch={launch} /> : <></>;
  }

  // Forward the host location and one-shot staged-open provenance alongside
  // any validated qualified entry input. Triage names no
  // route; the shell reads the location once as its lens seed, adopts the
  // launch through the same selection it already owns, and writes both back
  // through the single route owner.
  return (
    <TriageListShell
      {...(context.subPath === undefined ? {} : { subPath: context.subPath })}
      {...(context.launch === undefined ? {} : { pageLaunch: context.launch })}
      {...(launch === undefined ? {} : { launch })}
      {...(actionEditor === undefined ? {} : { actionEditor })}
    />
  );
}

const savedPlanTrackerCopySchema = defineProtocolObject({
  jobTaskId: defineProtocolString({ minLength: 1 }),
  destination: defineProtocolObject(TriageTaskCreationDestinationV1Fields, { policy: 'closed' }),
}, { policy: 'closed' });

function TriageTasksSurface({ ownDelete, ...context }: RenderContext & { ownDelete?: TriageOwnTaskDeleteArrival }): React.ReactElement {
  const launch = React.useMemo(() => {
    const parsed = parseTriageEntryDetailLaunchInput(context.launchInput);
    return parsed.status === 'valid' ? parsed.input : undefined;
  }, [context.launchInput]);
  const trackerCopy = React.useMemo(() => {
    const input = context.launchInput;
    if (typeof input !== 'object' || input === null || !('savedPlanTrackerCopy' in input)) return undefined;
    const parsed = savedPlanTrackerCopySchema.safeParse(input.savedPlanTrackerCopy);
    return parsed.success ? parsed.data : undefined;
  }, [context.launchInput]);
  const draft = useTriageTaskDraftLaunch(context.launchInput);
  return <TriageListShell tasksPage ownDelete={ownDelete} {...(context.subPath === undefined ? {} : { subPath: context.subPath })}
    {...(context.launch === undefined ? {} : { pageLaunch: context.launch })}
    {...(launch === undefined ? {} : { launch })}
    {...(trackerCopy === undefined ? {} : { savedPlanTrackerCopy: trackerCopy })}
    {...(draft.status === 'ready' ? draft.shellProps : {})}
    {...(draft.status === 'unavailable' ? { launchNotice: draft.notice } : {})} />;
}

function TriageSurface(context: RenderContext): React.ReactElement {
  const { mount } = context.surface;
  const tasksPage = mount.kind === 'destination' && mount.container === 'appPage'
    && mount.destination.localId === TRIAGE_TASKS_PAGE_LOCAL_ID_V1;
  const target = React.useMemo(() => {
    if (!tasksPage || TriageTaskDraftLaunchV1Schema.safeParse(context.launchInput).success) return undefined;
    const launch = parseTriageEntryDetailLaunchInput(context.launchInput);
    return launch.status === 'valid' ? launch.input.entryRef
      : parseTriageRouteSubPathV1(admitTriagePageSubPathV1(context.subPath, context.surface.accountScope?.accountId)).selection;
  }, [context.launchInput, context.subPath, context.surface.accountScope?.accountId, tasksPage]);
  const ownDelete = useTriageOwnTaskDeleteArrival(context, target);
  if (mount.kind === 'embedded' && mount.role === 'workflowMissedEntry') {
    const launch = parseTriageEntryDetailLaunchInput(context.launchInput);
    return launch.status === 'valid' ? <TriageEntryDetail key={JSON.stringify([launch.input.entryRef, launch.input.sourceInstance])} launch={launch.input} onlyFix /> : <></>;
  }
  if (tasksPage) return <TriageTasksSurface {...context} ownDelete={ownDelete} />;
  const review = readReviewDetailInput(context.launchInput);
  return review === null ? <TriageListSurface {...context} /> : <ReviewDetail context={context} input={review} />;
}

export const renderSurface: RenderSurface = defineUiSurface(context => <TriageSurface {...context} />);
