import { describe, expect, it } from 'vitest';

import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { createAccountProviderActionExecuteV1 } from '../providers/connections/accountProviderActionV1.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogV1 } from '../providers/connections/connectionRowsV1.js';
import { normalizeCustomProviderTemplateV1 } from '../providers/connections/normalizeCustomTemplateV1.js';
import { createProviderErrorV1 } from '../providers/errors.js';
import { createProviderActionExecuteV1 } from '../providers/executeProviderActionV1.js';
import { parseProviderActionRequestV1 } from '../providers/providerActionsV1.js';
import { createActionExecutor } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';

const NOT_ENABLED = createProviderErrorV1('provider_not_enabled_on_machine', { connectionId: 'pc_work', machineId: 'studio' });
const NOT_ENABLED_TEXT = 'The Provider "pc_work" is not enabled on the computer "studio" (provider_not_enabled_on_machine). '
  + 'Enable it for that computer in Settings > Providers, or with "happier providers enable pc_work --machine studio".';
const ALL_COMPUTERS = createProviderErrorV1('provider_account_scope_required', { connectionId: 'pc_work', machineId: 'studio' });
const ALL_COMPUTERS_TEXT = 'This Provider connection is turned on and off for all computers together, not for one alone. Nothing was changed. '
  + '(provider_account_scope_required) To switch it for all computers, use Settings > Providers, or run "happier providers enable pc_work" '
  + 'or "happier providers disable pc_work" without --machine.';

const ASKING = { kind: 'session', sessionId: 'asking', starterDepth: 0, turnDepth: 0 } as const;
const AGENT = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;

const CASES = [
  { what: 'turning it on for one computer', actionId: 'providers.connections.enabled.set', code: NOT_ENABLED.code, text: NOT_ENABLED_TEXT,
    details: NOT_ENABLED, input: { action: 'setEnabled', scope: 'machine', connectionId: 'pc_work', machineId: 'studio', enabled: true } },
  { what: 'turning it off for one computer', actionId: 'providers.connections.enabled.set', code: ALL_COMPUTERS.code, text: ALL_COMPUTERS_TEXT,
    details: ALL_COMPUTERS, input: { action: 'setEnabled', scope: 'machine', connectionId: 'pc_work', machineId: 'studio', enabled: false } },
  { what: 'a Session start', actionId: 'session.spawn_new', code: 'spawn_failed', text: NOT_ENABLED_TEXT,
    // A stored start keeps no details beyond its cause.
    details: undefined, input: {
      creationKey: 'ask-start', executionTarget: { serverId: 'home', machineId: 'studio' }, directory: { kind: 'path', path: '/workspace' },
      organizationPlacement: { sectionId: null, tagIds: [] },
      agentTarget: AGENT } },
] as const;

describe('a refused Provider after an approval', () => {
  it.each(CASES)('tells the asking Agent and the approval in words why $what was refused', async ({ actionId, input, code, text, details }) => {
    let stored: ApprovalRequestV2 | null = null;
    let catalog: ProviderConnectionsCatalogV1 = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
    const messages: unknown[] = [];
    const account = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 1, readDefinitions: async () => [],
      readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
      writeCatalog: async write => { catalog = write.catalog; return { status: 'updated' }; } });
    // The connection is on for all computers together, so one computer alone can't be switched off.
    expect(await account(parseProviderActionRequestV1('providers.connections.create_custom', { action: 'createCustom', connectionId: 'pc_work',
      template: normalizeCustomProviderTemplateV1({ name: 'Work', protocol: 'openai-chat', catalog: 'manual', baseUrl: 'https://models.example.test/v1' }),
      savedSecretId: null, enable: true }), {})).toMatchObject({ ok: true });
    // Artifact rows, the computer's answer, the Session start and the Session sender are the boundaries.
    const executor = createActionExecutor({
      isApprovalExecutionOriginCurrent: async () => true,
      resolveAgentStartContext: async () => ({ caller: ASKING, baseline: { machineId: 'studio', directory: '/workspace', configuration: { agentTarget: AGENT } },
        roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'yolo' }),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'ask' }; },
      approvalsGet: async () => stored && structuredClone(stored),
      approvalsUpdate: async ({ request }) => {
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored!, next);
        if (transition.ok) stored = structuredClone(next);
        return transition.ok ? { ok: true } : transition;
      },
      sessionSendMessage: async sent => { messages.push(JSON.parse(sent.message)); return { status: 'accepted', localId: sent.localId }; },
      sessionSpawnNew: async () => ({ type: 'error', code: 'spawn_failed', retryable: false, providerError: NOT_ENABLED,
        launchError: { kind: 'launch_error', code: NOT_ENABLED.code, message: NOT_ENABLED.code } }),
      providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {}, account,
        rpc: async () => ({ status: 'error', error: NOT_ENABLED }), setDefault: async () => ({ status: 'unchanged' }) }),
    });
    const home = { serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account' };
    const asked = await executor.execute(actionId, input, { ...home, surface: 'agent', authority: 'account_automation',
      actionRequestId: 'ask', defaultSessionId: 'asking', defaultSessionMachineId: 'studio',
      actionCaller: ASKING, callerPermissionMode: 'default', sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }) });
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });

    const answer = { ok: false, errorCode: code, error: text, ...(details ? { details } : { failureCause: { errorCode: NOT_ENABLED.code } }) };
    const decided = await executor.execute('approval.request.decide', { artifactId: 'ask', decision: 'approve' },
      { ...home, surface: 'ui', authority: 'present_user' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { execution: answer } });
    expect(stored).toMatchObject({ status: 'failed', execution: answer });
    expect(messages).toMatchObject([{ artifactId: 'ask', actionId, execution: answer }]);
  });
});
