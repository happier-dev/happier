import { describe, expect, it } from 'vitest';

import { featureDecisionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';

import { homeSettingEntryFixture, homeSettingsProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';

import { buildSettingHref, type SettingRef } from '@/components/settings/catalog/settingDeclarations';

import { homeAdministrationFeaturesPath } from './homeAdministrationRoutes';
import { HOME_COMMON_FEATURE_IDS, homeFeatureRowState, selectHomeFeatureRows } from './homeFeatureRows';
import { HOME_FEATURE_SETTINGS, homeFeatureKeyHref } from './homeFeatureSettings';

describe('homeFeatureRowState', () => {
    it('lists one Workflows control when the Home also projects its released alias', () => {
        const settings = homeSettingsProjectionFixture({ entries: [
            homeSettingEntryFixture('HAPPIER_FEATURE_WORKFLOWS__ENABLED', {
                value: true,
                declaration: { type: 'boolean', section: 'features', family: 'workflows', featureId: 'workflows', default: true },
            }),
            homeSettingEntryFixture('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', {
                value: true,
                declaration: { type: 'boolean', section: 'features', family: 'automations', featureId: 'automations', default: true },
            }),
        ], featureDecisions: [featureDecisionFixture('workflows'), featureDecisionFixture('automations')] });
        const rows = selectHomeFeatureRows(settings);
        expect([...rows.common, ...rows.advanced.flatMap(family => family.switches)].map(row => row.featureId)).toEqual(['workflows']);
        expect(HOME_FEATURE_SETTINGS.settings).toHaveProperty('workflows');
        expect(HOME_FEATURE_SETTINGS.settings).not.toHaveProperty('automations');
    });

    it('gives the Happier Cloud switches to the Happier Cloud page, in catalog order, and keeps them out of Advanced', () => {
        const cloud = ['happierCloud.publishToCommunity', 'happierCloud.suggest', 'happierCloud.hostLinks'] as const;
        const settings = homeSettingsProjectionFixture({ entries: [
            ...cloud.map((id) => homeSettingEntryFixture(`HAPPIER_FEATURE_${id.replace(/[.A-Z]/g, (c) => `_${c}`).toUpperCase()}__ENABLED`, {
                value: true,
                declaration: { type: 'boolean', section: 'features', family: 'happierCloud', featureId: id, default: true },
            })),
            homeSettingEntryFixture('HAPPIER_FEATURE_PETS_SYNC__ENABLED', {
                value: true,
                declaration: { type: 'boolean', section: 'features', family: 'pets', featureId: 'pets.sync', default: true },
            }),
        ], featureDecisions: [...cloud.map((id) => featureDecisionFixture(id)), featureDecisionFixture('pets.sync')] });
        const rows = selectHomeFeatureRows(settings);
        expect(rows.cloud.map((row) => row.featureId)).toEqual(['happierCloud.publishToCommunity', 'happierCloud.hostLinks', 'happierCloud.suggest']);
        expect(rows.advanced.flatMap((family) => family.switches).map((row) => row.featureId)).toEqual(['pets.sync']);
        expect(rows.advancedCount).toBe(1);
        expect(Object.keys(HOME_FEATURE_SETTINGS.settings).filter((id) => id.startsWith('happierCloud.'))).toEqual([]);
    });

    it('says the deployment decides, with no control, when a feature without a Home switch is off on the server', () => {
        // Live: Happier voice has no Home key and is off because the deployment does not provide the
        // voice service. Neither the owner nor the Happier build is what turns it on.
        const state = homeFeatureRowState(null, featureDecisionFixture('voice.happierVoice', {
            state: 'disabled',
            blockedBy: 'server',
            blockerCode: 'feature_disabled',
        }));
        expect(state).toEqual({ kind: 'unavailable', switchable: false });
    });

    it('keeps an owner switch on a server-unavailable feature switchable', () => {
        const state = homeFeatureRowState(
            {
                key: 'HAPPIER_FEATURE_VOICE__ENABLED',
                value: true,
                source: 'default',
                fixed: false,
                editable: 'home',
                apply: 'live',
                declaration: { type: 'boolean', section: 'features', family: 'voice', featureId: 'voice', default: true },
            },
            featureDecisionFixture('voice', { state: 'disabled', blockedBy: 'server', blockerCode: 'feature_disabled' }),
        );
        expect(state).toEqual({ kind: 'unavailable', switchable: true });
    });

    it('reports an always-on feature without a Home switch as the build\'s to turn off', () => {
        expect(homeFeatureRowState(null, featureDecisionFixture('sharing.session'))).toEqual({ kind: 'noHomeSwitch', on: true });
    });
});

describe('homeFeatureKeyHref', () => {
    // Any declared feature outside the Common ten: its family is rendered as a disclosure on Features.
    const featureId = (Object.keys(HOME_FEATURE_SETTINGS.settings) as FeatureId[])
        .find((id) => !(HOME_COMMON_FEATURE_IDS as readonly FeatureId[]).includes(id) && id.includes('.'))!;
    const family = featureId.split('.')[0]!;
    const limit = homeSettingEntryFixture('HAPPIER_FEATURE_FAMILY__SOME_LIMIT', {
        declaration: { type: 'int', section: 'features', family },
    });
    const familySwitch = homeSettingEntryFixture('HAPPIER_FEATURE_FAMILY__ENABLED', {
        value: true,
        declaration: { type: 'boolean', section: 'features', family, featureId, default: true },
    });

    it('leads a feature family\'s limit to that family on Features, opened through one of its switches', () => {
        const settings = homeSettingsProjectionFixture({ entries: [familySwitch, limit] });
        expect(homeFeatureKeyHref('home-1', settings, limit.key)).toBe(buildSettingHref(
            homeAdministrationFeaturesPath('home-1'),
            (HOME_FEATURE_SETTINGS.settings as Readonly<Record<string, SettingRef>>)[featureId]!,
        ));
    });

    it('leads to the Features page when the family shows no switch, and nowhere for a key Features does not render', () => {
        expect(homeFeatureKeyHref('home-1', homeSettingsProjectionFixture({ entries: [limit] }), limit.key))
            .toBe(homeAdministrationFeaturesPath('home-1'));
        expect(homeFeatureKeyHref('home-1', homeSettingsProjectionFixture({ entries: [familySwitch] }), 'METRICS_PORT')).toBeNull();
        expect(homeFeatureKeyHref('home-1', null, limit.key)).toBeNull();
    });
});
