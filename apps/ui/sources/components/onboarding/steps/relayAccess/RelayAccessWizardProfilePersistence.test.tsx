import * as React from 'react';
import { createBuiltinRelayAccessSelection } from '@happier-dev/cli-common/relayAccess/catalog';
import renderer from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { t } from '@/text';
import { getActiveServerId, getServerProfileById, removeServerProfile, setActiveServerId, subscribeServerProfiles, upsertServerProfile } from '@/sync/domains/server/serverProfiles';

type WizardPrimaryState = {
    onPress: (() => void) | (() => Promise<void>);
    disabled: boolean;
} | null;

let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;
let previousServerId = '';
let activeProfileId = '';
let candidateProfileId = '';
const cloudflareCredentialRefs = [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount' as const,
    account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'work' } } }];

(
    globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT?: boolean;
    }
).IS_REACT_ACT_ENVIRONMENT = true;

installMachinesSettingsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Platform: {
                OS: 'web',
                select: (options: Record<string, unknown>) => options?.web ?? options?.default,
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    textSecondary: 'gray',
                    surface: 'surface',
                    overlay: {
                        scrimWizard: 'scrimWizard',
                    },
                },
            },
        });
    },
});
installDisconnectedServerSocketBoundary();

// Resolve the real UI graph before the behavior checks start their test clock.
await loadSyncSingletonForTests();
const { RelayAccessConfigFieldsStep } = await import('./RelayAccessConfigFieldsStep');

beforeEach(async () => {
    browser = await installBrowserRuntimeForTests({ url: 'https://app.example.test' });
    previousServerId = getActiveServerId();
    activeProfileId = (await upsertServerProfile({ serverUrl: 'https://relay.example.test', name: 'Active Home' })).id;
    candidateProfileId = (await upsertServerProfile({ serverUrl: 'http://127.0.0.1:3005', name: 'Candidate Home' })).id;
    await setActiveServerId(activeProfileId);
});
afterEach(async () => {
    standardCleanup();
    await setActiveServerId(previousServerId);
    await removeServerProfile(candidateProfileId);
    await removeServerProfile(activeProfileId);
    browser?.restore();
    browser = undefined;
});

function createRunnerHarness() {
    return import('@/components/systemTasks/createSystemTaskRunner').then(async ({ createSystemTaskRunner }) => {
        const { SystemTaskSpecSchema} = await import('@happier-dev/protocol/system/tasks/spec');
        let nextTaskId = 1;
        const listeners = new Map<string, {
            onEvent: (payload: unknown) => void;
            onResult: (payload: unknown) => void;
        }>();
        const startedSpecs: unknown[] = [];
        const subscriptions = new Set<() => void>();

        const runner = createSystemTaskRunner({
            bridge: {
                async start(spec) {
                    SystemTaskSpecSchema.parse(spec);
                    startedSpecs.push(spec);
                    const kind = typeof (spec as { kind?: unknown })?.kind === 'string'
                        ? String((spec as { kind: string }).kind)
                        : 'unknown';
                    return `task_${nextTaskId++}:${kind}`;
                },
                async subscribe(taskId, listenerSet) {
                    listeners.set(taskId, listenerSet);
                    for (const notify of subscriptions) notify();
                    return () => {
                        listeners.delete(taskId);
                    };
                },
                async cancel() {},
                async respond() {},
            },
        });

        return {
            async deliverResult(taskId: string, payload: unknown, event?: unknown) {
                const listener = await waitForTestEvent(
                    notify => {
                        subscriptions.add(notify);
                        return () => { subscriptions.delete(notify); };
                    },
                    () => listeners.get(taskId),
                    entry => entry !== undefined,
                );
                if (!listener) throw new Error(`Missing system task listener for ${taskId}`);
                await renderer.act(async () => {
                    if (event) listener.onEvent(event);
                    listener.onResult(payload);
                });
            },
            runner,
            startedSpecs,
        };
    });
}

describe('relay access wizard detail steps', () => {
    it('prefills the existing LAN URL and advances without rerunning configure when relay access is already configured', async () => {
        const { SYSTEM_TASK_PROTOCOL_VERSION} = await import('@happier-dev/protocol/system/tasks/spec');
        const definition = (await import('./relayAccessConfigStepCatalog')).relayAccessConfigStepCatalog.lan;
        const harness = await createRunnerHarness();
        let primary: WizardPrimaryState = null;
        const onRequestAdvance = vi.fn();

        const screen = await renderScreen(
            React.createElement(RelayAccessConfigFieldsStep, {
                definition,
                runner: harness.runner,
                upstreamUrl: 'http://127.0.0.1:3005/',
                serverProfileId: candidateProfileId,
                onWizardPrimaryChange: (state) => {
                    primary = state as typeof primary;
                },
                onRequestAdvance,
            }),
        );

        await harness.deliverResult('task_1:relay.access.status.v1', {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId: 'task_1:relay.access.status.v1',
            ok: true,
            data: {
                configured: true,
                providerId: 'lan',
                selection: createBuiltinRelayAccessSelection('lan', { url: 'https://relay.lan.example.test' }),
                status: {
                    state: 'enabled',
                    shareUrl: 'https://relay.lan.example.test',
                    details: null,
                },
            },
        });

        expect(screen.findByTestId('relay-access-lan-url')?.props.value).toBe('https://relay.lan.example.test');
        expect((primary as WizardPrimaryState)?.disabled).toBe(false);

        await renderer.act(async () => {
            await primary?.onPress?.();
        });

        expect(harness.startedSpecs).toHaveLength(1);
        expect(onRequestAdvance).toHaveBeenCalledTimes(1);
    });

    it('persists the LAN share URL onto the candidate relay profile', async () => {
        const { SYSTEM_TASK_PROTOCOL_VERSION} = await import('@happier-dev/protocol/system/tasks/spec');
        const definition = (await import('./relayAccessConfigStepCatalog')).relayAccessConfigStepCatalog.lan;
        const harness = await createRunnerHarness();
        let primary: WizardPrimaryState = null;

        const screen = await renderScreen(
            React.createElement(RelayAccessConfigFieldsStep, {
                definition,
                runner: harness.runner,
                upstreamUrl: 'http://127.0.0.1:3005/',
                serverProfileId: candidateProfileId,
                onWizardPrimaryChange: (state) => {
                    primary = state as typeof primary;
                },
            }),
        );

        await harness.deliverResult('task_1:relay.access.status.v1', {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId: 'task_1:relay.access.status.v1',
            ok: true,
            data: {
                configured: false,
                providerId: null,
                selection: null,
                status: {
                    state: 'disabled',
                    shareUrl: null,
                    details: null,
                },
            },
        });

        const input = screen.findByTestId('relay-access-lan-url');
        expect(input).toBeTruthy();
        await renderer.act(async () => {
            input?.props.onChangeText?.('https://relay.lan.example.test');
        });

        expect((primary as WizardPrimaryState)?.disabled).toBe(false);
        await renderer.act(async () => {
            await primary?.onPress?.();
        });

        expect(harness.startedSpecs[1]).toEqual({
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            kind: 'relay.access.configure.v1',
            params: {
                target: { kind: 'local' },
                config: createBuiltinRelayAccessSelection('lan', { url: 'https://relay.lan.example.test' }),
                upstreamUrl: 'http://127.0.0.1:3005/',
            },
        });

        const taskId = 'task_2:relay.access.configure.v1';
        await harness.deliverResult(taskId, {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId,
            ok: true,
            data: {
                configured: true,
                providerId: 'lan',
                selection: createBuiltinRelayAccessSelection('lan', { url: 'https://relay.lan.example.test' }),
                status: {
                    state: 'enabled',
                    shareUrl: 'https://relay.lan.example.test',
                    details: null,
                },
            },
        });

        await waitForTestEvent(
            subscribeServerProfiles,
            () => getServerProfileById(candidateProfileId),
            profile => profile?.shareableServerUrl === 'https://relay.lan.example.test',
        );
        expect(getServerProfileById(candidateProfileId)).toMatchObject({
            shareableServerUrl: 'https://relay.lan.example.test',
            shareableServerUrlValidatedAgainstServerUrl: 'http://127.0.0.1:3005',
        });
        expect(getActiveServerId()).toBe(activeProfileId);
        expect(getServerProfileById(activeProfileId)?.shareableServerUrl ?? null).toBeNull();
    });

    it('keeps the Tailscale approval prompt until a refresh supplies an enabled address', async () => {
        const { SYSTEM_TASK_PROTOCOL_VERSION: protocolVersion } = await import('@happier-dev/protocol/system/tasks/spec');
        const { RelayAccessControlSection } = await import('@/components/settings/server/relayAccess/RelayAccessControlSection');
        const harness = await createRunnerHarness();
        let primary: WizardPrimaryState = null;
        const onRequestAdvance = vi.fn();
        const screen = await renderScreen(<RelayAccessControlSection
            presentation="wizard" allowWizardDetailsRedirect={false} forcedProviderId="tailscaleServe"
            runner={harness.runner} upstreamUrl="http://127.0.0.1:3005" serverProfileId={candidateProfileId}
            onWizardPrimaryChange={state => { primary = state; }} onRequestAdvance={onRequestAdvance}
        />);
        const initial = 'task_1:relay.access.status.v1';
        await harness.deliverResult(initial, { protocolVersion, taskId: initial, ok: true, data: {
            configured: false, providerId: null, selection: null,
            status: { state: 'disabled', shareUrl: null, details: null },
        } });
        await renderer.act(async () => { await primary?.onPress(); });

        const configure = 'task_2:secureAccess.tailscale.v1';
        const approvalUrl = 'https://login.tailscale.com/admin/approve';
        await harness.deliverResult(configure, { protocolVersion, taskId: configure, ok: true, data: {
            tailscaleInstalled: true, tailscaleLoggedIn: true, serveEnabled: false,
            shareableHttpsUrl: null, requiresApproval: { url: approvalUrl },
        } }, {
            protocolVersion, taskId: configure, tsMs: 1, type: 'prompt', stepId: 'tailscale.serveEnable',
            message: 'Approve Tailscale Serve', data: { kind: 'tailscaleServeApproval', url: approvalUrl },
        });
        expect(screen.findByTestId('settings.server.relayAccess.promptCard')).not.toBeNull();
        expect(onRequestAdvance).not.toHaveBeenCalled();

        const selection = createBuiltinRelayAccessSelection('tailscaleServe', {});
        const pending = 'task_3:relay.access.status.v1';
        await harness.deliverResult(pending, { protocolVersion, taskId: pending, ok: true, data: {
            configured: true, providerId: 'tailscaleServe', selection,
            status: { state: 'needs_auth', shareUrl: null, details: null },
        } });
        expect(onRequestAdvance).not.toHaveBeenCalled();
        await renderer.act(async () => { await primary?.onPress(); });
        const enabled = 'task_4:relay.access.status.v1';
        await harness.deliverResult(enabled, { protocolVersion, taskId: enabled, ok: true, data: {
            configured: true, providerId: 'tailscaleServe', selection,
            status: { state: 'enabled', shareUrl: 'https://home.example.ts.net', details: null },
        } });
        expect(onRequestAdvance).toHaveBeenCalledTimes(1);
    });

    it('stays on the edited configuration after a refusal and advances once after retry', async () => {
        const { SYSTEM_TASK_PROTOCOL_VERSION: protocolVersion } = await import('@happier-dev/protocol/system/tasks/spec');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const definition = (await import('./relayAccessConfigStepCatalog')).relayAccessConfigStepCatalog.lan;
        const harness = await createRunnerHarness();
        let primary: WizardPrimaryState = null;
        const onRequestAdvance = vi.fn();
        const screen = await renderScreen(<RelayAccessConfigFieldsStep
            definition={definition} runner={harness.runner} upstreamUrl="http://127.0.0.1:3005"
            serverProfileId={candidateProfileId} onWizardPrimaryChange={state => { primary = state; }}
            onRequestAdvance={onRequestAdvance}
        />);
        const configured = (url: string) => ({
            configured: true, providerId: 'lan',
            selection: createBuiltinRelayAccessSelection('lan', { url }),
            status: { state: 'enabled', shareUrl: url, details: null },
        });

        const initial = 'task_1:relay.access.status.v1';
        const updatedUrl = 'https://updated.example.test';
        await harness.deliverResult(initial, { protocolVersion, taskId: initial, ok: true, data: configured('https://previous.example.test') });
        expect(screen.findByTestId('relay-access-lan-url')?.props.value).toBe('https://previous.example.test');
        await renderer.act(async () => screen.findByTestId('relay-access-lan-url')?.props.onChangeText(''));
        expect(screen.findByTestId('relay-access-lan-url')?.props.value).toBe('');
        await renderer.act(async () => {
            screen.findByTestId('relay-access-lan-url')?.props.onChangeText(updatedUrl);
        });
        expect((primary as WizardPrimaryState)?.disabled).toBe(false);
        await renderer.act(async () => { await primary?.onPress(); });

        const refused = 'task_2:relay.access.configure.v1';
        const refusal = 'The configuration could not be applied.';
        await harness.deliverResult(refused, {
            protocolVersion, taskId: refused, ok: false,
            error: { code: 'configuration_refused', message: refusal },
        });
        expect(screen.findAllByType(SurfaceStateCard).some(card => card.props.reason === refusal)).toBe(true);
        expect(onRequestAdvance).not.toHaveBeenCalled();
        expect((primary as WizardPrimaryState)?.disabled).toBe(false);
        expect(screen.findByTestId('relay-access-lan-url')?.props.value).toBe(updatedUrl);

        await renderer.act(async () => { await primary?.onPress(); });
        const retried = 'task_3:relay.access.configure.v1';
        await harness.deliverResult(retried, { protocolVersion, taskId: retried, ok: true, data: configured(updatedUrl) });
        expect(onRequestAdvance).toHaveBeenCalledTimes(1);
        await waitForTestEvent(
            subscribeServerProfiles,
            () => getServerProfileById(candidateProfileId),
            profile => profile?.shareableServerUrl === updatedUrl,
        );
    });

    it('advances after saving the LAN relay access URL', async () => {
        const { SYSTEM_TASK_PROTOCOL_VERSION} = await import('@happier-dev/protocol/system/tasks/spec');
        const definition = (await import('./relayAccessConfigStepCatalog')).relayAccessConfigStepCatalog.lan;
        const harness = await createRunnerHarness();
        let primary: WizardPrimaryState = null;
        const onRequestAdvance = vi.fn();

        const screen = await renderScreen(
            React.createElement(RelayAccessConfigFieldsStep, {
                definition,
                runner: harness.runner,
                upstreamUrl: 'http://127.0.0.1:3005/',
                serverProfileId: candidateProfileId,
                onWizardPrimaryChange: (state) => {
                    primary = state as typeof primary;
                },
                onRequestAdvance,
            }),
        );

        await harness.deliverResult('task_1:relay.access.status.v1', {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId: 'task_1:relay.access.status.v1',
            ok: true,
            data: {
                configured: false,
                providerId: null,
                selection: null,
                status: {
                    state: 'disabled',
                    shareUrl: null,
                    details: null,
                },
            },
        });

        await renderer.act(async () => {
            screen.findByTestId('relay-access-lan-url')?.props.onChangeText?.('https://relay.lan.example.test');
        });
        await renderer.act(async () => {
            await primary?.onPress?.();
        });

        const taskId = 'task_2:relay.access.configure.v1';
        await harness.deliverResult(taskId, {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId,
            ok: true,
            data: {
                configured: true,
                providerId: 'lan',
                selection: createBuiltinRelayAccessSelection('lan', { url: 'https://relay.lan.example.test' }),
                status: {
                    state: 'enabled',
                    shareUrl: 'https://relay.lan.example.test',
                    details: null,
                },
            },
        });

        expect(onRequestAdvance).toHaveBeenCalledTimes(1);
    });

    it('prefills the existing Cloudflare hostname and advances without rerunning configure when relay access is already configured', async () => {
        const { SYSTEM_TASK_PROTOCOL_VERSION} = await import('@happier-dev/protocol/system/tasks/spec');
        const definition = (await import('./relayAccessConfigStepCatalog')).relayAccessConfigStepCatalog.cloudflareNamed;
        const harness = await createRunnerHarness();
        let primary: WizardPrimaryState = null;
        const onRequestAdvance = vi.fn();

        const screen = await renderScreen(
            React.createElement(RelayAccessConfigFieldsStep, {
                definition,
                runner: harness.runner,
                upstreamUrl: 'http://127.0.0.1:3005/',
                serverProfileId: candidateProfileId,
                onWizardPrimaryChange: (state) => {
                    primary = state as typeof primary;
                },
                onRequestAdvance,
            }),
        );

        expect(screen.findByTestId('relay-access-cloudflare-hostname')?.props.accessibilityHint)
            .toBe(t('settings.relayAccess.missingHostname'));
        await harness.deliverResult('task_1:relay.access.status.v1', {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId: 'task_1:relay.access.status.v1',
            ok: true,
            data: {
                configured: true,
                providerId: 'cloudflareNamed',
                selection: createBuiltinRelayAccessSelection('cloudflareNamed', { hostname: 'relay.example.com' }, cloudflareCredentialRefs),
                status: {
                    state: 'enabled',
                    shareUrl: 'https://relay.example.com',
                    details: {
                        managed: false,
                    },
                },
            },
        });

        expect(screen.findByTestId('relay-access-cloudflare-hostname')?.props.value).toBe('relay.example.com');
        await renderer.act(async () => screen.findByTestId('relay-access-cloudflare-hostname')?.props.onChangeText(''));
        expect(screen.findByTestId('relay-access-cloudflare-hostname')?.props.value).toBe('');
        await renderer.act(async () => screen.findByTestId('relay-access-cloudflare-hostname')?.props.onChangeText('other.example.com'));
        expect(screen.findByTestId('relay-access-cloudflare-hostname')?.props.value).toBe('other.example.com');
        await renderer.act(async () => screen.findByTestId('relay-access-cloudflare-hostname')?.props.onChangeText('relay.example.com'));
        expect(screen.findByTestId('relay-access-cloudflare-token')).toBeNull();
        expect((primary as WizardPrimaryState)?.disabled).toBe(false);

        await renderer.act(async () => {
            await primary?.onPress?.();
        });

        expect(harness.startedSpecs).toHaveLength(1);
        expect(onRequestAdvance).toHaveBeenCalledTimes(1);
    });

    it('persists the Cloudflare share URL onto the candidate relay profile', async () => {
        const { SYSTEM_TASK_PROTOCOL_VERSION} = await import('@happier-dev/protocol/system/tasks/spec');
        const definition = (await import('./relayAccessConfigStepCatalog')).relayAccessConfigStepCatalog.cloudflareNamed;
        const harness = await createRunnerHarness();
        let primary: WizardPrimaryState = null;

        const screen = await renderScreen(
            React.createElement(RelayAccessConfigFieldsStep, {
                definition,
                runner: harness.runner,
                upstreamUrl: 'http://127.0.0.1:3005/',
                serverProfileId: candidateProfileId,
                onWizardPrimaryChange: (state) => {
                    primary = state as typeof primary;
                },
            }),
        );

        await harness.deliverResult('task_1:relay.access.status.v1', {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId: 'task_1:relay.access.status.v1',
            ok: true,
            data: {
                configured: true,
                providerId: 'cloudflareNamed',
                selection: createBuiltinRelayAccessSelection('cloudflareNamed', { hostname: 'previous.example.com' }, cloudflareCredentialRefs),
                status: {
                    state: 'disabled',
                    shareUrl: null,
                    details: null,
                },
            },
        });

        await renderer.act(async () => {
            screen.findByTestId('relay-access-cloudflare-hostname')?.props.onChangeText?.('relay.example.com');
        });

        expect((primary as WizardPrimaryState)?.disabled).toBe(false);
        await renderer.act(async () => {
            await primary?.onPress?.();
        });

        expect(harness.startedSpecs[1]).toEqual({
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            kind: 'relay.access.configure.v1',
            params: {
                target: { kind: 'local' },
                config: createBuiltinRelayAccessSelection('cloudflareNamed', { hostname: 'relay.example.com' }, cloudflareCredentialRefs),
                upstreamUrl: 'http://127.0.0.1:3005/',
            },
        });

        const taskId = 'task_2:relay.access.configure.v1';
        await harness.deliverResult(taskId, {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId,
            ok: true,
            data: {
                configured: true,
                providerId: 'cloudflareNamed',
                selection: createBuiltinRelayAccessSelection('cloudflareNamed', { hostname: 'relay.example.com' }, cloudflareCredentialRefs),
                status: {
                    state: 'enabled',
                    shareUrl: 'https://relay.example.com',
                    details: null,
                },
            },
        });

        await waitForTestEvent(
            subscribeServerProfiles,
            () => getServerProfileById(candidateProfileId),
            profile => profile?.shareableServerUrl === 'https://relay.example.com',
        );
        expect(getServerProfileById(candidateProfileId)).toMatchObject({
            shareableServerUrl: 'https://relay.example.com',
            shareableServerUrlValidatedAgainstServerUrl: 'http://127.0.0.1:3005',
        });
        expect(getActiveServerId()).toBe(activeProfileId);
        expect(getServerProfileById(activeProfileId)?.shareableServerUrl ?? null).toBeNull();
    });
});
