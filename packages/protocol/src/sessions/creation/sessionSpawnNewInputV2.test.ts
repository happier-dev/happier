import { describe, expect, it } from 'vitest';
import { SessionAuthoringValueV1Schema, SyncedSessionAuthoringValueV2Schema } from '../authoring/index.js';

import {
  SessionAuthoringCheckoutCreationDraftV1Schema as canonicalCheckoutCreationDraftSchema,
} from '../authoring/creationFieldsV1.js';
import * as sessionSpawnInput from './sessionSpawnNewInputV2.js';
import { SessionRequesterBootstrapRpcRequestV1Schema } from './sessionRequesterBootstrapV1.js';
import { SessionPromptStackV1Schema } from '../context/sessionContextV1.js';
import { ManagedAcquireAgentStartV1Schema } from '../../machines/managed/agentStartV1.js';
import { SessionSpawnNewInputV2Schema as preObservationInputSchema } from './testFixtures/sessionSpawnInputBeforeCommitObservation.js';

const { SessionSpawnNewInputV2Schema } = sessionSpawnInput;

const input = {
  executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
  directory: { kind: 'path', path: '/workspace/project' },
  agentTarget: {
    kind: 'agent',
    identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
  },
} as const;

describe('SessionSpawnNewInputV2Schema', () => {
  it('admits a first-line title as Session metadata and submits only the remaining input', () => {
    const admit = (text: string, title?: string) => sessionSpawnInput.admitSessionSpawnNewActionInputV2(
      sessionSpawnInput.SessionSpawnNewActionInputV2Schema.parse({ ...input, title, initialInput: { text } }),
    );
    expect(admit('TITLE: Fix checkout\r\nInvestigate the timeout')).toMatchObject({
      title: 'Fix checkout', initialInput: { text: 'Investigate the timeout' },
    });
    expect(admit('TITLE: Fix checkout').initialInput).toBeUndefined();
    expect(admit('TITLE: Discard this label\nInvestigate', 'Chosen name')).toMatchObject({
      title: 'Chosen name', initialInput: { text: 'Investigate' },
    });
    expect(admit('Example\nTITLE: Leave this alone').initialInput?.text).toBe('Example\nTITLE: Leave this alone');
    expect(admit('\nTITLE: Leave this alone').title).toBeUndefined();
    const outer = admit('TITLE: Outer\nTITLE: Body');
    expect(outer.initialInput?.text.trim()).toBe('TITLE: Body');
    // The App, the computer and a replayed approval each admit the same start.
    expect(admit(outer.initialInput!.text, outer.title)).toMatchObject({ title: 'Outer', initialInput: outer.initialInput });
  });

  const cloudController = {
    ...input,
    directory: { kind: 'managed' },
    sessionPlacement: { kind: 'machine', target: input.executionTarget, projectFiles: { kind: 'none' } },
    initialInput: { text: 'Write a short README' },
  } as const;
  const cloudConfiguration = {
    mode: { value: null, updatedAtMs: 0 },
    model: { value: null, updatedAtMs: 0 },
    permissionIntent: { value: null, updatedAtMs: 0 },
    options: {},
  };
  const exactThread = {
    kind: 'provider_session.v1',
    source: 'cloud',
    providerSessionId: '5db9d20b-19f9-41b8-a786-0f42369fd81d',
  } as const;
  const freshEnvironment = { selection: { savedEnvironmentId: ' vendor-env-7 ' } } as const;

  it('carries plugin environment data independently of retained continuation identity', () => {
    const schema = sessionSpawnInput.SessionSpawnNewActionInputV2Schema;
    const providerEnvironment = { selection: { pluginSpecific: ['repo', { branch: 'vendor grammar' }] } };
    const configuration = { ...cloudConfiguration, providerEnvironment };
    const cloud = { ...cloudController, configuration };
    expect(schema.parse(cloud)).toEqual(cloud);
    expect(schema.safeParse({
      ...cloud, configuration: { ...configuration, providerSessionResume: exactThread },
    }).success).toBe(false);
  });

  it('admits fresh Cloud Action birth on the selected controller without a retained identity', () => {
    const cloud = { ...cloudController, configuration: { ...cloudConfiguration, providerEnvironment: freshEnvironment } };
    const action = sessionSpawnInput.SessionSpawnNewActionInputV2Schema.parse(cloud);
    expect(sessionSpawnInput.admitSessionSpawnNewActionInputV2(action)).toEqual(cloud);
    expect(SessionSpawnNewInputV2Schema.parse(cloud)).toEqual(cloud);
    expect(sessionSpawnInput.SessionSpawnNewTargetedAuthoringInputV2Schema.parse(cloud)).toEqual(cloud);
    expect(sessionSpawnInput.SessionSpawnNewActionInputV2Schema.safeParse({
      ...cloud,
      configuration: { ...cloudConfiguration, providerSessionResume: {
        kind: 'provider_session.v1', source: 'cloud', savedEnvironmentId: 'old-environment-shape',
      } },
    }).success).toBe(false);
  });

  it('admits Cursor Cloud Start through the receiving Home without a Machine or checkout', () => {
    const schema = sessionSpawnInput.SessionSpawnNewActionInputV2Schema;
    const home = {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } },
      directory: { kind: 'managed' },
      sessionPlacement: { kind: 'home' },
      configuration: { ...cloudConfiguration, providerEnvironment: freshEnvironment },
      initialInput: { text: 'Write a short README' },
    };
    expect(sessionSpawnInput.admitSessionSpawnNewActionInputV2(schema.parse(home))).toEqual(home);
    const linked = { ...schema.parse(home),
      reviewHandover: { reviewId: 'review', roundOrdinal: 1, task: { ownerAccountId: 'owner', taskId: 'task' } } };
    expect(schema.parse(linked)).toEqual(linked);
    expect(sessionSpawnInput.SessionSpawnNewHomeActionInputV2Schema.safeParse(linked).success).toBe(false);
    expect(schema.safeParse({ ...home, executionTarget: input.executionTarget }).success).toBe(false);
    expect(schema.safeParse({ ...home, configuration: cloudConfiguration }).success).toBe(false);
    expect(schema.safeParse({ ...home, directory: input.directory }).success).toBe(false);
    expect(schema.safeParse({
      ...home, sessionPlacement: { ...home.sessionPlacement, projectFiles: { kind: 'copy_once' } },
    }).success).toBe(false);
  });

  it('requires task text after a title directive when starting a Cloud Session', () => {
    const cloud = { ...cloudController, configuration: { ...cloudConfiguration, providerEnvironment: freshEnvironment } };
    expect(sessionSpawnInput.SessionSpawnNewActionInputV2Schema.safeParse({
      ...cloud, initialInput: { text: 'TITLE: Review' },
    }).success).toBe(false);
    const action = sessionSpawnInput.SessionSpawnNewActionInputV2Schema.parse({
      ...cloud, initialInput: { text: 'TITLE: Review\nWrite a short README' },
    });
    expect(sessionSpawnInput.admitSessionSpawnNewActionInputV2(action)).toMatchObject({
      title: 'Review', initialInput: { text: 'Write a short README' },
    });
  });

  it('keeps explicit plugin environment data in a managed directory without copying Project files', () => {
    const schema = sessionSpawnInput.SessionSpawnNewActionInputV2Schema;
    const providerEnvironment = {
      selection: { repository: { repo: 'example-owner/my-repo', branch: 'feature/exact' } },
    };
    const cloud = { ...cloudController, configuration: { ...cloudConfiguration, providerEnvironment } };
    expect(sessionSpawnInput.admitSessionSpawnNewActionInputV2(schema.parse(cloud))).toEqual(cloud);
    expect(schema.safeParse({ ...cloud, directory: input.directory }).success).toBe(false);
    expect(schema.safeParse({ ...cloud, sessionPlacement: {
      ...cloudController.sessionPlacement, projectFiles: { kind: 'copy_once' },
    } }).success).toBe(false);
  });

  it('carries the default Cloud project checkout without requesting Project files', () => {
    const schema = sessionSpawnInput.SessionSpawnNewActionInputV2Schema;
    const cloud = {
      ...cloudController,
      directory: input.directory,
      configuration: { ...cloudConfiguration, providerEnvironment: {} },
    } as const;
    expect(sessionSpawnInput.admitSessionSpawnNewActionInputV2(schema.parse(cloud))).toEqual(cloud);
    expect(SessionSpawnNewInputV2Schema.parse(cloud)).toEqual(cloud);
    expect(schema.parse({ ...cloud, checkoutCreationDraft: null }).directory).toEqual(input.directory);
    expect(schema.safeParse({
      ...cloud, checkoutCreationDraft: { kind: 'git_worktree', displayName: 'feature', baseRef: 'main' },
    }).success).toBe(false);
    expect(schema.safeParse({
      ...cloud, sessionPlacement: { ...cloudController.sessionPlacement, projectFiles: { kind: 'copy_once' } },
    }).success).toBe(false);
    expect(schema.safeParse({
      ...cloud, configuration: { ...cloudConfiguration, providerEnvironment: freshEnvironment },
    }).success).toBe(false);
  });

  it('continues the exact Cloud thread only with a managed directory, no transfer and the first text', () => {
    const schema = sessionSpawnInput.SessionSpawnNewActionInputV2Schema;
    const cloud = { ...cloudController, configuration: { ...cloudConfiguration, providerSessionResume: exactThread } };
    expect(schema.parse(cloud)).toEqual(cloud);
    const refusals = [
      { directory: input.directory },
      { sessionPlacement: { kind: 'in_place', workspace: {
        v: 2, kind: 'managed', serverId: input.executionTarget.serverId, workspaceId: 'project-checkout',
        managedId: 'guest', controller: { machineId: input.executionTarget.machineId, installationId: 'install-1' },
        rootPath: '/guest/project',
      } } },
      { checkoutCreationDraft: { kind: 'git_worktree', displayName: 'feature', baseRef: 'main' } },
      { initialInput: undefined },
      { initialInput: { text: '  ' } },
      { sessionPlacement: { ...cloudController.sessionPlacement, projectFiles: { kind: 'copy_once' } } },
      { sessionPlacement: { ...cloudController.sessionPlacement, projectFilesSource: {
        target: input.executionTarget, directory: '/old-project',
      } } },
      { managedTargetPlacement: {
        managedId: 'sandbox', workspaceRoot: '/project', projectFiles: { kind: 'copy_once' },
      } },
      { sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'other', forkPoint: { type: 'latest' } } },
    ];
    for (const refusal of refusals) expect(schema.safeParse({ ...cloud, ...refusal }).success).toBe(false);

    const { source: _source, ...localResume } = exactThread;
    expect(schema.parse({ ...input, configuration: { ...cloudConfiguration, providerSessionResume: localResume } }))
      .toMatchObject({ configuration: { providerSessionResume: localResume } });
  });

  it('retains the Cloud environment in a hosted draft whose first prompt is supplied separately', () => {
    const { initialInput, ...controller } = cloudController;
    const draft = { ...controller, configuration: { ...cloudConfiguration, providerEnvironment: freshEnvironment } };
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse(draft)).toEqual(draft);
    expect(SessionSpawnNewInputV2Schema.safeParse(draft).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.parse({ ...draft, initialInput })).toEqual({ ...draft, initialInput });
  });

  it('refuses Cloud transfer before managed acquisition binds the preset controller', () => {
    const { executionTarget: _pendingTarget, ...authoring } = cloudController;
    const pending = {
      ...authoring,
      sessionPlacement: { kind: 'preset', homeId: 'server-1', presetId: 'preset-1', projectFiles: { kind: 'none' } },
      configuration: { ...cloudConfiguration, providerSessionResume: exactThread },
    };
    expect(ManagedAcquireAgentStartV1Schema.parse(pending)).toEqual(pending);
    expect(ManagedAcquireAgentStartV1Schema.safeParse({ ...pending, sessionPlacement: {
      ...pending.sessionPlacement, projectFiles: { kind: 'copy_once' },
    } }).success).toBe(false);
  });

  it('retains the literal selected POSIX folder in both spawn contracts', () => {
    const request = { ...input, directory: { kind: 'path', path: '/workspace/ project ' } };
    expect(SessionSpawnNewInputV2Schema.parse(request)).toEqual(request);
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse(request).directory)
      .toEqual(request.directory);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...request, directory: { kind: 'path', path: '   ' } }).success).toBe(false);
  });
  it('retains the exact Team model source alongside retained V1 and omitted controls', () => {
    const modelSelection = { v: 2 as const, updatedAt: 42, ref: { source: 'team_resource' as const,
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model', resourceId: 'resource-1',
      teamId: 'team-1', expectedResourceRevision: 4, deliveryMode: 'brokered' as const } };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, modelSelection }).modelSelection).toEqual(modelSelection);
    const legacy = { v: 1 as const, updatedAt: 1,
      ref: { agentTargetKey: modelSelection.ref.agentTargetKey, providerConnectionId: null, modelId: 'legacy' } };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, modelSelection: legacy }).modelSelection).toEqual(legacy);
    expect(SessionSpawnNewInputV2Schema.parse(input).modelSelection).toBeUndefined();
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, modelSelection: null }).success).toBe(false);
  });
  it.each([
    ['ordinary', sessionSpawnInput.SessionSpawnNewInputV2Schema],
    ['Action', sessionSpawnInput.SessionSpawnNewActionInputV2Schema],
    ['Voice', sessionSpawnInput.SessionSpawnNewActionVoiceInputV2Schema],
    ['server-start', sessionSpawnInput.SessionServerStartSpawnDraftV1Schema],
  ] as const)('refuses an authored Machine placement that contradicts the admitted execution target at %s admission', (_name, schema) => {
    const selected = { kind: 'machine', target: { serverId: 'server-1', machineId: 'other-machine' },
      projectFiles: { kind: 'copy_once' } };
    expect(schema.safeParse({ ...input, sessionPlacement: selected }).success).toBe(false);
    expect(schema.safeParse({ ...input,
      sessionPlacement: { ...selected, target: input.executionTarget } }).success).toBe(true);
  });
  it('keeps pending managed placement in acquire authoring and requires managed provenance at Session spawn', () => {
    const sessionPlacement = { kind: 'managed', projectFiles: { kind: 'copy_once' } };
    const { executionTarget: _pendingTarget, ...pending } = input;
    expect(ManagedAcquireAgentStartV1Schema.safeParse({ ...pending, sessionPlacement }).success).toBe(true);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, sessionPlacement }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, sessionPlacement,
      managedCreation: { homeId: 'server-1', managedId: 'managed-1' } }).success).toBe(true);
  });
  it('admits install selections without removal, app operands, updates or caller-selected planning modes', () => {
    const machineSetupPlanInput = { homeId: 'home', machineId: 'machine-1' };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, machineSetupPlanInput })).toMatchObject({ machineSetupPlanInput });
    for (const extra of [{ removeItemKeys: ['software:old'] }, { appChildren: [] }, { updates: { scope: 'all' } }, { mode: 'check' }]) {
      expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, machineSetupPlanInput: { ...machineSetupPlanInput, ...extra } }).success,
        JSON.stringify(extra)).toBe(false);
    }
  });
  it('carries negotiated commit observation through ordinary Action and requester transports without changing creation fields', () => {
    const observed = { ...input, creationKey: 'same-creation', observeSessionCommit: true };
    expect(SessionSpawnNewInputV2Schema.parse(observed)).toEqual(observed);
    const action = sessionSpawnInput.SessionSpawnNewActionInputV2Schema.parse(observed);
    expect(sessionSpawnInput.admitSessionSpawnNewActionInputV2(action)).toEqual(observed);
    expect(SessionRequesterBootstrapRpcRequestV1Schema.parse({ kind: 'requester_session_bootstrap_v1', input: observed,
      requesterBootstrap: { v: 1, disposition: 'ordinary_requester', credentials: { token: 'requester-token' } },
    }).input).toEqual(observed);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...observed, observeSessionCommit: false }).success).toBe(false);
    expect(preObservationInputSchema.parse(input)).toEqual(input);
    expect(preObservationInputSchema.safeParse(observed).success).toBe(false);
    // Server-start drafts describe birth, never the transport observer's preference.
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.safeParse(observed).success).toBe(false);
  });
  it('keeps transport observation out of the Agent authoring contract', () => {
    expect(sessionSpawnInput.SessionSpawnNewActionAgentAuthoringInputV2Schema.safeParse(input).success).toBe(true);
    expect(sessionSpawnInput.SessionSpawnNewActionAgentAuthoringInputV2Schema.safeParse({ ...input, observeSessionCommit: true }).success).toBe(false);
  });
  it('admits private authoring provenance for negotiated spawn while excluding server-visible drafts', () => {
    const authoringOrigin = { kind: 'project', accountId: 'original-account',
      workspace: { serverId: 'original-home', workspaceId: 'original-workspace', machineId: 'original-machine', rootPath: '/private/original' }, page: 'scripts' };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, authoringOrigin })).toMatchObject({ authoringOrigin });
    expect(sessionSpawnInput.SessionSpawnNewActionInputV2Schema.safeParse({ ...input, authoringOrigin }).success).toBe(true);
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.safeParse({ ...input, authoringOrigin }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, authoringOrigin: { ...authoringOrigin, extra: true } }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.parse(input)).not.toHaveProperty('authoringOrigin');
  });
  it('reserves a Discussion participant without admitting a prompt, trigger or source continuation', () => {
    const selected = { ...input, discussionParticipant: { discussionId: 'discussion-1', participantSlotId: 'slot-1' } };
    expect(SessionSpawnNewInputV2Schema.parse(selected)).toEqual(selected);
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse(selected)).toEqual(selected);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...selected, initialInput: { text: 'start now' } }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...selected, sourceContext: {
      v: 1, kind: 'session_replay', sourceSessionId: 'source', forkPoint: { type: 'latest' },
    } }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...selected, initialTriggers: [{
      target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
      trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } },
    }] }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.parse({ ...selected, initialTriggers: [] })).toMatchObject(selected);
  });
  it('retains a session tool allowlist and closed unlisted policy at ordinary and browser-safe spawn', () => {
    const policy = { allowedTools: ['mcp__wilson-intake__*', 'Read(/workspace/attachments/**)'], unlistedTools: 'deny' };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, ...policy })).toMatchObject(policy);
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse({ ...input, ...policy })).toMatchObject(policy);
    expect(SessionAuthoringValueV1Schema.shape.allowedTools.parse(policy.allowedTools)).toEqual(policy.allowedTools);
    expect(SyncedSessionAuthoringValueV2Schema.shape.unlistedTools.parse('deny')).toBe('deny');
    expect(SessionSpawnNewInputV2Schema.parse(input)).not.toHaveProperty('unlistedTools');
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, unlistedTools: 'allow' }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, allowedTools: [42] }).success).toBe(false);
  });
  it('carries exact managed birth provenance without admitting incomplete or caller-selected Session source', () => {
    const managedCreation = { homeId: 'home', managedId: 'managed',
      controller: { machineId: 'controller', installationId: 'installation' } };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, managedCreation })).toMatchObject({ managedCreation });
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, managedCreation: { ...managedCreation, controller: { machineId: 'controller' } } }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, managedCreation: { ...managedCreation, sessionId: 'claimed-session' } }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.parse(input)).not.toHaveProperty('managedCreation');
  });
  it('carries the complete qualified Session context before initialization in ordinary and browser-safe birth', () => {
    const promptStack = SessionPromptStackV1Schema.parse([
      { id: 'session.reference', ref: { kind: 'doc', serverId: 'reference-home', artifactId: 'reference' }, enabled: false, placement: 'system_append' },
      { id: 'session.instructions', ref: { kind: 'doc', serverId: 'instruction-home', artifactId: 'instructions' }, enabled: true, required: true, placement: 'system_append' },
    ]);
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, promptStack })).toMatchObject({ promptStack });
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse({ ...input, promptStack })).toMatchObject({ promptStack });
    expect(SessionSpawnNewInputV2Schema.parse(input)).not.toHaveProperty('promptStack');
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, promptStack: [...promptStack, promptStack[0]] }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, promptStack: [{ ...promptStack[1], ref: { ...promptStack[1]!.ref, markdown: 'hidden inline instructions' } }] }).success).toBe(false);
  });
  it('keeps requester sign-in material in the closed private transport envelope only', () => {
    const privateSchema = SessionRequesterBootstrapRpcRequestV1Schema;
    const credentials = { token: 'requester-token' };
    const requesterBootstrap = { v: 1, disposition: 'ordinary_requester', sessionId: 'prepared-session', sessionCreationDisposition: 'rejoined', credentials };
    const envelope = { kind: 'requester_session_bootstrap_v1', input, requesterBootstrap };
    expect(privateSchema.safeParse(envelope).success).toBe(true);
    expect(privateSchema.safeParse({ ...envelope, requesterBootstrap: { v: 1, disposition: 'ordinary_requester', credentials } }).success).toBe(true);
    expect(privateSchema.safeParse({ ...envelope, requesterBootstrap: { v: 1, disposition: 'ordinary_requester', sessionId: 'partial-preparation', credentials } }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, requesterBootstrap }).success).toBe(false);
    expect(privateSchema.safeParse({ ...envelope, accountId: 'author-selected-account' }).success).toBe(false);
    expect(privateSchema.safeParse({ ...envelope, requesterBootstrap: { ...requesterBootstrap, machineId: 'other' } }).success).toBe(false);
    expect(privateSchema.safeParse({ ...envelope, requesterBootstrap: { ...requesterBootstrap,
      credentials: { token: 'requester-token', secret: 'invalid-key' } } }).success).toBe(false);
  });
  it('admits strict Bot creation facts through ordinary and browser-safe spawn', () => {
    const identity = { bot: { kind: 'bot' }, createdAsBot: true };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, identity })).toMatchObject({ identity });
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse({ ...input, identity }))
      .toMatchObject({ identity });
    expect(SessionSpawnNewInputV2Schema.parse(input)).not.toHaveProperty('identity');
    for (const invalidIdentity of [
      { ...identity, avatarId: 'override' },
      { bot: { kind: 'bot', name: 'private' }, createdAsBot: true },
      { ...identity, createdAsBot: false },
    ]) {
      expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, identity: invalidIdentity }).success).toBe(false);
    }
  });
  it('carries a creation memory choice without accepting nonboolean values', () => {
    for (const memoryEnabled of [true, false]) {
      expect(SessionSpawnNewInputV2Schema.parse({ ...input, memoryEnabled }).memoryEnabled).toBe(memoryEnabled);
      expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse({ ...input, memoryEnabled }).memoryEnabled)
        .toBe(memoryEnabled);
    }
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, memoryEnabled: 'true' }).success).toBe(false);
  });
  it('admits creation-scoped triggers without caller-selected Session identities', () => {
    const initialTriggers = [{ target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
      trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } } }];
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, initialTriggers }).initialTriggers).toEqual(initialTriggers);
    expect(SessionAuthoringValueV1Schema.shape.initialTriggers.parse(initialTriggers)).toEqual(initialTriggers);
    expect(SyncedSessionAuthoringValueV2Schema.shape.initialTriggers.parse(initialTriggers)).toEqual(initialTriggers);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, initialTriggers: [{ ...initialTriggers[0], sessionId: 'other' }] }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, initialTriggers: [{ ...initialTriggers[0],
      trigger: { ...initialTriggers[0]!.trigger, sourceSessionId: 'other' } }] }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, initialTriggers: [{ ...initialTriggers[0],
      trigger: { ...initialTriggers[0]!.trigger, policy: { kind: 'currentTurn', sourceTurnId: 'turn' } } }] }).success).toBe(false);
  });
  it('admits a run lifecycle trigger when creating a Session', () => {
    const initialTriggers = [{
      target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
      trigger: { kind: 'runLifecycle', enabled: true, source: { kind: 'workflow_run', runId: 'run-1' }, condition: 'terminal' },
    }];
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, initialTriggers }).initialTriggers).toEqual(initialTriggers);
  });

  it('requires an explicit directory intent and excludes checkout creation from managed sessions', () => {
    expect(SessionSpawnNewInputV2Schema.parse(input).directory).toEqual(input.directory);
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, directory: { kind: 'managed' } }).directory)
      .toEqual({ kind: 'managed' });
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, directory: '/workspace/project' }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, directory: { kind: 'managed', path: '/fake' } }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      directory: { kind: 'managed' },
      checkoutCreationDraft: { kind: 'git_worktree', displayName: 'feature', baseRef: 'main', branchMode: 'new' },
    }).success).toBe(false);
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.safeParse({
      ...input,
      directory: { kind: 'managed' },
      checkoutCreationDraft: { kind: 'git_worktree', displayName: 'feature', baseRef: 'main', branchMode: 'new' },
    }).success).toBe(false);
  });
  it('carries the strict lead relation in ordinary and browser-safe creation without implying access', () => {
    const manager = { sessionId: 'lead' };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, manager }).manager).toEqual(manager);
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse({ ...input, manager }).manager)
      .toEqual(manager);
    expect(SessionSpawnNewInputV2Schema.parse(input)).not.toHaveProperty('manager');
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input, manager: { ...manager, accessLevel: 'edit' },
    }).success).toBe(false);
  });

  it('accepts a Team-resource Connected Service binding at the Machine spawn boundary', () => {
    expect(SessionSpawnNewInputV2Schema.parse({
      ...input,
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          'happier.connected-accounts.test/service': {
            source: 'team_resource',
            deliveryMode: 'brokered',
            resourceId: 'resource-1',
          },
        },
      },
    }).connectedServices).toMatchObject({ v: 2 });
  });

  it('carries explicit Team context independently of an empty access draft', () => {
    const parsed = SessionSpawnNewInputV2Schema.parse({
      ...input, primaryTeamId: 'team', initialAccess: { grants: [] },
    });
    expect(parsed.primaryTeamId).toBe('team');
    expect(parsed.initialAccess).toEqual({ grants: [] });
    expect(SessionSpawnNewInputV2Schema.safeParse({ ...input, primaryTeamId: '' }).success).toBe(false);
  });
  it('carries every distinct Team credential slot atomically while preserving omission compatibility', () => {
    const providerBinding = {
      v: 1,
      slot: { kind: 'provider_model' },
      resourceId: 'resource-1',
      expectedResourceRevision: 0,
      deliveryMode: 'brokered',
    } as const;
    const purposeBinding = {
      v: 1,
      slot: {
        kind: 'connected_service_purpose',
        purpose: {
          consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
          purpose: 'repository_api',
        },
      },
      resourceId: 'resource-2',
      expectedResourceRevision: 3,
      deliveryMode: 'direct',
    } as const;
    const teamCredentialBindings = [providerBinding, purposeBinding];
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, teamCredentialBindings }).teamCredentialBindings)
      .toEqual(teamCredentialBindings);
    expect(SessionSpawnNewInputV2Schema.parse(input)).not.toHaveProperty('teamCredentialBindings');
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      teamCredentialBindings: [purposeBinding, purposeBinding],
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      teamCredentialBindings: [{ ...providerBinding, unexpected: true }],
    }).success)
      .toBe(false);
  });
  it('preserves strict subject-keyed initial access through ordinary and browser-safe spawn', () => {
    const initialAccess = { grants: [
      { subject: { kind: 'account', accountId: 'reader' }, accessLevel: 'view', canApprovePermissions: false },
      { subject: { kind: 'team', teamId: 'team' }, accessLevel: 'edit', canApprovePermissions: true },
      { subject: { kind: 'group', teamId: 'team', groupId: 'group' }, accessLevel: 'admin', canApprovePermissions: false },
    ] };
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, initialAccess }).initialAccess).toEqual(initialAccess);
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.parse({ ...input, initialAccess }).initialAccess)
      .toEqual(initialAccess);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input, initialAccess: { grants: [...initialAccess.grants, initialAccess.grants[0]] },
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input, initialAccess: { grants: [{ ...initialAccess.grants[1], requiredByTeamPolicy: true }] },
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      initialAccess: {
        grants: [{
          ...initialAccess.grants[0],
          accountEnvelopeInput: { v: 1, encryptedDataKey: Buffer.alloc(105).toString('base64') },
        }],
      },
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input, initialAccess: { grants: [], responsibleAccountId: 'reader' },
    }).success).toBe(false);
  });

  it('accepts only the strict informational placement origin', () => {
    const placementOrigin = {
      kind: 'machine_pool',
      poolId: '11111111-1111-4111-8111-111111111111',
    } as const;
    expect(SessionSpawnNewInputV2Schema.parse({ ...input, placementOrigin }).placementOrigin)
      .toEqual(placementOrigin);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      placementOrigin: { ...placementOrigin, name: 'Private Pool' },
    }).success).toBe(false);
  });

  it('admits one structured initial input atomically and rejects the retired text-only field', () => {
    const initialInput = {
      text: 'Review the selected pull request.',
      attachments: [{
        attachmentLocalId: 'entry',
        value: {
          key: 'github:pull:42',
          value: { sourceId: 'github', entryId: '42' },
          presentation: { label: 'PR #42' },
        },
      }],
    } as const;

    expect(SessionSpawnNewInputV2Schema.parse({ ...input, initialInput }).initialInput)
      .toEqual(initialInput);
    const withTitle = sessionSpawnInput.SessionSpawnNewActionInputV2Schema.parse({
      ...input, initialInput: { ...initialInput, text: 'TITLE: Pull request review' },
    });
    expect(sessionSpawnInput.admitSessionSpawnNewActionInputV2(withTitle)).toMatchObject({
      title: 'Pull request review',
      initialInput: { text: '', attachments: initialInput.attachments },
    });
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      initialMessage: initialInput.text,
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      initialInput: { text: '' },
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      initialInput: { text: '', attachments: initialInput.attachments },
    }).success).toBe(true);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      initialInput: { attachments: initialInput.attachments },
    }).success).toBe(true);
  });

  it('carries typed Composer references in the first input without an arbitrary metadata bag', () => {
    const structuredInput = {
      v: 1,
      mentions: [{ kind: 'partner.reference', ref: 'partner:issue-42', token: '@issue', label: 'Issue #42' }],
    } as const;
    expect(SessionSpawnNewInputV2Schema.parse({
      ...input,
      initialInput: { text: 'Check @issue', structuredInput },
    }).initialInput).toEqual({ text: 'Check @issue', structuredInput });
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      initialInput: { text: 'Check @issue', meta: { arbitrary: true } },
    }).success).toBe(false);
  });

  it('accepts a contentless semantic Composer attachment as the whole first turn', () => {
    const attachment = {
      v: 1,
      instanceId: 'issue-42',
      attachment: { pluginId: 'acme.issues', localId: 'issue' },
      key: '42',
      value: { issueId: 42 },
      presentation: { label: 'Issue #42', typeLabel: 'Issue' },
    } as const;
    expect(SessionSpawnNewInputV2Schema.parse({
      ...input,
      initialInput: { structuredInput: { v: 1, composerAttachments: [attachment] } },
    }).initialInput).toEqual({ structuredInput: { v: 1, composerAttachments: [attachment] } });
  });

  it('publishes the one bounded checkout authoring draft used by spawn', () => {
    expect('SessionAuthoringCheckoutCreationDraftV1Schema' in sessionSpawnInput).toBe(true);
    expect(sessionSpawnInput.SessionAuthoringCheckoutCreationDraftV1Schema)
      .toBe(canonicalCheckoutCreationDraftSchema);

    const checkoutCreationDraft = {
      kind: 'git_worktree',
      displayName: 'feature/session-create',
      baseRef: 'main',
      branchMode: 'new',
    } as const;
    expect(SessionSpawnNewInputV2Schema.parse({
      ...input,
      checkoutCreationDraft,
    }).checkoutCreationDraft).toEqual(checkoutCreationDraft);
    expect(sessionSpawnInput.SessionAuthoringCheckoutCreationDraftV1Schema.safeParse({
      ...checkoutCreationDraft,
      unexpected: true,
    }).success).toBe(false);
  });

  it('carries raw launch environment on the direct-to-daemon V2 input but never into the server-start draft', () => {
    const environmentVariables = { TOKEN: 'secret-value' } as const;
    expect(SessionSpawnNewInputV2Schema.parse({
      ...input,
      environmentVariables,
    }).environmentVariables).toEqual(environmentVariables);
    expect(sessionSpawnInput.SessionServerStartSpawnDraftV1Schema.safeParse({
      ...input,
      creationKey: undefined,
      initialInput: undefined,
      environmentVariables,
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      environmentVariables: { '': 'unnamed' },
    }).success).toBe(false);
  });

  it('accepts a value-free one-launch Saved Secret reference overlay', () => {
    const secretReferenceOverlay = {
      v: 1,
      bindings: {
        API_KEY: {
          ref: 'happier:shared-secret:v1:resource_1',
          revision: 3,
        },
      },
    } as const;
    expect(SessionSpawnNewInputV2Schema.parse({
      ...input,
      profileId: 'profile-1',
      secretReferenceOverlay,
    }).secretReferenceOverlay).toEqual(secretReferenceOverlay);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      profileId: 'profile-1',
      secretReferenceOverlay: {
        v: 1,
        bindings: { API_KEY: { value: 'plaintext-is-not-a-reference' } },
      },
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      profileId: 'profile-1',
      secretReferenceOverlay: {
        v: 1,
        bindings: { API_KEY: { ref: 'happier:shared-secret:v1:resource_1' } },
      },
    }).success).toBe(false);
  });

  it('accepts only canonical permission intents at the public V2 boundary', () => {
    for (const permissionMode of ['default', 'read-only', 'safe-yolo', 'yolo', 'plan']) {
      expect(SessionSpawnNewInputV2Schema.safeParse({
        ...input,
        permissionMode,
      }).success, permissionMode).toBe(true);
    }

    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      permissionMode: 'read_only',
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      permissionMode: 'surprise-me',
    }).success).toBe(false);
  });

  it('rejects opaque terminal and checkout fields at the public Session-create ingress', () => {
    expect(SessionSpawnNewInputV2Schema.parse(input)).toEqual(input);

    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      terminal: {
        mode: 'tmux',
        unrecognizedTerminalSecret: 'must-not-persist',
      },
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: 'happier',
          unrecognizedTmuxSecret: 'must-not-persist',
        },
      },
    }).success).toBe(false);
    // `target` belongs to post-spawn terminal attachment metadata. It used to
    // survive authoring passthrough, then be stripped by the daemon's spawn
    // contract without affecting a new Session.
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: 'happier',
          target: 'existing-session:window',
        },
      },
    }).success).toBe(false);
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      checkoutCreationDraft: {
        kind: 'git_worktree',
        displayName: 'feature/session-create',
        baseRef: 'main',
        unrecognizedCheckoutSecret: 'must-not-persist',
      },
    }).success).toBe(false);
  });

  it('admits a Herdr-hosted Session through the existing terminal authoring field', () => {
    const parsed = SessionSpawnNewInputV2Schema.parse({
      ...input,
      terminal: { mode: 'herdr', herdr: { sessionName: 'default' } },
    });
    expect(parsed.terminal).toEqual({ mode: 'herdr', herdr: { sessionName: 'default' } });
    expect(SessionSpawnNewInputV2Schema.safeParse({
      ...input,
      terminal: { mode: 'herdr', herdr: { socketPath: '/private/socket' } },
    }).success).toBe(false);
  });
});
