import { describe, expect, it } from 'vitest';

import { resolveWorkflowsFeature } from './workflowsFeature';

describe('resolveWorkflowsFeature', () => {
    it('advertises approved Workflow activation by default', () => {
        expect(resolveWorkflowsFeature({} as NodeJS.ProcessEnv).features?.workflows).toEqual({ enabled: true, reviewOriginRun: { enabled: true }, hostedEscrow: { enabled: false } });
    });

    it('supports an explicit operator opt-out', () => {
        expect(resolveWorkflowsFeature({ HAPPIER_FEATURE_WORKFLOWS__ENABLED: '0' } as NodeJS.ProcessEnv).features?.workflows)
            .toEqual({ enabled: false, reviewOriginRun: { enabled: true }, hostedEscrow: { enabled: false } });
    });

    it('accepts the released Automations env alias only when the canonical value is unset', () => {
        expect(resolveWorkflowsFeature({ HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '0' }).features?.workflows)
            .toMatchObject({ enabled: false });
        expect(resolveWorkflowsFeature({
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '0',
        }).features?.workflows).toMatchObject({ enabled: true });
    });

    it('says this Home can hold encrypted Workflows only while it has a storage sealing keyring', () => {
        const keyring = JSON.stringify({ active: { id: 'storage-fixture', secret: 'test-only-storage-secret' }, previous: [] });
        expect(resolveWorkflowsFeature({ HAPPIER_SERVER_STORAGE_KEYRING: keyring }).features?.workflows?.hostedEscrow)
            .toEqual({ enabled: true });
        expect(resolveWorkflowsFeature({}).features?.workflows?.hostedEscrow).toEqual({ enabled: false });
        for (const url of ['https://api.happier.dev', 'https://api-alpha.happier.dev']) {
            expect(resolveWorkflowsFeature({ HAPPIER_SERVER_STORAGE_KEYRING: keyring, HAPPIER_CANONICAL_SERVER_URL: url })
                .features?.workflows?.hostedEscrow, url).toEqual({ enabled: false });
        }
    });
});
