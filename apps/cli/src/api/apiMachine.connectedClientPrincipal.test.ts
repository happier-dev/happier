import { describe, expect, it } from 'vitest';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createClientActionMachineRpcExecutor } from '@/plugins/runtime/invocation/actions/clientActionMachineRpc';
import { createBrowserAutomationReverseDispatcher } from '@/daemon/browser/automation/reverseDispatch';
import { createClientActionReverseDispatcher } from '@/session/actions/clientActionReverseDispatch';
import { registerDaemonBrowserControlHandler } from '@/rpc/handlers/daemonBrowserControl';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { TEAM_SETUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { CURRENT_UI_CONTEXT_READ_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { ApiMachineClient } from './apiMachine';
import { readProvenMachineRpcAccountRequestV1, verifyRequesterAccountKeyProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { createMachineContentCodec } from './machine/machineStoredContent';
import type { StoredCredentials } from '@/persistence';
import { socketRpcCodec } from '@happier-dev/sync-client';
import type { Machine } from './types';

const plainMachine: Machine = { id: 'machine-plain-1', encryptionMode: 'plain', metadata: null, metadataVersion: 0,
  daemonState: null, daemonStateVersion: 0 };

describe('ApiMachineClient reverse client RPC principal', () => {
  it('proves the Account key to its Apps inside an encrypted request, and sends a Plain request unchanged', async () => {
    const ownerToken = `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`;
    const machineKey = new Uint8Array(32).fill(5);
    const installedCredentials: StoredCredentials = { token: ownerToken,
      encryption: { type: 'dataKey', machineKey, publicKey: new Uint8Array(32).fill(6) } };
    const target = { machineId: 'machine-e2ee-1', method: 'ui.context.read' };
    const encrypted: Machine = { ...plainMachine, id: target.machineId, encryptionMode: 'e2ee',
      encryptionKey: new Uint8Array(32).fill(7), encryptionVariant: 'dataKey' };
    const sent: unknown[] = [];
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, payload) => {
      sent.push((payload as { params?: unknown }).params);
      return { ok: false, error: 'closed', errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
    } });
    for (const machine of [encrypted, plainMachine]) {
      const client = new ApiMachineClient(ownerToken, machine, undefined, { installedCredentials });
      Reflect.set(client, 'socket', socket);
      await client.callConnectedClientRpc(target.method, { what: 'screen' }, { principalAccountId: 'owner' });
    }
    expect(sent).toHaveLength(2);
    const codec = createMachineContentCodec(encrypted);
    const { params } = await socketRpcCodec.decodeRequestParams({ mode: 'e2ee', cipher: {
      encryptRaw: async value => {
        const encoded = codec.encodeRpc(value);
        if (typeof encoded !== 'string') throw new Error('Expected encrypted Machine content');
        return encoded;
      }, decryptRaw: async value => codec.decodeRpc(value) } }, sent[0], `${target.machineId}:${target.method}`);
    const proven = readProvenMachineRpcAccountRequestV1(target, params);
    expect(proven.request).toMatchObject({ request: { what: 'screen' } });
    expect(verifyRequesterAccountKeyProofV1({ request: proven.request, proof: 'proof' in proven ? proven.proof : undefined,
      accepts: { contentKey: machineKey } })).toBe(true);
    expect(JSON.stringify(sent[1])).not.toContain('accountKeyProof');
  });

  it('sends no reverse client RPC for another Account through any daemon route into its own Apps', async () => {
    // MACH-PRINCIPAL-AUDIT-1116 A-R4 / SEC 1116C: the Machine socket reaches the daemon
    // Account's Apps; a hosted member's client, plugin or App-view Action never uses them.
    const emitted: string[] = [];
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, payload) => {
      emitted.push(String((payload as { method?: unknown }).method));
      return { ok: true, result: { v: 1, execution: { ok: true, result: {} } } };
    } });
    // Boundary fixture: a JWT-shaped daemon token whose subject is the Machine owner.
    const ownerToken = `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`;
    const client = new ApiMachineClient(ownerToken, plainMachine);
    Reflect.set(client, 'socket', socket);
    const plugin = createClientActionMachineRpcExecutor(() => client);
    const browser = createBrowserAutomationReverseDispatcher({ getMachineClient: () => client });
    const presenter = createClientActionReverseDispatcher(() => client);
    const contributed = { v: 1 as const, action: { pluginId: 'example.plugin', localId: 'open' }, input: null,
      surface: 'agent' as const, expectedContributorOccurrenceId: 'example.plugin:1' };
    const context = (accountId: string) => ({ surface: 'agent' as const, authority: 'account_automation' as const,
      runtimeAccountId: accountId, defaultSessionId: 'hosted-session' });
    const view = { browserSessionId: 'browser', viewId: 'app-view', actionKind: 'snapshot' };
    expect(await client.callConnectedClientRpc('ui.navigation', {}, { principalAccountId: 'member' }))
      .toEqual({ ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' });
    expect(await plugin(contributed, { principalAccountId: 'member' })).toMatchObject({ ok: false, actionHandlerInvocation: 'notStarted' });
    expect(await browser({ actionId: 'browser.automation.snapshot', input: view, context: context('member') } as never)).toMatchObject({ ok: false });
    // Typed client absence (inbox.get settles as status 'unavailable'), never a delivery.
    expect(await presenter({ actionId: 'inbox.get', input: {}, context: context('member') })).toEqual({ ok: true, result: { status: 'unavailable' } });
    // The member owns this turn and its renderer hint, but this Machine belongs to another Account.
    expect(await presenter({ actionId: CURRENT_UI_CONTEXT_READ_ACTION_ID, input: {}, context: {
      ...context('member'), serverId: 'home', authority: 'account_automation',
      actionCaller: { kind: 'session', sessionId: 'hosted-session', starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: { requestRef: 'hosted-turn', requester: { accountId: 'member', serverId: 'home' },
        persona: { serverId: 'home', sessionId: 'hosted-session' }, origin: null },
      sideChatUiRouteV1: { rendererId: 'owner-app' },
    } })).toMatchObject({ ok: false, errorCode: 'client_not_available' });
    expect(emitted).toEqual([]);
    await plugin(contributed, { principalAccountId: 'owner' });
    await browser({ actionId: 'browser.automation.snapshot', input: view, context: context('owner') } as never);
    await presenter({ actionId: 'inbox.get', input: {}, context: context('owner') });
    expect(emitted).toHaveLength(3);
  });

  it('explains when a Session Agent cannot reach its requester App to review a Team setup', async () => {
    const delivered: string[] = [];
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, payload) => {
      delivered.push(String((payload as { method?: unknown }).method));
      return { ok: true, result: { v: 1, execution: { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' } } };
    } });
    const ownerToken = `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`;
    const client = new ApiMachineClient(ownerToken, plainMachine);
    Reflect.set(client, 'socket', socket);
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      clientActionExecute: createClientActionReverseDispatcher(() => client) });
    const input = { serverId: 'home', homeId: 'home', machineId: plainMachine.id,
      repositories: [{ id: 'one', input: { serverId: 'home', machineId: plainMachine.id,
        source: { kind: 'folder', path: '/one' }, materialization: { kind: 'attach' } } }] };
    const context = {
      surface: 'agent', authority: 'account_automation', serverId: 'home',
      defaultSessionId: 'hosted-session', defaultSessionMachineId: plainMachine.id,
      actionCaller: { kind: 'session', sessionId: 'hosted-session', starterDepth: 0, turnDepth: 0 },
    } as const;
    expect(await executor.execute(TEAM_SETUP_RUN_ACTION_ID_V1, input, { ...context, runtimeAccountId: 'owner' }))
      .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(delivered).toHaveLength(1);

    const refusal = await executor.execute(TEAM_SETUP_RUN_ACTION_ID_V1, input, { ...context, runtimeAccountId: 'member' });
    expect(delivered).toHaveLength(1);
    expect(refusal).toMatchObject({
      ok: false, errorCode: 'client_not_available', effectAttempted: false,
      details: { reason: 'client_unavailable' },
    });
  });

  it('refuses a reverse call without an Account and keeps a manage-grantee login import out of the owner Apps', async () => {
    // P03 SEC-RPC: Machine manage admits the private login exchange; its native continuation must
    // carry the admitted actor, and an unattributed reverse call is refused at the send owner.
    const emitted: string[] = [];
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, payload) => {
      emitted.push(String((payload as { method?: unknown }).method));
      return { ok: true, result: { status: 'completed', records: [] } };
    } });
    const ownerToken = `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`;
    const client = new ApiMachineClient(ownerToken, plainMachine);
    Reflect.set(client, 'socket', socket);
    const handlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => unknown>();
    registerDaemonBrowserControlHandler({ registerHandler: (method, handler) => {
      handlers.set(method, handler as (raw: unknown, context?: RpcHandlerContext) => unknown);
    } }, { getNativeClient: () => client });
    const signal = new AbortController().signal;
    const admission = (actorAccountId: string): RpcHandlerContext => ({ signal, machineAdmission: { actorAccountId,
      custodianAccountId: 'owner', machineId: plainMachine.id, installationId: 'installation', role: 'manage', encryptionMode: 'plain' } });
    const view = { browserSessionId: 'browser', viewId: 'app-view', profileId: 'profile' };
    const cookies = { ...view, cookies: [{ name: 'sid', value: 'v', domain: 'example.test', path: '/', secure: true, httpOnly: true }] };
    const passkeys = { ...view, credentials: [] };
    const applyCookies = handlers.get(RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY)!;
    const applyPasskeys = handlers.get(RPC_METHODS.DAEMON_BROWSER_PROFILE_PASSKEYS_APPLY)!;

    await applyCookies(cookies, admission('owner'));
    await applyPasskeys(passkeys, admission('owner'));
    expect(emitted).toHaveLength(2);
    emitted.length = 0;

    await applyCookies(cookies, admission('member'));
    await applyPasskeys(passkeys, admission('member'));
    await applyCookies(cookies, { signal });
    await applyPasskeys(passkeys, { signal });
    expect.soft(emitted).toEqual([]);
    expect(await client.callConnectedClientRpc('ui.navigation', {}, {} as never))
      .toEqual({ ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' });
  });
});
