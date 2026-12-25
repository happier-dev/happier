import { afterEach, expect, it, vi } from 'vitest';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { settingsParse } from '@/sync/domains/settings/settings';

import { useMachinePresetsWithoutCloudRuns } from './usePresetsWithoutCloudRuns';

installApprovalCommonModuleMocks();
let home: SecretSettingsTestHarness | null = null;
afterEach(async () => {
    await standardCleanup();
    await home?.dispose();
    home = null;
});

it('names only the presets whose cloud runs key was encrypted, not one that is still allowed, was deleted or was never allowed', async () => {
    home = await createSecretSettingsTestHarness({ mode: 'e2ee', settings: settingsParse({ secrets: [] }) });
    await home.addOwnerResource('e2ee', 'encrypted');
    await home.addOwnerResource('plain', 'allowed');
    const preset = (id: string, resourceId?: string) => createPlainManagedMachinePresetFixture({ id, homeId: 'home', revision: 1, name: id,
        owner: { kind: 'account', accountId: home!.scope.accountId },
        launch: { provider: { pluginId: 'custom.compute', localId: 'cloud' }, schemaVersion: 1, name: 'Guest', choices: {} },
        ...(resourceId ? { hostedProviderSecretRef: { resourceId, resourceRevision: 1 } } : {}) }).opened;
    const presets = [preset('ended', 'encrypted'), preset('on', 'allowed'), preset('deleted', 'gone'), preset('never')];
    const hook = await renderHook(() => useMachinePresetsWithoutCloudRuns(home!.scope, presets));
    await vi.waitFor(() => expect([...hook.getCurrent()]).toEqual(['ended']));
    await hook.unmount();
});
