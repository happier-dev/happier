import { describe, expect, it } from 'vitest';
import { DeploymentImageV1Schema } from './deploymentReceiptContentV1.js';

describe('DeploymentImageV1Schema', () => {
    const base = {
        service: 'app',
        platform: 'linux/amd64',
        configDigest: `sha256:${'a'.repeat(64)}`,
        manifestDigest: `sha256:${'b'.repeat(64)}`,
        registryReference: `ghcr.io/acme/app@sha256:${'b'.repeat(64)}`,
    };

    it('accepts optional requestedReference beside resolved digests and preserves older receipts without it', () => {
        expect(DeploymentImageV1Schema.parse({ ...base, requestedReference: 'ghcr.io/acme/app:latest' }))
            .toEqual({ ...base, requestedReference: 'ghcr.io/acme/app:latest' });
        expect(DeploymentImageV1Schema.parse(base)).toEqual(base);
    });
});
