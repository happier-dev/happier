import { afterEach, expect, it, vi } from 'vitest';

import axios from '@/api/client/credentialAxios';
import { bindHeldWorkflowRun } from '@/persistence';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { createActionAutomationInvocationV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, AutomationActionAdmitResultV1Schema } from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema, OpenedActionTriggerV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

afterEach(() => vi.restoreAllMocks());

const carried = (machineId: string) => OpenedActionTriggerV1Schema.parse({ automationId: 'automation', triggerId: 'before', triggerRevision: 1,
  trigger: { kind: 'action', phase: 'before', mode: 'notify', actionIds: ['session.spawn_new'],
    filter: { v: 1, all: [{ op: 'eq', field: '/machineId', value: machineId }] } } });
const skipped = [{ code: 'action_automation_skipped', reason: 'content_unavailable', automationId: 'automation', triggerId: 'before', workflowId: 'workflow' }];

it.each([
  { name: 'its condition matches', rules: [carried('friend-machine')], row: {}, starts: true, notices: [] },
  { name: 'its condition does not match', rules: [carried('other-machine')], row: {}, starts: false, notices: [] },
  { name: 'it was changed after the start', rules: [carried('friend-machine')], row: { triggerRevision: 2 }, starts: false, notices: skipped },
  { name: 'the Home names another mode than the person chose', rules: [carried('friend-machine')], row: { mode: 'wait' }, starts: false, notices: skipped },
  { name: 'the start brought no rule', rules: undefined, row: {}, starts: false, notices: skipped },
])('uses an encrypted guest\'s own "Before a Session starts" rule on another computer as their start brought it ($name)', async ({ name, rules, row, starts, notices }) => {
  const features = FeaturesResponseSchema.parse({ features: { workflows: { enabled: true } } });
  // The index is kept per Account and Home address, so every case has its own.
  const account = `guest ${name}`;
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: account })).toString('base64url')}.signature`;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  const admitted: unknown[] = [];
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    const path = new URL(String(config.url)).pathname;
    if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [{
      automationId: 'automation', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1, ownerAccountId: account,
      actionIds: ['session.spawn_new'], phase: 'before', mode: 'notify',
      ownDefinitionEnvelope: { t: 'encrypted', c: Buffer.alloc(80, 7).toString('base64') }, ...row }] }) };
    if (path !== AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1) return { status: 404, data: { error: 'not_found' } };
    admitted.push(config.data);
    return { status: 200, data: AutomationActionAdmitResultV1Schema.parse({ results: [{ kind: 'admitted', automationId: 'automation', triggerId: 'before', runId: 'rule-run' }] }) };
  });
  const credentials = bindHeldWorkflowRun({ token, encryption: null }, { runId: 'run', birth: { runDataKey: 'unused', dataEncryptionKey: 'unused',
    launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
    ...(rules ? { sessionStartRules: rules } : {}) } });
  const port = createCliActionDeps({ token, credentials, sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'home', serverIdentityId: 'srv_home',
    serverHttpBaseUrl: 'https://guest-rule.test', isCredentialCurrent: async () => true }).actionAutomations;
  if (!port || port.capability === 'notEvaluated' || !port.start) throw new Error('Expected the Account\'s rules');
  const context = { surface: 'agent' as const, authority: 'account_automation' as const, runtimeAccountId: account, serverId: 'home', serverIdentityId: 'srv_home',
    actionRequestId: 'workflow:run:step', defaultSessionMachineId: 'friend-machine' };
  const selection = await port.select({ actionId: 'session.spawn_new', input: {}, context });
  const started = await port.start({ selected: selection.before, actionId: 'session.spawn_new', input: {},
    context: { ...context, actionAutomationAdmission: createActionAutomationInvocationV1({ actionId: 'session.spawn_new', context, selection, port }) } });
  expect(started).toEqual({ runs: starts ? [{ automationId: 'automation', triggerId: 'before', runId: 'rule-run' }] : [], notices });
  expect(admitted).toHaveLength(starts ? 1 : 0);
  // The Home learns that a Session starts and where, never the condition.
  if (starts) expect(JSON.stringify(admitted)).not.toContain('filter');
});
