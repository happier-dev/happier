import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { createAccountRoleActionExecutorV1 } from '../../prompts/roles/accountRoleActions.js';
import { createProfileOperations } from '../../profiles/profileOperations.js';
import { createProfileActionExecuteV1 } from '../../profiles/profileActionsV1.js';
import type { ProfileRecordV1 } from '../../profiles/profileRecordV1.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { ACTION_IDS } from '../../actions/actionIds.js';
import { PET_IMPORT_ACTION_ID_V1 } from '../../actions/actionIdsPetsV1.js';
import { PET_PACKAGE_FORMAT_CODEX_ATLAS_V1 } from '../../pets/constants.js';
import { describe, expect, it } from 'vitest';
import { createAccountWorkflowTriggerActions } from '../../actions/executor/workflowTriggerAccountHost.js';
import { applyBotMemoryUpkeepDefaultV1 } from '../../workflows/builtins/examples.js';
import type { SessionInitialTriggerAdmissionV1 } from '../../sessions/creation/sessionInitialTriggerAdmissionV1.js';
import { createActionExecutor } from '../../actions/actionExecutor.js';
import { createActionAutomationPortV1 } from '../../actions/executor/actionAutomationAdmission.js';
import { createWorkBoardArtifactBoundary } from '../../boards/workBoardArtifactV1.testkit.js';
import { createPromptDocInLibrary, type PromptLibraryArtifactStore, type PromptLibraryStoredArtifact } from '../../prompts/library/promptLibraryActionOperations.js';
import { writeSessionContextIntentV1ToMetadata } from '../../sessions/context/sessionContextV1.js';
import { createBotTemplateActionExecuteV1 } from './botTemplateOperations.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../../actions/executor/types.js';
import { projectBotTemplateArtifactHeaderV1, type BotTemplateReleaseV1 } from './botTemplateV1.js';
import { createSkillActionExecuteV1 } from '../../prompts/library/skills/skillActionOperations.js';
import type { SkillRulesActionPortV1 } from '../../prompts/library/skillRulesActionsV1.js';
import { setSessionCapabilityV1 } from '../../actions/executor/sessionCapabilities.js';
import { artifactSavedByFromActionContextV1 } from '../../artifacts/artifactBinaryV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readSessionCapabilitySelectionFromMetadataV1, writeSessionCapabilitySelectionToMetadataV1 } from '../../reach/sessionCapabilityMetadataV1.js';
import { ActionsSettingsV1Schema } from '../../actions/actionSettings.js';
import { computeActionInputApprovalDigestV1 } from '../../actions/decisionAuthority.js';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../../approvals/approvalRequestTransition.js';
import { isApprovalRequiredByActionsSettings } from '../../actions/actionApprovalPolicy.js';
import { createMcpServerActionExecuteV1 } from '../../mcp/servers/serverActionsV1.js';
import { commitMcpServerCatalogMutationV1, loadMcpServerCatalogV1 } from '../../mcp/servers/serverCatalogV1.js';
import type { McpServerCatalogV1 } from '../../mcp/servers/serverRowsV1.js';
import type { SessionBotFaceV1 } from '../../sessions/identity/sessionBotFaceV1.js';
import { ActionOperationGetV1ResponseSchema } from '../../actions/operations/v1.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../../auth/apiTokenGrant.js';
import { buildRoleArtifactHeaderV1, type RoleArtifactV1 } from '../../prompts/roles/roleArtifactV1.js';
import { BUILT_IN_ROLES_V1 } from '../../prompts/roles/builtInRolesV1.js';
import { projectSessionSpawnStartV1 } from '../../sessions/creation/projectSessionSpawnStartV1.js';
import { buildManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';
import { projectManagedAgentStartActionInputV1 } from '../../machines/managed/agentStartV1.js';

const releaseId = '84a6bc9c-0418-44f6-a593-8a751bde13e0';
const baseId = '7e23f798-230a-42f3-931f-e38b20736333';
const sessionId = 'cm00000000000000000000001';
const release: BotTemplateReleaseV1 = { v: 1, version: '1.0.0', changelog: '', releasedAtMs: 1,
  content: { v: 1, identity: { name: 'Helper', description: 'Reusable helper' }, startsAs: {
    preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'authors-preset', name: 'Helper setup', createdAt: 1, updatedAt: 1 }),
    role: { name: 'Helper role', instructions: [{ kind: 'inline', id: 'intro', scope: 'session', text: 'Help with work.' }],
      runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true },
    skills: [],
  }, memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] }, firstTask: 'Review my change' } };

function fixture(carried = false, operations = false, observeCommit = false, failSkillWrite = false, setup = false, report = false, awaiting = false,
  executionContext: Partial<ActionExecutorContext> = {},
  copy?: { catalog: { value: McpServerCatalogV1; revision: number }; baseId: string; sessionId: string },
  softwareAuthorizationUnavailable = false,
  softwareBoundary: Pick<ActionExecutorDeps, 'machineSetupApply' | 'actionOperationAction' | 'presentUserActionConfirmation' | 'clientActionExecute' | 'profileActionExecute' | 'readSessionStartAgentRouting' | 'prepareSessionSpawnNewInput' | 'resolveAgentStartContext'> = {}, authored?: { content: unknown; memoryUpkeepEnabled: boolean }) {
  const instanceBaseId = copy?.baseId ?? baseId;
  const instanceSessionId = copy?.sessionId ?? sessionId;
  let selectedRelease: BotTemplateReleaseV1 = carried ? { ...release, content: { ...release.content,
    memoryRules: [{ key: 'style', text: 'Prefer small changes.' }],
    startsAs: { ...release.content.startsAs, skills: [{ key: 'guide', title: 'Guide', bundleSchemaId: 'skills.skill_md_v1', entries: [
      { path: 'SKILL.md', contentBase64: 'LS0tCm5hbWU6IGd1aWRlCmRlc2NyaXB0aW9uOiBndWlkZQotLS0KSGVscC4=', contentKind: 'utf8' },
      { path: 'images/example.bin', contentBase64: 'AAH//g==', contentKind: 'binary', unixMode: 0o755 },
    ] }] },
  } } : release;
  if (setup) selectedRelease = { ...selectedRelease, content: { ...selectedRelease.content, needs: {
    software: [{ key: 'git', requirement: 'required', name: 'Git', purpose: 'Review changes', skipConsequence: '', recipe: { pluginId: 'test.tools', recipeId: 'git', revision: '1' } }],
    connectedAccounts: [{ key: 'github', requirement: 'required', name: 'GitHub', purpose: 'Read pull requests', skipConsequence: '', serviceId: 'github' }],
    mcpServers: [{ key: 'docs', requirement: 'required', name: 'Docs', purpose: 'Read documentation', skipConsequence: '', definition: {
      name: 'docs', transport: 'http', env: {}, remote: { url: { baseUrl: { kind: 'literal', value: 'https://example.com/mcp' }, query: [] }, headers: { Authorization: { kind: 'input', key: 'token' } } },
      inputs: [{ key: 'token', label: 'Token', purpose: 'Authenticate', secret: true, required: true }],
    } }],
  } } };
  selectedRelease = { ...selectedRelease, content: { ...selectedRelease.content, ...readRecord(authored?.content) } };
  // Session and Artifact persistence, plus actual process launch, are the only boundaries here.
  const boundary = createWorkBoardArtifactBoundary();
  const envelope = { v: 1 as const, state: 'released' as const, release: selectedRelease };
  boundary.rows.set(releaseId, { artifactId: releaseId, header: projectBotTemplateArtifactHeaderV1(envelope),
    body: JSON.stringify(envelope), revision: { headerVersion: 1, bodyVersion: 1 }, access: 'view', shared: true });
  const localArtifacts = boundary.forAccount('recipient');
  const roleArtifactId = 'c5dbb2a7-6d3e-4e8d-a6bf-165ca6a3d8d1';
  let installedRoleId: string | null = null;
  const presetRows = new Map<string, { record: ProfileRecordV1; revision: number }>();
  const removedPresetRevisions = new Map<string, number>();
  const docs = new Map<string, PromptLibraryStoredArtifact>();
  const createdFrom = new Map<string, string>();
  let factCount = 0;
  let metadata: Record<string, unknown> = {};
  let revision = 0;
  let births = 0;
  let launches = 0;
  let refuseNextBirth = false;
  let losePresetAnswer = false;
  let spawnContext: ActionExecutorContext | undefined;
  let birthInput: unknown;
  let admittedWorkflows: SessionInitialTriggerAdmissionV1[] = [];
  let onboarding: unknown;
  let preparedFirstInput: unknown;
  const catalogState = copy?.catalog ?? { value: { v: 1 as const, servers: [], bindings: [] } satisfies McpServerCatalogV1, revision: 0 };
  const events: string[] = [];
  const confirmations: Parameters<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>[0][] = [];
  const machineSetupPlan: NonNullable<ActionExecutorDeps['machineSetupPlan']> = async ({ input }) => {
    if (softwareAuthorizationUnavailable) return { ok: false, errorCode: 'software_setup_transport_unavailable', error: 'Setup Plan transport unavailable' };
    events.push('software-plan');
    const source = { kind: 'direct' as const, setup: { items: [{ kind: 'softwareRecipe' as const,
      selection: { ref: { pluginId: 'test.tools', recipeId: 'git', revision: '1' }, inputs: {} } }] } };
    return { desiredRevision: 0, sources: input.sources ?? [source], exclusions: [], support: [], recipePlans: [] };
  };
  let approval: ApprovalRequest | null = null;
  const store: PromptLibraryArtifactStore = {
    read: async id => docs.get(id) ?? null,
    create: async input => {
      if (input.creationSource !== undefined) {
        const known = createdFrom.get(input.creationSource);
        const row = known === undefined ? undefined : docs.get(known);
        // As at the Home: the same creation again answers with the row it made.
        if (row) return { artifactId: row.id, revision: row.revision!, acknowledgedBody: row.body };
      }
      if (failSkillWrite && input.header.kind === 'prompt_bundle.v2') {
        failSkillWrite = false;
        throw createActionExecuteFailureError({ ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' });
      }
      const artifactId = `doc-${docs.size + 1}`;
      if (input.creationSource !== undefined) createdFrom.set(input.creationSource, artifactId);
      docs.set(artifactId, { id: artifactId, header: input.header, body: input.body,
        ...(input.savedBy ? { savedBy: input.savedBy } : {}), owned: true, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 } });
      events.push(docs.size === 1 ? 'instructions-created' : 'content-created');
      return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, acknowledgedBody: input.body };
    },
    update: async ({ artifactId, header, body }) => {
      const row = docs.get(artifactId)!;
      const revision = { headerVersion: row.revision!.headerVersion + 1, bodyVersion: row.revision!.bodyVersion + 1 };
      docs.set(artifactId, { ...row, header, body, revision });
      events.push('content-updated');
      return { revision };
    },
  };
  const skillRules: SkillRulesActionPortV1 = { serverId: 'home', assertCurrent: () => {},
    ruleWriteContext: () => ({ nowMs: 1, newId: () => 'rule' }), listSkills: async () => [],
    readCatalog: async () => ({ catalog: { status: 'ready', rows: [{ record: { key: 'skill-rules', value: { v: 1, rules: [] } }, revision: 1 }], tombstones: [], diagnostics: [] } }),
    writeRecord: async () => { throw new Error('Template skill must never acquire global reach'); },
  };
  const execute = createBotTemplateActionExecuteV1({ artifacts: boundary.forAccount('recipient'),
    randomId: () => instanceBaseId, readDraftSource: async () => ({ draftRef: null, metadata: {} }), writeSourceDraftRef: async () => {}, grant: async () => {},
    recipient: {
      readSession: async () => ({ metadata, revision }),
      writeInstance: async (_ref, instance) => { metadata = { ...metadata, work: { ...metadata.work as object, templateInstance: instance } }; revision++; events.push('instance-written'); },
      ...(report ? { reportAcceptedVersion: async (input: { artifactId: string; copyId: string; acceptedVersion: string }) => {
        expect(input).toEqual({ artifactId: releaseId, copyId: instanceSessionId, acceptedVersion: '1.0.0' });
        events.push('reported'); throw new Error('Author status transport unavailable');
      } } : {}),
    },
  });
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const executor = createActionExecutor({ botTemplateAction: execute,
    readSessionStartAgentRouting: key => key === agentTargetKey ? { target: agentTarget, key: agentTargetKey } : undefined,
    roleActionExecute: createAccountRoleActionExecutorV1({
      generateId: () => roleArtifactId,
      artifactStore: {
        ...boundary.transport,
        read: localArtifacts.read,
        list: async () => ({ items: [] }),
        create: async input => {
          if (boundary.rows.has(input.artifactId)) throw Object.assign(new Error('Artifact already exists'), { code: 'conflict' });
          const created = await localArtifacts.create(input);
          installedRoleId = created.artifactId;
          events.push('role-created');
          return { artifactId: created.artifactId, revision: created.revision };
        },
      },
    }),
    profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
      readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'active', controlRevision: 1,
        control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory: [] } },
        records: [...presetRows.values()], diagnostics: [], referenceGuardRevision: 0 }),
      agentIds: ['claude'],
      writeRecord: async ({ record, expectedRevision }) => {
        if (expectedRevision !== 'absent' || presetRows.has(record.id)) throw new Error('Unexpected Preset overwrite');
        const deletedRevision = removedPresetRevisions.get(record.id);
        if (deletedRevision !== undefined) return { status: 'conflict', id: record.id, revision: deletedRevision };
        presetRows.set(record.id, { record, revision: 1 });
        events.push('preset-created');
        if (losePresetAnswer) { losePresetAnswer = false; throw new Error('The answer was lost'); }
        return { status: 'updated', id: record.id, revision: 1 };
      },
      deleteRecord: async ({ id, expectedRevision }) => {
        const row = presetRows.get(id);
        if (!row || row.revision !== expectedRevision) throw new Error('Unexpected Preset delete');
        presetRows.delete(id);
        removedPresetRevisions.set(id, row.revision + 1);
        return { status: 'updated', id, revision: row.revision + 1 };
      },
    }) }),
    actionAutomations: createActionAutomationPortV1({
      accountId: 'recipient',
      seed: async () => ({ v: 1, rows: [] }),
      settle: async () => {},
    }),
    mcpServerAction: createMcpServerActionExecuteV1({
      readCatalog: () => loadMcpServerCatalogV1({ mode: 'plain', material: null, readRow: async () => ({ status: 'present', revision: catalogState.revision, content: { t: 'plain', v: catalogState.value } }) }),
      mutate: (change, expectedRevision) => commitMcpServerCatalogMutationV1({ catalog: catalogState.value, revision: catalogState.revision, change, scope: null,
        writeCatalog: async candidate => { if (candidate.expectedRevision !== catalogState.revision || expectedRevision !== catalogState.revision) return { status: 'conflict', revision: catalogState.revision };
          catalogState.value = candidate.catalog; return { status: 'updated', revision: ++catalogState.revision, cursor: catalogState.revision }; } }),
      machine: async () => { throw new Error('Template MCP import never starts code'); },
    }),
    sessionCapabilities: {
      readSession: async () => ({ metadata, sessionRunning: false, agent: { vendorResume: 'supported', skillsLiveReload: 'supported' }, launchRestart: 'automatic' }),
      resolveItem: async ({ id }) => id,
      writeMetadata: async ({ update }) => { metadata = readRecord(update(metadata)); revision++; return 'updated'; },
    },
    isApprovalExecutionOriginCurrent: async () => true,
    approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'copy-approval' }; },
    approvalsGet: async () => approval && structuredClone(approval),
    approvalsUpdate: async ({ request, expectedStatus }) => {
      if (!approval) throw new Error('Missing copy approval');
      const next = ApprovalRequestV2Schema.parse(request);
      const transition = decideApprovalRequestTransition(approval, next, { expectedStatus });
      if (!transition.ok) return transition;
      approval = next;
      return { ok: true };
    },
    ...(operations ? { runActionOperation: async (request: Parameters<NonNullable<import('../../actions/executor/types.js').ActionExecutorDeps['runActionOperation']>>[0]) => {
      events.push(`operation:${request.actionId}`); return request.execute(request.context);
    } } : {}),
    prepareBotTemplateInstantiation: request => execute.prepareInstantiation(request),
    machineSetupPlan,
    machineSetupApply: async () => { events.push('software-apply'); return { operationId: 'install-git' }; },
    actionOperationAction: async () => {
      events.push('software-completed');
      return ActionOperationGetV1ResponseSchema.parse({ kind: 'found', operation: {
        version: 1, operationId: 'install-git', revision: 2, actionId: 'machines.setup.apply', state: 'succeeded',
        scope: { accountId: 'recipient', machineId: 'machine' }, title: 'Install Git', createdAt: 1, startedAt: 1,
        settledAt: 2, cancellation: 'supported',
      } });
    },
    ...softwareBoundary,
    // Native review is a UI boundary; keep policy, preparation and replay real.
    presentUserActionConfirmation: async request => {
      confirmations.push(request);
      return softwareBoundary.presentUserActionConfirmation ? softwareBoundary.presentUserActionConfirmation(request) : true;
    },
    promptDocCreate: input => createPromptDocInLibrary({ store, request: input }),
    memoryLibrary: { serverId: 'home', store, randomId: () => `seed-fact-${++factCount}`,
      readSession: async () => ({ metadata, revision }),
      readExposure: async artifactId => ({ grants: { artifactId, ownerAccountId: 'recipient', access: 'owner', grants: [] }, publicShares: { publicShares: [] } }),
    },
    skillActionExecute: ({ actionId, input, context }) => createSkillActionExecuteV1({ store, skillRules,
      randomId: () => 'rule', savedBy: artifactSavedByFromActionContextV1(context),
      includeInSession: (sid, id) => setSessionCapabilityV1({ request: { sessionId: sid, kind: 'skill', id, state: 'on' }, context,
        port: { readSession: async () => ({ metadata, sessionRunning: false,
          agent: { vendorResume: 'supported', skillsLiveReload: 'supported' }, launchRestart: 'automatic' }),
          resolveItem: async () => id, writeMetadata: async ({ update }) => {
            metadata = readRecord(update(metadata)); revision++; return 'updated';
          } } }),
    })(actionId, input, { surface: context.surface ?? null, invocationServices: context.invocationServices }, context.signal),
    sessionStateFieldSet: async write => { if (write.fieldId !== 'intent.context') throw new Error('Unexpected field');
      if (write.expectedMetadataRevision !== undefined && write.expectedMetadataRevision !== revision) {
        return { ok: false, errorCode: 'revision_conflict', error: 'revision_conflict' };
      }
      metadata = writeSessionContextIntentV1ToMetadata(metadata, write.value); revision++; events.push('instructions-attached'); return { ok: true, version: revision }; },
    sessionSpawnNew: async (input, continuation) => {
      spawnContext = input.context;
      birthInput = input;
      onboarding = continuation?.hostOnboarding;
      preparedFirstInput = continuation?.preparedFirstInput;
      if (refuseNextBirth) {
        refuseNextBirth = false;
        return { type: 'error', code: 'permission_denied', retryable: false, effectAttempted: false };
      }
      if (setup) {
        expect(continuation?.machineSetup).toBeUndefined();
        expect(continuation?.machineSetupPlanInput).toBeUndefined();
        expect(input.connectedServices).toMatchObject({ v: 2, bindingsByServiceId: {
          'happier.scm.forge.github/github-account': { source: 'connected', profileId: 'recipient-profile' },
        } });
      }
      const disposition = births ? 'rejoined' as const : 'created' as const;
      if (!births) {
        if (authored && input.initialTriggers?.length) {
          let nextId = 0;
          const noEarlyWrite = async (): Promise<never> => { throw new Error('Workflow admission must commit with birth'); };
          const workflows = createAccountWorkflowTriggerActions({
            resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
            randomBytes: length => new Uint8Array(length).fill(3), newId: () => `initial-${++nextId}`,
            resolveWorkflow: noEarlyWrite,
            automations: { list: noEarlyWrite, listDetails: noEarlyWrite, get: noEarlyWrite, create: noEarlyWrite,
              reconcile: noEarlyWrite, delete: noEarlyWrite },
          });
          admittedWorkflows = await workflows.prepareSessionInitialTriggers({
            initialTriggers: applyBotMemoryUpkeepDefaultV1(input.initialTriggers, authored.memoryUpkeepEnabled),
            project: { machineId: 'machine', directory: '/repo' }, preparedFinalSessionId: instanceSessionId,
            caller: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'portable-home' },
          });
        }
        births++;
        metadata = { bot: input.identity?.bot, createdAsBot: input.identity?.createdAsBot,
          ...(input.identity?.botFace ? { botFace: input.identity.botFace } : {}), summary: { text: input.title },
          ...(input.admittedInput?.promptStack ? { work: { promptStack: input.admittedInput.promptStack } } : {}) };
        if (input.admittedInput?.capabilitySelection) metadata = writeSessionCapabilitySelectionToMetadataV1(
          metadata, input.admittedInput.capabilitySelection, { sessionActive: false });
        events.push('birth');
      }
      await continuation?.beforeLaunch({ sessionId: instanceSessionId, disposition, metadataRevision: revision });
      expect(metadata).toMatchObject({ bot: { kind: 'bot' }, createdAsBot: true,
        work: { templateInstance: { v: 1, acceptedVersion: '1.0.0', acceptedBase: { serverId: 'home', artifactId: instanceBaseId } } } });
      if (continuation?.hostOnboarding) expect(continuation.hostOnboarding).toEqual({ botName: input.title, templateName: 'Helper', templateVersion: '1.0.0', firstTask: 'Review my change' });
      expect(input.permissionMode).toBe(actionInput.creation.permissionMode);
      if (observeCommit) expect(input.observeSessionCommit).toBeUndefined();
      if (!awaiting) { launches++; events.push('launch'); }
      return { type: 'success', disposition, sessionId: instanceSessionId, executionTarget: input.executionTarget,
        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: awaiting ? { status: 'accepted', localId: 'host-onboarding' } : { status: 'notRequested' } };
    },
  }, { confirmUiDefault: true });
  const actionInput = { source: { kind: 'artifact', serverId: 'home', artifactId: releaseId }, expectedVersion: '1.0.0',
    ...(setup ? { setup: { software: [{ key: 'git', selection: { action: 'install', inputs: {} } }],
      accounts: [{ key: 'github', selection: { action: 'connect', binding: { source: 'connected', selection: 'profile', profileId: 'recipient-profile' } } }],
      mcpServers: [{ key: 'docs', selection: { action: 'bind', inputs: { token: { t: 'savedSecret', secretId: 'recipient-secret' } } } }] } } : {}),
    expectedRevision: { headerVersion: 1, bodyVersion: 1 }, creation: { creationKey: 'template-copy-1',
      ...(observeCommit ? { observeSessionCommit: true as const } : {}),
      executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'managed' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, permissionMode: 'default' } };
  // The designed Create dispatch records the exact completed native confirmation.
  const executionContextFor = (confirmed = true, input: unknown = actionInput, requestId = 'copy-request') => ({ surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'recipient',
    actionCaller: { kind: 'host' }, actionRequestId: requestId, ...(confirmed ? { presentUserConfirmation: {
      actionId: 'template.instantiate', inputDigest: computeActionInputApprovalDigestV1('template.instantiate', input),
      accountId: 'recipient', serverId: 'home', requestId, target: null,
    } } : {}),
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
      ...(!confirmed ? { actions: { 'template.instantiate': { approvalRequiredSurfaces: ['ui'] } } } : {}) }), ...executionContext } satisfies ActionExecutorContext);
  const run = (confirmed = true, prepared = false, input: unknown = actionInput, requestId = 'copy-request') => {
    const context = executionContextFor(confirmed, input, requestId);
    return prepared ? executor.prepare('template.instantiate', input, context).then(result => result.kind === 'ready'
      ? result.invocation.run() : result.result) : executor.execute('template.instantiate', input, context);
  };
  const decide = (decision: 'approve' | 'reject') => executor.execute('approval.request.decide', { artifactId: 'copy-approval', decision }, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'home',
    runtimeAccountId: 'recipient', actionRequestId: 'reject-copy', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
  });
  const removeSavedRole = (roleId: string, expectedRevision: { headerVersion: number; bodyVersion: number }) =>
    executor.execute('roles.delete', { roleId, expectedRevision }, executionContextFor(false, undefined, 'delete-copy-role'));
  const removeSavedPreset = (id: string, expectedRevision: number) => executor.execute('launch_profiles.delete',
    { id, expectedRevision }, executionContextFor(false, undefined, 'delete-copy-preset'));
  return { run, removeSavedRole, removeSavedPreset, refuseNextBirth: () => { refuseNextBirth = true; }, losePresetAnswer: () => { losePresetAnswer = true; },
    prepare: () => execute.prepareInstantiation({ input: actionInput, context: executionContextFor(),
    invokeChild: child => {
      if (typeof child.action !== 'string') throw new Error('Unexpected contributed preparation');
      return executor.execute(child.action, child.input, executionContextFor());
    } }), reject: () => decide('reject'), approve: () => decide('approve'),
    approval: () => approval, confirmations, selectedRelease, input: actionInput, events, docs, boundary, get roleArtifactId() { if (!installedRoleId) throw new Error('Role was not installed'); return installedRoleId; }, presetRows, catalog: () => catalogState.value, metadata: () => metadata, counts: () => ({ births, launches }), spawnContext: () => spawnContext, birthInput: () => birthInput, onboarding: () => onboarding, preparedFirstInput: () => preparedFirstInput, admittedWorkflows: () => admittedWorkflows };
}

describe('template instantiation through ordinary creation', () => {
  it('aaw-ao-births once and leaves first delivery to the person', async () => {
    const f = fixture();
    expect(await f.run(true, false, { ...f.input, personWillSendFirstInput: true })).toMatchObject({
      ok: true, result: { type: 'success', sessionId },
    });
    expect(f.birthInput()).not.toHaveProperty('initialInput');
    expect(f.onboarding()).toBeUndefined();
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it('carries authored first input beside the public child operands for a prepared Bot birth', async () => {
    const firstInput = { text: 'Start with my exact words' };
    const f = fixture(false, false, false, false, false, false, false, { botTemplatePreparedFirstInput: firstInput });
    expect(await f.run(true, false, { ...f.input, personWillSendFirstInput: true })).toMatchObject({ ok: true });
    expect(f.birthInput()).not.toHaveProperty('initialInput');
    expect(f.onboarding()).toBeUndefined();
    expect(f.preparedFirstInput()).toEqual(firstInput);
  });

  it('aaw-ao-keeps the greeting and starter task for a copy with no authored input', async () => {
    const f = fixture();
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.birthInput()).not.toHaveProperty('initialInput');
    expect(f.onboarding()).toMatchObject({ templateName: 'Helper', firstTask: 'Review my change' });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it('aaw-ao-leaves a required Account need open only after an explicit choice', async () => {
    const need = { key: 'github', requirement: 'required', name: 'GitHub', purpose: 'Read pull requests', skipConsequence: '', serviceId: 'github' };
    const needs = { ...release.content.needs, connectedAccounts: [need] };
    const f = fixture(false, false, false, false, false, false, false, {}, undefined, false, {}, { content: { needs }, memoryUpkeepEnabled: false });
    expect(await f.run()).toMatchObject({ ok: false, errorCode: 'missing_values' });
    expect(f.events).toEqual([]);
    expect(await f.run(true, false, { ...f.input, leaveRequiredNeedsOpen: true })).toMatchObject({ ok: true });
    expect(f.birthInput()).not.toHaveProperty('connectedServices');
    expect(JSON.parse(String(f.boundary.rows.get(baseId)?.body))).toMatchObject({ release: { content: { needs } } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it('aaw-ao- passes on that this Bot skips the weekly memory upkeep', async () => {
    const f = fixture();
    const identity = { bot: { kind: 'bot' as const }, createdAsBot: true as const, skipMemoryUpkeep: true as const };
    expect(await f.run(true, false, { ...f.input, creation: { ...f.input.creation, identity } })).toMatchObject({ ok: true });
    expect(f.birthInput()).toMatchObject({ identity: { skipMemoryUpkeep: true } });
  });

  it('aaw-ao-replaces only the copied Role’s inline instructions', async () => {
    const f = fixture();
    expect(await f.run(true, false, { ...f.input, instructions: 'Only handle tagged issues.' })).toMatchObject({ ok: true });
    expect(JSON.parse(String(f.boundary.rows.get(f.roleArtifactId)?.body))).toMatchObject({
      instructions: [{ kind: 'inline', text: 'Only handle tagged issues.' }],
    });
    expect(JSON.parse(String(f.boundary.rows.get(baseId)?.body))).toMatchObject({
      release: { content: { startsAs: { role: release.content.startsAs.role } } },
    });
  });

  it('starts the recipient Bot from its own Role and Preset without a persona document (Presets and Crews U6, F8)', async () => {
    const f = fixture();
    const created = await f.run();
    expect(created).toMatchObject({ ok: true });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect(f.docs.size).toBe(0);
    const [preset] = [...f.presetRows.values()];
    expect(f.presetRows.size).toBe(1);
    expect(preset?.record.definition).toMatchObject({ kind: 'inline', profile: {
      startsAs: { kind: 'role', roleId: f.roleArtifactId },
    } });
    expect(f.birthInput()).toMatchObject({ profileId: preset?.record.id });
    const role = f.boundary.rows.get(f.roleArtifactId);
    expect(role?.ownerAccountId).toBe('recipient');
    expect(JSON.parse(String(role?.body))).toEqual(release.content.startsAs.role);
    expect(f.events).toEqual(['role-created', 'preset-created', 'birth', 'instance-written', 'launch']);
  });

  it('starts a Bot copy on the computer enrolled for the original Create', async () => {
    const f = fixture();
    const { creationKey } = f.input.creation;
    const enrolled = { executionTarget: { serverId: 'home', machineId: 'enrolled-guest' },
      managedCreation: { homeId: 'home', managedId: 'new-computer' } };
    const creation = projectManagedAgentStartActionInputV1({
      creationKey, directory: { kind: 'managed' }, permissionMode: 'default',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    }, enrolled);

    expect(await f.run(true, true, { ...f.input, creation })).toMatchObject({ ok: true });
    expect(f.birthInput()).toMatchObject(enrolled);
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it('aaw-ao-reuses the saved Role and Preset on a new launch attempt', async () => {
    const f = fixture();
    f.refuseNextBirth();
    const refused = await f.run();
    const [profileId] = f.presetRows.keys();
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    expect(f.events).toEqual(['role-created', 'preset-created']);
    expect(f.boundary.rows.get(f.roleArtifactId)).toMatchObject({ ownerAccountId: 'recipient' });
    expect(refused).toMatchObject({ ok: false, errorCode: 'permission_denied', effectAttempted: true,
      details: { savedSetup: { roleId: f.roleArtifactId, presetId: profileId },
        refusal: { type: 'error', code: 'permission_denied', retryable: false, effectAttempted: false } } });
    if (refused.ok) throw new Error('Expected the Home to refuse birth');

    const retry = await f.run(true, false, { ...f.input, savedSetup: readRecord(refused.details).savedSetup,
      creation: { ...f.input.creation, creationKey: 'template-copy-2' } }, 'copy-retry');
    expect(retry).toMatchObject({ ok: true, result: { type: 'success', disposition: 'created', sessionId } });
    expect(f.birthInput()).toMatchObject({ creationKey: 'template-copy-2', profileId });
    expect(f.presetRows.size).toBe(1);
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect(f.events).toEqual(['role-created', 'preset-created', 'birth', 'instance-written', 'launch']);
  });

  it.each(['Role', 'Preset'] as const)('replaces a deleted %s when a refused Bot copy is tried again', async deleted => {
    const f = fixture();
    f.refuseNextBirth();
    const refused = await f.run();
    if (refused.ok) throw new Error('Expected the Home to refuse birth');
    const savedSetup = readRecord(refused.details).savedSetup;
    const roleId = f.roleArtifactId;
    const role = f.boundary.rows.get(roleId)!;
    const [preset] = [...f.presetRows.values()];
    if (!preset) throw new Error('Expected the saved Preset');
    expect(savedSetup).toEqual({ roleId, presetId: preset.record.id });
    if (deleted === 'Role') {
      expect(await f.removeSavedRole(roleId, role.revision)).toMatchObject({ ok: true, result: { deleted: true } });
      expect(f.boundary.rows.has(roleId)).toBe(false);
    } else {
      expect(await f.removeSavedPreset(preset.record.id, preset.revision)).toMatchObject({ ok: true, result: { status: 'updated' } });
      expect(f.presetRows.has(preset.record.id)).toBe(false);
    }

    const retry = await f.run(true, false, { ...f.input, savedSetup,
      creation: { ...f.input.creation, creationKey: 'template-copy-2' } }, 'copy-retry');
    expect(retry).toMatchObject({ ok: true, result: { type: 'success', disposition: 'created', sessionId } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    const [savedPreset] = [...f.presetRows.values()];
    if (!savedPreset) throw new Error('Expected only the replacement setup');
    expect(f.presetRows.size).toBe(1);
    expect(savedPreset.record.definition).toMatchObject({ kind: 'inline', profile: { startsAs: { kind: 'role', roleId: f.roleArtifactId } } });
    expect(f.birthInput()).toMatchObject({ creationKey: 'template-copy-2', profileId: savedPreset.record.id });
    if (deleted === 'Role') {
      expect(savedPreset).toEqual(preset);
      expect(f.boundary.rows.get(f.roleArtifactId)).toMatchObject({ ownerAccountId: 'recipient', body: role.body });
    } else {
      expect(savedPreset.record.id).not.toBe(preset.record.id);
      expect(f.boundary.rows.get(roleId)).toEqual(role);
      expect(f.roleArtifactId).toBe(roleId);
    }
  });

  it('rejoins a Bot copy with the same installed Role and Preset', async () => {
    const f = fixture();
    const first = await f.run();
    expect(first).toMatchObject({ ok: true, result: { type: 'success', disposition: 'created', sessionId } });
    const installed = f.birthInput();
    const retry = await f.run();
    expect(retry, JSON.stringify(retry)).toMatchObject({ ok: true, result: { type: 'success', disposition: 'rejoined', sessionId } });
    expect(f.birthInput()).toMatchObject({ profileId: readRecord(installed).profileId });
    expect(f.counts().births).toBe(1);
    expect(f.presetRows.size).toBe(1);
    expect(f.events.filter(event => event === 'role-created' || event === 'preset-created'))
      .toEqual(['role-created', 'preset-created']);
  });

  it.each(['birth refused', 'Preset answer lost'] as const)('numbers the Preset of another Bot started from the same template, and rejoins that Bot by its own Preset (%s)', async (stop) => {
    const f = fixture();
    await f.run();
    const [first] = [...f.presetRows.values()];
    const again = { ...f.input, creation: { ...f.input.creation, creationKey: 'template-copy-2' } };
    // The first attempt stops after its Preset is saved, so the retry below meets that Preset.
    if (stop === 'birth refused') f.refuseNextBirth();
    else f.losePresetAnswer();
    expect(await f.run(true, false, again, 'second-bot')).toMatchObject({ ok: false });
    const names = () => [...f.presetRows.values()].map(row => row.record.definition.kind === 'inline' ? row.record.definition.profile.name : null);
    const name = release.content.startsAs.preset.name;
    expect(names()).toEqual([name, `${name} (2)`]);
    const retry = await f.run(true, false, again, 'second-bot-retry');
    expect(retry, JSON.stringify(retry)).toMatchObject({ ok: true });
    expect(names()).toEqual([name, `${name} (2)`]);
    expect(readRecord(f.birthInput()).profileId).toBe([...f.presetRows.keys()][1]);
    expect(readRecord(f.birthInput()).profileId).not.toBe(first?.record.id);
  });

  it.each([undefined, 'authored-copy-key'])('keeps an agent Copy creation identity through approval and replay (%s)', async creationKey => {
    const caller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const f = fixture(false, false, false, false, false, false, false, {
      surface: 'agent', authority: 'account_automation', actionCaller: caller, defaultSessionId: 'parent',
      callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' },
      agentStartContext: { caller, baseline: { machineId: 'machine', directory: '~', configuration: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      } }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' },
    });
    Reflect.deleteProperty(f.input, 'expectedRevision');
    for (const field of ['creationKey', 'executionTarget', 'agentTarget', 'permissionMode']) Reflect.deleteProperty(f.input.creation, field);
    Object.assign(f.input.creation, { directory: { kind: 'path', path: '~' }, ...(creationKey ? { creationKey } : {}) });
    const result = await f.run(false);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(f.approval()).toMatchObject({ actionArgs: { creation: {
      creationKey: creationKey ?? 'action-request:copy-request',
      executionTarget: { serverId: 'home', machineId: 'machine' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } } });
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    await f.approve();
    expect(f.approval(), JSON.stringify(f.approval()?.execution)).toMatchObject({ execution: { ok: true } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it.each([true, false])('asks once before an agent Copy that makes a new computer unless making computers is Allowed (allowed=%s)', async allowed => {
    const caller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const agentStartContext: NonNullable<ActionExecutorContext['agentStartContext']> = { caller, baseline: { machineId: 'machine', directory: '~', configuration: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' };
    const f: ReturnType<typeof fixture> = fixture(false, false, false, false, false, false, false, {
      surface: 'agent', authority: 'account_automation', actionCaller: caller, defaultSessionId: 'parent',
      callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' }, agentStartContext,
      // Everything else this Copy does is Allowed for Agents.
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: Object.fromEntries(ACTION_IDS
        .filter(id => allowed || id !== 'machines.managed.acquire').map(id => [id, ['agent']])) }),
    }, undefined, false, {
      // The host reads the Roles again; this Copy has saved its own by then.
      resolveAgentStartContext: async () => ({ ...agentStartContext, roles: { [f.roleArtifactId]: { ...release.content.startsAs.role, roleId: f.roleArtifactId } } }),
    });
    Object.assign(f.input.creation, { sessionPlacement: { kind: 'preset', homeId: 'portable-home', presetId: 'cloud' } });
    const result = await f.run(false);
    if (allowed) {
      expect(f.approval()).toBeNull();
      expect(f.counts(), JSON.stringify(result)).toEqual({ births: 1, launches: 1 });
      return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: 'template.instantiate' } });
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    await f.approve();
    expect(f.approval(), JSON.stringify(f.approval()?.execution)).toMatchObject({ execution: { ok: true } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it('refuses an agent Copy when the embedded setup changes before the person decides', async () => {
    const caller = { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 } as const;
    const f = fixture(false, false, false, false, false, false, false, {
      surface: 'agent', authority: 'account_automation', actionCaller: caller, defaultSessionId: 'parent',
      callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: 'parent', sourceTurnId: 'turn', via: 'action' },
      agentStartContext: { caller, baseline: { machineId: 'machine', directory: '~', configuration: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      } }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' },
    });
    Reflect.deleteProperty(f.input, 'expectedRevision');
    Object.assign(f.input.creation, { directory: { kind: 'path', path: '~' } });
    const requested = await f.run(false);
    expect(requested, JSON.stringify(requested)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(f.approval()).toMatchObject({ actionArgs: { expectedRevision: { headerVersion: 1, bodyVersion: 1 } } });

    // The artifact boundary now serves a later release with different setup.
    const stored = f.boundary.rows.get(releaseId);
    if (!stored) throw new Error('Expected the published Bot template');
    const changedRelease: BotTemplateReleaseV1 = { ...f.selectedRelease, version: '1.0.1', content: { ...f.selectedRelease.content,
      startsAs: { ...f.selectedRelease.content.startsAs,
        preset: { ...f.selectedRelease.content.startsAs.preset, toolCalls: 'shown' } } } };
    const envelope = { v: 1 as const, state: 'released' as const, release: changedRelease };
    f.boundary.rows.set(releaseId, { ...stored, revision: { headerVersion: 2, bodyVersion: 2 },
      header: projectBotTemplateArtifactHeaderV1(envelope), body: JSON.stringify(envelope) });

    await f.approve();
    expect(f.approval()).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'version_mismatch' } });
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    expect(f.presetRows.size).toBe(0);
    expect(f.events).not.toContain('role-created');
  });

  it('accepts native review of an unchanged received release after the host binds its omitted revision', async () => {
    const f = fixture();
    Reflect.deleteProperty(f.input, 'expectedRevision');
    const result = await f.run(false);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect(f.confirmations).toMatchObject([{ actionId: 'template.instantiate', input: { expectedRevision: { headerVersion: 1, bodyVersion: 1 } } }]);
    expect(f.approval()).toBeNull();
  });
  it.each([false, true])('starts a person\'s Bot on the Agent of the Role they chose, with their own defaults (ask first=%s)', async askFirst => {
    const roleAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const otherAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const routingFor = (key: string) => [roleAgent, otherAgent].flatMap(target =>
      buildBackendTargetKeyV2(target) === key ? [{ target, key }] : [])[0];
    const f = fixture(false, false, false, false, false, false, false, askFirst ? { surface: 'cli', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
      actions: { 'template.instantiate': { approvalRequiredSurfaces: ['cli'] } } }) } : {}, undefined, false, {
      readSessionStartAgentRouting: routingFor,
      // The host projects the person's launch defaults across this transport.
      prepareSessionSpawnNewInput: async (input, _context, documents) => {
        const start = projectSessionSpawnStartV1(input, { documents, managed: {}, routingFor });
        if (!start.ok) throw new Error(start.refusal.code);
        return { input: { ...start.input, permissionMode: start.input.permissionMode ?? 'default' },
          defaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} } };
      },
    });
    const roleId = '0d3c1d0e-6a0f-4b43-9a54-0f7a6f6f3a11';
    const saveRole = (target: typeof roleAgent | typeof otherAgent, bodyVersion: number) => {
      const role: RoleArtifactV1 = { ...BUILT_IN_ROLES_V1.builder, engine: { agentTargetKey: buildBackendTargetKeyV2(target) } };
      f.boundary.rows.set(roleId, { artifactId: roleId, header: buildRoleArtifactHeaderV1(role), body: JSON.stringify(role),
        revision: { headerVersion: 1, bodyVersion }, access: 'owner', ownerAccountId: 'recipient' });
    };
    saveRole(roleAgent, 1);
    const { agentTarget: _agent, permissionMode: _permission, ...creation } = f.input.creation;
    const result = await f.run(!askFirst, false, { ...f.input, creation: { ...creation, roleId } });
    if (askFirst) {
      expect(f.counts(), JSON.stringify(result)).toEqual({ births: 0, launches: 0 });
      expect(f.approval(), JSON.stringify(result)).toMatchObject({ actionArgs: { creation: { agentTarget: roleAgent, permissionMode: 'default' } } });
      // The approval starts what it showed, whatever the Role says by then.
      saveRole(otherAgent, 2);
      const approved = await f.approve();
      expect(f.counts(), JSON.stringify(approved)).toEqual({ births: 1, launches: 1 });
    } else {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success' } });
    }
    expect(f.birthInput()).toMatchObject({ agentTarget: roleAgent, permissionMode: 'default' });
  });
  it('keeps the admitted native review content when the shared release changes after review', async () => {
    const f = fixture(false, false, false, false, false, false, false, {}, undefined, false, {
      presentUserActionConfirmation: async () => {
        const stored = f.boundary.rows.get(releaseId)!;
        f.boundary.rows.set(releaseId, { ...stored, revision: { headerVersion: 2, bodyVersion: 2 },
          body: JSON.stringify({ v: 1, state: 'released', release: { ...f.selectedRelease,
            content: { ...f.selectedRelease.content, startsAs: { ...f.selectedRelease.content.startsAs,
              role: { ...f.selectedRelease.content.startsAs.role, instructions: [] } } } } }) });
        return true;
      },
    });
    Reflect.deleteProperty(f.input, 'expectedRevision');
    const result = await f.run(false);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect(JSON.parse(String(f.boundary.rows.get(f.roleArtifactId)?.body))).toEqual(release.content.startsAs.role);
    expect(f.metadata()).toMatchObject({ work: { templateInstance: {
      acceptedVersion: release.version, acceptedBase: { serverId: 'home', artifactId: baseId },
    } } });
    expect(JSON.parse(f.boundary.rows.get(baseId)!.body!)).toMatchObject({ release });
    expect(f.confirmations).toMatchObject([{ actionId: 'template.instantiate', input: { expectedRevision: { headerVersion: 1, bodyVersion: 1 } } }]);
    expect(f.approval()).toBeNull();
  });
  it('declines an ordinary required Plan review before native planning or Copy effects', async () => {
    const f = fixture(false, false, false, false, true, false, false, {
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        actions: { 'machines.setup.plan': { approvalRequiredSurfaces: ['ui'] } } }),
    }, undefined, false, { presentUserActionConfirmation: async () => false });
    const result = await f.run();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(f.confirmations).toMatchObject([{ actionId: 'machines.setup.plan' }]);
    expect(f.approval()).toBeNull();
    expect(f.events).toEqual([]);
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
  });
  it.each(['machines.setup.plan', 'machines.setup.apply'] as const)('refuses software Copy before parent effects when its token lacks %s', async missing => {
    const f = fixture(false, false, false, false, true, false, false, {
      externalActionCredential: { accountId: 'recipient', principalId: 'pat', credentialId: 'credential',
        grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids:
          ['template.instantiate', 'machines.setup.plan', 'machines.setup.apply'].filter(id => id !== missing) } } },
    });
    expect(await f.run()).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
      details: { reason: 'action_not_granted', actionId: missing } });
    expect(f.events).toEqual(missing === 'machines.setup.plan' ? [] : ['software-plan']);
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    expect(f.docs.size).toBe(0);
    expect(f.approval()).toBeNull();
  });
  it.each(['account', 'full-token', 'scoped-token'] as const)('retains software Copy preparation for %s', async credential => {
    const f = fixture(false, false, false, false, true, false, false, credential === 'account' ? {} : {
      externalActionCredential: { accountId: 'recipient', principalId: 'pat', credentialId: 'credential', grant: credential === 'full-token' ? API_TOKEN_FULL_GRANT_V1
          : { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['template.instantiate', 'machines.setup.plan', 'machines.setup.apply'] } } },
    });
    expect(await f.prepare()).toMatchObject({ approvalPreview: { softwarePlan: { recipePlans: [] } } });
    expect(f.events).toEqual(['software-plan']);
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
  });
  it('retains scoped Copy preparation without software', async () => {
    const f = fixture(false, false, false, false, false, false, false, {
      externalActionCredential: { accountId: 'recipient', principalId: 'pat', credentialId: 'credential',
        grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['template.instantiate'] } } },
    });
    expect(await f.prepare()).toMatchObject({ approvalPreview: { release: { version: '1.0.0' } } });
    expect(f.events).toEqual([]);
  });
  it.each([false, true])('retains the ordinary host context and completed parent review for birth children (prepared=%s)', async prepared => {
    const signal = new AbortController().signal;
    const f = fixture(false, false, false, false, false, false, false,
      { signal, externalActionTarget: { kind: 'machine', machineId: 'machine' } });
    expect(await f.run(true, prepared)).toMatchObject({ ok: true });
    expect(f.spawnContext()?.externalActionTarget).toEqual({ kind: 'machine', machineId: 'machine' });
    expect(f.spawnContext()?.signal).toBe(signal);
    expect(f.approval()).toBeNull();
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect(f.spawnContext()?.runtimeAccountId).toBe('recipient');
  });
  it.each([true, false])('rejects invalid %s override/released art before the ordinary birth', async override => {
    const f = fixture();
    const face = { shape: { v: 1, fill: ['M0 0 H90 V90 Z'], mouth: [45, 46, 0.8] } };
    if (override) Object.assign(f.input, { face });
    else {
      const row = f.boundary.rows.get(releaseId)!;
      const artifact = { v: 1 as const, state: 'released' as const, release: { ...release, content: {
        ...release.content, identity: { ...release.content.identity, face },
      } } };
      f.boundary.rows.set(releaseId, { ...row, header: row.header, body: JSON.stringify(artifact) });
    }
    expect(await f.run()).toMatchObject({ ok: false });
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
  });

  it('normalizes an explicit copy face at admission before ordinary birth', async () => {
    const f = fixture();
    Object.assign(f.input, { face: { shape: { v: 1, fill: ['M20 0 L100 0 L100 80 L20 80 Z'], mouth: [60, 46, 0.8] } } });
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.metadata().botFace).toMatchObject({ shape: { mouth: [45, 46, 0.8] } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it('carries a template tool-call choice into the ordinary Bot birth', async () => {
    const f = fixture();
    const row = f.boundary.rows.get(releaseId);
    if (!row) throw new Error('Missing template release fixture');
    const artifact = { v: 1 as const, state: 'released' as const, release: { ...release, content: {
      ...release.content, startsAs: { ...release.content.startsAs,
        preset: { ...release.content.startsAs.preset, toolCalls: 'shown' as const } },
    } } };
    f.boundary.rows.set(releaseId, { ...row, header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact) });
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.birthInput()).toMatchObject({ initialToolCalls: 'shown' });
  });

  it('carries a generated outline from the released template into the independent Bot birth', async () => {
    const f = fixture();
    const face = { body: 'tall', shape: { v: 1, fill: ['M 5 15 L 85 15 L 85 85 L 5 85 Z'],
      mouth: [45, 55, 0.8], origin: 'surprise' } } satisfies SessionBotFaceV1;
    const row = f.boundary.rows.get(releaseId);
    if (!row) throw new Error('Missing template release fixture');
    const artifact = { v: 1 as const, state: 'released' as const, release: { ...release, content: {
      ...release.content, identity: { ...release.content.identity, face },
    } } };
    f.boundary.rows.set(releaseId, { ...row, header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact) });
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.metadata().botFace).toEqual(face);
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it('rewrites the birth face to the recipient pet returned by the import Action', async () => {
    let imports = 0;
    const pet = { accountPetId: 'recipient-capy', packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
      manifest: { id: 'capy', displayName: 'Capy', description: 'A companion', spritesheetPath: 'spritesheet.webp' },
      spritesheetAssetRef: { assetId: 'sheet', digest: 'sha256:a', sizeBytes: 3, mediaType: 'image/webp' as const },
      digest: 'sha256:a', sizeBytes: 3, createdAt: 1, updatedAt: 1,
      origin: { kind: 'registry' as const, sourceId: 'codex-pets', itemId: 'capy' } };
    const f = fixture(false, false, false, false, false, false, false, {}, undefined, false, {
      // The import executes in a client process; stub its delivery, keeping Action admission real.
      clientActionExecute: async request => {
        if (request.actionId !== PET_IMPORT_ACTION_ID_V1) return request.execute();
        imports++; return { ok: true, result: { pet } };
      },
    });
    const row = f.boundary.rows.get(releaseId)!;
    const artifact = { v: 1 as const, state: 'released' as const, release: { ...release, content: {
      ...release.content, identity: { ...release.content.identity, face: { seed: 'fallback' } },
      pet: { name: 'Capy', source: pet.origin },
    } } };
    f.boundary.rows.set(releaseId, { ...row, header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact) });
    const result = await f.run();
    expect(result).toMatchObject({ ok: true, result: { petOutcome: { kind: 'added', pet } } });
    expect(f.metadata().botFace).toEqual({ seed: 'fallback', pet: {
      kind: 'accountPet', accountPetId: pet.accountPetId, origin: pet.origin, displayName: 'Capy',
    } });
    expect(imports).toBe(1);
  });

  it.each([true, false])('imports the selected template pet once and uses fallback on refusal (selected=%s)', async selected => {
    let imports = 0;
    const f = fixture(false, false, false, false, false, false, false, {}, undefined, false, {
      // The client delivery boundary returns the Account service's typed refusal.
      clientActionExecute: async request => {
        if (request.actionId !== PET_IMPORT_ACTION_ID_V1) return request.execute();
        imports++; return { ok: false, errorCode: 'quota_exceeded', error: 'Full' };
      },
    });
    const row = f.boundary.rows.get(releaseId)!;
    const artifact = { v: 1 as const, state: 'released' as const, release: { ...release, content: {
      ...release.content, identity: { ...release.content.identity, face: { seed: 'fallback' } },
      pet: { name: 'Capy', source: { kind: 'registry', sourceId: 'codex-pets', itemId: 'capy' } },
    } } };
    f.boundary.rows.set(releaseId, { ...row, header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact) });
    Object.assign(f.input, { setup: { software: [], accounts: [], mcpServers: [], pet: selected } });
    expect(await f.run()).toMatchObject(selected
      ? { ok: true, result: { petOutcome: { kind: 'library_full', errorCode: 'quota_exceeded' } } }
      : { ok: true });
    expect(f.metadata().botFace).toEqual({ seed: 'fallback' });
    expect(imports).toBe(selected ? 1 : 0);
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });

  it('refuses raw launch environment before finite recipient birth or content writes', async () => {
    const f = fixture();
    Object.assign(f.input.creation, { environmentVariables: { API_TOKEN: 'local-only-value' } });
    expect(await f.run()).toMatchObject({ ok: false, errorCode: 'invalid_request' });
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    expect(f.docs.size).toBe(0);
  });

  it('makes a second independent Bot copy in the same recipient MCP catalog', async () => {
    const catalog: { value: McpServerCatalogV1; revision: number } = { value: { v: 1, servers: [], bindings: [] }, revision: 0 };
    const first = fixture(false, false, false, false, true, false, false, {},
      { catalog, baseId, sessionId });
    const secondId = 'ae23f798-230a-42f3-931f-e38b20736333';
    const second = fixture(false, false, false, false, true, false, false, {},
      { catalog, baseId: secondId, sessionId: 'cm00000000000000000000002' });
    expect(await first.run()).toMatchObject({ ok: true });
    const copied = await second.run();
    expect(copied, JSON.stringify(copied)).toMatchObject({ ok: true });
    expect(catalog.value.servers.map(entry => entry.id)).toEqual([baseId, secondId]);
    expect(new Set(catalog.value.servers.map(entry => entry.name)).size).toBe(2);
    expect(catalog.value.bindings).toEqual([]);
    expect(readSessionCapabilitySelectionFromMetadataV1(first.metadata()).mcp?.forceIncludeServerIds).toEqual([baseId]);
    expect(readSessionCapabilitySelectionFromMetadataV1(second.metadata()).mcp?.forceIncludeServerIds).toEqual([secondId]);
  });
  it('respects the ordinary host cancellation before the first birth or content effect', async () => {
    const stopped = new AbortController(); stopped.abort();
    const f = fixture(false, false, false, false, true, false, false, { signal: stopped.signal });
    expect(await f.run()).toMatchObject({ ok: false });
    expect(f.events).toEqual([]);
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    expect(f.docs.size).toBe(0);
  });
  it('reports accepted version only after successful launch and ignores status transport failure', async () => {
    const f = fixture(false, false, false, false, false, true);
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.events.slice(-2)).toEqual(['launch', 'reported']);
    const failed = fixture(true, false, false, true, false, true);
    expect(await failed.run()).toMatchObject({ ok: false });
    expect(failed.events).not.toContain('reported');
  });
  it('does not report Pending onboarding admission as completed setup and launch', async () => {
    const f = fixture(false, false, false, false, false, true, true);
    expect(await f.run()).toMatchObject({ ok: true, result: { type: 'success', initialInput: { status: 'accepted' } } });
    expect(f.counts()).toEqual({ births: 1, launches: 0 });
    expect(f.events).not.toContain('reported');
  });
  it.each(['failed', 'succeeded'] as const)('runs ordinary software setup after birth and content before instance settlement and Agent launch (%s)', async outcome => {
    let settle: ((state: 'failed' | 'succeeded') => void) | undefined;
    let enter: (() => void) | undefined;
    let entered = new Promise<void>(resolve => { enter = resolve; });
    let terminal = new Promise<'failed' | 'succeeded'>(resolve => { settle = resolve; });
    const f = fixture(false, false, false, false, true, false, false, {}, undefined, false, {
      actionOperationAction: async () => {
        enter!();
        const state = await terminal;
        return ActionOperationGetV1ResponseSchema.parse({ kind: 'found', operation: {
          version: 1, operationId: 'install-git', revision: 2, actionId: 'machines.setup.apply', state,
          scope: { accountId: 'recipient', machineId: 'machine' }, title: 'Install Git', createdAt: 1, startedAt: 1,
          settledAt: 2, cancellation: 'supported',
          ...(state === 'failed' ? { error: { errorCode: 'package_install_failed', error: 'Package install failed' } } : {}),
        } });
      },
    });
    // Isolate the native software retry from the separately covered MCP import.
    const row = f.boundary.rows.get(releaseId)!;
    const softwareRelease = { ...f.selectedRelease, content: { ...f.selectedRelease.content,
      needs: { ...f.selectedRelease.content.needs, mcpServers: [] } } };
    const envelope = { v: 1 as const, state: 'released' as const, release: softwareRelease };
    f.boundary.rows.set(releaseId, { ...row, header: projectBotTemplateArtifactHeaderV1(envelope), body: JSON.stringify(envelope) });
    f.input.setup!.mcpServers = [];
    const pending = f.run();
    await Promise.race([entered, pending.then(result => { throw new Error(`Copy settled before setup: ${JSON.stringify(result)}`); })]);
    expect(f.counts()).toEqual({ births: 1, launches: 0 });
    expect(f.metadata()).not.toHaveProperty('work.templateInstance');
    expect(f.boundary.rows.has(baseId)).toBe(false);
    settle!(outcome);
    if (outcome === 'failed') {
      expect(await pending).toMatchObject({ ok: false, errorCode: 'package_install_failed', details: { sessionId } });
      expect(f.counts()).toEqual({ births: 1, launches: 0 });
      expect(f.metadata()).not.toHaveProperty('work.templateInstance');
      expect(f.boundary.rows.has(baseId)).toBe(false);
      entered = new Promise(resolve => { enter = resolve; });
      terminal = new Promise(resolve => { settle = resolve; });
      const retry = f.run();
      await Promise.race([entered, retry.then(result => { throw new Error(`Retry skipped setup: ${JSON.stringify(result)}`); })]);
      expect(f.counts()).toEqual({ births: 1, launches: 0 });
      expect(f.metadata()).not.toHaveProperty('work.templateInstance');
      settle!('succeeded');
      expect(await retry).toMatchObject({ ok: true, result: { type: 'success', disposition: 'rejoined', sessionId } });
      expect(f.counts()).toEqual({ births: 1, launches: 1 });
      return;
    }
    expect(await pending).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect(f.events.indexOf('software-apply')).toBeGreaterThan(f.events.indexOf('birth'));
    expect(f.events.indexOf('software-apply')).toBeLessThan(f.events.indexOf('instance-written'));
  });
  it('carries the recipient Connect selection through ordinary creation', async () => {
    const f = fixture(false, false, false, false, true);
    const result = await f.run();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect(f.catalog()).toMatchObject({ bindings: [], servers: [{ remote: { headers: { Authorization: { t: 'savedSecret', secretId: 'recipient-secret' } } } }] });
    expect(readSessionCapabilitySelectionFromMetadataV1(f.metadata()).mcp?.forceIncludeServerIds).toEqual([baseId]);
    expect(f.metadata()).toMatchObject({ work: { templateInstance: { mcpServerIds: { docs: baseId } } } });
  });
  it.each([true, false])('settles ordinary software Plan transport failure before birth only for software copies (software=%s)', async software => {
    const f = fixture(false, false, false, false, software, false, false, {}, undefined, true);
    expect(await f.run()).toMatchObject(software
      ? { ok: false, errorCode: 'software_setup_transport_unavailable' }
      : { ok: true });
    expect(f.counts()).toEqual(software ? { births: 0, launches: 0 } : { births: 1, launches: 1 });
  });
  it('starts the Bot with its own memory and binary Skill, which exist before the start', async () => {
    const f = fixture(true);
    const result = await f.run();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(f.birthInput()).toMatchObject({ admittedInput: { capabilitySelection: { skills: { forceIncludeSkillIds: ['doc-2'] } },
      promptStack: [{ id: 'session.memory', ref: { kind: 'doc', artifactId: 'doc-1' }, enabled: true, placement: 'system_append' }] } });
    expect(f.events.indexOf('content-created')).toBeLessThan(f.events.indexOf('birth'));
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect(f.metadata()).toMatchObject({ work: { templateInstance: { skillIds: { guide: 'doc-2' }, follow: true } } });
    expect(f.docs.get('doc-1')?.body).toContain('Prefer small changes.');
    expect(f.docs.get('doc-2')).toMatchObject({ savedBy: { kind: 'person', accountId: 'recipient' } });
    expect(JSON.parse(f.docs.get('doc-2')!.body!)).toMatchObject({ entries: [
      { path: 'SKILL.md', contentBase64: 'LS0tCm5hbWU6IGd1aWRlCmRlc2NyaXB0aW9uOiBndWlkZQotLS0KSGVscC4=' },
      { path: 'images/example.bin', contentBase64: 'AAH//g==', contentKind: 'binary', unixMode: 0o755 },
    ] });
    expect(readSessionCapabilitySelectionFromMetadataV1(f.metadata()).skills.forceIncludeSkillIds).toEqual(['doc-2']);
    expect(f.metadata()).toMatchObject({ work: { promptStack: [
      { id: 'session.memory', ref: { artifactId: 'doc-1' } },
    ] } });
    expect(f.boundary.reads.filter(id => id === releaseId)).toEqual([releaseId]);
  });
  it('runs the captured composition under the existing parent operation before its first birth effect', async () => {
    const f = fixture(false, true);
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.events.filter(event => event === 'operation:template.instantiate')).toHaveLength(1);
    expect(f.events.indexOf('operation:template.instantiate')).toBeLessThan(f.events.indexOf('birth'));
  });
  it('awaits composition and launch instead of publishing the child-only early Session observation', async () => {
    const f = fixture(false, false, true);
    const result = await f.run();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
  });
  it.each(['a Skill was not saved', 'the start was refused'] as const)('makes nothing twice when a copy is tried again after %s', async stop => {
    const memoryRules = [
      { key: 'review', text: 'Review database migrations before merging.' },
      { key: 'backup', text: 'Back up production before applying database migrations.' },
    ];
    const f = fixture(true, false, false, stop === 'a Skill was not saved', false, false, false, {}, undefined, false, {},
      { content: { memoryRules } });
    if (stop === 'the start was refused') f.refuseNextBirth();
    const refused = await f.run();
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    expect(refused).toMatchObject({ ok: false, errorCode: stop === 'the start was refused' ? 'permission_denied' : 'content_unavailable',
      details: { savedSetup: { roleId: f.roleArtifactId } } });
    if (refused.ok) throw new Error('Expected a refusal');

    const retry = await f.run(true, false, { ...f.input, savedSetup: readRecord(refused.details).savedSetup,
      creation: { ...f.input.creation, creationKey: 'template-copy-2' } }, 'copy-retry');
    expect(retry, JSON.stringify(retry)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    expect([...f.docs.keys()]).toEqual(['doc-1', 'doc-2']);
    for (const { text } of memoryRules) expect(f.docs.get('doc-1')!.body!.split(text)).toHaveLength(2);
    expect(f.birthInput()).toMatchObject({ admittedInput: { capabilitySelection: { skills: { forceIncludeSkillIds: ['doc-2'] } },
      promptStack: [{ id: 'session.memory', ref: { artifactId: 'doc-1' } }] } });
  });
  it('commits recipient content and base before real launch, under one addressed source admission', async () => {
    const f = fixture();
    expect(await f.run()).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(f.counts()).toEqual({ births: 1, launches: 1 });
    // The source is admitted once; the new Role is then read for its Preset.
    expect(f.boundary.reads).toEqual([releaseId, f.roleArtifactId]);
    expect(f.events).toEqual(['role-created', 'preset-created', 'birth', 'instance-written', 'launch']);
    expect(JSON.parse(String(f.boundary.rows.get(f.roleArtifactId)?.body))).toEqual(release.content.startsAs.role);
    expect(JSON.parse(f.boundary.rows.get(baseId)!.body!)).toEqual({ v: 1, state: 'released', release });
  });
  it('rejects a changed release before birth or content writes', async () => {
    const f = fixture(); f.input.expectedVersion = '2.0.0';
    expect(await f.run()).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    expect(f.events).toEqual([]);
  });
  it.each([false, true])('reviews the complete release and ordinary software plan before declining without birth (software=%s)', async software => {
    expect(isApprovalRequiredByActionsSettings('template.instantiate', ActionsSettingsV1Schema.parse({ v: 1 }),
      { surface: 'agent', authority: 'account_automation' })).toBe(true);
    const f = fixture(true, false, false, false, software, false, false, {}, undefined, false,
      { presentUserActionConfirmation: async () => false });
    const result = await f.run(false);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(f.confirmations).toMatchObject([{ actionId: 'template.instantiate', preview: { hostReviewedContent: { release: f.selectedRelease } } }]);
    if (software) expect(f.confirmations).toMatchObject([{ preview: { hostReviewedContent: { softwarePlan: {
      desiredRevision: 0, sources: [{ kind: 'direct', setup: { items: [{ kind: 'softwareRecipe', selection: {
        ref: { pluginId: 'test.tools', recipeId: 'git', revision: '1' }, inputs: {},
      } }] } }], recipePlans: [],
    } } } }]);
    expect(f.approval()).toBeNull();
    expect(f.counts()).toEqual({ births: 0, launches: 0 });
    expect(f.docs.size).toBe(0);
    expect(f.events).toEqual(software ? ['software-plan'] : []);
    expect(f.boundary.rows.has(baseId)).toBe(false);
    expect(f.boundary.reads).toEqual([releaseId]);
  });
});

it.each([false, true])('births a Bot with unresolved source needs, paused Workflows, and display-only example (memory upkeep setting %s)', async memoryUpkeepEnabled => {
  const needs = { ...release.content.needs, channels: [{
    key: 'support', name: 'Support conversation', providerKinds: ['discord', 'telegram'],
    requirement: 'optional', purpose: 'Answer questions', skipConsequence: 'No external questions',
  }] };
  const workedExample = { request: 'Example request that must stay on the template page',
    reply: 'Example reply that must stay on the template page' };
  const pausedWorkflows = [{ key: 'weekly', title: 'Weekly review', kind: 'inline',
    definition: { version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'notice',
      actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Review the week' } } }] },
    trigger: { kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: null } },
  }, { key: 'memory-upkeep', kind: 'memoryUpkeep' }, {
    key: 'fix-ci', kind: 'sourceBound', title: 'Fix a failed check',
    source: { name: 'pull request', trigger: { kind: 'ciFailed' } },
    definition: { version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'notice',
      actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Review the failed check' } } }] },
  }];
  const f = fixture(false, false, false, false, false, false, false, {}, undefined, false, {}, { content: { needs, workedExample, pausedWorkflows }, memoryUpkeepEnabled });
  const result = await f.run(false);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
  expect(f.metadata()).toMatchObject({ bot: { kind: 'bot' }, work: { templateInstance: { channelNeeds: needs.channels, sourceWorkflowNeeds: [pausedWorkflows[2]] } } });
  expect(f.birthInput()).toMatchObject({ initialTriggers: [
    { target: { kind: 'inline', definition: pausedWorkflows[0]?.definition }, trigger: { enabled: false } },
    { target: { kind: 'inline' }, trigger: { kind: 'schedule', enabled: false } },
  ] });
  expect(f.birthInput()).not.toHaveProperty('initialInput');
  expect(f.admittedWorkflows().map(automation => automation.triggers.map(trigger => trigger.trigger.enabled)))
    .toEqual([[false], [memoryUpkeepEnabled]]);
  expect(f.confirmations).toMatchObject([{ preview: { hostReviewedContent: { release: { content: { needs, workedExample, pausedWorkflows } } } } }]);
  expect(f.birthInput()).toHaveProperty('initialTriggers.length', 2);
  expect(f.onboarding()).toEqual({ botName: 'Helper', templateName: 'Helper', templateVersion: '1.0.0', firstTask: 'Review my change' });
  expect(JSON.parse(f.boundary.rows.get(baseId)!.body as string)).toMatchObject({ release: { content: { workedExample } } });
});
