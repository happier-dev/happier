import { expect, it } from 'vitest';
import type { RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';
import type { DeploymentTemplateRefV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { registryAppIdentity } from './useRegistryAppIdentity';

const pin: DeploymentTemplateRefV1 = { sourceId: 'publisher', itemId: 'status', version: '1', ref: { kind: 'version', version: '1' } };
const summary: RegistryItemSummaryV1 = { kind: 'app', sourceId: pin.sourceId, itemId: pin.itemId, version: '2', title: 'Status',
    iconUrl: 'https://apps.test/light.png', iconDarkUrl: 'https://apps.test/dark.png' };

it('takes current artwork only for the same publisher and App as the installed version', () => {
    expect(registryAppIdentity([summary], pin)).toMatchObject({ title: 'Status', mark: { displayName: 'Status',
        light: { uri: 'https://apps.test/light.png' }, dark: { uri: 'https://apps.test/dark.png' } } });
    expect(registryAppIdentity([{ ...summary, sourceId: 'other-publisher' }], pin)).toBeNull();
    expect(registryAppIdentity([{ ...summary, itemId: 'other-app' }], pin)).toBeNull();
    expect(registryAppIdentity([], pin)).toBeNull();
});
