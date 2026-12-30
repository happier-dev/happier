import { describe, expect, it } from 'vitest';

import type { WizardContext } from './wizardTypes';
import { getWizardStepDefinition } from './wizardStepRegistry';

describe('wizardStepRegistry', () => {
    it('keeps Home hosting and access in pre-auth onboarding', () => {
        const context: WizardContext = {
            mode: 'onboarding', platform: 'desktop',
            canRunSystemTasks: true,
            allowRelaySelection: true,
            relaySelection: { choiceId: 'thisComputer', serverUrl: 'https://relay.local.test', locked: false },
            relayAccessProviderId: 'lan',
            authIntent: 'standard',
        };
        for (const step of ['host_relay_local', 'relay_access', 'relay_access_prereqs'] as const) {
            expect(getWizardStepDefinition(step).visibleWhen(context)).toBe(true);
        }
    });
});
