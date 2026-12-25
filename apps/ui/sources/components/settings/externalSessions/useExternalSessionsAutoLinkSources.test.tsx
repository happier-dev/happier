import 'fake-indexeddb/auto';
import { ExternalSessionsAutoLinkSourcePolicyV1Schema } from '@happier-dev/protocol';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storageStore';
import { useSetting } from '@/sync/store/settingsReadHooks';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { useExternalSessionsAutoLinkSources } = await import('./useExternalSessionsAutoLinkSources');
afterEach(standardCleanup);

const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
const policy = ExternalSessionsAutoLinkSourcePolicyV1Schema.parse({
    machineId: 'machine-one',
    qualifiedIdentity: { v: 1, agent, source: { kind: 'codexHome', contractVersion: 1 } },
    sourcePolicyId: `es-source-policy:v1:${'d'.repeat(64)}`,
    enabledAtMs: 100,
});
const knownAgents = [{ agent, agentTitle: 'Codex' }];
const externalSettings = { v: 1, keepPassivelyFollowingAfterRestart: false, autoLinkSourcePolicies: [policy] };

describe('useExternalSessionsAutoLinkSources', () => {
    it('does not replace a refused source inventory with persisted policies', async () => {
        const account = await createSecretSettingsTestHarness({
            settings: settingsParse({ externalSessionsSettingsV1: externalSettings }),
        });
        try {
            const hook = await renderHook(() => useExternalSessionsAutoLinkSources({
                rawSettings: externalSettings,
                knownAgents,
                inventory: null,
                inventoryDiagnostic: { code: 'permission_denied', retryable: false },
                scope: { machineId: policy.machineId },
            }));
            expect(hook.getCurrent()).toEqual([]);
            await hook.unmount();
        } finally {
            await account.dispose();
        }
    });

    it('can turn a declared source on and off without losing its row', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const { enabledAtMs: _enabledAtMs, ...identity } = policy;
        const inventory = [{ ...identity, agent, sourceDisplayLabel: 'Codex · Work', enabled: false, canChange: true }];
        try {
            const hook = await renderHook(() => useExternalSessionsAutoLinkSources({
                rawSettings: useSetting('externalSessionsSettingsV1'), knownAgents, inventory,
                scope: { machineId: policy.machineId },
            }));
            expect(hook.getCurrent()).toMatchObject([{
                machineId: policy.machineId, agent, sourcePolicyId: policy.sourcePolicyId,
                sourceDisplayLabel: 'Codex · Work', enabled: false, canChange: true,
            }]);
            await act(async () => { await hook.getCurrent()[0]!.setEnabled(true); });
            expect(hook.getCurrent()).toMatchObject([{ sourcePolicyId: policy.sourcePolicyId, enabled: true }]);
            expect(account.persistedSettings.externalSessionsSettingsV1).toMatchObject({
                autoLinkSourcePolicies: [{ ...identity, enabledAtMs: expect.any(Number) }],
            });
            await act(async () => { await hook.getCurrent()[0]!.setEnabled(false); });
            expect(hook.getCurrent()).toMatchObject([{ sourcePolicyId: policy.sourcePolicyId, enabled: false }]);
            expect(account.persistedSettings.externalSessionsSettingsV1).toMatchObject({ autoLinkSourcePolicies: [] });
            expect(account.settingsWrites).toHaveLength(2);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('admits source removal through Settings Actions and captures the revision when the operation starts', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ externalSessionsSettingsV1: externalSettings,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } }) });
        try {
            let renders = 0;
            const hook = await renderHook(() => {
                renders += 1;
                return useExternalSessionsAutoLinkSources({ rawSettings: externalSettings, knownAgents });
            });
            await expect(hook.getCurrent()[0]!.setEnabled(false)).rejects.toMatchObject({ code: 'action_disabled' });
            expect(account.settingsWrites).toHaveLength(0);
            await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1 } })));
            const descriptors = hook.getCurrent();
            const beforeUnrelatedRevision = renders;
            // An unrelated revision must preserve the projection and the next operation's fresh CAS.
            await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings,
                showFlavorIcons: !account.persistedSettings.showFlavorIcons }), { version: 2 }));
            expect(renders).toBe(beforeUnrelatedRevision);
            expect(hook.getCurrent()).toBe(descriptors);
            await act(async () => { await descriptors[0]!.setEnabled(false); });
            expect(account.settingsWrites).toHaveLength(1);
            expect(account.persistedSettings.externalSessionsSettingsV1).toMatchObject({ autoLinkSourcePolicies: [] });
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('keeps foreign-server policy controls inert and rejects a retired Account scope', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ externalSessionsSettingsV1: externalSettings }) });
        try {
            const hook = await renderHook(() => useExternalSessionsAutoLinkSources({ rawSettings: externalSettings, knownAgents,
                accountOperationsAvailable: false }));
            expect(hook.getCurrent()[0]?.canChange).toBe(false);
            await hook.getCurrent()[0]!.setEnabled(false);
            expect(account.settingsWrites).toHaveLength(0);
            const own = await renderHook(() => useExternalSessionsAutoLinkSources({ rawSettings: externalSettings, knownAgents }));
            const remove = own.getCurrent()[0]!.setEnabled;
            await act(async () => storage.setState({ settingsScope: { ...account.scope, accountId: 'another-account' } }));
            await expect(remove(false)).rejects.toMatchObject({ code: 'action_account_scope_changed' });
            expect(account.settingsWrites).toHaveLength(0);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('removes only the selected source from both the global and Agent-detail policy views', async () => {
        const sibling = { ...policy, machineId: 'machine-two', sourcePolicyId: `es-source-policy:v1:${'e'.repeat(64)}` };
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ externalSessionsSettingsV1: {
            ...externalSettings,
            autoLinkSourcePolicies: [policy, sibling],
        } }) });
        try {
            const global = await renderHook(() => useExternalSessionsAutoLinkSources({
                rawSettings: useSetting('externalSessionsSettingsV1'), knownAgents,
            }));
            const scoped = await renderHook(() => useExternalSessionsAutoLinkSources({
                rawSettings: useSetting('externalSessionsSettingsV1'), knownAgents,
                scope: { machineId: policy.machineId, agent },
            }));
            expect(global.getCurrent().map(row => row.sourcePolicyId)).toEqual([policy.sourcePolicyId, sibling.sourcePolicyId]);
            expect(scoped.getCurrent().map(row => row.sourcePolicyId)).toEqual([policy.sourcePolicyId]);

            await act(async () => { await scoped.getCurrent()[0]!.setEnabled(false); });

            expect(scoped.getCurrent()).toEqual([]);
            expect(global.getCurrent().map(row => row.sourcePolicyId)).toEqual([sibling.sourcePolicyId]);
            expect(account.persistedSettings.externalSessionsSettingsV1).toMatchObject({ autoLinkSourcePolicies: [sibling] });
        } finally { standardCleanup(); await account.dispose(); }
    });
});
