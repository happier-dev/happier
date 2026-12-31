import { expect, it } from 'vitest';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '../../automations/automationWorkflowRecipeSchemaV2.js';
import { openAutomationStoredWorkflowDefinitionV2 } from '../../automations/automationWorkflowRecipeV2.js';
import { createAccountWorkflowTriggerActions, type WorkflowTriggerAccountHostParams } from './workflowTriggerAccountHost.js';
import { SessionInitialTriggerAdmissionV1Schema } from '../../sessions/creation/sessionInitialTriggerAdmissionV1.js';
import { AutomationTriggerDefinitionBindingV1Schema, openAutomationTriggerDefinitionStoredEnvelopeV1 } from '../../automations/automationTriggerDefinitionStoredContent.js';
import { isAvailableE2eeAutomationAccountEncryptionV1, type AdmittedAutomationAccountEncryptionV1 } from '../../automations/automationAccountCurrentnessV1.js';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';

const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'notice',
  actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Session started' } } }] });
const root = new Uint8Array(32).fill(9);
const modes: AdmittedAutomationAccountEncryptionV1[] = [
  { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
  { kind: 'available', witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'current' },
    material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(7), contentRoot: root } }),
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }) },
];

it.each(modes)('serializes a sealed initial Session trigger through the strict birth DTO ($witness.mode)', async current => {
  const unexpectedWrite = async (): Promise<never> => { throw new Error('Initial triggers commit only with Session birth'); };
  let nextId = 0;
  let authorityReads = 0;
  // Automation HTTP persistence is the boundary. Account sealing, trigger
  // preparation and the strict Session birth DTO stay real.
  const params: WorkflowTriggerAccountHostParams = {
    resolveEncryption: async () => { authorityReads += 1; return current; }, randomBytes: length => new Uint8Array(length).fill(3),
    newId: () => `initial-${++nextId}`, resolveWorkflow: async () => ({ definition }),
    automations: { list: async () => ({ automations: [], nextCursor: null }),
      listDetails: async () => ({ automations: [], nextCursor: null }), get: async () => null,
      create: unexpectedWrite, reconcile: unexpectedWrite, delete: unexpectedWrite },
  };
  const prepared = await createAccountWorkflowTriggerActions(params).prepareSessionInitialTriggers({
    project: { machineId: 'machine-one', directory: '/workspace' }, preparedFinalSessionId: 'born-session',
    initialTriggers: [{ target: { kind: 'inline', definition },
      trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } } },
    { target: { kind: 'inline', definition },
      trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'firstMatch' } } }],
    caller: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'portable-home' },
  });
  const births = prepared.map(row => SessionInitialTriggerAdmissionV1Schema.parse(JSON.parse(JSON.stringify(row))));
  expect(births.map(row => row.triggers[0]?.trigger)).toMatchObject([
    { kind: 'sessionLifecycle', events: ['sessionStarted'] },
    { kind: 'sessionLifecycle', events: ['parentTurnCompleted'] },
  ]);
  expect(authorityReads).toBe(1);
  const admission = births[0]!;
  const trigger = admission.triggers[0]!;
  expect(trigger.trigger).toMatchObject({ kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } });
  if (!('triggerDefinitionEnvelope' in trigger.trigger)) throw new Error('Expected sealed birth trigger');
  if (isAvailableE2eeAutomationAccountEncryptionV1(current) && current.writePolicy.writeRule === 'current') {
    const envelope = trigger.trigger.triggerDefinitionEnvelope;
    if (envelope.t !== 'encrypted') throw new Error('Expected encrypted birth trigger');
    expect(openAccountScopedBlobCiphertext({ kind: 'automation_trigger_definition',
      ciphertext: envelope.c, material: { type: 'contentRoot', contentRoot: root } }))
      .toMatchObject({ format: 'account_scoped_v2' });
  }
  const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId: admission.automationId,
    triggerId: trigger.triggerId, triggerRevision: 0, triggerKind: 'sessionLifecycle' });
  expect(openAutomationTriggerDefinitionStoredEnvelopeV1({ binding, envelope: trigger.trigger.triggerDefinitionEnvelope,
    ...(isAvailableE2eeAutomationAccountEncryptionV1(current)
      ? { mode: 'e2ee', material: current.material.material } : { mode: 'plain' }) })).toMatchObject({ kind: 'available',
    definition: { kind: 'sessionLifecycle', subject: { kind: 'session', serverId: 'portable-home', sessionId: 'born-session' } } });
});

it.each(modes)('prepares a Cloud follow-up on a saved computer without a Machine assignment ($witness.mode)', async current => {
  const unexpectedWrite = async (): Promise<never> => { throw new Error('Initial triggers commit only with Session birth'); };
  let nextId = 0;
  const params: WorkflowTriggerAccountHostParams = {
    resolveEncryption: async () => current, randomBytes: length => new Uint8Array(length).fill(3),
    newId: () => `initial-${++nextId}`, resolveWorkflow: async () => ({ definition }),
    automations: { list: async () => ({ automations: [], nextCursor: null }),
      listDetails: async () => ({ automations: [], nextCursor: null }), get: async () => null,
      create: unexpectedWrite, reconcile: unexpectedWrite, delete: unexpectedWrite },
  };
  const project = { directory: '~' as const, sessionPlacement: {
    kind: 'preset' as const, homeId: 'home-one', presetId: 'cloud', projectFiles: { kind: 'git_clone' as const,
      source: { provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const,
        displayName: 'GitHub', baseUrl: 'https://github.com' }, repository: { nameWithOwner: 'acme/web' },
        protocol: 'https' as const }, branch: 'release' },
  } };
  const [prepared] = await createAccountWorkflowTriggerActions(params).prepareSessionInitialTriggers({
    preparedFinalSessionId: 'born-session', initialTriggers: [{ project, target: { kind: 'inline', definition },
      trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } } }],
    caller: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'portable-home' },
  });
  expect(prepared).toMatchObject({ assignments: [],
    executionRecipe: { presetTarget: { homeId: 'home-one', presetId: 'cloud' },
      workflow: current.witness.mode === 'plain' ? { t: 'plain', v: { workspace: { directory: '~', sessionPlacement: project.sessionPlacement } } }
        : { t: 'encrypted' } } });
});

it.each(modes)('names the Pool outside the sealed content, so the Home can choose a computer (%#)', async mode => {
  let created: Parameters<WorkflowTriggerAccountHostParams['automations']['create']>[0] | undefined;
  const refuse = async (): Promise<never> => { throw new Error('Only the create is expected'); };
  let nextId = 0;
  const actions = createAccountWorkflowTriggerActions({
    resolveEncryption: async () => mode, randomBytes: length => new Uint8Array(length).fill(3),
    newId: () => `pool-${++nextId}`, resolveWorkflow: async () => ({ definition }),
    automations: { list: async () => ({ automations: [], nextCursor: null }),
      listDetails: async () => ({ automations: [], nextCursor: null }), get: async () => null,
      create: async input => { created = input; throw new Error('captured'); }, reconcile: refuse, delete: refuse },
  });
  const refusal = await actions.add({ target: { kind: 'inline', definition },
    project: { directory: '~', sessionPlacement: { kind: 'pool', homeId: 'home-one', poolId: '8f1c2d34-5a6b-4c7d-8e9f-0a1b2c3d4e5f' } },
    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', scheduleExpr: null, everyMs: 3_600_000, timezone: null } } }).catch((error: unknown) => error);
  expect(created, String(refusal)).toMatchObject({ assignments: [], executionRecipe: { poolTarget: { homeId: 'home-one', poolId: '8f1c2d34-5a6b-4c7d-8e9f-0a1b2c3d4e5f' } } });
  expect(created?.executionRecipe).not.toHaveProperty('presetTarget');
});

it.each(modes)('persists source placement for an Account lifecycle trigger without a saved workspace ($witness.mode)', async mode => {
  let created: Parameters<WorkflowTriggerAccountHostParams['automations']['create']>[0] | undefined;
  const unexpected = async (): Promise<never> => { throw new Error('Only the create is expected'); };
  let nextId = 0;
  const actions = createAccountWorkflowTriggerActions({
    resolveEncryption: async () => mode, randomBytes: length => new Uint8Array(length).fill(3),
    newId: () => `lifecycle-${++nextId}`, resolveWorkflow: async () => ({ definition }),
    automations: { list: async () => ({ automations: [], nextCursor: null }),
      listDetails: async () => ({ automations: [], nextCursor: null }), get: async () => null,
      create: async input => { created = input; throw new Error('captured'); }, reconcile: unexpected, delete: unexpected },
  });
  const result = await actions.add({ workflow: 'builtin:triage-session-questions',
    trigger: { kind: 'sessionLifecycle', enabled: true, events: ['userActionRequired'], policy: { kind: 'everyMatch' } } })
    .catch((error: unknown) => error);
  expect(created, String(result)).toMatchObject({ scopeSessionId: null, assignments: [],
    executionRecipe: { placement: 'source_session' } });
  const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(created?.executionRecipe);
  const opened = openAutomationStoredWorkflowDefinitionV2({ workflow: recipe.workflow, encryption: mode });
  expect(opened).toMatchObject({ kind: 'available' });
  if (opened.kind === 'available') expect(opened.definition).not.toHaveProperty('workspace');
});

it.each(modes)('seals report-only Move eligibility for a fresh Session schedule on its own computer ($witness.mode)', async mode => {
  let created: Parameters<WorkflowTriggerAccountHostParams['automations']['create']>[0] | undefined;
  const refused = async (): Promise<never> => { throw new Error('Only the create is expected'); };
  let nextId = 0;
  const project = { machineId: 'session-machine', directory: '/workspace' };
  const fresh = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { conversation: { kind: 'fresh' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    blocks: [{ kind: 'step', id: 'report', document: { text: 'Write the report', attachments: [], references: [] },
      input: [], result: { kind: 'text' } }] });
  const actions = createAccountWorkflowTriggerActions({
    resolveEncryption: async () => mode, randomBytes: length => new Uint8Array(length).fill(3),
    newId: () => `schedule-${++nextId}`, resolveWorkflow: async () => ({ definition: fresh }),
    resolveSession: async () => ({ project, nativeGoalOwner: false }),
    automations: { list: async () => ({ automations: [], nextCursor: null }),
      listDetails: async () => ({ automations: [], nextCursor: null }), get: async () => null,
      create: async input => { created = input; throw new Error('captured'); }, reconcile: refused, delete: refused },
  });
  const result = await actions.add({ lifetimeSession: { sessionId: 'origin-session' }, project,
    target: { kind: 'inline', definition: fresh },
    trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', scheduleExpr: null, everyMs: 3_600_000, timezone: null } },
  }).catch((error: unknown) => error);
  expect(created, result instanceof Error ? result.stack : String(result)).toMatchObject({ scopeSessionId: 'origin-session', executionRecipe: { reportOnly: true,
    workflow: { t: mode.witness.mode === 'plain' ? 'plain' : 'encrypted' },
  } });
  const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(created?.executionRecipe);
  expect(openAutomationStoredWorkflowDefinitionV2({ workflow: recipe.workflow, encryption: mode })).toMatchObject({
    kind: 'available', definition: { scopeSessionId: 'origin-session', reportOnly: true },
  });
});
