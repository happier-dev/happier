import { describe, expect, it } from 'vitest';

import { classifyAcceptedDeploymentObservationFailureV1 } from './receipt.js';

describe('classifyAcceptedDeploymentObservationFailureV1', () => {
    it('settles terminal observation refusals on accepted builds as outcome_unknown rather than failed', () => {
        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'deployment_access_denied',
            httpStatus: 403,
        })).toEqual({ kind: 'settle', state: 'outcome_unknown' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'deployment_access_denied',
            httpStatus: 401,
        })).toEqual({ kind: 'settle', state: 'outcome_unknown' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'deployment_unavailable',
            httpStatus: 404,
        })).toEqual({ kind: 'settle', state: 'outcome_unknown' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'provider_request_failed',
            httpStatus: 400,
        })).toEqual({ kind: 'settle', state: 'outcome_unknown' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'saved_secret_unavailable',
        })).toEqual({ kind: 'settle', state: 'outcome_unknown' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'broker_operation_unavailable',
        })).toEqual({ kind: 'settle', state: 'outcome_unknown' });
    });

    it('retries transient HTTP, rate-limit, and transport observation failures', () => {
        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'provider_request_failed',
            httpStatus: 503,
        })).toEqual({ kind: 'retry' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'provider_request_failed',
            httpStatus: 408,
        })).toEqual({ kind: 'retry' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'rate_limited',
            httpStatus: 429,
            details: { resetAtMs: 1_750_000_000_000 },
        })).toEqual({ kind: 'retry', retryAtMs: 1_750_000_000_000 });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'provider_request_failed',
        })).toEqual({ kind: 'retry' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'broker_operation_outcome_uncertain',
        })).toEqual({ kind: 'retry' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'machine_offline',
        })).toEqual({ kind: 'retry' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'home_unreachable',
        })).toEqual({ kind: 'retry' });

        expect(classifyAcceptedDeploymentObservationFailureV1({
            code: 'deployment_access_denied',
            httpStatus: 403,
            retryable: true,
        })).toEqual({ kind: 'retry' });
    });
});
