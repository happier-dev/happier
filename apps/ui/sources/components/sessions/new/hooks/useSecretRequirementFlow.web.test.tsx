import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { Modal, type ModalShowConfig } from '@/modal';
import { BaseModal } from '@/modal/components/BaseModal';
import { CustomModal } from '@/modal/components/CustomModal';
import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';
import type { CustomModalInjectedProps } from '@/modal/types';
import { AIBackendProfileSchema } from '@/sync/domains/profiles/profileCompatibility';
import type { SecretChoiceByProfileIdByEnvVarName } from '@/utils/secrets/secretRequirementApply';

import { useSecretRequirementFlow } from './useSecretRequirementFlow';

installModalComponentCommonModuleMocks({
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web' },
        useWindowDimensions: () => ({ width: 1200, height: 760 }),
    }),
});

const profile = AIBackendProfileSchema.parse({
    id: 'secret-backed-profile',
    name: 'Secret-backed profile',
    envVarRequirements: [{ name: 'FACTORY_API_KEY', kind: 'secret', required: true }],
    createdAt: 0,
    updatedAt: 0,
    version: '1.0.0',
});

function PromptContent(props: CustomModalInjectedProps) {
    return React.createElement('PromptContent', props);
}

describe('the web New Session profile secret prompt', () => {
    afterEach(standardCleanup);

    it.each(['saved secret selected', 'dialog dismissed'] as const)('settles the profile when the %s', async (outcome) => {
        const shown: ModalShowConfig[] = [];
        const unregister = Modal.registerProvider({
            showModal: (config) => {
                shown.push(config);
                return 'profile-secret-prompt';
            },
            hideModal: () => {},
            hideAllModals: () => {},
            updateCustomModalProps: () => {},
        });
        try {
            const hook = await renderHook(() => {
                const [selectedProfileId, setSelectedProfileId] = React.useState<string | null>(profile.id);
                const [selections, setSelections] = React.useState<SecretChoiceByProfileIdByEnvVarName>({});
                const flow = useSecretRequirementFlow({
                    router: { push: vi.fn() },
                    navigation: {},
                    routeBackendParams: {},
                    routeContextParams: { spawnServerId: 'launch-home' },
                    selectedProfileId,
                    selectedProfile: profile,
                    setSelectedProfileId,
                    shouldShowSecretSection: false,
                    selectedMachineId: 'machine-1',
                    savedSecretIsLoading: false,
                    machineEnvPresence: {
                        isLoading: false, isPreviewEnvSupported: false, meta: {}, refreshedAt: null, refresh: vi.fn(),
                    },
                    secrets: [],
                    secretBindingsByProfileId: {},
                    setSecretBindingsByProfileId: async () => {},
                    selectedSecretIdByProfileIdByEnvVarName: selections,
                    setSelectedSecretIdByProfileIdByEnvVarName: setSelections,
                    sessionOnlySecretValueByProfileIdByEnvVarName: {},
                    setSessionOnlySecretValueByProfileIdByEnvVarName: vi.fn(),
                    secretRequirementResultId: undefined,
                    prevProfileIdBeforeSecretPromptRef: React.useRef<string | null>(null),
                    lastSecretPromptKeyRef: React.useRef<string | null>(null),
                    suppressNextSecretAutoPromptKeyRef: React.useRef<string | null>(null),
                    isSecretRequirementModalOpenRef: React.useRef(false),
                });
                return { flow, selectedProfileId, selections };
            });
            await act(async () => hook.getCurrent().flow.openSecretRequirementModal(profile, { revertOnCancel: true }));
            const [prompt] = shown;
            if (prompt?.type !== 'custom' || typeof prompt.props?.onResolve !== 'function') {
                throw new Error('Expected the New Session secret prompt');
            }
            expect(prompt.props).toMatchObject({ machineId: 'machine-1', machineServerId: 'launch-home' });
            const close = vi.fn();
            const screen = await renderScreen(<CustomModal
                config={{ ...prompt, id: 'profile-secret-prompt', component: PromptContent, props: {} }}
                onClose={close}
                visible
            />);
            if (outcome === 'saved secret selected') {
                await act(async () => {
                    await prompt.props?.onResolve({
                        action: 'selectSaved', envVarName: 'FACTORY_API_KEY', secretId: 'saved-secret-1', setDefault: false,
                    });
                    screen.findByType(PromptContent).props.onClose();
                });
                expect(hook.getCurrent().selections[profile.id]?.FACTORY_API_KEY).toBe('saved-secret-1');
                expect(hook.getCurrent().selectedProfileId).toBe(profile.id);
            } else {
                await act(async () => screen.findByType(BaseModal).props.onClose());
                expect(hook.getCurrent().selectedProfileId).toBeNull();
            }
            expect(close).toHaveBeenCalledOnce();
        } finally {
            unregister();
        }
    });
});
