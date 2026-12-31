import { admitAccountWritePolicy } from '../../crypto/accountScopedCipher.js';
import { describe, expect, it } from 'vitest';
import type { AutomationDefinitionDetail, AutomationDefinitionReconcileRequest } from '../../automations/automationApiV3.js';
import type { AdmittedAutomationAccountEncryptionV1 } from '../../automations/automationAccountCurrentnessV1.js';
import { AutomationTriggerDetailSchema } from '../../automations/automationTriggerProjectionV1.js';
import { AutomationTriggerIdSchema } from '../../automations/automationTriggerIdentity.js';
import type { AutomationTriggerDefinition, AutomationTriggerDefinitionInput } from '../../automations/automationTriggerDefinition.js';
import { openAutomationTriggerDefinitionStoredEnvelopeV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '../../automations/automationTriggerDefinitionStoredContent.js';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '../../crypto/accountScopedCipher.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { createAccountWorkflowTriggerActions, type WorkflowTriggerAccountHostParams } from './workflowTriggerAccountHost.js';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '../../account/settings/sessionAgentSpawnPolicyV1.js';
import { markSessionListQueryResultV1 } from '../../sessions/awareness/action.js';

const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'action', id: 'notice',
  actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'PR changed' } } }] });
const pullRequest = { repository: 'happier-dev/happier', number: 42 };
const modes: AdmittedAutomationAccountEncryptionV1[] = [
  { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
  { kind: 'available', witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'current' },
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(7) } }) },
];

/** What Home stores: an encrypted envelope as sent, a plain definition without its row-owned fields. */
function storedEnvelope(automationId: string, triggerId: string, triggerRevision: number,
  trigger: Extract<AutomationTriggerDefinition | AutomationTriggerDefinitionInput, { kind: 'prComment' | 'ciFailed' }>) {
  if ('triggerDefinitionEnvelope' in trigger) return trigger.triggerDefinitionEnvelope;
  const { enabled: _enabled, deadline: _deadline, ...definition } = { enabled: undefined, ...trigger };
  return sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, automationId, triggerId: AutomationTriggerIdSchema.parse(triggerId), triggerRevision, triggerKind: trigger.kind },
    definition });
}

function fixture(encryption: AdmittedAutomationAccountEncryptionV1) {
  let row: AutomationDefinitionDetail | null = null;
  let written: AutomationDefinitionReconcileRequest | null = null;
  let nextId = 0;
  let linked = false;
  // Automation HTTP persistence and Channels transport are external boundaries; codecs and Actions stay real.
  const params: WorkflowTriggerAccountHostParams = {
    resolveEncryption: async () => encryption, randomBytes: (length) => new Uint8Array(length).fill(1),
    newId: () => `id-${++nextId}`, resolveWorkflow: async () => ({ definition }),
    resolveSession: async () => ({ project: { machineId: 'machine-one', directory: '/repo' }, nativeGoalOwner: false }),
    pullRequests: { listLinks: async () => linked ? [{
      provider: 'github', ...pullRequest, url: `https://github.com/${pullRequest.repository}/pull/${pullRequest.number}`,
    }] : [],
      attach: async () => { linked = true; }, removeTrigger: async () => undefined },
    automations: {
      list: async () => ({ automations: row ? [row] : [], nextCursor: null }), get: async () => row,
      listDetails: async () => ({ automations: row ? [row] : [], nextCursor: null }),
      delete: async () => { row = null; return { ok: true }; },
      create: async (input) => {
        row = { id: input.automationId, name: input.name, description: null, enabled: input.enabled,
          targetType: null, existingSessionId: null, templateVersion: 1, workflowDefinitionId: null,
          scopeSessionId: input.scopeSessionId ?? null, lastRunAt: null, createdAt: 1, updatedAt: 1,
          assignments: [{ machineId: 'machine-one', enabled: true, priority: 0, updatedAt: 1 }],
          executionRecipe: input.executionRecipe, triggers: input.triggers.map((item) => {
            if (item.trigger.kind !== 'prComment' && item.trigger.kind !== 'ciFailed') throw new Error('Unexpected trigger');
            const envelope = storedEnvelope(input.automationId, item.triggerId, 0, item.trigger);
            return AutomationTriggerDetailSchema.parse({ id: item.triggerId, kind: item.trigger.kind,
              revision: 0, enabled: item.trigger.enabled, sourceSessionId: input.scopeSessionId,
              createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: JSON.stringify(envelope) });
          }) };
        return row;
      },
      reconcile: async (_id, input) => {
        if (!row) throw new Error('Missing row');
        written = input;
        const current = row;
        const updated: AutomationDefinitionDetail = { ...current, enabled: input.enabled, templateVersion: current.templateVersion + 1,
          executionRecipe: input.executionRecipe ?? current.executionRecipe,
          assignments: input.assignments.map(({ machineId, enabled = true, priority = 0 }) => ({
            machineId, enabled, priority, updatedAt: 1,
          })),
          triggers: input.triggers.map((item) => {
            if (item.kind !== 'existing') throw new Error('Unexpected new trigger');
            const old = current.triggers.find((trigger) => trigger.id === item.triggerId);
            if (!old || (old.kind !== 'prComment' && old.kind !== 'ciFailed')) throw new Error('Unexpected stored trigger');
            if (item.trigger !== undefined) {
              if (item.trigger.kind !== 'prComment' && item.trigger.kind !== 'ciFailed') throw new Error('Unexpected trigger');
              return AutomationTriggerDetailSchema.parse({ ...old, kind: item.trigger.kind, revision: old.revision + 1,
                enabled: item.enabled ?? old.enabled,
                triggerDefinitionEnvelope: JSON.stringify(storedEnvelope(current.id, old.id, old.revision + 1, item.trigger)) });
            }
            let envelope = item.triggerDefinitionEnvelope;
            if (!envelope && item.enabled !== undefined && encryption.witness.mode === 'plain') {
              const binding = { v: 1 as const, automationId: current.id, triggerId: old.id,
                triggerRevision: old.revision, triggerKind: old.kind };
              const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
                envelope: JSON.parse(old.triggerDefinitionEnvelope) });
              if (opened.kind !== 'available') throw new Error('Invalid persisted trigger');
              envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                binding: { ...binding, triggerRevision: old.revision + 1 }, definition: opened.definition });
            }
            return { ...old, revision: old.revision + (item.enabled === undefined ? 0 : 1),
              enabled: item.enabled ?? old.enabled,
              ...(envelope ? { triggerDefinitionEnvelope: JSON.stringify(envelope) } : {}) };
          }) };
        row = updated;
        return updated;
      },
    },
  };
  return { params, row: () => row!, written: () => written };
}

describe('Account PR trigger private content', () => {
  it.each(['refused', 'unconfirmed'] as const)('retires only newly retained custody for %s trigger creation', async outcome => {
    const f = fixture(modes[0]!);
    const retained = new Set<string>();
    const host = createAccountWorkflowTriggerActions({ ...f.params,
      workflowRequesterCustody: {
        retain: async ({ scopeId }) => { retained.add(scopeId); },
        retire: async ({ scopeId }) => { retained.delete(scopeId); },
      },
      automations: { ...f.params.automations, create: async input => {
        expect(retained.has(input.triggers[0]!.triggerId)).toBe(true);
        if (outcome === 'refused') throw Object.assign(new Error('denied'), { response: { status: 403 } });
        await f.params.automations.create(input);
        throw new Error('lost_receipt');
      } },
    });
    await expect(host.sessionAdd({ sessionId: 'session-one', target: { kind: 'inline', definition },
      trigger: { kind: 'prComment', enabled: true, pullRequest } })).rejects.toBeDefined();
    expect(retained.size).toBe(outcome === 'refused' ? 0 : 1);
  });

  it.each(['refused', 'unconfirmed'] as const)('preserves live trigger custody after a %s placement change', async outcome => {
    const f = fixture(modes[0]!);
    const retained = new Set<string>();
    let machineId = 'machine-one';
    const writeFailure = outcome === 'refused'
      ? Object.assign(new Error('denied'), { response: { status: 403 } })
      : new Error('lost_receipt');
    const host = createAccountWorkflowTriggerActions({ ...f.params,
      resolveSession: async () => ({ project: { machineId, directory: '/repo' }, nativeGoalOwner: false }),
      workflowRequesterCustody: {
        retain: async ({ scopeId, machineId }) => { retained.add(`${scopeId}/${machineId}`); },
        retire: async ({ scopeId, machineId }) => { retained.delete(`${scopeId}/${machineId}`); },
      },
      automations: { ...f.params.automations, reconcile: async (...args) => {
        const [, input] = args;
        const triggerId = f.row().triggers[0]?.id;
        expect(input.assignments.map(assignment => assignment.machineId)).toEqual(['machine-two']);
        expect(retained.has(`${triggerId}/machine-two`)).toBe(true);
        if (outcome === 'unconfirmed') await f.params.automations.reconcile(...args);
        throw writeFailure;
      } },
    });
    const added = await host.sessionAdd({ sessionId: 'session-one', target: { kind: 'inline', definition },
      trigger: { kind: 'prComment', enabled: true, pullRequest } });
    machineId = 'machine-two';
    await expect(host.update({ automationId: added.set.automationId, triggerId: added.triggerId!, expectedRevision: added.set.revision,
      patch: { enabled: true, project: { machineId, directory: '/repo' } } })).rejects.toBe(writeFailure);
    expect(f.row().assignments.map(assignment => assignment.machineId)).toEqual([
      outcome === 'unconfirmed' ? 'machine-two' : 'machine-one',
    ]);
    expect(retained.has(`${added.triggerId}/machine-one`)).toBe(true);
    expect(retained.has(`${added.triggerId}/machine-two`)).toBe(outcome === 'unconfirmed');
  });

  it.each(modes.flatMap(encryption => (['disable', 'remove'] as const).map(operation => ({ encryption, operation }))))(
    'retains requester custody before trigger creation and retires only after $operation commits ($encryption.witness.mode)', async ({ encryption, operation }) => {
    const f = fixture(encryption);
    const retained = new Set<string>();
    const associations = new Map<string, string | undefined>();
    let reads = 0;
    let failDisable = true;
    const create = f.params.automations.create;
    const reconcile = f.params.automations.reconcile;
    const host = createAccountWorkflowTriggerActions({ ...f.params,
      workflowRequesterCustody: {
        retain: async ({ scopeId, machineId, automationId }) => {
          expect(machineId).toBe('machine-one'); retained.add(scopeId); associations.set(scopeId, automationId);
        },
        retire: async ({ scopeId }) => { retained.delete(scopeId); },
      },
      automations: { ...f.params.automations,
        get: async automationId => { reads++; return f.params.automations.get(automationId); },
        create: async input => {
          expect(retained.has(input.triggers[0]!.triggerId)).toBe(true);
          expect(associations.get(input.triggers[0]!.triggerId)).toBe(input.automationId);
          return create(input);
        },
        reconcile: async (...args) => {
          expect(retained.has(args[2]!.triggers[0]!.id)).toBe(true);
          if (failDisable) throw Object.assign(new Error('conflict'), { code: 'currentness_conflict' });
          return reconcile(...args);
        },
        delete: async automationId => {
          expect(retained.has(f.row().triggers[0]!.id)).toBe(true);
          if (failDisable) throw Object.assign(new Error('conflict'), { code: 'currentness_conflict' });
          return f.params.automations.delete(automationId);
        },
      },
    });
    const added = await host.sessionAdd({ sessionId: 'session-one', target: { kind: 'inline', definition },
      trigger: { kind: 'prComment', enabled: true, pullRequest } });
    const removeOrDisable = () => operation === 'disable' ? host.update({ automationId: added.set.automationId, triggerId: added.triggerId!,
      expectedRevision: added.set.revision, patch: { enabled: false } }) : host.remove({ automationId: added.set.automationId });
    await expect(removeOrDisable()).rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(retained.has(added.triggerId!)).toBe(true);
    failDisable = false;
    await removeOrDisable();
    expect(retained.size).toBe(0);
    if (operation === 'remove') expect(reads).toBe(2); // One owner read per removal, including the refused attempt.
  });

  it.each(['create', 'update'] as const)('rechecks Session admission after private %s encryption before transport commit', async (operation) => {
    const f = fixture(modes[1]!);
    const guardedDefinition = WorkflowDefinitionV1Schema.parse({ version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'native.agent', localId: 'agent' } } },
      blocks: [{ kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] },
        input: [], result: { kind: 'text' } }],
    });
    const request = { sessionId: 'session-one', target: { kind: 'inline' as const, definition: guardedDefinition },
      trigger: { kind: 'prComment' as const, enabled: true, pullRequest } };
    const existing = operation === 'update' ? await createAccountWorkflowTriggerActions(f.params).sessionAdd(request) : null;
    let accessible = true;
    let encryptionReads = 0;
    // The Account encryption/currentness service is a genuine boundary. In this
    // request, context sealing precedes the private-trigger write's separate read;
    // update also opens the context at both scoped and set ingress.
    const privateWriteRead = operation === 'create' ? 2 : 4;
    const host = createAccountWorkflowTriggerActions({ ...f.params,
      resolveEncryption: async () => {
        if (++encryptionReads === privateWriteRead) accessible = false;
        return modes[1]!;
      },
      sessionList: async () => markSessionListQueryResultV1({
        sessions: accessible ? [{ id: 'session-one', active: false, presence: 'offline', updatedAt: 10 }] : [],
        nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
      }),
      resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const caller = { surface: 'agent' as const, sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      agentStartContext: { caller: { kind: 'session' as const, sessionId: 'lead', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-one', directory: '/repo', configuration: { agentTarget: guardedDefinition.defaults!.agentTarget! } },
        roles: {}, ledSubtreeSessionIds: ['session-one'],
        workDepthLimit: 4, callerPermissionCeiling: 'default' as const } };
    const write = existing
      ? host.update({ automationId: existing.set.automationId, triggerId: existing.triggerId!, expectedRevision: existing.set.revision,
        patch: { enabled: false } }, caller)
      : host.sessionAdd(request, caller);
    await expect(write).rejects.toMatchObject({ code: 'subtree_denied' });
    if (existing) expect(f.row().triggers[0]?.enabled).toBe(true);
    else expect(f.row()).toBeNull();
  });

  it.each(['prComment', 'ciFailed'] as const)('opens %s selectors and reseals encrypted enablement revisions', async (kind) => {
    const f = fixture(modes[1]!);
    const host = createAccountWorkflowTriggerActions(f.params);
    const result = await host.sessionAdd({ sessionId: 'session-one', target: { kind: 'inline', definition },
      trigger: { kind, enabled: true, pullRequest } });
    expect(result.set.triggers).toMatchObject([{ kind, pullRequest }]);
    expect(f.row().triggers[0]?.triggerDefinitionEnvelope).not.toContain(pullRequest.repository);
    await host.update({ automationId: result.set.automationId, triggerId: result.triggerId!, expectedRevision: 1, patch: { enabled: false } });
    expect(f.written()?.triggers[0]).toMatchObject({ kind: 'existing', expectedRevision: 0, enabled: false,
      triggerDefinitionEnvelope: { t: 'encrypted' } });
    expect((await host.sessionList({ sessionId: 'session-one' })).sets[0]?.triggers)
      .toMatchObject([{ kind, revision: 1, enabled: false, pullRequest }]);
  });

  it.each(modes.map(mode => [mode.witness.mode, mode] as const))('keeps the approval profile chosen on a %s PR trigger, then saves only a real change', async (_mode, encryption) => {
    const f = fixture(encryption);
    const host = createAccountWorkflowTriggerActions(f.params);
    const added = await host.sessionAdd({ sessionId: 'session-one', target: { kind: 'inline', definition },
      trigger: { kind: 'prComment', enabled: true, pullRequest, defaultApprovalProfileId: 'profile:careful' } });
    expect(added.set.triggers).toMatchObject([{ defaultApprovalProfileId: 'profile:careful' }]);
    const save = (expectedRevision: number) => host.update({ automationId: added.set.automationId, triggerId: added.triggerId!,
      expectedRevision, patch: { trigger: { kind: 'prComment', pullRequest, defaultApprovalProfileId: null } } });
    const changed = await save(added.set.revision);
    expect(changed.set.triggers).toMatchObject([{ revision: 1, defaultApprovalProfileId: null }]);
    await save(changed.set.revision);
    expect((await host.sessionList({ sessionId: 'session-one' })).sets[0]?.triggers)
      .toMatchObject([{ revision: 1, defaultApprovalProfileId: null }]);
  });

  // DESIGN-V2 12-14: an agent or the CLI that edits only the pull request leaves the profile out. Left out means unchanged.
  it.each(modes.map(mode => [mode.witness.mode, mode] as const))('keeps the approval profile of a %s PR trigger when a save leaves it out', async (_mode, encryption) => {
    const f = fixture(encryption);
    const host = createAccountWorkflowTriggerActions(f.params);
    const added = await host.sessionAdd({ sessionId: 'session-one', target: { kind: 'inline', definition },
      trigger: { kind: 'prComment', enabled: true, pullRequest, defaultApprovalProfileId: 'profile:careful' } });
    const other = { ...pullRequest, number: 43 };
    const save = (expectedRevision: number, trigger: { pullRequest: typeof pullRequest; defaultApprovalProfileId?: string | null }) =>
      host.update({ automationId: added.set.automationId, triggerId: added.triggerId!, expectedRevision, patch: { trigger: { kind: 'prComment', ...trigger } } });
    const moved = await save(added.set.revision, { pullRequest: other });
    expect(moved.set.triggers).toMatchObject([{ revision: 1, pullRequest: other, defaultApprovalProfileId: 'profile:careful' }]);
    // The person's own settings are a choice too, so they are kept the same way.
    const own = await save(moved.set.revision, { pullRequest: other, defaultApprovalProfileId: null });
    await save(own.set.revision, { pullRequest });
    expect((await host.sessionList({ sessionId: 'session-one' })).sets[0]?.triggers)
      .toMatchObject([{ revision: 3, pullRequest, defaultApprovalProfileId: null }]);
  });

  it('opens plain private selectors and rejects a moved binding before disclosure', async () => {
    const f = fixture(modes[0]!);
    const host = createAccountWorkflowTriggerActions(f.params);
    const result = await host.sessionAdd({ sessionId: 'session-one', target: { kind: 'inline', definition },
      trigger: { kind: 'prComment', enabled: true, pullRequest } });
    expect(result.set.triggers).toMatchObject([{ pullRequest }]);
    f.row().triggers[0]!.revision++;
    await expect(host.sessionList({ sessionId: 'session-one' })).rejects.toMatchObject({ code: 'content_unavailable' });
  });
});
