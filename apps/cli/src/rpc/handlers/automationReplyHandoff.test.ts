import { unexpectedProjectNativeAdapterResolution } from "@/plugins/testkit/unexpectedProjectNativeAdapterResolution";
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  admitAccountWritePolicy,
  AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1,
  AutomationOccurrenceKeyV1Schema,
  AutomationReplyHandoffDispatchResultV1Schema,
  automationReplyHandoffIdForRunV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1,
  nextAutomationReplyHandoffIdForRunV1,
  sealAutomationConversationReplyContextStoredEnvelopeV1,
  sealAutomationRunResultStoredEnvelopeV1,
  type AccountEncryptionCurrentnessResponse,
  type AccountScopedCryptoMaterialSnapshotV1,
  prepareWorkflowRunDataKeyV1,
  sealWorkflowFinalResultStoredEnvelopeV1,
  type WorkflowRunRecipientCensusResponseV1,
} from '@happier-dev/protocol';
import { randomBytes } from 'node:crypto';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveArmedWorkflowRunKeySeedV1, deriveArmedWorkflowRunKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import * as credentialPersistence from '@/persistence';

import {
  registerAutomationReplyHandoffRpcHandler,
  type AutomationReplyHandoffRpcRegistrationOptions,
} from './automationReplyHandoff';

const emptyContributions = createResolvedContributionRegistry({});
let runtimeFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  const credentials = vi.spyOn(credentialPersistence, 'readStoredCredentials').mockResolvedValue(null);
  try {
    runtimeFixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
      contributes: emptyContributions, pluginIds: [],
    } });
  } finally { credentials.mockRestore(); }
});
afterAll(async () => { await runtimeFixture?.dispose(); });

type AutomationReplyHandoffActionExecutor = NonNullable<
  AutomationReplyHandoffRpcRegistrationOptions['executeContributedAction']
>;
type AutomationReplyHandoffActionExecution = Awaited<
  ReturnType<AutomationReplyHandoffActionExecutor>
>;

const correspondence = {
  accountId: 'account-1',
  automationId: 'automation-1',
  runId: 'run-1',
  handoffId: 'handoff-1',
} as const;

const replyContextCorrespondence = {
  automationId: correspondence.automationId,
  occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('A'.repeat(43)),
} as const;

const source = {
  kind: 'automationResult',
  automationRunId: correspondence.runId,
  resultId: correspondence.handoffId,
  automationId: correspondence.automationId,
  resultDelivery: 'finalResult',
} as const;

const plainCurrentness: AccountEncryptionCurrentnessResponse = createAccountEncryptionCurrentnessFixture({
  mode: 'plain',
  version: 7,
  updatedAt: 1,
});

/**
 * A synthetic out-of-tree bridge. The reply-handoff receiver dispatches to the
 * frozen plugin's own declared Action contribution, so no first-party plugin id
 * is load-bearing on this path.
 */
const thirdPartyDeliveryActionRef = {
  pluginId: 'acme.slack-bridge',
  localId: 'automation/reply-deliver-v1',
} as const;

const request = {
  v: 1,
  kind: 'automation.replyHandoff.dispatch',
  target: {
    accountId: 'account-1',
    machineId: 'machine-1',
    machineInstallationId: 'installation-1',
    materializationId: 'materialization-1',
    actionRef: thirdPartyDeliveryActionRef,
  },
  handoff: {
    handoffId: correspondence.handoffId,
    runId: correspondence.runId,
    automationId: correspondence.automationId,
    occurrenceKey: replyContextCorrespondence.occurrenceKey,
    cause: {
      kind: 'conversation',
      occurrenceKey: replyContextCorrespondence.occurrenceKey,
      occurredAt: 1,
    },
    accountCurrentness: {
      mode: 'plain',
      version: plainCurrentness.version,
      contentKeyFingerprint: null,
    },
    resultEnvelope: {
      t: 'plain',
      v: {
        v: 1,
        correspondence,
        result: { v: 1, kind: 'text', text: 'Completed.' },
      },
    },
    replyContextEnvelope: {
      t: 'plain',
      v: {
        v: 1,
        correspondence: replyContextCorrespondence,
        opaqueContext: { conversationId: 'conversation-1', messageId: 'message-1' },
      },
    },
  },
} as const;

function deterministicRandomBytes(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => index + 1);
}

function e2eeSnapshot(fill: number) {
  return createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret: new Uint8Array(32).fill(fill) },
  });
}

function e2eeCurrentness(
  snapshot: ReturnType<typeof e2eeSnapshot>,
  version: number,
): AccountEncryptionCurrentnessResponse {
  return createAccountEncryptionCurrentnessFixture({
    mode: 'e2ee',
    version,
    signingKeyFingerprint: 'aemk1_signing',
    contentKeyFingerprint:
      convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        snapshot.contentPublicKeyFingerprint,
      ),
    updatedAt: version,
  });
}

function createEncryptedRequest(
  snapshot: ReturnType<typeof e2eeSnapshot>,
  accountCurrentness = e2eeCurrentness(snapshot, 8),
  contextCorrespondence = replyContextCorrespondence,
) {
  return {
    ...request,
    handoff: {
      ...request.handoff,
      accountCurrentness: {
        mode: 'e2ee' as const,
        version: accountCurrentness.version,
        contentKeyFingerprint: accountCurrentness.contentKeyFingerprint,
      },
      resultEnvelope: sealAutomationRunResultStoredEnvelopeV1({
        mode: 'e2ee',
        correspondence,
        result: { v: 1, kind: 'text', text: 'Completed.' },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
        randomBytes: deterministicRandomBytes,
      }),
      replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({
        mode: 'e2ee',
        correspondence: contextCorrespondence,
        opaqueContext: { conversationId: 'conversation-1', messageId: 'message-1' },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
        randomBytes: deterministicRandomBytes,
      }),
    },
  };
}

function createRegistrar(): Readonly<{
  handlers: Map<string, RpcHandler>;
  registrar: RpcHandlerRegistrar;
}> {
  const handlers = new Map<string, RpcHandler>();
  const registrar: RpcHandlerRegistrar = {
    registerHandler(method, handler) {
      handlers.set(method, handler);
    },
  };
  return {
    handlers,
    registrar,
  };
}

function createRuntimeRegistry(
  resolveMaterializationId: () => string | null = () => 'materialization-1',
): ResolvedExecutablePluginRuntimeRegistry {
  const unavailableDependency = async () => { throw new Error('No native dependency installation is available in this fixture'); };
  return {
    ...runtimeFixture.registry,
    resolveCurrentPluginMaterializationRef: (pluginId) => {
      const materializationId = resolveMaterializationId();
      return pluginId === thirdPartyDeliveryActionRef.pluginId && materializationId
        ? { pluginId, machineId: 'machine-1', materializationId }
        : null;
    },
    claimReleaseLessDeclarations: async () => undefined,
    startConfiguredActivation: async () => undefined,
    activatePluginsForValidation: async () => [],
    recordPluginActivationFailure: () => { throw new Error('Activation failure is outside this fixture'); },
    prepareDaemonDatabases: async () => { throw new Error('Daemon databases are outside this fixture'); },
    quiesceDaemonDatabases: async () => { throw new Error('Daemon databases are outside this fixture'); },
    projectManagedServices: createManagedServicesOwner({
      processSupervisorHost: { custodyOwner: 'daemon', bind: () => { throw new Error('No native service process is available in this fixture'); },
        captureProjectProcess: async () => null,
        restoreProjectProcess: async () => { throw new Error('No retained Project process in this fixture'); } },
      dependencies: { status: unavailableDependency, ensure: unavailableDependency, update: unavailableDependency, remove: unavailableDependency },
      resolveScope: () => null,
    }),
    contributes: emptyContributions,
    declarationContributes: emptyContributions,
    resolvePromptAssetBlocks: async () => [],
    resolveCaptureSource: async () => { throw new Error('Capture-source resolution is unavailable in this fixture'); },
    resolveProjectNativeAdapter: unexpectedProjectNativeAdapterResolution,
    hookHandlersByHookId: new Map(),
    agentRuntimesByAgentId: new Map(),
    scmHostingProvidersById: new Map(),
    pluginDiagnosticsByPluginId: {},
    activatedPluginIds: new Set(),
    activateContributionsOnDemand: async () => [],
    addRuntimeDisposable: (_pluginId, disposable) => disposable,
    createAgentInvocationServices: async () => createUnavailablePluginServices(),
    resolveStructuredMessage: async () => {
      throw new Error('Structured-message resolution is unavailable in this fixture');
    },
    retireConsumers: () => {},
    dispose: async () => {},
  };
}

function createRuntimeLease(
  registry: ResolvedExecutablePluginRuntimeRegistry = createRuntimeRegistry(),
  release: () => Promise<void> = async () => {},
): PluginRuntimeRegistryLease {
  return {
    registry,
    source: 'active',
    durableRevision: -1,
    resolveCurrentPluginMaterializationRef: registry.resolveCurrentPluginMaterializationRef,
    release,
  };
}

function createRegistration(overrides?: Readonly<{
  accountId?: string | null;
  machineId?: string;
  installationId?: string | null;
  materializationId?: string | null;
  execution?: AutomationReplyHandoffActionExecution;
  executeContributedAction?: AutomationReplyHandoffActionExecutor;
  currentnessSequence?: readonly AccountEncryptionCurrentnessResponse[];
  materialSequence?: readonly (AccountScopedCryptoMaterialSnapshotV1 | null)[];
  workflowRunCensus?: WorkflowRunRecipientCensusResponseV1;
}>) {
  const { handlers, registrar } = createRegistrar();
  const registry = createRuntimeRegistry(() => overrides?.materializationId === undefined
    ? 'materialization-1'
    : overrides.materializationId);
  const release = vi.fn(async () => {});
  const executeContributedAction = vi.fn<AutomationReplyHandoffActionExecutor>(
    overrides?.executeContributedAction ?? (async () => overrides?.execution ?? ({
      matched: true,
      result: { ok: true, result: { kind: 'accepted', custodyId: 'custody-1' } },
    })),
  );
  const currentnessSequence = overrides?.currentnessSequence ?? [plainCurrentness];
  const materialSequence = overrides?.materialSequence ?? [null];
  let currentnessIndex = 0;
  let materialIndex = 0;
  const resolveAccountEncryptionCurrentness = vi.fn(async () =>
    currentnessSequence[Math.min(currentnessIndex++, currentnessSequence.length - 1)]!,
  );
  const resolveAccountEncryptionMaterial = vi.fn(async () =>
    materialSequence[Math.min(materialIndex++, materialSequence.length - 1)]!,
  );
  registerAutomationReplyHandoffRpcHandler(registrar, {
    resolveHomeServerIdentityId: async () => 'home-1',
    machineId: overrides?.machineId ?? 'machine-1',
    workflowRunStorage: { execute: async () => { if (overrides?.workflowRunCensus) return overrides.workflowRunCensus; throw new Error('Ordinary Automation handoffs must not read Workflow storage'); } },
    resolveAccountId: async () => overrides?.accountId === undefined ? 'account-1' : overrides.accountId,
    resolveInstallationId: () => overrides?.installationId === undefined ? 'installation-1' : overrides.installationId,
    resolveAccountEncryptionCurrentness,
    resolveAccountEncryptionMaterial,
    acquireRuntimeLease: async () => createRuntimeLease(registry, release),
    executeContributedAction,
  });
  const handler = handlers.get(AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1);
  if (!handler) throw new Error('expected Automation reply-handoff RPC handler');
  return {
    handler,
    executeContributedAction,
    release,
    registry,
    resolveAccountEncryptionCurrentness,
    resolveAccountEncryptionMaterial,
  };
}

describe('registerAutomationReplyHandoffRpcHandler', () => {
  it('opens bound content locally, stamps automationRun caller/cancellation, and projects no custody detail', async () => {
    const controller = new AbortController();
    const { handler, executeContributedAction, release, registry } = createRegistration();

    await expect(handler(request, { signal: controller.signal })).resolves.toEqual({
      kind: 'settled',
      settlement: { kind: 'accepted' },
      accountCurrentness: { mode: 'plain', version: 7, contentKeyFingerprint: null },
    });

    expect(executeContributedAction).toHaveBeenCalledWith({
      runtimeRegistry: registry,
      actionId: 'acme.slack-bridge/automation/reply-deliver-v1',
      input: {
        v: 1,
        handoffId: 'handoff-1',
        runId: 'run-1',
        automationId: 'automation-1',
        source,
        result: { v: 1, kind: 'text', text: 'Completed.' },
        opaqueContext: { conversationId: 'conversation-1', messageId: 'message-1' },
      },
      context: {
        surface: 'plugin',
        invocationSurface: 'background',
        caller: {
          kind: 'automationRun',
          automationId: 'automation-1',
          runId: 'run-1',
          cause: request.handoff.cause,
        },
        signal: controller.signal,
      },
    });
    const response = await handler(request, { signal: controller.signal });
    expect(executeContributedAction).toHaveBeenNthCalledWith(2, expect.objectContaining({
      input: expect.objectContaining({
        handoffId: correspondence.handoffId,
        runId: correspondence.runId,
        automationId: correspondence.automationId,
        source,
        opaqueContext: { conversationId: 'conversation-1', messageId: 'message-1' },
      }),
      context: expect.objectContaining({
        caller: {
          kind: 'automationRun',
          automationId: correspondence.automationId,
          runId: correspondence.runId,
          cause: request.handoff.cause,
        },
      }),
    }));
    expect(response).not.toHaveProperty('custodyId');
    expect(response).not.toHaveProperty('settlement.custodyId');
    expect(release).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['wrong account', { accountId: 'account-2' }],
    ['wrong machine', { machineId: 'machine-2' }],
    ['wrong installation', { installationId: 'installation-2' }],
    ['retired materialization', { materializationId: 'materialization-2' }],
  ])('rejects %s before a plugin invocation', async (_label, overrides) => {
    const { handler, executeContributedAction } = createRegistration(overrides);

    await expect(handler(request)).resolves.toEqual({
      kind: 'unavailable',
      code: 'targetMismatch',
    });
    expect(executeContributedAction).not.toHaveBeenCalled();
  });

  it.each([
    ['serving', 'materialization-2', 'materialization-1'],
    ['published', 'materialization-1', 'materialization-2'],
  ])('rejects a frozen target when the %s runtime materialization changed', async (_label, servingId, publishedId) => {
    const { handlers, registrar } = createRegistrar();
    const executeContributedAction = vi.fn<AutomationReplyHandoffActionExecutor>(async () => ({
      matched: true,
      result: { ok: true, result: { kind: 'accepted', custodyId: 'unexpected' } },
    }));
    registerAutomationReplyHandoffRpcHandler(registrar, {
      machineId: 'machine-1',
      workflowRunStorage: { execute: async () => { throw new Error('Ordinary Automation handoffs must not read Workflow storage'); } },
      resolveAccountId: async () => 'account-1',
      resolveInstallationId: () => 'installation-1',
      resolveAccountEncryptionCurrentness: async () => plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null,
      acquireRuntimeLease: async () => ({
        ...createRuntimeLease(createRuntimeRegistry(() => servingId)),
        resolveCurrentPluginMaterializationRef: createRuntimeRegistry(() => publishedId).resolveCurrentPluginMaterializationRef,
      }),
      executeContributedAction,
    });
    const handler = handlers.get(AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1);
    if (!handler) throw new Error('expected Automation reply-handoff RPC handler');

    await expect(handler(request)).resolves.toEqual({
      kind: 'unavailable',
      code: 'targetMismatch',
    });
    expect(executeContributedAction).not.toHaveBeenCalled();
  });

  it('rejects a malformed target ref and cancellation before a plugin invocation', async () => {
    const { handler, executeContributedAction } = createRegistration();
    const controller = new AbortController();
    controller.abort();

    await expect(handler({
      ...request,
      target: {
        ...request.target,
        actionRef: { pluginId: 'Not A Plugin Id', localId: 'caller-selected-action' },
      },
    })).resolves.toEqual({
      kind: 'unavailable',
      code: 'invalidRequest',
    });
    await expect(handler(request, { signal: controller.signal })).resolves.toEqual({
      kind: 'unavailable',
      code: 'cancelled',
    });
    expect(executeContributedAction).not.toHaveBeenCalled();
  });

  it('never substitutes another plugin for a frozen third-party delivery target', async () => {
    const { handler, executeContributedAction } = createRegistration();
    const reportOperationDiagnostics = vi.fn();

    await expect(handler({
      ...request,
      target: {
        ...request.target,
        actionRef: { pluginId: 'happier.channels', localId: 'automation/result-deliver-v1' },
      },
    }, { signal: new AbortController().signal, reportOperationDiagnostics })).resolves.toEqual({
      kind: 'unavailable',
      code: 'targetMismatch',
    });
    expect(executeContributedAction).not.toHaveBeenCalled();
    expect(reportOperationDiagnostics).toHaveBeenCalledWith({
      failedPhase: 'automationReplyHandoff',
      causeCode: 'targetMismatch',
      phaseDurationsMs: {},
      phaseTimingsMs: [],
    });
  });

  it('reports a typed unavailable when the frozen target declares no such Action', async () => {
    const { handler, executeContributedAction } = createRegistration({
      execution: { matched: false },
    });

    await expect(handler(request)).resolves.toEqual({
      kind: 'unavailable',
      code: 'actionUnavailable',
    });
    expect(executeContributedAction).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'acme.slack-bridge/automation/reply-deliver-v1',
    }));
  });

  it('blocks legacy, tampered, mode-mismatched, and cross-run content before a plugin effect', async () => {
    const encryptedSnapshot = e2eeSnapshot(7);
    const encryptedCurrentness = e2eeCurrentness(encryptedSnapshot, 8);
    const encryptedRequest = createEncryptedRequest(encryptedSnapshot);
    if (encryptedRequest.handoff.resultEnvelope.t !== 'encrypted') {
      throw new Error('expected encrypted result envelope');
    }
    const tamperedRequest = {
      ...encryptedRequest,
      handoff: {
        ...encryptedRequest.handoff,
        resultEnvelope: {
          ...encryptedRequest.handoff.resultEnvelope,
          c: `${encryptedRequest.handoff.resultEnvelope.c.slice(0, -1)}${encryptedRequest.handoff.resultEnvelope.c.endsWith('A') ? 'B' : 'A'}`,
        },
      },
    };
    const cases = [
      {
        name: 'legacy result',
        request: {
          ...request,
          handoff: {
            ...request.handoff,
            resultEnvelope: { t: 'legacySummaryCiphertext', c: 'historical' },
          },
        },
        currentnessSequence: [plainCurrentness],
        materialSequence: [null],
      },
      {
        name: 'plain under E2EE',
        request: {
          ...request,
          handoff: {
            ...request.handoff,
            accountCurrentness: {
              mode: 'e2ee',
              version: encryptedCurrentness.version,
              contentKeyFingerprint: encryptedCurrentness.contentKeyFingerprint,
            },
          },
        },
        currentnessSequence: [encryptedCurrentness],
        materialSequence: [encryptedSnapshot],
      },
      {
        name: 'tampered ciphertext',
        request: tamperedRequest,
        currentnessSequence: [encryptedCurrentness],
        materialSequence: [encryptedSnapshot],
      },
      {
        name: 'cross-account payload',
        request: {
          ...request,
          handoff: {
            ...request.handoff,
            resultEnvelope: {
              ...request.handoff.resultEnvelope,
              v: {
                ...request.handoff.resultEnvelope.v,
                correspondence: { ...correspondence, accountId: 'other-account' },
              },
            },
          },
        },
        currentnessSequence: [plainCurrentness],
        materialSequence: [null],
      },
      {
        name: 'cross-run payload',
        request: {
          ...request,
          handoff: {
            ...request.handoff,
            resultEnvelope: {
              ...request.handoff.resultEnvelope,
              v: {
                ...request.handoff.resultEnvelope.v,
                correspondence: { ...correspondence, runId: 'other-run' },
              },
            },
          },
        },
        currentnessSequence: [plainCurrentness],
        materialSequence: [null],
      },
      {
        name: 'Run-only result correspondence',
        request: {
          ...request,
          handoff: {
            ...request.handoff,
            resultEnvelope: {
              ...request.handoff.resultEnvelope,
              v: {
                ...request.handoff.resultEnvelope.v,
                correspondence: {
                  accountId: correspondence.accountId,
                  automationId: correspondence.automationId,
                  runId: correspondence.runId,
                },
              },
            },
          },
        },
        currentnessSequence: [plainCurrentness],
        materialSequence: [null],
      },
      {
        name: 'cross-automation reply context',
        request: {
          ...request,
          handoff: {
            ...request.handoff,
            replyContextEnvelope: {
              ...request.handoff.replyContextEnvelope,
              v: {
                ...request.handoff.replyContextEnvelope.v,
                correspondence: {
                  ...replyContextCorrespondence,
                  automationId: 'other-automation',
                },
              },
            },
          },
        },
        currentnessSequence: [plainCurrentness],
        materialSequence: [null],
      },
      {
        name: 'wrong occurrence reply context',
        request: {
          ...request,
          handoff: {
            ...request.handoff,
            replyContextEnvelope: {
              ...request.handoff.replyContextEnvelope,
              v: {
                ...request.handoff.replyContextEnvelope.v,
                correspondence: {
                  ...replyContextCorrespondence,
                  occurrenceKey: 'B'.repeat(43),
                },
              },
            },
          },
        },
        currentnessSequence: [plainCurrentness],
        materialSequence: [null],
      },
      {
        name: 'legacy finalized reply context',
        request: {
          ...request,
          handoff: {
            ...request.handoff,
            replyContextEnvelope: {
              ...request.handoff.replyContextEnvelope,
              v: {
                ...request.handoff.replyContextEnvelope.v,
                correspondence,
                source,
              },
            },
          },
        },
        currentnessSequence: [plainCurrentness],
        materialSequence: [null],
      },
    ] as const;

    for (const testCase of cases) {
      const { handler, executeContributedAction } = createRegistration({
        currentnessSequence: testCase.currentnessSequence,
        materialSequence: testCase.materialSequence,
      });
      await expect(handler(testCase.request)).resolves.toEqual({
        kind: 'settled',
        settlement: { kind: 'blocked', code: expect.any(String) },
        accountCurrentness: {
          mode: testCase.currentnessSequence[0]!.mode,
          version: testCase.currentnessSequence[0]!.version,
          contentKeyFingerprint: testCase.currentnessSequence[0]!.contentKeyFingerprint,
        },
      });
      expect(executeContributedAction, testCase.name).not.toHaveBeenCalled();
    }
  });

  it('delivers an authorized further delivery under its own custody identity', async () => {
    // The Run's result was sealed under the identity admission froze. A present
    // user then consciously authorized another delivery, so the server minted
    // the Run's next identity and dispatched that. The daemon must recognise
    // the sealed envelope as this Run's and hand Channels the NEW identity,
    // otherwise the deliberate second delivery would rejoin the first custody
    // and send nothing.
    const sealedHandoffId = automationReplyHandoffIdForRunV1(correspondence.runId);
    const authorizedHandoffId = nextAutomationReplyHandoffIdForRunV1({
      runId: correspondence.runId,
      handoffId: sealedHandoffId,
    });
    expect(authorizedHandoffId).toBe(`${sealedHandoffId}#2`);
    const sealedCorrespondence = { ...correspondence, handoffId: sealedHandoffId };
    const authorizedRequest = {
      ...request,
      handoff: {
        ...request.handoff,
        handoffId: authorizedHandoffId!,
        resultEnvelope: {
          ...request.handoff.resultEnvelope,
          v: { ...request.handoff.resultEnvelope.v, correspondence: sealedCorrespondence },
        },
      },
    };
    const { handler, executeContributedAction } = createRegistration();

    await expect(handler(authorizedRequest)).resolves.toMatchObject({
      kind: 'settled',
      settlement: { kind: 'accepted' },
    });
    expect(executeContributedAction).toHaveBeenCalledWith(expect.objectContaining({
      input: expect.objectContaining({
        handoffId: authorizedHandoffId,
        source: { ...source, resultId: authorizedHandoffId },
      }),
    }));
  });

  it('blocks a sealed handoff identity that belongs to no delivery of this Run', async () => {
    const { handler, executeContributedAction } = createRegistration();
    const reportOperationDiagnostics = vi.fn();

    await expect(handler({
      ...request,
      handoff: {
        ...request.handoff,
        handoffId: 'handoff-2',
      },
    }, { signal: new AbortController().signal, reportOperationDiagnostics })).resolves.toEqual({
      kind: 'settled',
      settlement: { kind: 'blocked', code: 'targetMismatch' },
      accountCurrentness: { mode: 'plain', version: 7, contentKeyFingerprint: null },
    });
    expect(executeContributedAction).not.toHaveBeenCalled();
    expect(reportOperationDiagnostics).toHaveBeenCalledWith({
      failedPhase: 'resultOpen',
      causeCode: 'targetMismatch',
      phaseDurationsMs: {},
      phaseTimingsMs: [],
    });
  });

  it('delivers the frozen handoff after unrelated Account sequence movement', async () => {
    const newerCurrentness: AccountEncryptionCurrentnessResponse = {
      ...plainCurrentness,
      version: plainCurrentness.version + 1,
      updatedAt: plainCurrentness.updatedAt + 1,
    };
    const { handler } = createRegistration({
      currentnessSequence: [newerCurrentness],
    });

    await expect(handler(request)).resolves.toEqual({
      kind: 'settled',
      settlement: { kind: 'accepted' },
      accountCurrentness: {
        mode: 'plain',
        version: newerCurrentness.version,
        contentKeyFingerprint: null,
      },
    });
  });

  it('reports a stale claim for missing or rekeyed E2EE material before a plugin effect', async () => {
    const sealedWithOldKey = e2eeSnapshot(7);
    const currentKey = e2eeSnapshot(9);
    const encryptedRequest = createEncryptedRequest(sealedWithOldKey);
    const currentness = e2eeCurrentness(currentKey, 8);

    for (const materialSequence of [[null], [sealedWithOldKey]] as const) {
      const { handler, executeContributedAction } = createRegistration({
        currentnessSequence: [currentness],
        materialSequence,
      });
      await expect(handler(encryptedRequest)).resolves.toEqual({
        kind: 'settled',
        settlement: { kind: 'staleClaim' },
        accountCurrentness: {
          mode: 'e2ee',
          version: 8,
          contentKeyFingerprint: currentness.contentKeyFingerprint,
        },
      });
      expect(executeContributedAction).not.toHaveBeenCalled();
    }
  });

  it('treats plain Account mode as keyless even if stale local E2EE material remains', async () => {
    const { handler, executeContributedAction, resolveAccountEncryptionMaterial } = createRegistration({
      currentnessSequence: [plainCurrentness],
      materialSequence: [e2eeSnapshot(7)],
    });

    await expect(handler(request)).resolves.toMatchObject({
      kind: 'settled',
      settlement: { kind: 'accepted' },
      accountCurrentness: { mode: 'plain', version: 7, contentKeyFingerprint: null },
    });
    expect(executeContributedAction).toHaveBeenCalledOnce();
    expect(resolveAccountEncryptionMaterial).not.toHaveBeenCalled();
  });

  it('returns only coarse E2EE settlement, retaining no custody detail on the wire', async () => {
    const snapshot = e2eeSnapshot(7);
    const currentness = e2eeCurrentness(snapshot, 8);
    const { handler, executeContributedAction } = createRegistration({
      currentnessSequence: [currentness, currentness, currentness],
      materialSequence: [snapshot, snapshot, snapshot],
    });

    const response = AutomationReplyHandoffDispatchResultV1Schema.parse(
      await handler(createEncryptedRequest(snapshot)),
    );
    expect(response).toMatchObject({
      kind: 'settled',
      settlement: { kind: 'accepted' },
      accountCurrentness: {
        mode: 'e2ee',
        version: 8,
        contentKeyFingerprint: currentness.contentKeyFingerprint,
      },
    });
    // The custody id the Action returned stays with Channels: the strict
    // settled result carries no member that could smuggle it back.
    expect(Object.keys(response).sort()).toEqual([
      'accountCurrentness',
      'kind',
      'settlement',
    ]);
    expect(executeContributedAction).toHaveBeenCalledOnce();
  });

  it.each(['account', 'home'] as const)('replies with a Workflow result only under a Run key the Account made (made by %s)', async madeBy => {
    const contentRoot = randomBytes(32);
    const publicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const recipient = { recipientAccountId: 'account-1', publicKey, bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) };
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32), contentRoot } });
    const currentness = e2eeCurrentness(snapshot, 8);
    // Home knows only the Account's public key.
    const key = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', randomBytes, targetAccountRecipient: recipient,
      ...(madeBy === 'account' ? { targetContentRoot: contentRoot } : {}) });
    const encryptedDataKey = key.recipientKeyEnvelopes[0]!.encryptedDataKey;
    const { handler, executeContributedAction } = createRegistration({
      currentnessSequence: [currentness], materialSequence: [snapshot],
      workflowRunCensus: { runId: correspondence.runId, ownerAccountId: 'account-1', access: 'owner', visibleTeamId: null, encryptionMode: 'e2ee',
        ownerAccountCurrentness: { mode: 'e2ee', version: 8, contentKeyFingerprint: currentness.contentKeyFingerprint! },
        dataEncryptionKey: encryptedDataKey, callerDataEncryptionKey: encryptedDataKey, recipients: [] },
    });
    const encrypted = createEncryptedRequest(snapshot);
    const response = await handler({ ...encrypted, handoff: { ...encrypted.handoff, recipeKind: 'workflow-v2',
      resultEnvelope: sealWorkflowFinalResultStoredEnvelopeV1({ ...(key.runCrypto.mode === 'plain' ? key.runCrypto : { ...key.runCrypto, randomBytes }),
        binding: { v: 1, purpose: 'final_result', accountId: 'account-1', runId: correspondence.runId },
        finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'Completed.' },
          producerInvocation: { recordId: 'producer' } } }) } });
    if (madeBy === 'account') {
      expect(response).toMatchObject({ kind: 'settled', settlement: { kind: 'accepted' } });
      expect(executeContributedAction).toHaveBeenCalledOnce();
    } else {
      expect(response).toMatchObject({ kind: 'settled', settlement: { kind: 'blocked' } });
      expect(executeContributedAction).not.toHaveBeenCalled();
    }
  });

  it.each(['expected', 'wrong_key', 'wrong_machine', 'missing_root', 'wrong_key_self'] as const)('requires the current Account root to prove a kept Workflow reply key (%s)', async (scenario) => {
    const scope = {
      accountId: correspondence.accountId,
      automationId: correspondence.automationId,
      runId: correspondence.runId,
      homeId: 'home-1',
      machineId: 'lent-machine',
    };
    const contentRoot = randomBytes(32);
    const secret = randomBytes(32);
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret, ...(scenario === 'missing_root' ? {} : { contentRoot }) } });
    const currentness = e2eeCurrentness(snapshot, 8);
    const seed = deriveArmedWorkflowRunKeySeedV1(contentRoot, {
      ...scope, machineId: scenario === 'wrong_machine' ? 'another-machine' : scope.machineId,
    });
    const runDataKey = scenario === 'wrong_key' || scenario === 'wrong_key_self' ? randomBytes(32) : deriveArmedWorkflowRunKeyV1(seed, scope);
    const publicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const key = await prepareWorkflowRunDataKeyV1({ accountId: scope.accountId, randomBytes,
      ...(scenario === 'wrong_key_self' ? { targetContentRoot: contentRoot } : {}),
      targetAccountRecipient: { recipientAccountId: scope.accountId, publicKey, bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) },
      existingRunCrypto: { mode: 'e2ee', runDataKey } });
    const encryptedDataKey = key.recipientKeyEnvelopes[0]!.encryptedDataKey;
    const { handler, executeContributedAction } = createRegistration({
      currentnessSequence: [currentness], materialSequence: [snapshot],
      workflowRunCensus: { runId: scope.runId, ownerAccountId: scope.accountId, access: 'owner', visibleTeamId: null, encryptionMode: 'e2ee',
        ownerAccountCurrentness: { mode: 'e2ee', version: 8, contentKeyFingerprint: currentness.contentKeyFingerprint! },
        dataEncryptionKey: encryptedDataKey, callerDataEncryptionKey: encryptedDataKey, recipients: [] },
    });
    const keptCorrespondence = { ...replyContextCorrespondence,
      keptStartPlacement: { machineId: scope.machineId } };
    const encrypted = createEncryptedRequest(snapshot, currentness, keptCorrespondence);
    const response = await handler({ ...encrypted, handoff: { ...encrypted.handoff, recipeKind: 'workflow-v2',
      resultEnvelope: sealWorkflowFinalResultStoredEnvelopeV1({ mode: 'e2ee', runDataKey, randomBytes,
        binding: { v: 1, purpose: 'final_result', accountId: scope.accountId, runId: scope.runId },
        finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'Completed.' },
          producerInvocation: { recordId: 'producer' } } }) } });
    if (scenario === 'expected') {
      expect(response).toMatchObject({ kind: 'settled', settlement: { kind: 'accepted' } });
      expect(executeContributedAction).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({
        result: { v: 1, kind: 'text', text: 'Completed.' },
        opaqueContext: { conversationId: 'conversation-1', messageId: 'message-1' },
      }) }));
    } else {
      expect(response).toMatchObject({ kind: 'settled', settlement: { kind: 'blocked', code: 'waiting_for_keys' } });
      expect(executeContributedAction).not.toHaveBeenCalled();
    }
  });

  it('returns retry if Account currentness changes after the Action effect', async () => {
    const oldSnapshot = e2eeSnapshot(7);
    const newSnapshot = e2eeSnapshot(9);
    const oldCurrentness = e2eeCurrentness(oldSnapshot, 8);
    const newCurrentness = e2eeCurrentness(newSnapshot, 9);
    const { handler, executeContributedAction } = createRegistration({
      currentnessSequence: [oldCurrentness, oldCurrentness, newCurrentness],
      materialSequence: [oldSnapshot, oldSnapshot, newSnapshot],
    });

    await expect(handler(createEncryptedRequest(oldSnapshot))).resolves.toEqual({
      kind: 'settled',
      settlement: { kind: 'retry', retryAfterMs: 0 },
      accountCurrentness: {
        mode: 'e2ee',
        version: 9,
        contentKeyFingerprint: newCurrentness.contentKeyFingerprint,
      },
    });
    expect(executeContributedAction).toHaveBeenCalledOnce();
  });

  it('accepts custody when the Action advances only the Account-wide sequence', async () => {
    const afterCustody = { ...plainCurrentness, version: plainCurrentness.version + 1 };
    const { handler, executeContributedAction } = createRegistration({
      currentnessSequence: [plainCurrentness, plainCurrentness, afterCustody],
    });

    await expect(handler(request)).resolves.toMatchObject({
      kind: 'settled',
      settlement: { kind: 'accepted' },
      accountCurrentness: {
        mode: 'plain',
        version: afterCustody.version,
        contentKeyFingerprint: null,
      },
    });
    expect(executeContributedAction).toHaveBeenCalledOnce();
  });

  it('retains the Channels blocked cause while keeping the server settlement content-free', async () => {
    const reportOperationDiagnostics = vi.fn();
    const { handler } = createRegistration({
      execution: {
        matched: true,
        result: { ok: true, result: { kind: 'blocked', code: 'invalidCustodyRequest' } },
      },
    });

    await expect(handler(request, { signal: new AbortController().signal, reportOperationDiagnostics })).resolves.toEqual({
      kind: 'settled',
      settlement: { kind: 'blocked', code: 'invalidCustodyRequest' },
      accountCurrentness: { mode: 'plain', version: 7, contentKeyFingerprint: null },
    });
    expect(reportOperationDiagnostics).toHaveBeenCalledWith({
      failedPhase: 'resultDelivery',
      causeCode: 'invalidCustodyRequest',
      phaseDurationsMs: {},
      phaseTimingsMs: [],
    });
  });

  it('reports a retryable execution failure separately from a proven missing Action', async () => {
    const reportOperationDiagnostics = vi.fn();
    const { handler } = createRegistration({
      execution: {
        matched: true,
        result: {
          ok: false,
          errorCode: 'plugin_action_execution_failed',
          error: 'The handler may have committed before its response failed.',
        },
      },
    });

    await expect(handler(request, { signal: new AbortController().signal, reportOperationDiagnostics })).resolves.toEqual({
      kind: 'unavailable',
      code: 'actionExecutionFailed',
    });
    expect(reportOperationDiagnostics).toHaveBeenCalledWith({
      failedPhase: 'actionExecution',
      causeCode: 'plugin_action_execution_failed',
      phaseDurationsMs: {},
      phaseTimingsMs: [],
    });
  });

  it('retains a thrown delivery failure code without exposing private exception content', async () => {
    const reportOperationDiagnostics = vi.fn();
    const { handler } = createRegistration({
      executeContributedAction: async () => {
        throw Object.assign(new Error('Private provider content'), { code: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE' });
      },
    });

    await expect(handler(request, { signal: new AbortController().signal, reportOperationDiagnostics })).resolves.toEqual({
      kind: 'unavailable',
      code: 'actionExecutionFailed',
    });
    expect(reportOperationDiagnostics).toHaveBeenCalledWith({
      failedPhase: 'automationReplyHandoff',
      causeCode: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE',
      phaseDurationsMs: {},
      phaseTimingsMs: [],
    });
  });

  it('keeps a not-started generation retirement retryable instead of permanently blocking custody', async () => {
    const { handler } = createRegistration({
      execution: {
        matched: true,
        result: {
          ok: false,
          errorCode: 'plugin_action_generation_retired',
          error: 'The admitted Action generation retired before its handler began.',
          actionHandlerInvocation: 'notStarted',
        },
      },
    });

    await expect(handler(request)).resolves.toEqual({
      kind: 'unavailable',
      code: 'actionExecutionFailed',
    });
  });

  it('classifies cancellation during a not-started Action as retryable cancellation', async () => {
    const controller = new AbortController();
    const { handler } = createRegistration({
      executeContributedAction: async () => {
        controller.abort();
        return {
          matched: true,
          result: {
            ok: false,
            errorCode: 'plugin_action_aborted',
            error: 'The Action was cancelled before its handler began.',
            actionHandlerInvocation: 'notStarted',
          },
        };
      },
    });

    await expect(handler(request, { signal: controller.signal })).resolves.toEqual({
      kind: 'unavailable',
      code: 'cancelled',
    });
  });

  it('preserves an accepted A custody result when B publishes during the Action', async () => {
    const { handlers, registrar } = createRegistrar();
    let currentMaterializationId = 'materialization-1';
    const executeContributedAction = vi.fn<AutomationReplyHandoffActionExecutor>(async () => {
      currentMaterializationId = 'materialization-2';
      return {
        matched: true,
        result: { ok: true, result: { kind: 'accepted', custodyId: 'custody-a' } },
      };
    });
    registerAutomationReplyHandoffRpcHandler(registrar, {
      machineId: 'machine-1',
      workflowRunStorage: { execute: async () => { throw new Error('Ordinary Automation handoffs must not read Workflow storage'); } },
      resolveAccountId: async () => 'account-1',
      resolveInstallationId: () => 'installation-1',
      resolveAccountEncryptionCurrentness: async () => plainCurrentness,
      resolveAccountEncryptionMaterial: async () => null,
      acquireRuntimeLease: async () => createRuntimeLease(createRuntimeRegistry(() => currentMaterializationId)),
      executeContributedAction,
    });
    const handler = handlers.get(AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1);
    if (!handler) throw new Error('expected Automation reply-handoff RPC handler');

    await expect(handler(request)).resolves.toEqual({
      kind: 'settled',
      settlement: { kind: 'accepted' },
      accountCurrentness: { mode: 'plain', version: 7, contentKeyFingerprint: null },
    });
    expect(executeContributedAction).toHaveBeenCalledOnce();
  });

  it('returns unavailable rather than fabricating a reply when the current target Action is absent', async () => {
    const { handler, executeContributedAction, release } = createRegistration({
      execution: { matched: false },
    });

    await expect(handler(request)).resolves.toEqual({
      kind: 'unavailable',
      code: 'actionUnavailable',
    });
    expect(executeContributedAction).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    });
  });

  it('settles a retired Channels custody replay without requesting another handoff attempt', async () => {
    const { handler } = createRegistration({
      execution: {
        matched: true,
        result: { ok: true, result: { kind: 'retired' } },
      },
    });

    await expect(handler(request)).resolves.toEqual({
      kind: 'settled',
      settlement: { kind: 'accepted' },
      accountCurrentness: { mode: 'plain', version: 7, contentKeyFingerprint: null },
    });
  });
