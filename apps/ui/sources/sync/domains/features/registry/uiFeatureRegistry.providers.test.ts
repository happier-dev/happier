import { describe, expect, it } from 'vitest';

import { getUiFeatureDefinition } from './uiFeatureRegistry';

describe('provider feature registry', () => {
    it('keeps provider gates server-owned and exposes the local discovery off switch', () => {
        for (const featureId of [
            'providers',
            'providers.localModelManagement',
        ] as const) {
            expect(getUiFeatureDefinition(featureId).settingsToggle).toBeUndefined();
        }
        expect(getUiFeatureDefinition('providers.localDiscovery').settingsToggle).toEqual({
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.localDiscovery',
            subtitleKey: 'settingsFeatures.featureOptOutSubtitle',
        });
    });
});
