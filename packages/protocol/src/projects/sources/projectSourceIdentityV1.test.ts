import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createDeploymentPreparationEnvironmentIdV1 } from '../../deployments/deploymentCandidatePublicationV1.js';
import { isRandomProjectSourceIdV1, newProjectSourceIdV1 } from './projectSourceIdentityV1.js';

describe('Project Source filing', () => {
    it('admits a native random Source and keeps signed preparation and imported Sources private', () => {
        const signedPreparationId = createDeploymentPreparationEnvironmentIdV1({
            accountId: 'owner',
            serverIdentityId: 'home',
            actionId: 'deployment.environment.create',
            requestId: 'preparation',
            requestEnvelopeDigest: 'a'.repeat(64),
        });

        expect(isRandomProjectSourceIdV1(newProjectSourceIdV1(randomUUID()))).toBe(true);
        expect(isRandomProjectSourceIdV1(newProjectSourceIdV1(signedPreparationId))).toBe(false);
        expect(isRandomProjectSourceIdV1('cm4ypduva00001fs6bhvp4rw7')).toBe(false);
        expect(isRandomProjectSourceIdV1(newProjectSourceIdV1('https://example.test/our-repo'))).toBe(false);
    });
});
