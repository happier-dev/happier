import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPermissionMode } from '@happier-dev/protocol/sessions/metadata/sessionPermissionModes';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 as PROFILE_KIND } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { buildSessionRunnerUnavailableRefusal, createRpcCallError, MACHINE_RPC_UNREACHABLE_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionPersonChoicesV1Schema } from '@happier-dev/protocol/sessions/control/sessionPersonChoicesV1';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderWithAppProviders } from '@/dev/testkit/render/renderWithAppProviders';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { clearMachineRequestReachabilityForMachine } from '@/sync/domains/machines/reachability/machineReachability';
import { getActiveServerId, setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { settingsParse } from '@/sync/domains/settings/settings';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { storage } from '@/sync/domains/state/storage';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { admitHomeCredential, publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

// The Home's two answers: the person's saved Settings, and the call to their Session on the other computer.
const home = vi.hoisted(() => ({ version: 1, off: [] as string[], calls: [] as { sessionId: string; method: string; payload: unknown }[],
    reachable: true, refused: false, runnerUnavailable: false, approvalOff: false, preference: undefined as 'wait' | 'ask' | undefined, autoWait: false, settingsReads: 0, hold: null as Promise<void> | null }));
vi.mock('@/sync/ops/actions/actionAccountContext', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/ops/actions/actionAccountContext')>();
    return {
        ...actual,
        captureLazyActionAccountContext: async (...args: Parameters<typeof actual.captureLazyActionAccountContext>) => ({
            ...(args[0]?.startsWith('server-')
                ? { accountId: 'alice', accountLifetime: lifetime(), assertCurrent: () => {}, dispose: () => {} }
                : await actual.captureLazyActionAccountContext(...args)),
            request: async () => { throw new Error('No other Home responses in this test'); },
            readArtifactContents: async ([id]: string[]) => [{
                status: 'fulfilled', value: { artifactId: id, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
                    header: { kind: PROFILE_KIND, name: 'Saved profile' },
                    body: JSON.stringify({ kind: PROFILE_KIND, profile: { name: 'Saved profile', description: 'Private description',
                        actions: { 'session.fork': { enabled: !home.approvalOff } } } }) },
            }],
            readRawSettingsSnapshot: async () => {
                home.settingsReads += 1;
                return { version: home.version, raw: {
                    actionsSettingsV1: { v: 1, actions: Object.fromEntries(home.off.map(id => [id, { enabled: false, disabledSurfaces: [], approvalRequiredSurfaces: [] }])),
                        machineApprovalProfiles: { 'own-computer': 'careful' } },
                    ...(home.preference ? { usageLimitRecoveryPreference: home.preference } : {}),
                    usageLimitRecoverySettingsV1: { mode: home.autoWait ? 'auto_wait' : 'ask', customResumePrompt: 'Keep this text private' },
                } };
            },
        }),
    };
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
    sessionRpcWithServerAccountScope: async ({ sessionId, method, payload }: { sessionId: string; method: string; payload: unknown }) => {
        home.calls.push({ sessionId, method, payload });
        await home.hold;
        if (home.refused) throw createRpcCallError({ error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN });
        if (home.runnerUnavailable) throw createRpcCallError(buildSessionRunnerUnavailableRefusal());
        if (!home.reachable) throw createRpcCallError({ error: 'Machine unreachable', errorCode: MACHINE_RPC_UNREACHABLE_ERROR_CODE });
        return { ok: true };
    },
}));

const { observeActionChoicesElsewhere, tellSessionElsewhere } = await import('./tellSessionsElsewhere');

const access = { custodian: { accountId: 'bob', displayName: 'Bob' }, role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' } as const;
let serverNumber = 0;
let serverId = '';
const lifetime = (): ServerAccountScopeLifetime => ({ scope: { serverId, accountId: 'alice' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) });

function put(sessionId: string, over: { mode?: SessionPermissionMode; at?: number; active?: boolean; role?: 'owner' | 'recipient'; encryptionMode?: 'e2ee' | 'plain'; machineId?: string; approvalProfileId?: string } = {}) {
    const metadata = { path: '/repo', host: 'host', machineId: over.machineId ?? 'machine-bob',
        ...(over.approvalProfileId ? { approvalProfileId: over.approvalProfileId } : {}),
        ...(over.mode ? { permissionMode: over.mode, permissionModeUpdatedAt: over.at ?? 10 } : {}) };
    storage.setState(state => ({ sessions: { ...state.sessions, [sessionId]: { ...createSessionFixture({ id: sessionId, metadata }), serverId,
        active: over.active ?? true, encryptionMode: over.encryptionMode ?? 'e2ee', metadataLayoutVersion: 1, ownerMetadataView: metadata,
        access: over.role === 'recipient' ? { role: 'recipient' } : { role: 'owner' } } as never } }));
}
const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };
const sent = () => home.calls.map(call => {
    expect(call.method).toBe(SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1);
    return SessionPersonChoicesV1Schema.parse(call.payload);
});
const saveSettings = () => storage.setState({ settings: settingsParse({}), settingsVersion: home.version });

beforeEach(() => {
    serverNumber += 1;
    serverId = `server-${serverNumber}`;
    Object.assign(home, { version: 1, off: [], calls: [], reachable: true, refused: false, runnerUnavailable: false, hold: null, approvalOff: false, preference: undefined, autoWait: false, settingsReads: 0 });
    storage.setState({ sessions: {}, settingsVersion: null, machineListByServerId: { [serverId]: [
        createHydratedPlainMachineFixture({ id: 'machine-bob', accountId: 'bob', machine: { access } }),
        createHydratedPlainMachineFixture({ id: 'machine-own', accountId: 'alice' }),
        createHydratedPlainMachineFixture({ id: 'machine-ordinary', accountId: 'bob', machine: { access: { ...access, sessionStart: undefined } } }),
    ] } });
});

describe('what a person chooses reaches their Sessions on somebody else\'s computer', () => {
    it('tells an encrypted guest Session only its mode when the person edits it', async () => {
        put('session', { mode: 'yolo' });
        home.off = ['session.fork'];
        home.autoWait = true;
        tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
        await settle();
        expect(sent()).toEqual([{ v: 1, sessionId: 'session', permissionMode: { mode: 'yolo', updatedAt: 10 } }]);
        expect(home.settingsReads).toBe(0);
    });

    it('tells the saved permission mode and the saved Off and Ask choices', async () => {
        put('session', { mode: 'yolo' });
        home.off = ['session.fork'];
        tellSessionElsewhere(lifetime(), 'session');
        await settle();
        expect(sent()).toMatchObject([{ sessionId: 'session', permissionMode: { mode: 'yolo', updatedAt: 10 },
            actionChoices: { settingsVersion: 1, settings: { actions: { 'session.fork': { enabled: false } } } } }]);
        expect(JSON.stringify(home.calls)).not.toContain('own-computer');
        // The next message repeats the mode, for a Session that started again, but not choices that computer has.
        tellSessionElsewhere(lifetime(), 'session');
        await settle();
        expect(sent()[1]).toEqual({ v: 1, sessionId: 'session', permissionMode: { mode: 'yolo', updatedAt: 10 }, automaticUsageLimitWait: false });
    });

    it.each([
        ['on their own computer', { machineId: 'machine-own' }],
        ['that somebody else owns', { role: 'recipient' }],
        ['whose settings the computer can read', { encryptionMode: 'plain', machineId: 'machine-ordinary' }],
    ] as const)('tells nothing to a Session %s', async (_name, over) => {
        put('session', { mode: 'yolo', ...over });
        tellSessionElsewhere(lifetime(), 'session');
        await settle();
        expect(home.calls).toEqual([]);
    });

    it('delivers an edit made before the Session runs once its Machine is known', async () => {
        const inventory = storage.getState().machineListByServerId;
        storage.setState({ machineListByServerId: { [serverId]: [] } });
        put('session', { mode: 'read-only', active: false });
        tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
        expect(sent()).toEqual([]);
        put('session', { mode: 'read-only' });
        expect(sent()).toEqual([]);
        storage.getState().applyMachines([...inventory[serverId]!], true, { sourceServerId: serverId });
        await settle();
        expect(sent()).toEqual([{ v: 1, sessionId: 'session', permissionMode: { mode: 'read-only', updatedAt: 10 } }]);
    });

    it('merges a mode edit with a publication already waiting for the Session to run', async () => {
        put('session', { mode: 'yolo', active: false });
        tellSessionElsewhere(lifetime(), 'session');
        put('session', { mode: 'read-only', at: 20, active: false });
        tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
        await settle();
        expect(home.calls).toEqual([]);
        put('session', { mode: 'read-only', at: 20 });
        await settle();
        expect(sent()).toMatchObject([{ permissionMode: { mode: 'read-only', updatedAt: 20 },
            actionChoices: { settingsVersion: 1 }, automaticUsageLimitWait: false }]);
        put('session', { mode: 'read-only', at: 20 });
        await settle();
        expect(home.calls).toHaveLength(1);
    });

    it('sends a saved Approval Profile edit only to the running Session', async () => {
        const approvalProfileId = 'c0d0eac2-f285-4bed-be8d-fc029ace3456';
        put('session', { active: false, approvalProfileId });
        const stop = observeActionChoicesElsewhere(lifetime());
        try {
            home.approvalOff = true;
            publishHomeAccountChange(serverId, [approvalProfileId], { changeKinds: ['artifact'], artifactKinds: [PROFILE_KIND] });
            await settle();
            expect(home.calls).toEqual([]);
            put('session', { approvalProfileId });
            await settle();
            expect(home.calls).toEqual([]);

            home.approvalOff = false;
            publishHomeAccountChange(serverId, [approvalProfileId], { changeKinds: ['artifact'], artifactKinds: [PROFILE_KIND] });
            await settle();
            expect(sent()).toMatchObject([{ sessionId: 'session', approvalProfile: {
                id: approvalProfileId, actions: { 'session.fork': { enabled: true } },
            } }]);
            expect(JSON.stringify(home.calls)).not.toContain('Private description');
        } finally { stop(); }
    });

    it('sends two quick mode edits in order, even while the first call is pending', async () => {
        let release = () => {};
        home.hold = new Promise(resolve => { release = resolve; });
        put('session', { mode: 'yolo' });
        tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
        await settle();
        put('session', { mode: 'read-only', at: 20 });
        tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
        const sentBeforeAck = sent();
        release();
        await settle();
        expect(sentBeforeAck.map(({ permissionMode }) => permissionMode?.mode)).toEqual(['yolo']);
        expect(sent().map(({ permissionMode }) => permissionMode?.mode)).toEqual(['yolo', 'read-only']);
    });

    it('still brings the choices with the next message if no reconnect has arrived', async () => {
        put('session', { mode: 'read-only' });
        home.reachable = false;
        tellSessionElsewhere(lifetime(), 'session');
        await settle();
        put('session', { mode: 'read-only' });
        await settle();
        expect(home.calls).toHaveLength(1);
        home.reachable = true;
        tellSessionElsewhere(lifetime(), 'session');
        await settle();
        expect(sent()[1]).toMatchObject({ permissionMode: { mode: 'read-only' }, actionChoices: { settingsVersion: 1 } });
    });

    it('brings the newest saved settings and mode on the exact Account reconnect without a message', async () => {
        put('session', { mode: 'yolo' });
        const stop = observeActionChoicesElsewhere(lifetime());
        try {
            Object.assign(home, { reachable: false, version: 2, off: ['session.fork'], autoWait: true });
            saveSettings();
            await settle();
            expect(home.calls).toHaveLength(1);

            Object.assign(home, { version: 3, off: ['session.stop'], autoWait: false });
            saveSettings();
            put('session', { mode: 'read-only', at: 20 });
            tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
            await settle();
            expect.soft(home.calls).toHaveLength(1);

            home.reachable = true;
            publishHomeAccountChange(serverId, undefined, { source: 'connected', socketAccountId: 'bob' });
            publishHomeAccountChange('another-home', undefined, { source: 'connected', socketAccountId: 'alice' });
            await settle();
            expect.soft(home.calls).toHaveLength(1);

            publishHomeAccountChange(serverId, undefined, { source: 'connected', socketAccountId: 'alice' });
            await settle();
            expect(sent().slice(1)).toMatchObject([{
                permissionMode: { mode: 'read-only', updatedAt: 20 },
                actionChoices: { settingsVersion: 3, settings: { actions: { 'session.stop': { enabled: false } } } },
                automaticUsageLimitWait: false,
            }]);
            publishHomeAccountChange(serverId, undefined, { source: 'connected', socketAccountId: 'alice' });
            await settle();
            expect(home.calls).toHaveLength(2);
            tellSessionElsewhere(lifetime(), 'session');
            await settle();
            expect(sent()[2]?.actionChoices).toBeUndefined();
        } finally { stop(); }
    });

    it('wakes on the focused Home reconnect when its runner was unavailable', async () => {
        const previous = getAppliedActiveServerSnapshot();
        const wasAvailable = isAppliedActiveServerRuntimeAvailable();
        const focused = getActiveServerSnapshot();
        const profileScope = storage.getState().profileScope;
        try {
            publishAppliedActiveServerSnapshot({ ...focused, serverId });
            storage.setState({ profileScope: { serverId, accountId: 'alice' } });
            put('session', { mode: 'read-only' });
            home.runnerUnavailable = true;
            tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
            await settle();

            home.runnerUnavailable = false;
            publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true });
            await settle();
            expect(sent().slice(1)).toEqual([{ v: 1, sessionId: 'session', permissionMode: { mode: 'read-only', updatedAt: 10 } }]);
        } finally {
            publishAppliedActiveServerSnapshot(previous, wasAvailable);
            storage.setState({ profileScope });
        }
    });

    it.each(['Session activation', 'Machine reconnect'] as const)('wakes on %s and ignores ordinary Session updates', async wake => {
        put('session', { mode: 'read-only' });
        home.reachable = false;
        tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
        await settle();
        home.reachable = true;

        put('session', { mode: 'read-only' });
        await settle();
        expect(home.calls).toHaveLength(1);
        if (wake === 'Session activation') {
            put('session', { mode: 'read-only', active: false });
            put('session', { mode: 'read-only' });
        } else {
            clearMachineRequestReachabilityForMachine(lifetime().scope, 'machine-bob');
        }
        await settle();
        expect(sent().slice(1)).toEqual([{ v: 1, sessionId: 'session', permissionMode: { mode: 'read-only', updatedAt: 10 } }]);
    });

    it('does not repeat a refusal on reconnect', async () => {
        put('session', { mode: 'read-only' });
        home.refused = true;
        tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
        await settle();
        home.refused = false;
        publishHomeAccountChange(serverId, undefined, { source: 'connected', socketAccountId: 'alice' });
        await settle();
        expect(home.calls).toHaveLength(1);
    });

    it.each(['sign-out', 'Account replacement'] as const)('drops waiting choices on %s', async departure => {
        const credentials = { token: createAccountTokenForTests('alice') };
        admitHomeCredential(serverId, credentials);
        put('session', { mode: 'read-only' });
        home.reachable = false;
        tellSessionElsewhere(lifetime(), 'session', 'permissionMode');
        await settle();
        admitHomeCredential(serverId, departure === 'sign-out' ? null : { token: createAccountTokenForTests('bob') });
        // Even a later sign-in to the same Account cannot replay work from the previous sign-in.
        admitHomeCredential(serverId, credentials);
        home.reachable = true;
        publishHomeAccountChange(serverId, undefined, { source: 'connected', socketAccountId: 'alice' });
        await settle();
        expect(home.calls).toHaveLength(1);
    });

    it('keeps a saved choice when RequesterMachineNoticeRuntime switches Homes', async () => {
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { RequesterMachineNoticeRuntime } = await import('@/components/machines/managed/RequesterMachineNoticeRuntime');
        const firstHome = await upsertServerProfile({ name: 'First Home', serverUrl: 'https://choice-first.test' });
        const otherHome = await upsertServerProfile({ name: 'Other Home', serverUrl: 'https://choice-other.test' });
        const credentials = { token: createAccountTokenForTests('alice') };
        expect(await TokenStorage.setCredentialsForServerUrl(firstHome.serverUrl, { serverId: firstHome.id }, credentials)).toBe(true);
        expect(await TokenStorage.setCredentialsForServerUrl(otherHome.serverUrl, { serverId: otherHome.id }, credentials)).toBe(true);
        const machines = storage.getState().machineListByServerId[serverId]!;
        serverId = firstHome.id;
        storage.setState({ machineListByServerId: { [serverId]: machines }, profileScope: { serverId, accountId: 'alice' } });
        await setActiveServerId(firstHome.id);
        put('session', { mode: 'read-only' });
        home.reachable = false;
        const runtime = await renderWithAppProviders(createElement(InjectedAuthProvider, {
            credentials, children: createElement(RequesterMachineNoticeRuntime),
        }));
        try {
            Object.assign(home, { version: 2, off: ['session.fork'] });
            await act(async () => { saveSettings(); });
            expect(home.calls).toHaveLength(1);

            await act(async () => {
                await setActiveServerId(otherHome.id);
                storage.setState({ profileScope: { serverId: otherHome.id, accountId: 'alice' } });
            });
            expect(getActiveServerId()).toBe(otherHome.id);
            Object.assign(home, { reachable: true, version: 3, off: ['session.stop'] });
            publishHomeAccountChange(otherHome.id, undefined, { source: 'connected', socketAccountId: 'alice' });
            await settle();
            expect(home.calls).toHaveLength(1);
            publishHomeAccountChange(firstHome.id, undefined, { source: 'connected', socketAccountId: 'alice' });
            await vi.waitFor(() => expect(sent().slice(1)).toMatchObject([{
                actionChoices: { settingsVersion: 3, settings: { actions: { 'session.stop': { enabled: false } } } },
            }]));
        } finally {
            await runtime.unmount();
            storage.setState({ profileScope: null });
        }
    });

    it('brings the newest saved Approval Profile edit after reconnect', async () => {
        const approvalProfileId = 'c0d0eac2-f285-4bed-be8d-fc029ace3456';
        put('session', { approvalProfileId });
        const stop = observeActionChoicesElsewhere(lifetime());
        const editProfile = () => publishHomeAccountChange(serverId, [approvalProfileId], {
            changeKinds: ['artifact'], artifactKinds: [PROFILE_KIND],
        });
        try {
            Object.assign(home, { reachable: false, approvalOff: true });
            editProfile();
            await settle();
            expect(home.calls).toHaveLength(1);
            home.approvalOff = false;
            editProfile();
            await settle();
            expect.soft(home.calls).toHaveLength(1);
            home.reachable = true;
            publishHomeAccountChange(serverId, undefined, { source: 'connected', socketAccountId: 'alice' });
            await settle();
            expect(sent().slice(1)).toMatchObject([{ approvalProfile: {
                id: approvalProfileId, actions: { 'session.fork': { enabled: true } },
            } }]);
        } finally { stop(); }
    });

    it.each(['legacy', 'explicit'] as const)('follows %s quota wait changes in every running guest Session on the same computer', async source => {
        put('first', { mode: 'yolo' });
        put('second', { mode: 'read-only' });
        put('plain', { encryptionMode: 'plain', mode: 'yolo' });
        put('ordinary-plain', { encryptionMode: 'plain', machineId: 'machine-ordinary' });
        home.off = ['session.fork'];
        saveAccountSettings(lifetime().scope, settingsParse({ actionsSettingsV1: { v: 1, actions: {
            'session.fork': { enabled: false, disabledSurfaces: [], approvalRequiredSurfaces: [] },
        } } }), home.version);
        const stop = observeActionChoicesElsewhere(lifetime());
        try {
            Object.assign(home, { version: 2, autoWait: source === 'legacy', preference: source === 'explicit' ? 'wait' : undefined });
            saveSettings();
            await settle();
            expect(sent()).toEqual([
                { v: 1, sessionId: 'first', automaticUsageLimitWait: true },
                { v: 1, sessionId: 'second', automaticUsageLimitWait: true },
                { v: 1, sessionId: 'plain', automaticUsageLimitWait: true },
            ]);
            expect(JSON.stringify(home.calls)).not.toContain('Keep this text private');

            Object.assign(home, { version: 3, autoWait: source === 'explicit', preference: source === 'explicit' ? 'ask' : undefined, calls: [] });
            saveSettings();
            await settle();
            expect(sent()).toEqual([
                { v: 1, sessionId: 'first', automaticUsageLimitWait: false },
                { v: 1, sessionId: 'second', automaticUsageLimitWait: false },
                { v: 1, sessionId: 'plain', automaticUsageLimitWait: false },
            ]);
        } finally { stop(); }
    });

    it('brings a changed choice to each such computer once the Home has saved it', async () => {
        put('first');
        put('second');
        put('own', { machineId: 'machine-own' });
        const stop = observeActionChoicesElsewhere(lifetime());
        storage.setState({ settings: settingsParse({ actionsSettingsV1: { v: 1, actions: {} } }) });
        await settle();
        expect(home.calls).toEqual([]);
        Object.assign(home, { version: 2, off: ['session.fork'] });
        saveSettings();
        await settle();
        expect(sent().filter(choice => choice.actionChoices)).toMatchObject([{ sessionId: 'first', actionChoices: { settingsVersion: 2, settings: { actions: { 'session.fork': { enabled: false } } } } }]);
        // Another setting changed: that computer already has these choices.
        home.version = 3;
        saveSettings();
        await settle();
        expect(home.calls).toHaveLength(1);
        stop();
    });
});
