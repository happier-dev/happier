import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountScopedCryptoMaterialSnapshotV1, readAccountScopedCiphertextKindByte, sealAccountScopedBlobCiphertext,
  admitAgentStartV1, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol';
import { AutomationV3WorkerFailRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { describe, expect, it, vi } from 'vitest';
import { createProductionWorkflowRunCoordinator } from '@/daemon/workflows/production';
import { executeClaimedRun } from './automationRunExecutor';
import type { AdmittedAutomationAccountEncryptionV1 } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { createWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { openAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';

describe('Automation Run failure detail sealing', () => {
  it.each([
    ['plain', true, false, null, false], ['e2ee', true, false, null, false], ['plain', false, false, null, false], ['e2ee', false, false, null, false],
    ['plain', true, true, null, false], ['e2ee', true, true, null, false],
    ['e2ee', true, true, 'encryption_setup_required', false],
    ['e2ee', true, true, 'encryption_inconsistent', false],
    ['plain', true, true, null, true], ['e2ee', true, true, null, true],
    ...(['plain', 'e2ee'] as const).flatMap(mode => ([[422, 'visible_team_not_granted'], [403, 'run_access_denied'],
      // Nothing is refused here: a key change, a person still to confirm, a Home that restarts or isn't reached.
      [422, 'content_unavailable'], [409, 'workflow_requester_confirmation_required'], [503, 'storage_unavailable'], [null, null],
    ] as const).map(homeAnswer => [mode, true, true, null, false, homeAnswer] as const)),
  ] as const)('settles a %s Workflow admission refusal with matching content identity (%s), materialize Workflow (%s), unavailable recipient reason (%s), invalid input (%s), Home answer (%s)', async (mode, contentIdentityMatches, materializeWorkflow, recipientReason, invalidInput, homeAnswer?: readonly [number | null, string | null]) => {
    const witness = { mode, version: 41, contentKeyFingerprint: mode === 'plain' ? null : 'content-key-41' };
    const material = mode === 'e2ee' ? createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret: new Uint8Array(32).fill(19) },
    }) : undefined;
    const encryption: AdmittedAutomationAccountEncryptionV1 = material
      ? { kind: 'available' as const, witness: { ...witness, mode: 'e2ee' as const, contentKeyFingerprint: 'content-key-41' }, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material }
      : { kind: 'available' as const, witness: { ...witness, mode: 'plain' as const, contentKeyFingerprint: null } };
    const currentEncryption: AdmittedAutomationAccountEncryptionV1 = contentIdentityMatches
      ? material
        ? { kind: 'available', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material, witness: { mode: 'e2ee', contentKeyFingerprint: 'content-key-41', version: 42 } }
        : { kind: 'available', witness: { mode: 'plain', contentKeyFingerprint: null, version: 42 } }
      : { kind: 'available' as const,
        witness: { mode: 'e2ee' as const, version: 42, contentKeyFingerprint: 'rotated-content-key' },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
          material: { type: 'legacy', secret: new Uint8Array(32).fill(20) } }),
      };
    // Run persistence and machine transport are external boundaries. Admission
    // and the private refusal settlement execute through their actual owners.
    const storage = vi.fn(async (request: Readonly<{ operation: string }>) => {
      if (recipientReason !== null && request.operation === 'run-key.census') return {
        runId: 'run-private-failure', ownerAccountId: 'account-1', encryptionMode: 'e2ee', ownerAccountCurrentness: witness,
        access: 'owner', visibleTeamId: null, dataEncryptionKey: null, callerDataEncryptionKey: null,
        ownerWriteRecipient: { kind: 'unavailable' },
        recipients: [{ recipientAccountId: 'account-1', contentKey: { status: 'unavailable', reason: recipientReason },
          contentPublicKeyFingerprint: null, recipientContentPublicKeyFingerprint: null, encryptedDataKey: null }],
      };
      if (homeAnswer) throw Object.assign(new Error('Home did not admit the Run'), { isAxiosError: true,
        ...(homeAnswer[0] === null ? {} : { response: { status: homeAnswer[0], data: { error: homeAnswer[1] } } }) });
      throw new Error('unadmitted_run_must_not_write');
    });
    const machineAdmissionTransport = vi.fn(async () => { throw new Error('unadmitted_run_must_not_dispatch'); });
    const resolveMaterializationHost: NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveMaterializationHost']> = async ({ runId, workDepth, directory }) => ({
      ...await createWorkflowMaterializationHostV1({ credentials: { token: 'token', encryption: null },
        readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
        readHostActionContract: async (id) => id === 'projects.readiness.read'
          ? freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(id))) : null,
        // Machine RPC is the boundary; inventory, materialization and settlement remain real.
        callMachineAction: async ({ method }) => method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
          ? { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { muse: {
            id: 'muse', identity: { pluginId: 'happier.agent.muse', localId: 'muse' },
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          } } } }
          : { protocolVersion: 1, results: { 'cli.muse': { ok: true, data: {
            installed: recipientReason !== null || homeAnswer !== undefined, version: null, latestVersion: null, update: { supported: false, command: null },
            signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true },
            install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [],
          } } } },
      })({ machineId: 'machine-1', directory }),
      admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        { kind: 'workflow_run_leaf', leaf }, { caller: { kind: 'originless', runId, runDepth: workDepth },
          baseline: { machineId: 'machine-1', directory }, ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4,
          callerPermissionCeiling: facts.permissionCeiling }),
    });
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token', accountId: 'account-1', machineId: 'machine-1',
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => encryption,
      isAcceptedAuthorizationCurrent: async () => true,
      execution: { credentials: { token: 'token', encryption: null }, serverId: 'server-1', machineAdmissionTransport,
        resolveExistingSessionConversation: async () => null,
        detachedRun: { actionExecutor: { execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) },
          buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) } },
      onCommittedTransition: () => {}, storage: { execute: storage, observeChanges: () => ({ async dispose() {} }) },
      ...(materializeWorkflow ? {
        prepareAcceptedWorkspaceTarget: async () => ({ ok: true as const,
          workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } }),
        resolveMaterializationHost,
      } : {}),
    });
    const failRun = vi.fn(async (_failure: Parameters<Parameters<typeof executeClaimedRun>[0]['claimClient']['failRun']>[0]) => {});
    const definitionContent = invalidInput ? {
      inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'readiness',
        actionId: 'projects.readiness.read', input: { serverId: { kind: 'literal', value: 'server-1' },
          machineId: { kind: 'literal', value: 'machine-1' }, projectId: { kind: 'literal', value: 'project-1' },
          environments: { kind: 'literal', value: [] }, unexpectedField: { kind: 'literal', value: true } } }] },
      workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
    } : materializeWorkflow ? {
      inlineDefinition: { version: 1, inputs: [], defaults: { engine: { agentTarget: {
        kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' },
      } } }, blocks: [{ kind: 'step', id: 'ask', document: { text: 'reply', references: [], attachments: [] },
        input: [], result: { kind: 'text' } }] },
      workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
    } : null;
    const definitionEnvelope = material && materializeWorkflow
      ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'automation_template_payload',
        material: material.material, payload: definitionContent, randomBytes: length => new Uint8Array(length).fill(7) }) }
      : { t: 'plain', v: definitionContent };
    const result = await executeClaimedRun({
      machineId: 'machine-1', heartbeatMs: 60_000, leaseDurationMs: 120_000,
      claimClient: { heartbeatRun: async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs, failRun },
      coordinateWorkflowRun: coordinate, resolveAutomationAccountEncryption: async () => currentEncryption,
      claimed: { protocol: 'v3', accountCurrentness: witness,
        automation: { id: 'automation-1', name: 'Private refusal', enabled: true },
        run: { id: 'run-private-failure', automationId: 'automation-1', revision: 0, attempt: 1, leaseExpiresAt: Date.now() + 120_000,
          recipeKind: 'workflow-v2', triggerId: null, cause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
          executionInputEnvelope: JSON.stringify(definitionEnvelope), resultDelivery: { kind: 'none' } } },
    });
    expect(machineAdmissionTransport).not.toHaveBeenCalled();
    if (recipientReason !== null) {
      expect(storage.mock.calls.map(([request]) => request.operation)).toEqual(['run-key.census']);
      expect(failRun).toHaveBeenCalledExactlyOnceWith({ protocol: 'v3', runId: 'run-private-failure', machineId: 'machine-1',
        attempt: 1, accountCurrentness: expect.objectContaining({ mode: witness.mode, contentKeyFingerprint: witness.contentKeyFingerprint }),
        errorCode: 'recipient_key_unavailable', errorDetailEnvelope: expect.any(String) });
      const { protocol: _protocol, runId: _runId, ...body } = failRun.mock.calls[0]![0];
      expect(AutomationV3WorkerFailRequestSchema.safeParse(body).success).toBe(true);
      expect(body.errorDetailEnvelope).not.toContain(recipientReason);
      const envelope = JSON.parse(String(body.errorDetailEnvelope));
      expect(envelope).toMatchObject({ t: 'encrypted' });
      expect(openAutomationRunFailureDetailStoredEnvelopeV1({ mode, envelope,
        ...(material ? { material: material.material } : {}) })).toMatchObject({
        kind: 'available', failureCause: { errorCode: 'recipient_key_unavailable', nativeErrorReason: recipientReason },
      });
      expect(result).toEqual({ custodySettled: true });
      return;
    }
    if (homeAnswer) {
      expect(storage.mock.calls.map(([request]) => request.operation)).toEqual([mode === 'e2ee' ? 'run-key.census' : 'accepted-snapshot.resolve']);
      const refused = homeAnswer[1] === 'visible_team_not_granted' || homeAnswer[1] === 'run_access_denied';
      expect(failRun.mock.calls.map(([failure]) => failure.errorCode)).toEqual(refused ? [homeAnswer[1]] : []);
      expect(result).toEqual({ custodySettled: refused });
      return;
    }
    expect(storage).not.toHaveBeenCalled();
    if (!contentIdentityMatches) {
      expect(failRun).not.toHaveBeenCalled();
      return;
    }
    const failure = failRun.mock.calls[0]?.[0];
    expect(failure).toMatchObject({ runId: 'run-private-failure', errorCode: invalidInput ? 'invalid_input' : materializeWorkflow ? 'target_unavailable' : 'source_unavailable',
      accountCurrentness: { ...witness, version: 42 } });
    expect(failure).not.toHaveProperty('errorMessage');
    const { protocol: _protocol, runId: _runId, ...body } = failure!;
    expect(AutomationV3WorkerFailRequestSchema.safeParse(body).success).toBe(true);
    const envelope = JSON.parse(String(failure?.errorDetailEnvelope));
    if (invalidInput) {
      expect(openAutomationRunFailureDetailStoredEnvelopeV1({ mode, envelope,
        ...(material ? { material: material.material } : {}) })).toMatchObject({
        kind: 'available', failureCause: { errorCode: 'invalid_input', workflowInputReason: 'unknown_field' },
      });
      if (mode === 'e2ee') expect(String(failure?.errorDetailEnvelope)).not.toContain('unknown_field');
      return;
    }
    if (materializeWorkflow) {
      const opened = openAutomationRunFailureDetailStoredEnvelopeV1({ mode, envelope,
        ...(material ? { material: material.material } : {}) });
      expect(opened).toMatchObject({ kind: 'available', detail: expect.stringContaining('agent_not_installed') });
      expect(opened).toMatchObject({ detail: expect.stringContaining('not installed on this Machine') });
      expect(opened).toMatchObject({
        failureCause: { errorCode: 'target_unavailable', diagnostic: { reason: 'agent_not_installed', agentId: expect.any(String) } },
      });
      if (mode === 'e2ee') expect(String(failure?.errorDetailEnvelope)).not.toContain('agent_not_installed');
      return;
    }
    if (mode === 'plain') {
      expect(envelope).toEqual({ t: 'plain', v: { v: 1,
        correspondence: { automationId: 'automation-1', runId: 'run-private-failure' },
        detail: 'Workflow trigger admission refused: source_unavailable' } });
    } else {
      expect(envelope).toMatchObject({ t: 'encrypted' });
      expect(String(failure?.errorDetailEnvelope)).not.toContain('Workflow trigger admission refused');
      expect(readAccountScopedCiphertextKindByte(envelope.c)).toBe(22);
    }
  });

  it('sends the person to the Previews settings when an older preview enrollment starts a Run', async () => {
    const witness = { mode: 'e2ee' as const, version: 41, contentKeyFingerprint: 'content-key-41' };
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(19) } });
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const encryption: AdmittedAutomationAccountEncryptionV1 = { kind: 'available', witness, writePolicy, material };
    const refuseIo = async (): Promise<never> => { throw new Error('A refused claim has no effect'); };
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId: 'account-1', machineId: 'machine-1',
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => encryption, isAcceptedAuthorizationCurrent: async () => true,
      execution: { credentials: { token: 'token', encryption: null }, serverId: 'server-1', machineAdmissionTransport: refuseIo,
        resolveExistingSessionConversation: async () => null,
        detachedRun: { actionExecutor: { execute: refuseIo }, buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) } },
      onCommittedTransition: () => {}, storage: { execute: refuseIo, observeChanges: () => ({ async dispose() {} }) } });
    const failRun = vi.fn(async (_failure: Parameters<Parameters<typeof executeClaimedRun>[0]['claimClient']['failRun']>[0]) => {});
    const definition = { workspace: { directory: '~' }, executionTarget: { kind: 'detached_run' },
      inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'ask',
        document: { text: 'preview', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
      deploymentPreview: { serverId: 'server-1', environmentId: 'template' } };
    await executeClaimedRun({ machineId: 'machine-1', heartbeatMs: 60_000, leaseDurationMs: 120_000,
      claimClient: { heartbeatRun: async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs, failRun },
      coordinateWorkflowRun: coordinate, resolveAutomationAccountEncryption: async () => encryption,
      claimed: { protocol: 'v3', accountCurrentness: witness, automation: { id: 'automation-1', name: 'Previews', enabled: true },
        run: { id: 'run-older-preview', automationId: 'automation-1', revision: 0, attempt: 1, leaseExpiresAt: Date.now() + 120_000,
          recipeKind: 'workflow-v2', triggerId: null, cause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
          executionInputEnvelope: JSON.stringify({ t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy,
            kind: 'automation_template_payload', material: material.material, payload: definition,
            randomBytes: length => new Uint8Array(length).fill(7) }) }), resultDelivery: { kind: 'none' } } } });
    const { protocol: _protocol, runId: _runId, ...body } = failRun.mock.calls[0]![0];
    expect(AutomationV3WorkerFailRequestSchema.safeParse(body).success).toBe(true);
    expect(body.errorCode).toBe('workflow_trigger_target_save_required');
    expect(openAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'e2ee', envelope: JSON.parse(String(body.errorDetailEnvelope)),
      material: material.material })).toMatchObject({ kind: 'available', detail: expect.stringContaining('Previews setting'),
      failureCause: { phase: 'workflow.trigger_admission.preview_source', errorCode: 'workflow_trigger_target_save_required' } });
  });

  it.each([
    ['guest', { reason: 'placement_cannot_run_step', blockId: 'answer' }, true],
    ['guest', { reason: 'placement_requires_session_machine', blockId: 'answer' }, true],
    ['guest', { reason: 'placement_cannot_read_private_session_preset', blockId: 'answer' }, true],
    ['guest', { reason: 'invalid_input' }, true],
    ['guest', { reason: 'workflow_conversation_unavailable' }, true],
    ['guest', { reason: 'target_unavailable', targetUnavailableReason: 'agent_not_installed' }, true],
    ['guest', { reason: 'target_unavailable', targetUnavailableReason: 'platform_unsupported' }, true],
    ['guest', { reason: 'diff_unchanged', state: 'skipped' }, true],
    ['guest', { reason: 'content_unavailable' }, true],
    ['guest', { reason: 'source_unavailable' }, true],
    ['guest', { reason: 'admission_unavailable' }, true],
    ['guest', { reason: 'target_unavailable' }, true],
    ['guest', { reason: 'target_unavailable', targetUnavailableReason: 'session_unavailable' }, true],
    // Their own key comes back to this computer, so the Run stays to be claimed again.
    ["computer's own person", { reason: 'placement_cannot_run_step', blockId: 'answer' }, false],
  ] as const)('without the Account key, ends a refused start of the %s with its reason (%o)', async (who, refusal, ends) => {
    const witness = { mode: 'e2ee' as const, version: 41, contentKeyFingerprint: 'content-key-41' };
    const failRun = vi.fn(async (_failure: Parameters<Parameters<typeof executeClaimedRun>[0]['claimClient']['failRun']>[0]) => {});
    await executeClaimedRun({ machineId: 'machine-1', heartbeatMs: 60_000, leaseDurationMs: 120_000, requesterRun: who === 'guest',
      claimClient: { heartbeatRun: async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs, failRun },
      coordinateWorkflowRun: async () => ({ state: 'failed', ...refusal, admission: 'refused' }),
      // What the Account reader answers where the key is missing, for good or only while it changes.
      resolveAutomationAccountEncryption: async () => ({ kind: 'retry', witness }),
      claimed: { protocol: 'v3', accountCurrentness: witness, automation: { id: 'automation-1', name: 'Schedule', enabled: true },
        run: { id: 'run-keyless', automationId: 'automation-1', revision: 0, attempt: 1, leaseExpiresAt: Date.now() + 120_000,
          recipeKind: 'workflow-v2', triggerId: null, cause: { kind: 'manual', invokedAt: 1 }, causeWorkDepth: 0,
          executionInputEnvelope: JSON.stringify({ t: 'encrypted', c: 'sealed' }), resultDelivery: { kind: 'none' } } } });
    expect(failRun.mock.calls.map(([failure]) => failure)).toEqual(ends ? [{ protocol: 'v3', runId: 'run-keyless',
      machineId: 'machine-1', attempt: 1, accountCurrentness: witness, errorCode: refusal.reason, errorDetailEnvelope: null,
      ...('state' in refusal ? { terminalState: 'skipped' } : {}) }] : []);
  });
});
