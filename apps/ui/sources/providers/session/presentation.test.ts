import { describe, expect, it } from 'vitest';
import { createProviderErrorV1} from '@happier-dev/protocol/providers/errors';
import { ProviderConnectionIdSchema} from '@happier-dev/protocol/providers/ids';
import { type SessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';

import { presentSessionProviderBinding } from './presentation';

const binding: SessionProviderBindingMetadataV1 = {
    v: 1, connectionId: ProviderConnectionIdSchema.parse('pc_work'), contributionKey: null, connectionRevision: 1,
    protocol: 'openai-responses', materialization: 'engineConfig',
    compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a',
    displaySnapshot: {
        providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom',
    },
};

describe('presentSessionProviderBinding', () => {
    it('offers review and restart for a typed binding change rather than retrying the same binding', () => {
        expect(presentSessionProviderBinding({ binding, status: null,
            error: createProviderErrorV1('provider_binding_changed', { connectionId: binding.connectionId }),
        }).banner).toMatchObject({ kind: 'changed', action: 'restart' });
    });
    it.each([
        ['agent_timeout', 'settingsProviders.errors.machineTimeoutTitle'],
        ['provider_catalog_unavailable', 'settingsProviders.errors.genericTitle'],
        // An answer that names no cause is not proof that the address can't be reached.
        ['provider_endpoint_unavailable', 'settingsProviders.errors.genericTitle'],
        ['provider_endpoint_unreachable', 'settingsProviders.errors.unreachableTitle'],
    ] as const)('keeps a binding-status %s distinct from an inference outage', (code, titleKey) => {
        expect(presentSessionProviderBinding({ binding, status: null, error: createProviderErrorV1(code) }).banner)
            .toMatchObject({ kind: 'status-error', action: 'retry', errorPresentation: { titleKey } });
    });
    it('names a same-name source once from the applied snapshot', () => {
        expect(presentSessionProviderBinding({ binding: { ...binding, displaySnapshot: {
            ...binding.displaySnapshot, providerName: 'QA custom live', connectionName: ' qa custom live ',
        } }, status: null }).launchLabel).toBe('QA custom live');
    });
    it('uses the immutable launch snapshot and stays quiet while current', () => {
        expect(presentSessionProviderBinding({ binding, status: { status: 'current' } })).toEqual({
            launchLabel: 'Gateway · Work', banner: null,
        });
    });

    it('makes changed and unavailable launch bindings actionable without native fallback', () => {
        expect(presentSessionProviderBinding({
            binding, status: { status: 'changed', nextBindingSecurityFingerprint: 'binding-security:v1:b' },
            proposedDisplay: { providerName: 'Other', connectionName: 'Personal' },
        }).banner).toMatchObject({
            kind: 'changed', action: 'restart', providerName: 'Other', connectionName: 'Personal',
        });
        expect(presentSessionProviderBinding({
            binding,
            status: { status: 'connection_missing', error: { v: 1, code: 'provider_connection_not_found', retryable: false, action: 'choose_model' } },
        }).banner).toMatchObject({ kind: 'unavailable', action: 'choose-model' });
    });

    it('collapses an automatic default connection to the provider name', () => {
        expect(presentSessionProviderBinding({
            binding: {
                ...binding,
                displaySnapshot: {
                    providerName: 'OpenRouter', connectionName: 'OpenRouter', connectionRole: 'default', connectionDisplayNameMode: 'automatic',
                },
            },
            status: null,
        }).launchLabel).toBe('OpenRouter');
    });

    it('keeps an unavailable binding-status read visible and retryable', () => {
        expect(presentSessionProviderBinding({
            binding,
            status: null,
            error: createProviderErrorV1('provider_endpoint_unavailable', {
                connectionId: 'pc_work', machineId: 'machine-a',
            }),
        }).banner).toMatchObject({
            kind: 'status-error',
            action: 'retry',
            providerName: 'Gateway',
            connectionName: 'Work',
        });
    });
});
