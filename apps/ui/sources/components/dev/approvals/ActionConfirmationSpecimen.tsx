import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';

import { confirmActionReview } from '@/components/approvals/ActionConfirmationReview';
import { presentActionApproval } from '@/components/approvals/actionApprovalPresentation';
import { accountErasureFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';

export const ACTION_CONFIRMATION_SCENES = [
  'draft',
  'draftNamed',
  'machine',
  'restart',
  'accountDelete',
  'reviewFailed',
  'providerModel',
] as const;
export type ActionConfirmationScene =
  (typeof ACTION_CONFIRMATION_SCENES)[number];

/** A Machine's carried Restart review (its approval builder's preview): the exact child it would start. */
const RESTART_WORKSPACE = {
  serverId: 'home',
  machineId: 'devbox',
  workspaceId: 'checkout',
  rootPath: '/src/storefront',
};
const RESTART_START = {
  machineId: 'devbox',
  targetId: 'web',
  workspace: RESTART_WORKSPACE,
  declaration: {
    workspaceRefId: 'checkout',
    selection: { kind: 'manifest', name: 'web' },
  },
  expectedEffectDigest: 'a'.repeat(64),
};
const RESTART_PREVIEW = {
  hostReviewedChildren: {
    children: [
      {
        action: 'localServices.launcher.start',
        role: 'service.restart.start',
        input: RESTART_START,
      },
    ],
  },
  hostReviewedContent: {
    serviceStartReview: {
      request: RESTART_START,
      target: RESTART_WORKSPACE,
      reviewedEffectDigest: 'a'.repeat(64),
      setup: {
        required: false,
        project: { serverId: 'home', projectId: 'storefront' },
        reviewedEffectDigest: 'b'.repeat(64),
        reviewedEffect: {},
      },
      reviewedEffect: {
        command: {
          source: { kind: 'command', command: 'serve web --port 4173' },
        },
      },
    },
  },
};

type SceneInput = Readonly<{
  actionId: ActionId;
  actionArgs: unknown;
  preview: unknown;
  subject?: string;
  /** Account deletion's typed challenge, as the confirmation presenter passes it. */
  typed?: boolean;
  /** The carried review could not be read: its notice and a Retry stand in for the facts. */
  reviewFailed?: boolean;
}>;

const SCENES: Record<ActionConfirmationScene, SceneInput> = {
  // The composer's Delete on a New Session draft: a carried review with nothing to read but the draft's id.
  draft: {
    actionId: 'session.draft.delete',
    actionArgs: { draftId: 'f3a1c9e2-6b7d-4e0a-9c55-2d81e4b07a19' },
    preview: null,
  },
  draftNamed: {
    actionId: 'session.draft.delete',
    actionArgs: { draftId: 'f3a1c9e2-6b7d-4e0a-9c55-2d81e4b07a19' },
    preview: null,
    subject: 'Fix the login redirect loop',
  },
  machine: {
    actionId: MACHINE_REMOVE_ACTION_ID_V1,
    actionArgs: { machineId: 'devbox' },
    preview: null,
    subject: 'devbox',
  },
  restart: {
    actionId: 'localServices.actions.restartManaged',
    actionArgs: {
      requestId: 'restart',
      action: 'restart_managed',
      target: {
        kind: 'managed_service',
        machineId: 'devbox',
        managedServiceId: 'web-1',
      },
    },
    preview: RESTART_PREVIEW,
  },
  accountDelete: {
    actionId: 'account.delete',
    actionArgs: {},
    preview: null,
    typed: true,
  },
  reviewFailed: {
    actionId: MACHINE_REMOVE_ACTION_ID_V1,
    actionArgs: { machineId: 'devbox' },
    preview: null,
    subject: 'devbox',
    reviewFailed: true,
  },
  // A model typed by hand on a custom Provider: no catalog names it.
  providerModel: {
    actionId: 'providers.models.experimental.confirm',
    actionArgs: {
      action: 'confirmExperimental',
      connectionId: 'pc_local',
      catalogSourceKey: 's'.repeat(43),
      expectedConnectionRevision: 1,
      agentTargetKey: 'agent:happier.agent.opencode/opencode',
      modelId: 'qwen3-coder-30b-local',
      compatibilityFingerprint: 'compatibility:v1:mFyr2WMhcpDpWCIzKcaSo-uTH-bSM8u1WXcoB0yYmTg',
    },
    preview: null,
    subject: 'qwen3-coder-30b-local',
  },
};

/**
 * Dev-only: the shared Action confirmation (`confirmActionReview`) as `createActionConfirmationPresenter` opens it,
 * with fixture operands and no Account: its title, subject and facts come from the real presentation owners. The
 * answer is discarded.
 */
export function ActionConfirmationSpecimen(
  props: Readonly<{ scene: ActionConfirmationScene }>,
) {
  React.useEffect(() => {
    const scene = SCENES[props.scene];
    const presentation = presentActionApproval({
      actionId: scene.actionId,
      actionArgs: scene.actionArgs,
      preview: scene.preview,
      kind: 'confirmation',
      ...(scene.subject ? { subject: scene.subject } : {}),
    });
    const controller = new AbortController();
    // The root ModalProvider registers its host in its own effect, which runs after this child's.
    const open = setTimeout(() => void confirmActionReview({
      actionId: scene.actionId,
      actionArgs: scene.actionArgs,
      preview: scene.preview,
      summaryPlacement: 'host',
      title: scene.typed ? t('settingsAccount.deleteAccountConfirmTitle') : presentation.title ?? t('approvals.untitled'),
      summary: scene.reviewFailed ? null : presentation.summary,
      confirmLabel: scene.typed ? t('settingsAccount.deleteAccount') : presentation.confirmLabel ?? t('approvals.approve'),
      ...(scene.typed ? { typedConfirmation: { text: 'DELETE', placeholder: 'DELETE',
        instruction: t('settingsAccount.deleteAccountTypeToContinue') } } : {}),
      ...(scene.reviewFailed ? { reviewRecovery: {
        notice: accountErasureFailureNotice(new HappyError('Review unavailable', false, { code: 'review_unavailable' })),
        retry: async () => ({ ok: false as const,
          notice: accountErasureFailureNotice(new HappyError('Review unavailable', false, { code: 'review_unavailable' })) }),
      } } : {}),
      irreversible:
        getActionSpec(scene.actionId)
          .irreversible === true,
      destructive: presentation.destructive === true,
      serverId: null,
      signal: controller.signal,
    }), 0);
    return () => {
      clearTimeout(open);
      controller.abort();
    };
  }, [props.scene]);
  return <View testID="dev-action-confirmation-screen" style={styles.root} />;
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.surface.base },
}));
