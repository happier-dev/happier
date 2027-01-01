import { describe, expect, it } from 'vitest';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';

import { resolveStrictV2ProfileSecretReadiness } from './resolveStrictV2ProfileSecretReadiness';
import { resolveSavedSecretReference, type SavedSecretReferenceResolution } from '@/sync/store/settings/savedSecretCatalogSnapshot';

const profile = AIBackendProfileSchema.parse({
    id: 'work',
    name: 'Work',
    envVarRequirements: [{ name: 'ANTHROPIC_API_KEY', required: true, kind: 'secret' }],
});
const personalSecret = {
    id: 'personal-secret',
    name: 'Personal secret',
    kind: 'token' as const,
    encryptedValue: { _isSecretValue: true as const, value: 'sealed-secret' },
    createdAt: 1,
    updatedAt: 1,
};
const resolveReference = (ref: string): SavedSecretReferenceResolution => ({
    ref,
    kind: ref.startsWith('happier:shared-secret:v1:') ? 'shared_resource' : 'personal',
    status: 'ready',
    entry: null,
    secret: personalSecret,
    revision: ref.startsWith('happier:shared-secret:v1:') ? 7 : 1,
    fingerprint: `test:${ref}`,
});

describe('resolveStrictV2ProfileSecretReadiness', () => {
    it('reports an absent required key only once the selected Machine answered', () => {
        const profile = AIBackendProfileSchema.parse({
            id: 'preview', name: 'Preview',
            envVarRequirements: [
                { name: 'UNKNOWN_SETTING', required: true, kind: 'secret' },
                { name: 'REQUIRED_SETTING', required: true, kind: 'secret' },
                { name: 'ANOTHER_SETTING', required: true, kind: 'secret' },
            ],
        });
        const readiness = (present?: boolean) => resolveStrictV2ProfileSecretReadiness({
            profile, observedOnly: true,
            machineEnvReadyByName: { REQUIRED_SETTING: present, ANOTHER_SETTING: present },
            resolveSavedSecretReference: resolveReference,
        });
        expect(readiness()).toEqual({ ok: true });
        expect(readiness(false)).toEqual({
            ok: false, reason: 'secret_requirement_unsatisfied', names: ['REQUIRED_SETTING', 'ANOTHER_SETTING'],
        });
        expect(readiness(true)).toEqual({ ok: true });
    });

    it('keeps an ordinary Profile with no secret requirements representable by profile id', () => {
        expect(resolveStrictV2ProfileSecretReadiness({
            profile: AIBackendProfileSchema.parse({
                id: 'ordinary',
                name: 'Ordinary',
                environmentVariables: [{ name: 'PROFILE_MODE', value: 'reviewed' }],
            }),
            resolveSavedSecretReference: resolveReference,
        })).toEqual({ ok: true });
    });

    it('accepts a ready persisted binding without opening its value', () => {
        expect(resolveStrictV2ProfileSecretReadiness({
            profile,
            defaultBindings: { ANTHROPIC_API_KEY: personalSecret.id },
            selectedSecretIds: { ANTHROPIC_API_KEY: personalSecret.id },
            machineEnvReadyByName: { ANTHROPIC_API_KEY: false },
            resolveSavedSecretReference: resolveReference,
        })).toEqual({ ok: true });
    });

    it('projects a differing shared Saved Secret selection as an exact one-launch reference', () => {
        const sharedRef = 'happier:shared-secret:v1:shared-resource';
        expect(resolveStrictV2ProfileSecretReadiness({
            profile,
            defaultBindings: { ANTHROPIC_API_KEY: personalSecret.id },
            selectedSecretIds: { ANTHROPIC_API_KEY: sharedRef },
            machineEnvReadyByName: { ANTHROPIC_API_KEY: false },
            resolveSavedSecretReference: resolveReference,
        })).toEqual({
            ok: true,
            secretReferenceOverlay: {
                v: 1,
                bindings: {
                    ANTHROPIC_API_KEY: { ref: sharedRef, revision: 7 },
                },
            },
        });
    });

    it('keeps the selection ahead of a ready default and Machine credential when the selection disappears', () => {
        const chosen = { ...personalSecret, id: 'one-launch-selection' };
        const readiness = (available: readonly typeof personalSecret[]) => resolveStrictV2ProfileSecretReadiness({
            profile,
            defaultBindings: { ANTHROPIC_API_KEY: personalSecret.id },
            selectedSecretIds: { ANTHROPIC_API_KEY: chosen.id },
            machineEnvReadyByName: { ANTHROPIC_API_KEY: true },
            resolveSavedSecretReference: ref => resolveSavedSecretReference(null, available, ref, { includeMaterial: false }),
        });
        expect(readiness([personalSecret, chosen])).toEqual({
            ok: true, secretReferenceOverlay: { v: 1, bindings: { ANTHROPIC_API_KEY: { ref: chosen.id } } },
        });
        expect(readiness([personalSecret])).toEqual({ ok: false, reason: 'saved_secret_selection_unavailable' });
    });

    it('requires an unavailable Profile binding to be repaired even when the Machine has a credential', () => {
        expect(resolveStrictV2ProfileSecretReadiness({
            profile,
            defaultBindings: { ANTHROPIC_API_KEY: personalSecret.id },
            machineEnvReadyByName: { ANTHROPIC_API_KEY: true },
            resolveSavedSecretReference: ref => resolveSavedSecretReference(null, [], ref),
        })).toEqual({ ok: false, reason: 'saved_secret_selection_unavailable' });
    });

    it('fails typed when plaintext exists only in the current Session draft', () => {
        expect(resolveStrictV2ProfileSecretReadiness({
            profile,
            sessionOnlyValues: { ANTHROPIC_API_KEY: '   ' },
            machineEnvReadyByName: { ANTHROPIC_API_KEY: false },
            resolveSavedSecretReference: resolveReference,
        })).toEqual({ ok: false, reason: 'session_only_secret_not_representable' });
    });

    it('preserves the existing Machine-environment satisfaction path', () => {
        expect(resolveStrictV2ProfileSecretReadiness({
            profile,
            selectedSecretIds: { ANTHROPIC_API_KEY: '' },
            machineEnvReadyByName: { ANTHROPIC_API_KEY: true },
            resolveSavedSecretReference: resolveReference,
        })).toEqual({ ok: true });
    });
});
