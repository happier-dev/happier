import { afterAll, beforeAll, describe, it } from 'vitest';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { exerciseManagedExactBatchRead, exerciseManagedCreatorAccess, exerciseManagedCreatorDelete, exerciseManagedCreatorBirth, exerciseManagedCreatorPublication, exerciseManagedCreatorSetupRecovery, exerciseManagedCreatorControllerProjection, exerciseManagedRequesterRetention, exerciseManagedEnrollmentInstallationContext, exerciseManagedBoundSetupRecovery, exerciseManagedSignInOccurrence } from './managedCreatorAccess.testkit';

describe('managed creator lifecycle on SQLite', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-creator-', initAuth: false, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}` } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });
    it('reads one exact managed batch with requester-scoped opaque rows and per-ID refusals', exerciseManagedExactBatchRead);
    it('admits only the exact creator without controller grants', exerciseManagedCreatorAccess);
    it('lets a member delete only the container they created, keeping the custodian\'s Delete', exerciseManagedCreatorDelete);
    it('projects only the exact creator resource controller without private credential references', exerciseManagedCreatorControllerProjection);
    it('publishes pre-enrollment progress to the creator and custodian', exerciseManagedCreatorPublication);
    it('publishes each sign-in occurrence transition only to the admitted requester Account', exerciseManagedSignInOccurrence);
    it('admits creation birth only on the exact resulting guest', exerciseManagedCreatorBirth);
    it('recovers setup only on the same requester-owned guest', exerciseManagedCreatorSetupRecovery);
    it('retains unfinished bound Setup facts across Retry without guest enrollment', exerciseManagedBoundSetupRecovery);
    it('scopes native retention and readiness publication to the exact requester guest', exerciseManagedRequesterRetention);
    it('does not expand acquisition context custody into private native credential binding reads', exerciseManagedEnrollmentInstallationContext);
});
