import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import {
  prepareComposerAttachmentDispatchContextsForSendV1,
  type ComposerAttachmentDraftV1,
} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { readTriageEntryComposerAttachmentRefV1 } from '@happier-dev/triage-protocol/v1';

import type { StoredCredentials } from '@/persistence';
import type { createTargetComposerAttachmentRegistry } from '@/plugins/runtime/lifecycle/contributions/targetComposerAttachments';

export async function isLentTriageAttachmentDestinationV1(input: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  requesterAccountId: string;
  requesterBinding?: ExternalActionExecutionAuthorizationBindingV1;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const { credentials, machineId, requesterAccountId, requesterBinding, signal } = input;
  if (requesterBinding?.machineId === machineId && requesterBinding.accountId === requesterAccountId) {
    return requesterBinding.custodianAccountId !== requesterAccountId;
  }
  const { readPublishedMachineRow } = await import('@/api/machine/readPublishedMachineRow');
  const machine = await readPublishedMachineRow(machineId, credentials, {
    includeAccessClass: true,
    ...(signal ? { signal } : {}),
  });
  return machine?.access !== undefined && machine.access.custodian.accountId !== requesterAccountId;
}

export async function prepareTriageAttachmentDispatchContextsOnRequesterV1(input: Readonly<{
  drafts: readonly ComposerAttachmentDraftV1[];
  registry: Pick<ReturnType<typeof createTargetComposerAttachmentRegistry>, 'resolveForDispatch'> | null;
  requesterSide: boolean;
  requesterAccountId: string;
  sessionId: string;
  localId: string;
  signal?: AbortSignal;
}>): Promise<readonly ComposerAttachmentDraftV1[]> {
  const signal = input.signal ?? new AbortController().signal;
  return await prepareComposerAttachmentDispatchContextsForSendV1({
    attachments: input.drafts,
    requesterSide: input.requesterSide,
    async read(attachment) {
      if (!readTriageEntryComposerAttachmentRefV1(attachment, input.requesterAccountId)) return undefined;
      if (!input.registry) {
        throw new PluginError({
          code: 'plugin_action_caller_unavailable',
          message: 'The requester’s attachment source is unavailable',
        });
      }
      const result = await input.registry.resolveForDispatch({
        attachment: attachment.attachment,
        expectedAccountId: input.requesterAccountId,
        request: {
          sessionId: input.sessionId,
          localId: input.localId,
          attachments: [{ instanceId: attachment.instanceId, key: attachment.key, value: attachment.value }],
        },
        signal,
      });
      const outcome = result.attachments[0];
      if (outcome?.status !== 'ready' || outcome.context === undefined) {
        throw new PluginError({
          code: 'attachment_unavailable',
          message: outcome?.status !== 'ready' && outcome?.message
            ? outcome.message : 'The requester’s attachment could not be read',
          retryable: outcome?.status !== 'ready' && outcome?.retryable === true,
        });
      }
      return outcome.context;
    },
  });
}
