import { randomBytes as nodeRandomBytes } from 'node:crypto';

import axios from '@/api/client/credentialAxios';
import { listAutomationDefinitionDetails } from '@/api/automations';
import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 } from '@happier-dev/protocol/automations/automationApiV3';
import { sameAvailableAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { materializeAutomationDefinitionDisplaysV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayReaderV1';

import { AutomationConversationActionHttpPathsV1, AutomationConversationActionHttpRequestSchemasV1, AutomationConversationAdmitEncryptedHttpRequestV1Schema } from '@happier-dev/protocol/automations/event';
import { AutomationConversationActionInputSchemasV1, AutomationConversationActionOutputSchemasV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { AutomationConversationAdmitInputV1Schema, isAutomationConversationAdmitScopedCorrespondenceV1 } from '@happier-dev/protocol/automations/result-delivery';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { PluginMachineMaterializationRefV1Schema } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import { buildAutomationConversationOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1, sealAutomationOccurrenceTriggerEvidenceEnvelopeV1, sealAutomationRunTriggerEvidenceEnvelopeV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { sealAutomationConversationReplyContextStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';
import type { AccountEncryptionCurrentnessResponse, AccountScopedCryptoMaterialSnapshotV1, ActionExecutorDeps, AutomationConversationActionHttpRequestByIdV1, AutomationConversationActionIdV1, AutomationConversationAdmitHttpRequestV1, PluginMachineMaterializationRefV1 } from '@happier-dev/protocol';

import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { fetchChangesAccountId } from '@/api/changes';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import {
  createPluginActionCallerCurrentnessCheck,
  type RevalidatePluginActionCallerOccurrence,
  type RevalidatePluginActionCallerMaterialization,
} from '@/plugins/runtime/invocation/services/actionCaller';
import {
  createAutomationAccountEncryptionMaterialSnapshotV1,
  isAvailableE2eeAutomationAccountEncryptionV1,
  resolveValidatedAutomationAccountEncryptionV1,
  type AdmittedAutomationAccountEncryptionV1,
} from '@/plugins/runtime/automations/automationAccountCurrentness';
import type { StoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import { createAutomationTriggerInstallationEvidenceWriter, writeAutomationKeptConversationEvidence } from './automationTriggerInstallationEvidence';
import {
  readCurrentPluginWebhookInvocationReferenceV1,
  readCurrentPluginWebhookInvocationSignalV1,
} from '../webhooks/pluginWebhookInvocationReference';

type ExecuteAutomationConversationAction = NonNullable<ActionExecutorDeps['automationConversationAction']>;

type AutomationConversationActionCallerFrame = Readonly<{
  pluginId: string;
  contributionLocalId: string;
  occurrenceId: string;
  sourceCustody: import('@happier-dev/protocol').PluginSourceCustodyV1;
  materialization: PluginMachineMaterializationRefV1;
}>;

export type AutomationConversationActionTransport = Readonly<{
  execute<TActionId extends AutomationConversationActionIdV1>(
    actionId: TActionId,
    request: AutomationConversationActionHttpRequestByIdV1[TActionId],
    signal?: AbortSignal,
  ): Promise<unknown>;
}>;

function failure(errorCode: string): Readonly<{ ok: false; errorCode: string; error: string }> {
  return { ok: false, errorCode, error: errorCode };
}

function createEmptySignal(): AbortSignal {
  return new AbortController().signal;
}

function createDefaultTransport(credentials: StoredCredentials): AutomationConversationActionTransport {
  return Object.freeze({
    async execute(actionId, request, signal) {
      signal?.throwIfAborted();
      const path = AutomationConversationActionHttpPathsV1[actionId];
      const body = AutomationConversationActionHttpRequestSchemasV1[actionId].parse(request);
      const publisherHeader = await createDefaultPluginInstallationPublisherHeader({
        method: 'POST',
        path,
        body,
      });
      if (!publisherHeader) {
        return failure('automation_conversation_publisher_proof_unavailable');
      }
      signal?.throwIfAborted();
      const response = await axios.post(`${resolveServerHttpBaseUrl()}${path}`, body, {
        headers: {
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
          Authorization: `Bearer ${credentials.token}`,
          [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherHeader,
        },
        timeout: configuration.sessionControlHttpTimeoutMs,
        validateStatus: (status) => status >= 200 && status < 300,
        ...(signal ? { signal } : {}),
      });
      return AutomationConversationActionOutputSchemasV1[actionId].parse(response.data);
    },
  });
}

/**
 * CLI binding for the Automation conversation Action. The host stamps its
 * current plugin contribution and materialization; the payload cannot
 * select the delivery target or impersonate that caller frame.
 *
 * It is also the authenticated admission host for Account content: a plain
 * Account sends the semantic Action input, while an E2EE Account has its
 * occurrence evidence sealed and its rejoin tag derived here, so the server
 * receives no sender, message text, or reply context.
 */
export function createAutomationConversationActionExecutor(params: Readonly<{
  credentials: StoredCredentials;
  transport?: AutomationConversationActionTransport;
  revalidateCallerMaterialization?: RevalidatePluginActionCallerMaterialization;
  /** Rechecks the exact host-stamped admitted bytes; it never substitutes one. */
  revalidateCallerOccurrence?: RevalidatePluginActionCallerOccurrence;
  resolveAccountId?: (signal?: AbortSignal) => Promise<string>;
  resolveHomeId?: () => Promise<string | null>;
  resolveAccountEncryptionCurrentness?: (
    signal?: AbortSignal,
  ) => Promise<AccountEncryptionCurrentnessResponse>;
  resolveAccountEncryptionMaterial?: (
    signal?: AbortSignal,
  ) => Promise<AccountScopedCryptoMaterialSnapshotV1 | null>;
  randomBytes?: (length: number) => Uint8Array;
}>): ExecuteAutomationConversationAction {
  const transport = params.transport ?? createDefaultTransport(params.credentials);
  const writeInstallationEvidence = createAutomationTriggerInstallationEvidenceWriter(params.credentials);
  const revalidateCallerMaterialization = params.revalidateCallerMaterialization;
  const revalidateCallerOccurrence = params.revalidateCallerOccurrence;
  const tokenAccountId = readAccountIdFromToken(params.credentials.token);
  let resolvedAccountId: string | null = tokenAccountId;
  let pendingAccountId: Promise<string> | null = null;
  const resolveAccountId = params.resolveAccountId
    ?? (async (signal?: AbortSignal): Promise<string> => {
      signal?.throwIfAborted();
      if (resolvedAccountId !== null) return resolvedAccountId;
      if (pendingAccountId === null) {
        const request = fetchChangesAccountId({
          token: params.credentials.token,
        }).then((accountId) => {
          resolvedAccountId = accountId;
          return accountId;
        }, (error) => {
          if (pendingAccountId === request) pendingAccountId = null;
          throw error;
        });
        pendingAccountId = request;
      }
      if (!signal) return await pendingAccountId;
      return await new Promise<string>((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        const onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        pendingAccountId!.then(
          (accountId) => {
            signal.removeEventListener('abort', onAbort);
            resolve(accountId);
          },
          (error) => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        );
      });
    });
  const resolveAccountEncryptionCurrentness = params.resolveAccountEncryptionCurrentness
    ?? (async (signal?: AbortSignal) => await readAccountEncryptionCurrentnessForRead({
      credentials: params.credentials, token: params.credentials.token,
      ...(signal ? { signal } : {}),
    }));
  const resolveAccountEncryptionMaterial = params.resolveAccountEncryptionMaterial
    ?? (async (_signal?: AbortSignal) =>
      createAutomationAccountEncryptionMaterialSnapshotV1(params.credentials));
  const randomBytes = params.randomBytes ?? nodeRandomBytes;
  // One Account crypto/currentness owner for this host's admission boundary.
  const resolveAccountEncryption = async (
    signal?: AbortSignal,
  ): Promise<AdmittedAutomationAccountEncryptionV1 | null> => {
    const accountEncryption = await resolveValidatedAutomationAccountEncryptionV1({
      signal: signal ?? createEmptySignal(),
      resolveAccountEncryptionCurrentness,
      resolveAccountEncryptionMaterial,
    });
    return accountEncryption.kind === 'available' ? accountEncryption : null;
  };

  return async (args) => {
    const contributionLocalId = args.caller.contributionLocalId;
    if (typeof contributionLocalId !== 'string' || contributionLocalId.trim().length === 0) {
      return failure('automation_conversation_caller_contribution_unavailable');
    }
    const materialization = PluginMachineMaterializationRefV1Schema.safeParse(
      args.caller.materialization,
    );
    if (!materialization.success || materialization.data.pluginId !== args.caller.pluginId) {
      return failure('automation_conversation_caller_materialization_unavailable');
    }
    const occurrenceId = args.caller.occurrenceId;
    const sourceCustody = args.caller.sourceCustody;
    if (occurrenceId === undefined || sourceCustody === undefined || !revalidateCallerOccurrence) {
      return failure('automation_conversation_caller_occurrence_unavailable');
    }
    if (!revalidateCallerMaterialization) {
      return failure('automation_conversation_caller_materialization_unavailable');
    }
    const caller: AutomationConversationActionCallerFrame = {
      pluginId: args.caller.pluginId,
      contributionLocalId,
      occurrenceId,
      sourceCustody,
      materialization: materialization.data,
    };
    const revalidateCaller = createPluginActionCallerCurrentnessCheck({
      caller: {
        pluginId: args.caller.pluginId,
        occurrenceId,
        materialization: materialization.data,
      },
      revalidateMaterialization: revalidateCallerMaterialization,
      revalidateOccurrence: revalidateCallerOccurrence,
    });
    const callerNoLongerCurrent = async (): Promise<
      Readonly<{ ok: false; errorCode: string; error: string }> | null
    > => {
      const currentness = await revalidateCaller();
      if (currentness.kind === 'current') return null;
      return failure(currentness.kind === 'occurrenceUnavailable'
        ? 'automation_conversation_caller_occurrence_unavailable'
        : 'automation_conversation_caller_materialization_unavailable');
    };

    if (args.actionId === 'automation.conversation.targets.list') {
      const staleCaller = await callerNoLongerCurrent();
      if (staleCaller) return staleCaller;
      const result = await transport.execute(args.actionId, {
        v: 1,
        caller,
        input: AutomationConversationActionInputSchemasV1[args.actionId].parse(args.input),
      }, args.signal);
      const page = AutomationConversationActionOutputSchemasV1[args.actionId].safeParse(result);
      if (!page.success) return result;
      const automationIds = page.data.items.filter(item => item.label === AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1)
        .map(item => item.automationId);
      if (automationIds.length === 0) return result;
      const encryption = await resolveAccountEncryption(args.signal);
      if (!encryption) return result;
      const details = await listAutomationDefinitionDetails({
        token: params.credentials.token, automationIds, limit: automationIds.length, signal: args.signal,
      }).catch(() => {
        args.signal?.throwIfAborted();
        return undefined;
      });
      if (!details) return result;
      const rows = await materializeAutomationDefinitionDisplaysV1(details.automations, encryption);
      const current = await resolveAccountEncryption(args.signal);
      if (!current || !sameAvailableAutomationAccountContentIdentityV1(encryption, current)) return result;
      const labels = new Map(rows.filter(row => row.displayUnavailable === undefined).map(row => [row.id, row.name]));
      return (await callerNoLongerCurrent()) ?? { ...page.data, items: page.data.items.map(item => ({
        ...item, label: item.label === AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 ? labels.get(item.automationId) ?? item.label : item.label,
      })) };
    }
    if (args.actionId === 'automation.conversation.target.verify') {
      const input = AutomationConversationActionInputSchemasV1[args.actionId].parse(args.input);
      const scopedTrigger = input.scopedTrigger === undefined ? undefined : (() => {
        const { pullRequest: _privateSelection, ...correspondence } = input.scopedTrigger;
        return correspondence;
      })();
      const staleCaller = await callerNoLongerCurrent();
      if (staleCaller) return staleCaller;
      return await transport.execute(args.actionId, {
        v: 1,
        caller,
        input: { ...input, ...(scopedTrigger === undefined ? {} : { scopedTrigger }) },
      }, args.signal);
    }

    const { durableWebhook, ...input } = AutomationConversationAdmitInputV1Schema.parse(args.input);
    // The server cannot open a sealed occurrence's sender or binding. Prove
    // the same semantic correspondence in either Account mode before sealing.
    if (!isAutomationConversationAdmitScopedCorrespondenceV1(input)) {
      return { kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true };
    }
    // Admission is the durable effect boundary. Account currentness, identity,
    // crypto materialization, evidence construction and sealing can all await,
    // and the outer dispatcher rechecks the caller only after this host Action
    // returns — already past the server write. The exact stamped caller is
    // therefore reproven immediately before every admission request. The read
    // operations above use the same exact-generation check at their own HTTP
    // boundary rather than relying on a later outer-dispatcher check.
    const accountEncryption = await resolveAccountEncryption(args.signal);
    if (accountEncryption === null) {
      return failure('automation_conversation_account_encryption_unavailable');
    }
    const actionId = args.actionId;
    const admit = async (request: AutomationConversationAdmitHttpRequestV1) => {
      const staleCaller = await callerNoLongerCurrent();
      if (staleCaller) return staleCaller;
      const signedRequest = durableWebhook === undefined ? request : { ...request, durableWebhook };
      const webhookSignal = readCurrentPluginWebhookInvocationSignalV1();
      if (webhookSignal === null) return await transport.execute(actionId, signedRequest, args.signal);
      const webhookInvocationReference = readCurrentPluginWebhookInvocationReferenceV1();
      if (webhookInvocationReference === null) {
        return failure('delivery_lease_unavailable');
      }
      return await transport.execute(
        actionId,
        { ...signedRequest, webhookInvocationReference },
        args.signal ? AbortSignal.any([args.signal, webhookSignal]) : webhookSignal,
      );
    };
    if (!isAvailableE2eeAutomationAccountEncryptionV1(accountEncryption)) {
      const plainReplyHandoff = input.resultDelivery.kind === 'none'
        ? undefined
        : (() => {
          const occurrenceKey = deriveAutomationOccurrenceKeyV1(
            buildAutomationConversationOccurrenceEvidenceV1({
              accountMode: 'plain',
              bindingId: input.bindingId,
              occurrenceId: input.occurrenceId,
              occurredAt: input.occurredAt,
              caller: {
                pluginId: caller.pluginId,
                contributionLocalId: caller.contributionLocalId,
                machineId: caller.materialization.machineId,
              },
              sender: input.sender,
              text: input.text,
              ...(input.prUpdate === undefined ? {} : { prUpdate: input.prUpdate }),
              resultDelivery: input.resultDelivery,
              hostEvidence: input.hostEvidence,
            }),
          );
          return {
            actionRef: input.resultDelivery.actionRef,
            replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({
              mode: 'plain',
              correspondence: { automationId: input.automationId, occurrenceKey },
              opaqueContext: input.resultDelivery.opaqueContext,
            }),
          };
        })();
      return await admit({
        v: 1,
        caller,
        input,
        ...(plainReplyHandoff === undefined ? {} : { replyHandoff: plainReplyHandoff }),
      });
    }

    const material = accountEncryption.material.material;
    const accountId = await resolveAccountId(args.signal);
    const { writePolicy } = accountEncryption;
    const evidence = buildAutomationConversationOccurrenceEvidenceV1({
      accountMode: 'e2ee',
      bindingId: input.bindingId,
      occurrenceId: input.occurrenceId,
      occurredAt: input.occurredAt,
      caller: {
        pluginId: caller.pluginId,
        contributionLocalId: caller.contributionLocalId,
        machineId: caller.materialization.machineId,
      },
      sender: input.sender,
      text: input.text,
      ...(input.prUpdate === undefined ? {} : { prUpdate: input.prUpdate }),
      resultDelivery: input.resultDelivery,
      hostEvidence: input.hostEvidence,
    });
    const occurrenceKey = deriveAutomationOccurrenceKeyV1(evidence);
    const accountEnvelope = sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({ material, writePolicy, evidence, randomBytes });
    const executionEvidence = { ...evidence, observationReceivedAt: Date.now() };
    let kept: Awaited<ReturnType<typeof writeAutomationKeptConversationEvidence>> | undefined;
    if (input.hostEvidence === undefined && params.resolveHomeId) {
      try {
        const homeId = await params.resolveHomeId();
        if (homeId) kept = await writeAutomationKeptConversationEvidence(params.credentials, {
          homeId, accountId, automationId: input.automationId, occurrenceKey, accountEnvelope, material, randomBytes,
          evidence: executionEvidence, signal: args.signal,
        });
      } catch {
        args.signal?.throwIfAborted();
      }
      if (kept?.kind === 'keys_unavailable') return failure('automation_conversation_account_encryption_unavailable');
      if (kept?.kind === 'unavailable') return failure('automation_rearm_required');
    }
    const replyHandoff = input.resultDelivery.kind === 'none'
      ? undefined
      : {
        actionRef: input.resultDelivery.actionRef,
        replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({
          mode: 'e2ee',
          material,
          writePolicy,
          randomBytes,
          correspondence: { automationId: input.automationId, occurrenceKey,
            ...(kept?.kind === 'available' ? { keptStartPlacement: kept.placement } : {}) },
          opaqueContext: input.resultDelivery.opaqueContext,
        }),
      };
    const scopedTrigger = input.hostEvidence === undefined ? undefined : (() => {
      const { pullRequest: _privateSelection, ...correspondence } = input.hostEvidence;
      return correspondence;
    })();
    const installationEvidence = scopedTrigger && await writeInstallationEvidence?.({
      accountId, automationId: input.automationId, material, writePolicy, randomBytes, accountEnvelope,
      evidence: executionEvidence, signal: args.signal,
      occurrence: { triggerId: scopedTrigger.triggerId, triggerRevision: scopedTrigger.triggerRevision, occurrenceKey },
    });
    const request = AutomationConversationAdmitEncryptedHttpRequestV1Schema.parse({
      v: 1,
      caller,
      hostEvidence: {
        v: 1,
        t: 'encrypted',
        accountCurrentness: accountEncryption.witness,
        automationId: input.automationId,
        occurrenceKey,
        occurredAt: input.occurredAt,
        ...(scopedTrigger === undefined ? {} : { scopedTrigger }),
        triggerEvidenceEnvelope: kept?.kind === 'available' ? kept.envelope : installationEvidence ?? accountEnvelope,
        executionTriggerEvidenceEnvelope: kept?.kind === 'available' ? kept.envelope : sealAutomationRunTriggerEvidenceEnvelopeV1({
          material,
          writePolicy,
          randomBytes,
          evidence: executionEvidence,
        }),
        ...deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1({
          encryption: accountEncryption,
          accountId,
          automationId: input.automationId,
          occurrenceKey,
          evidence,
        }),
        ...(replyHandoff === undefined ? {} : { replyHandoff }),
      },
    });
    return await admit(request);
  };
}
