import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import type { AccountSettings, WorkflowRunUpdateKindV1, WorkflowRunUpdateNotificationV1 } from '@happier-dev/protocol';
import axios from '@/api/client/credentialAxios';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { GetOtherAccountFollowResponseV1Schema, SessionFollowErrorResponseSchema } from '@happier-dev/protocol/sessions/follow/api';
import type { NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import type { SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';

import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  isActiveAccountSettingsSnapshotLifetimeCurrent } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkflowCoordinatorResult } from '@/daemon/workflows/coordinator';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';
import {
  dispatchActivityNotificationAsync,
} from './dispatchActivityNotification';
import type { ExpoPushActivityNotificationSender } from './sendExpoPushActivityNotification';

type SettingsSnapshot = Readonly<{
  settings: AccountSettings | null | undefined;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  notificationChannelCatalog?: NotificationChannelCatalogSnapshotV1;
  savedSecretMaterializer?: SavedSecretMaterializerV1;
  isCurrent?: () => boolean | Promise<boolean>;
}>;

export type WorkflowRunReviewEntry = Readonly<{
  runId: string;
  review: NonNullable<WorkflowRunUpdateNotificationV1['review']>;
}>;

type CommittedWorkflowTransition = Readonly<{
  run: Readonly<{ id: string }>;
  result: WorkflowCoordinatorResult;
  review?: WorkflowRunReviewEntry['review'];
}>;

function updateKindForResult(
  result: WorkflowCoordinatorResult,
): WorkflowRunUpdateKindV1 | null {
  if (result.state === 'succeeded') {
    return result.completedWithFailures === true
      ? 'completed_with_failures'
      : 'completed';
  }
  if (result.state === 'cancelled' || result.state === 'waiting_for_review' || result.state === 'skipped') return null;
  // The person who declined knows how the Run ended.
  if (result.state === 'failed' && isActionApprovalDeclinedErrorCode(result.reason)) return null;
  return result.state;
}

/**
 * Adapts the coordinator's post-CAS hook to the existing Account Activity
 * dispatcher. Lifecycle remains coordinator-owned. Internal/provider failure
 * detail is deliberately not projected; only the closed update kind leaves
 * the daemon until an explicitly safe reason vocabulary has an owner.
 */
export function createWorkflowRunCommittedNotificationHandler(params: Readonly<{
  getSettingsSnapshot?: () => SettingsSnapshot | null;
  secretSources?: TargetSecretSourcesV1;
  /** The person the Run belongs to, when that isn't this computer's Account; null when they can't be read here. */
  operationContext?: Parameters<typeof dispatchActivityNotificationAsync>[0]['operationContext'] | null;
  expoPushSender?: ExpoPushActivityNotificationSender | null;
  dispatch?: typeof dispatchActivityNotificationAsync;
  /** The source Account's captured Home; explicit Run Follow owns its personal terminal delivery. */
  followSource?: Readonly<{ token: string; serverHttpBaseUrl: string }>;
}> = {}): (transition: CommittedWorkflowTransition) => Promise<void> {
  const getSettingsSnapshot: () => SettingsSnapshot | null = params.getSettingsSnapshot ?? getActiveAccountSettingsSnapshot;
  const dispatch = params.dispatch ?? dispatchActivityNotificationAsync;
  const followSource = params.followSource;
  return async ({ run, result, review }) => {
    const updateKind = review ? 'review_required' : updateKindForResult(result);
    if (!updateKind) return;
    const { operationContext } = params;
    if (operationContext === null || operationContext?.settingsWithheld) {
      logger.debug("[workflowRunNotifications] Not sent: the settings of the person this Run belongs to can't be read here", { runId: run.id });
      return;
    }
    const event: WorkflowRunUpdateNotificationV1 = { topic: 'workflow_run_update', runId: run.id, updateKind, ...(review ? { review } : {}) };
    const prepareEventContent = followSource
      && (result.state === 'succeeded' || result.state === 'failed' || result.state === 'interrupted')
      ? async () => {
        const route = resolveSessionFollowActionRequest('follow.get', { receiver: { kind: 'account' },
          source: { kind: 'workflow_run', runId: run.id } });
        const response = await axios.get(`${followSource.serverHttpBaseUrl}${route.path}`, {
          headers: { Authorization: `Bearer ${followSource.token}` }, validateStatus: () => true,
        });
        const follow = response.status === 200 ? GetOtherAccountFollowResponseV1Schema.safeParse(response.data) : null;
        const failure = SessionFollowErrorResponseSchema.safeParse(response.data);
        const featureUnavailable = response.status === 404 && failure.success && failure.data.error === 'feature_unavailable';
        // A disabled Follow feature or an absent explicit policy permits the default report.
        return featureUnavailable || (follow?.success && follow.data.follow === null) ? event : null;
      }
      : undefined;
    try {
      const snapshot = operationContext ? null : getSettingsSnapshot();
      const active = getActiveAccountSettingsSnapshot();
      const incumbent = snapshot === active && active?.scopeKey
        ? { scopeKey: active.scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() } : null;
      await dispatch({
        settings: snapshot?.settings,
        secretSources: params.secretSources,
        operationContext,
        notificationChannelCatalog: snapshot?.notificationChannelCatalog,
        savedSecretMaterializer: snapshot?.savedSecretMaterializer,
        isCurrent: snapshot?.isCurrent ?? (incumbent ? () => isActiveAccountSettingsSnapshotLifetimeCurrent(incumbent) : undefined),
        ...(snapshot?.settingsSecretsReadKeys
          ? { settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys }
          : {}),
        ...(params.expoPushSender ? { expoPushSender: params.expoPushSender } : {}),
        event,
        prepareEventContent,
      });
    } catch (error) {
      logger.debug(
        '[workflowRunNotifications] Failed to dispatch committed Run update',
        serializeAxiosErrorForLog(error),
      );
    }
  };
}

/** Called only after a new invocation hold has been durably committed. */
export function createWorkflowRunReviewEntryNotificationHandler(
  params: Parameters<typeof createWorkflowRunCommittedNotificationHandler>[0] = {},
): (entry: WorkflowRunReviewEntry) => Promise<void> {
  const notify = createWorkflowRunCommittedNotificationHandler(params);
  return async ({ runId, review }) => await notify({ run: { id: runId }, result: { state: 'waiting_for_review' }, review });
}
