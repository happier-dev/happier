import { describe, expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '../actionExecutor.js';
import type { ActionId } from '../actionIds.js';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { createEmptyActionAutomationPortV1 } from './actionAutomationAdmission.testkit.js';
import { FOREIGN_PAGE_REFUSAL_CAUSE } from './foreignPageRefusal.js';

const PAGE = 'friend-computer';
const sessions: Readonly<Record<string, string>> = { shared: PAGE, private: 'own-laptop' };
const absentPorts = new Set(['interceptActionExecution', 'observeActionExecution', 'getCurrentWorkspaceWrites',
  'readActionApprovalProfileId', 'readSessionApprovalConsents', 'runActionOperation']);

/** Every port is a boundary; `reached` says whether the Action got past admission. */
async function ask(actionId: ActionId, input: unknown, context: Partial<ActionExecutorContext> = {}) {
  const reached: string[] = [];
  const deps = new Proxy({}, { get: (_target, port) => typeof port !== 'string' || absentPorts.has(port) ? undefined
    : port === 'actionAutomations' ? createEmptyActionAutomationPortV1()
    : port === 'readActionsSettings' ? () => ActionsSettingsV1Schema.parse({ v: 1 })
    : port === 'listContributedActionDefinitions' ? () => []
    : async () => { reached.push(port); return { ok: false, errorCode: 'reached', error: 'reached' }; } }) as ActionExecutorDeps;
  const result = await createActionExecutor(deps).execute(actionId, input, { surface: 'plugin', serverId: 'home', runtimeAccountId: 'guest',
    actionRequestId: 'request', actionCaller: { kind: 'plugin', pluginId: 'friend.widget', contributionLocalId: 'page' },
    foreignPage: { machineId: PAGE, readSessionMachineId: sessionId => sessions[sessionId] }, ...context });
  const refused = !result.ok && JSON.stringify(result.details ?? null).includes(FOREIGN_PAGE_REFUSAL_CAUSE);
  if (refused) expect(result).toMatchObject({ errorCode: 'permission_denied', effectAttempted: false });
  return { refused, reached };
}

describe('An Action asked for by a page from another person\'s computer', () => {
  it.each<readonly [string, ActionId, object, Partial<ActionExecutorContext>?]>([
    ['the Account\'s content', 'artifact.get', { artifactId: 'doc' }],
    ['the Account\'s settings', 'settings.get', {}],
    ['an Account Action that names that computer', 'machines.list', { machineId: PAGE }],
    ['every Session', 'session.list', {}, { sessionListAccess: 'mounted_ui' }],
    ['a Session on another computer', 'session.message.send', { sessionId: 'private', message: 'hi' }],
    ['a Session nobody knows the place of', 'session.message.send', { sessionId: 'unknown', message: 'hi' }],
    ['another Machine', 'search.settings.get', { machineId: 'own-laptop' }],
    ['a Machine Action without a Machine', 'search.settings.get', {}],
    ['another Machine in a nested role', 'projects.inspect', { workspace: { workspaceId: 'checkout', machineId: PAGE }, read: { targetMachineId: 'own-laptop' } }],
    ['a catalog on another Machine', 'providers.models.list', { machineId: 'own-laptop' }],
    ['the open tabs', 'workspace.tabs.list', {}],
    ['a plugin Action the mount did not place', 'action.invoke', { action: { pluginId: 'other.plugin', localId: 'run' }, input: {} }],
    ['an Ask for one of these', 'approval.request.create', { actionId: 'settings.get', actionArgs: {} }],
    ['the Session it is mounted in, on another computer', 'session.transcript.get', {}, { defaultSessionId: 'private' }],
    ['that computer when the App knows none', 'search.settings.get', { machineId: PAGE }, { foreignPage: { machineId: null, readSessionMachineId: () => null } }],
  ])('is refused for %s', async (_name, actionId, input, context) => {
    expect(await ask(actionId, input, context)).toEqual({ refused: true, reached: [] });
  });

  it.each<readonly [string, ActionId, object, Partial<ActionExecutorContext>?]>([
    ['a Session on that computer', 'session.transcript.get', { sessionId: 'shared' }],
    ['the Session it is mounted in', 'session.transcript.get', {}, { defaultSessionId: 'shared' }],
    ['that computer', 'search.settings.get', { machineId: PAGE }],
    ['a workspace on that computer', 'projects.inspect', { workspace: { workspaceId: 'checkout', machineId: PAGE } }],
    ['what Happier can do', 'action.spec.search', { query: 'run' }],
    ['showing a tab', 'workspace.tabs.activate', { tabId: 'tab' }],
    ['opening a link', 'links.openExternal', { url: 'https://example.test' }],
    ['a plugin Action the mount placed there', 'action.invoke', { action: { pluginId: 'friend.widget', localId: 'run' }, input: { sessionId: 'private' } },
      { expectedContributedActionOccurrenceId: 'occurrence' }],
  ])('keeps %s', async (_name, actionId, input, context) => {
    expect((await ask(actionId, input, context)).refused).toBe(false);
  });

  it('stays unchanged for every other page', async () => {
    for (const [actionId, input] of [['settings.get', {}], ['session.list', {}], ['search.settings.get', { machineId: 'own-laptop' }]] as const) {
      expect((await ask(actionId, input, { foreignPage: undefined })).refused, actionId).toBe(false);
    }
  });
});
