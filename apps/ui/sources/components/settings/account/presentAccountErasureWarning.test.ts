import { expect, it } from 'vitest';
import { presentAccountErasureWarning } from './presentAccountErasureWarning';

it.each([
    { status: 'deleted' as const, unconfirmedExternalSteps: [] },
    { status: 'disabled_pending_completion' as const },
])('tells the person after $status that deployed apps may still run and how to remove them', erasure => {
    expect(presentAccountErasureWarning(erasure)).toBeUndefined();
    expect(presentAccountErasureWarning({ ...erasure, deploymentsMayRemain: true })).toContain('Docker');
    expect(presentAccountErasureWarning({ ...erasure, deploymentsMayRemain: true }, { otherPerson: true })).not.toContain('Docker');
});
