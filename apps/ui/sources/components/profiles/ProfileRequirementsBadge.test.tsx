import React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { collectUnexpectedRawTextNodes, renderScreen } from '@/dev/testkit';

import { installProfilesCommonModuleMocks } from './profilesTestHelpers';

const actEnvironment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};

actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

installProfilesCommonModuleMocks();
vi.unmock('@/components/ui/icons/Icon');

type TextMockProps = {
    children?: React.ReactNode;
} & Record<string, unknown>;

vi.mock('@/components/ui/text/Text', () => ({
    Text: ({ children, ...props }: TextMockProps) => React.createElement('Text', props as never, children),
}));

const profile: AIBackendProfile = {
    id: 'p1',
    name: 'Profile',
    environmentVariables: [],
    defaultPermissionModeByTargetKey: {},
    defaultPermissionModeByAgent: {},
    defaultPersistenceModeByTargetKey: {},
    defaultPersistenceModeByAgent: {},
    compatibilityByTargetKey: {},
    compatibility: {},
    envVarRequirements: [{ name: 'OPENAI_API_KEY', kind: 'secret', required: true }],
    isBuiltIn: false,
    defaultEnabled: true,
    createdAt: 0,
    updatedAt: 0,
    version: '1.0.0',
};

describe('ProfileRequirementsBadge', () => {
    it.each([
        { state: 'required', isReady: false, isLoading: false, label: 'secrets.badgeRequired' },
        { state: 'checking', isReady: false, isLoading: true, label: 'secrets.badgeRequired' },
        { state: 'ready', isReady: true, isLoading: false, label: 'secrets.badgeReady' },
    ])('draws an icon beside the $state label', async ({ isReady, isLoading, label }) => {
        const { ProfileRequirementsBadge } = await import('./ProfileRequirementsBadge');

        const screen = await renderScreen(
            <ProfileRequirementsBadge
                profile={profile}
                machineId={null}
                machineEnvOverride={{ isReady, isLoading }}
            />,
        );

        expect(screen.getTextContent()).toContain(label);
        expect(screen.findAllByType('Path').length).toBeGreaterThan(0);
        expect(collectUnexpectedRawTextNodes(screen.tree.toJSON())).toEqual([]);

        act(() => {
            screen.tree.unmount();
        });
    });
});
