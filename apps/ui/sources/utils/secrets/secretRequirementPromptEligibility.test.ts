import { describe, expect, it } from 'vitest';
import { shouldAutoPromptSecretRequirement } from './secretRequirementPromptEligibility';

describe('shouldAutoPromptSecretRequirement', () => {
    it('does not require a selected machine, nor wait for machine env presence without one', () => {
        const decision = shouldAutoPromptSecretRequirement({
            selectedProfileId: 'p1',
            shouldShowSecretSection: true,
            isModalOpen: false,
            machineEnvPresenceIsLoading: true,
            savedSecretIsLoading: false,
            selectedMachineId: null,
        });

        expect(decision).toBe(true);
    });

    it('returns false when no Preset is selected', () => {
        expect(
            shouldAutoPromptSecretRequirement({
                selectedProfileId: null,
                shouldShowSecretSection: true,
                isModalOpen: false,
                machineEnvPresenceIsLoading: false,
                savedSecretIsLoading: false,
                selectedMachineId: 'm1',
            }),
        ).toBe(false);
    });

    it('returns false when section hidden, modal open, or machine env still loading', () => {
        expect(
            shouldAutoPromptSecretRequirement({
                selectedProfileId: 'p1',
                shouldShowSecretSection: false,
                isModalOpen: false,
                machineEnvPresenceIsLoading: false,
                savedSecretIsLoading: false,
                selectedMachineId: 'm1',
            }),
        ).toBe(false);

        expect(
            shouldAutoPromptSecretRequirement({
                selectedProfileId: 'p1',
                shouldShowSecretSection: true,
                isModalOpen: true,
                machineEnvPresenceIsLoading: false,
                savedSecretIsLoading: false,
                selectedMachineId: 'm1',
            }),
        ).toBe(false);

        expect(
            shouldAutoPromptSecretRequirement({
                selectedProfileId: 'p1',
                shouldShowSecretSection: true,
                isModalOpen: false,
                machineEnvPresenceIsLoading: true,
                savedSecretIsLoading: false,
                selectedMachineId: 'm1',
            }),
        ).toBe(false);
    });
});
