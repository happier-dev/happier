import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { usesPublishedSampleMasterSecret } from './serverMasterSecretSetup';

describe('usesPublishedSampleMasterSecret', () => {
    it.each([
        { example: 'Docker run and Compose', value: 'change-me-to-a-long-random-string' },
        { example: 'Server environment template', value: 'replace-with-a-long-random-secret' },
        { example: 'Kubernetes environment file', value: 'YOUR_LONG_RANDOM_SECRET' },
    ])('recognizes the former $example sample', ({ value }) => {
        expect(usesPublishedSampleMasterSecret({ HANDY_MASTER_SECRET: value })).toBe(true);
    });

    it('accepts a generated value as ordinary configuration', () => {
        expect(usesPublishedSampleMasterSecret({
            HANDY_MASTER_SECRET: randomBytes(32).toString('hex'),
        })).toBe(false);
    });
});
