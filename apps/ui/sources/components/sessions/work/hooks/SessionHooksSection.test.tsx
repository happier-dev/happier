import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ManagedSessionHookRequestV1Schema, ManagedSessionHookResultV1Schema,
    type ManagedSessionHookResultV1 } from '@happier-dev/protocol/sessions/external/hookManagementV1';

import { createDeferred, createSessionAccessFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { Session } from '@/sync/domains/state/storageTypes';
// The real Codex producer: only its app-server connection is simulated, with the wire replies its own suite records.
import { createCodexManagedHooks } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/managedHooks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const SESSION = 's1';
const OWN = '/repo/.codex/hooks.json:stop:0:0';
const POLICY = '/policy/requirements.toml:stop:0:0';

function createCodexHost() {
    const enabled = new Map([[OWN, true], [POLICY, true]]);
    const writes: unknown[] = [];
    const vendor = { refusesWrite: false };
    const hook = { key: OWN, eventName: 'stop', handlerType: 'command', isManaged: false, sourcePath: '/Users/tester/repo/.codex/hooks.json',
        source: 'project', displayOrder: 0, enabled: true, currentHash: 'sha256:example', trustStatus: 'trusted', timeoutSec: 8, command: 'notify' };
    const client = {
        async request(method: string, params: unknown) {
            if (method === 'hooks/list') return { data: [{ cwd: '/repo', warnings: [], errors: [], hooks: [
                { ...hook, enabled: enabled.get(OWN) },
                { ...hook, key: POLICY, sourcePath: '/policy/requirements.toml', source: 'mdm', isManaged: true, trustStatus: 'managed', enabled: enabled.get(POLICY) },
            ] }] };
            writes.push(params);
            if (vendor.refusesWrite) return { status: 'okOverridden', version: 'latest', filePath: '/home/user/.codex/config.toml', overriddenMetadata: null };
            enabled.set(OWN, !enabled.get(OWN));
            return { status: 'ok', version: 'latest', filePath: '/home/user/.codex/config.toml', overriddenMetadata: null };
        },
    };
    const operations = createCodexManagedHooks(() => ({ client: client as never, threadId: 'vendor-thread' }));
    return { writes, vendor, respond: async (raw: unknown): Promise<unknown> => {
        const request = ManagedSessionHookRequestV1Schema.parse(raw);
        if (request.operation === 'list') {
            const result = await operations.list();
            return result.ok ? { ok: true, operation: 'list', sessionId: SESSION, hooks: result.hooks } : result;
        }
        const result = await operations.setEnabled!(request);
        return result.ok ? { ...result, operation: 'set_enabled', sessionId: SESSION, hookId: request.hookId } : result;
    } };
}

const browser = await installBrowserRuntimeForTests({ url: 'https://hooks.test/' });
afterAll(() => browser.restore());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let respond: (raw: unknown) => unknown;
const rpcs = installSessionActionRpcBoundary(request => {
    if (request.method !== `${SESSION}:${SESSION_RPC_METHODS.SESSION_MANAGED_HOOKS}`) throw new Error(`Unexpected RPC ${request.method}`);
    return respond(request.params);
}, { transformAcknowledgement: acknowledgement => {
    const result: unknown = acknowledgement.result;
    return result === 'unreachable' ? { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE } : acknowledgement;
} });
const hookRpcs = () => rpcs.filter(request => request.method.endsWith(SESSION_RPC_METHODS.SESSION_MANAGED_HOOKS))
    .map(request => ManagedSessionHookRequestV1Schema.parse(request.params).operation);
await loadSyncSingletonForTests();
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { sessionInfoDisclosuresState } = await import('@/sync/domains/state/disclosureUiState');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { sync } = await import('@/sync/sync');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
const { SessionSetupSections } = await import('@/components/sessions/work/SessionSetupSections');
const initialState = getStorage().getState();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let credentials: Awaited<ReturnType<typeof TokenStorage.getCredentialsForServerUrl>>;
let serverId = '';
let alert: MockInstance<typeof Modal.alert>;

beforeEach(async () => {
    await homes.reset();
    getStorage().setState(initialState, true);
    serverId = await homes.addHome({ name: 'Hooks Home', serverUrl: 'https://hooks-home.test',
        serverIdentityId: 'srv_hooks_home', accountId: 'hooks-account', currentAccount: true });
    credentials = await TokenStorage.getCredentialsForServerUrl('https://hooks-home.test', { serverId });
    if (!credentials) throw new Error('Hooks Home Account was not restored');
    connection = await restoreServerAccountForTest({ serverUrl: 'https://hooks-home.test', serverIdentityId: 'srv_hooks_home',
        accountId: 'hooks-account', credentials, request: homes.request });
    await sync.awaitBootstrapForegroundAcquisition();
    rpcs.length = 0;
    alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
    standardCleanup();
    sessionInfoDisclosuresState.remove('hooks');
    alert.mockRestore();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    getStorage().setState(initialState, true);
});

const MACHINE_ID = 'machine_1';
/** The Session's Machine as the Home serves it; Action admission reads its target before the Session RPC. */
async function publishMachine(online: boolean) {
    const machine = createMachineFixture({ id: MACHINE_ID, active: online, activeAt: online ? Date.now() : 1 });
    homes.answer(serverId, `/v1/machines/${MACHINE_ID}`, { body: { machine: createPlainMachineRowFixture({ id: MACHINE_ID, accountId: 'hooks-account', machine }) } });
    await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'hooks-account' }, [machine]); });
}

async function renderSetup(overrides: Partial<Session> = {}, machineOnline = true) {
    await publishMachine(machineOnline);
    const session = installSessionActionFixture({ homes, storage: getStorage(), serverId, session: { id: SESSION, active: true,
        metadata: { flavor: 'codex', path: '/Users/tester/repo', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine_1' }, ...overrides } });
    const element = (current: Session) => <InjectedAuthProvider credentials={credentials}><ModalProvider>
        <SessionSetupSections session={current} serverId={serverId} /></ModalProvider></InjectedAuthProvider>;
    const screen = await renderScreen(element(session));
    return { screen, update: (patch: Partial<Session>) => screen.update(element({ ...session, ...patch })) };
}
type Screen = Awaited<ReturnType<typeof renderSetup>>['screen'];
const pressHooksRow = (screen: Screen) => screen.pressByTestIdAsync('session-setup-hooks:row');
const shown = async (screen: Screen, testID: string) => {
    await vi.waitFor(() => expect(screen.findByTestId(testID)).not.toBeNull());
    return screen.findByTestId(testID)!;
};
const isOn = (screen: Screen, id: string) => screen.tree.root.findAll(node => node.props.testID === `session-setup-hooks-switch:${id}`
    && typeof node.props.value === 'boolean')[0]?.props.value as boolean | undefined;
const pressHook = async (screen: Screen, id: string) => {
    const row = screen.findByTestId(`session-setup-hooks-row:${id}`)!;
    await act(async () => { void (row.props.onPress ?? row.props.onClick)(); });
};

it('lists the Agent’s hooks when opened, turns one off with its switch alone, and reads the same answer when reopened', async () => {
    const codex = createCodexHost();
    respond = codex.respond;
    const { screen } = await renderSetup();
    expect(hookRpcs()).toEqual([]);
    await pressHooksRow(screen);
    await shown(screen, `session-setup-hooks-row:${OWN}`);
    expect(screen.getTextContent()).toContain('~/repo/.codex/hooks.json');
    expect(isOn(screen, OWN)).toBe(true);
    // Policy owns this one: its value reads, with nothing to press.
    expect(screen.findByTestId(`session-setup-hooks-row:${POLICY}`)).not.toBeNull();
    expect(isOn(screen, POLICY)).toBeUndefined();

    const confirmation = holdNativeConfirmation();
    await pressHook(screen, OWN);
    await vi.waitFor(() => expect(isOn(screen, OWN)).toBe(false));
    expect(confirmation.presented).toEqual([]);
    expect(codex.writes).toHaveLength(1);
    // The host's list after the change is read once, so the screen shows what the Agent now has.
    await vi.waitFor(() => expect(hookRpcs()).toEqual(['list', 'set_enabled', 'list']));

    // Reopening Session Info: the device remembers the row open, and the list is read again from the host.
    await screen.unmount();
    const reopened = (await renderSetup()).screen;
    await vi.waitFor(() => expect(hookRpcs()).toEqual(['list', 'set_enabled', 'list', 'list']));
    await vi.waitFor(() => expect(isOn(reopened, OWN)).toBe(false));
    expect(alert).not.toHaveBeenCalled();
});

it('keeps known hooks usable and offers Retry when the list fails after a switch', async () => {
    const codex = createCodexHost();
    let failList = false;
    respond = raw => {
        if (failList && ManagedSessionHookRequestV1Schema.parse(raw).operation === 'list') {
            return { ok: false, diagnostic: { code: 'operation_failed', retryable: false } };
        }
        return codex.respond(raw);
    };
    const { screen } = await renderSetup();
    await pressHooksRow(screen);
    await shown(screen, `session-setup-hooks-row:${OWN}`);
    expect(isOn(screen, OWN)).toBe(true);
    failList = true;
    await pressHook(screen, OWN);

    const failureId = 'session-setup-hooks-failure';
    await shown(screen, failureId);
    expect(isOn(screen, OWN)).toBe(false);
    expect(isHeld(screen, OWN)).toBe(false);
    expect(screen.findByTestId(`session-setup-hooks-row:${POLICY}`)).not.toBeNull();
    expect(isOn(screen, POLICY)).toBeUndefined();

    await pressHook(screen, OWN);
    await vi.waitFor(() => expect(isOn(screen, OWN)).toBe(true));
    expect(codex.writes).toHaveLength(2);

    const retry = screen.tree.root.findAll(node => node.props.testID === failureId && node.props.action)[0]?.props.action;
    expect(retry).toBeDefined();
    failList = false;
    await act(async () => { retry.onPress(); });
    await vi.waitFor(() => expect(screen.findByTestId(failureId)).toBeNull());
    expect(isOn(screen, OWN)).toBe(true);
});

it('shows the Agent’s refusal beside what it still reports', async () => {
    const codex = createCodexHost();
    respond = codex.respond;
    const { screen } = await renderSetup();
    await pressHooksRow(screen);
    await shown(screen, `session-setup-hooks-row:${OWN}`);
    codex.vendor.refusesWrite = true;
    await pressHook(screen, OWN);
    await vi.waitFor(() => expect(hookRpcs()).toEqual(['list', 'set_enabled', 'list']));
    expect(alert.mock.calls[0]?.[1]).toBe(t('sessionHooks.changeRefused'));
    expect(isOn(screen, OWN)).toBe(true);
});

/** File hooks that share one switch, as a host reports them when an all-hooks key covers every file. */
function createSharedSwitchHost() {
    const enabled = { value: true };
    const row = (id: string, name: string) => ({ id, name, event: 'Stop', source: `/Users/tester/repo/.github/hooks/${name}`,
        scope: 'workspace' as const, enabled: enabled.value, restartRequired: true, policyReadOnly: false });
    return { respond: (raw: unknown): ManagedSessionHookResultV1 => {
        const request = ManagedSessionHookRequestV1Schema.parse(raw);
        if (request.operation === 'list') return { ok: true, operation: 'list', sessionId: SESSION,
            hooks: [row('h1', 'review.json'), row('h2', 'notify.json')] };
        enabled.value = request.enabled;
        return { ok: true, operation: 'set_enabled', sessionId: SESSION, hookId: request.hookId, enabled: request.enabled, restartRequired: true };
    } };
}
const isHeld = (screen: Screen, id: string) => screen.tree.root.findAll(node => node.props.testID === `session-setup-hooks-switch:${id}`
    && typeof node.props.disabled === 'boolean')[0]?.props.disabled as boolean | undefined;

it('shows every row the host changed after one switch, without reopening', async () => {
    respond = createSharedSwitchHost().respond;
    const { screen } = await renderSetup();
    await pressHooksRow(screen);
    await shown(screen, 'session-setup-hooks-row:h2');
    await pressHook(screen, 'h1');
    await vi.waitFor(() => expect(hookRpcs()).toEqual(['list', 'set_enabled', 'list']));
    await vi.waitFor(() => expect(isOn(screen, 'h2')).toBe(false));
    expect(isOn(screen, 'h1')).toBe(false);
});

it('holds every switch while one change waits for the host, and frees them with its answer', async () => {
    const host = createSharedSwitchHost();
    const answered = createDeferred<void>();
    respond = async raw => {
        if (ManagedSessionHookRequestV1Schema.parse(raw).operation === 'set_enabled') await answered.promise;
        return host.respond(raw);
    };
    const { screen } = await renderSetup();
    await pressHooksRow(screen);
    await shown(screen, 'session-setup-hooks-row:h2');
    expect(isHeld(screen, 'h2')).toBe(false);
    await pressHook(screen, 'h1');
    await vi.waitFor(() => expect(isHeld(screen, 'h1')).toBe(true));
    expect(isHeld(screen, 'h2')).toBe(true);
    await act(async () => { answered.resolve(); });
    await vi.waitFor(() => expect(isHeld(screen, 'h2')).toBe(false));
    expect(isOn(screen, 'h1')).toBe(false);
});

it('says a change waits for a restart only where the host says so', async () => {
    // The row shape `createManagedSessionHookFileOperations` returns for a vendor hook file.
    const hook = { id: 'a'.repeat(64), name: 'format', event: 'PostToolUse', source: '/Users/tester/repo/.kiro/hooks/format.json',
        scope: 'workspace', enabled: true, restartRequired: true, policyReadOnly: false };
    respond = () => ManagedSessionHookResultV1Schema.parse({ ok: true, operation: 'list', sessionId: SESSION, hooks: [hook] });
    const { screen } = await renderSetup();
    await pressHooksRow(screen);
    await shown(screen, `session-setup-hooks-row:${hook.id}`);
    expect(screen.getTextContent()).toContain(t('sessionHooks.restartToApply'));
    respond = createCodexHost().respond;
    await screen.unmount();
    const reopened = (await renderSetup()).screen;
    await shown(reopened, `session-setup-hooks-row:${OWN}`);
    expect(reopened.getTextContent()).not.toContain(t('sessionHooks.restartToApply'));
});

it.each([
    { name: 'an Agent without hook support', answer: { ok: false, diagnostic: { code: 'unsupported', retryable: false } } satisfies ManagedSessionHookResultV1,
        testID: 'session-setup-hooks-failure', title: 'sessionHooks.unsupported', retries: false },
    { name: 'a vendor read that cannot be retried', answer: { ok: false, diagnostic: { code: 'operation_failed', retryable: false } } satisfies ManagedSessionHookResultV1,
        testID: 'session-setup-hooks-failure', title: 'sessionHooks.readFailed', retries: false },
    { name: 'a vendor read that can be retried', answer: { ok: false, diagnostic: { code: 'operation_failed', retryable: true } } satisfies ManagedSessionHookResultV1,
        testID: 'session-setup-hooks-failure', title: 'sessionHooks.readFailed', retries: true },
    { name: 'a Session RPC that could not be delivered', answer: 'unreachable', testID: 'session-setup-hooks-failure', title: null, retries: true },
    { name: 'no hooks', answer: { ok: true, operation: 'list', sessionId: SESSION, hooks: [] } satisfies ManagedSessionHookResultV1,
        testID: 'session-setup-hooks-empty', title: 'sessionHooks.empty', retries: false },
] as const)('explains $name', async ({ answer, testID, title, retries }) => {
    respond = () => answer;
    const { screen } = await renderSetup();
    await pressHooksRow(screen);
    await shown(screen, testID);
    if (title) expect(screen.getTextContent()).toContain(t(title));
    const retry = screen.tree.root.findAll(node => node.props.testID === testID && node.props.action)[0]?.props.action as { onPress: () => void } | undefined;
    expect(retry !== undefined).toBe(retries);
    if (!retry) return;
    respond = createCodexHost().respond;
    await act(async () => { retry.onPress(); });
    await shown(screen, `session-setup-hooks-row:${OWN}`);
});

it('asks nothing of a stopped Session, and reads once it runs', async () => {
    respond = createCodexHost().respond;
    const { screen, update } = await renderSetup({ active: false });
    await pressHooksRow(screen);
    await shown(screen, 'session-setup-hooks-not-running');
    expect(hookRpcs()).toEqual([]);
    await update({ active: true });
    await shown(screen, `session-setup-hooks-row:${OWN}`);
    expect(hookRpcs()).toEqual(['list']);
});

it('names the offline Machine, and reads when it comes back', async () => {
    respond = createCodexHost().respond;
    const { screen } = await renderSetup({}, false);
    await pressHooksRow(screen);
    await shown(screen, 'session-setup-hooks-offline');
    expect(hookRpcs()).toEqual([]);
    await publishMachine(true);
    await shown(screen, `session-setup-hooks-row:${OWN}`);
    expect(hookRpcs()).toEqual(['list']);
});

it('says why the host won’t change a row, and shows no On or Off for a state it couldn’t read', async () => {
    // Rows in the shape the file host (managedSessionHookFiles) reports for Copilot-style settings files.
    const row = (id: string, extra: Record<string, unknown>) => ({ id, name: `${id}.json`, event: '', scope: 'workspace',
        source: `/Users/tester/repo/.github/hooks/${id}.json`, restartRequired: true, ...extra });
    respond = () => ManagedSessionHookResultV1Schema.parse({ ok: true, operation: 'list', sessionId: SESSION, hooks: [
        row('settings', { name: 'settings.json', kind: 'all_hooks_setting', enabled: false, policyReadOnly: false }),
        row('vetoed', { enabled: false, policyReadOnly: true, readOnlyReason: 'all_hooks_setting' }),
        row('broken', { enabled: null, policyReadOnly: true, readOnlyReason: 'unreadable' }),
        row('commented', { enabled: true, policyReadOnly: true, readOnlyReason: 'edit_in_file' }),
        row('legacy', { enabled: false, policyReadOnly: true, readOnlyReason: 'legacy_file' }),
        row('locked', { scope: 'managed', enabled: true, policyReadOnly: true, readOnlyReason: 'policy' }),
    ] });
    const { screen } = await renderSetup();
    await pressHooksRow(screen);
    await shown(screen, 'session-setup-hooks-row:locked');
    const text = screen.getTextContent();
    for (const reason of ['allHooksSetting', 'unreadable', 'editInFile', 'legacyFile', 'policy'] as const) {
        expect(text).toContain(t(`sessionHooks.readOnlyReason.${reason}`));
    }
    // The all-hooks setting reads by its localized name and is the one row that switches.
    expect(text).toContain(t('sessionHooks.allHooksSetting'));
    expect(text).not.toContain('settings.json ·');
    expect(isOn(screen, 'settings')).toBe(false);
    for (const id of ['vetoed', 'broken', 'commented', 'legacy', 'locked']) expect(isOn(screen, id)).toBeUndefined();
    const detail = (id: string) => screen.tree.root.findAll(node => node.props.testID === `session-setup-hooks-row:${id}`
        && 'detail' in node.props)[0]?.props.detail as string | undefined;
    expect(detail('broken')).toBeUndefined();
    expect(detail('vetoed')).toBe(t('common.off'));
    expect(detail('legacy')).toBe(t('common.off'));
    expect(detail('locked')).toBe(t('common.on'));
    expect(text).not.toContain(t('sessionHooks.readOnly'));
});

it('keeps hooks to the Session’s owner', async () => {
    respond = createCodexHost().respond;
    const { screen } = await renderSetup({ access: createSessionAccessFixture('edit') });
    expect(screen.findByTestId('session-setup-skills:row')).not.toBeNull();
    expect(screen.findByTestId('session-setup-hooks:row')).toBeNull();
});
