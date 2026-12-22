import { describe, expect, it } from 'vitest';
import { HealthCheckResultV1ProtocolSchema, HealthCheckResultV1Schema } from './healthCheckV1.js';
import { DeploymentDomainCertificateRenewalObservationV1Schema as canonicalRenewalSchema } from './deploymentDomainCertificateRenewalV1.js';
import {
    DeploymentDomainAttachedVerifyInputV1Schema,
    DeploymentDomainCertificateRenewalObservationV1Schema as domainRenewalSchema,
} from './deploymentDomainV1.js';
import { DeploymentDomainAttachedVerifyResultV1Schema } from './deploymentActionsV1.js';

const baseResult = {
    status: 'up' as const,
    observedAt: 1797421210500,
    cause: {
        kind: 'certificate' as const,
        vantage: 'outside' as const,
        observerMachineId: 'controller-machine',
        fingerprint256: 'AA:BB:CC:DD',
        notBefore: 1797420000000,
        notAfter: 1797500000000,
    },
    evidence: {
        v: 1 as const,
        items: [{
            source: { kind: 'alert' as const, label: 'certificate' },
            author: { kind: 'process' as const },
            text: 'Served certificate observed.',
        }],
    },
};

const currentLeaf = {
    fingerprint256: '11:22:33:44',
    notBefore: 1797420000000,
    notAfter: 1797500000000,
};

describe('DC-11 shared DeploymentDomainCertificateRenewalObservationV1 schema binding', () => {
    it('shares one canonical schema identity between deploymentDomainV1 and healthCheckV1', () => {
        expect(domainRenewalSchema).toBe(canonicalRenewalSchema);
    });

    it('accepts observed proved success and observed no-attempt states on HealthCheckResultV1', () => {
        const success = {
            ...baseResult,
            certificateRenewal: {
                kind: 'observed' as const,
                observedAt: 1797421210213,
                lastAttemptAt: 1797421210000,
                failureCode: null,
                currentLeaf,
            },
        };
        const noAttempt = {
            ...baseResult,
            certificateRenewal: {
                kind: 'observed' as const,
                observedAt: 1797421210213,
                lastAttemptAt: null,
                failureCode: null,
                currentLeaf: null,
            },
        };
        expect(HealthCheckResultV1Schema.parse(success)).toEqual(success);
        expect(HealthCheckResultV1ProtocolSchema.parse(success)).toEqual(success);
        expect(HealthCheckResultV1Schema.parse(noAttempt)).toEqual(noAttempt);
        expect(HealthCheckResultV1ProtocolSchema.parse(noAttempt)).toEqual(noAttempt);
    });

    it('accepts observed certificate_renewal_failed alongside a valid served certificate', () => {
        const failed = {
            ...baseResult,
            certificateRenewal: {
                kind: 'observed' as const,
                observedAt: 1797421210213,
                lastAttemptAt: 1797421208974,
                failureCode: 'certificate_renewal_failed' as const,
                currentLeaf,
            },
        };
        expect(HealthCheckResultV1Schema.parse(failed)).toEqual(failed);
        expect(HealthCheckResultV1ProtocolSchema.parse(failed)).toEqual(failed);
    });

    it('accepts unknown renewal with an optional typed refusal and rejects unrelated fields', () => {
        const unknown = { ...baseResult, certificateRenewal: { kind: 'unknown' as const } };
        expect(HealthCheckResultV1Schema.parse(unknown)).toEqual(unknown);
        expect(HealthCheckResultV1ProtocolSchema.parse(unknown)).toEqual(unknown);
        const refused = { ...unknown, certificateRenewal: { kind: 'unknown' as const, errorCode: 'deployment_access_denied' } };
        expect(HealthCheckResultV1ProtocolSchema.parse(refused)).toEqual(refused);

        for (const invalid of [
            { ...baseResult, certificateRenewal: { kind: 'unknown', observedAt: 1 } },
            { ...baseResult, certificateRenewal: { kind: 'unknown', reason: 'unavailable' } },
            {
                ...baseResult,
                certificateRenewal: {
                    kind: 'observed',
                    observedAt: 1797421210213,
                    lastAttemptAt: 1797421208974,
                    failureCode: 'unexpected_code',
                    currentLeaf,
                },
            },
            {
                ...baseResult,
                certificateRenewal: {
                    kind: 'observed',
                    observedAt: 1797421210213,
                    lastAttemptAt: 1797421208974,
                    failureCode: null,
                    currentLeaf: { ...currentLeaf, extra: true },
                },
            },
        ]) {
            expect(HealthCheckResultV1Schema.safeParse(invalid).success).toBe(false);
            expect(HealthCheckResultV1ProtocolSchema.safeParse(invalid).success).toBe(false);
        }
    });

    it('binds projection and optional certificateRenewal on attached verify input and result', () => {
        expect(DeploymentDomainAttachedVerifyInputV1Schema.safeParse({
            serverId: 'home',
            environmentId: 'env-1',
            domainId: 'dom-1',
            expectedRevision: 1,
            expectedDomainRevision: 2,
            requestKey: 'req-1',
            projection: 'certificateRenewal',
        }).success).toBe(true);

        const verifyResult = {
            ok: true as const,
            environmentId: 'env-1',
            revision: 1,
            domain: {
                v: 1 as const,
                id: 'dom-1',
                environmentId: 'env-1',
                targetLinkId: 'link-1',
                revision: 2,
                state: 'active' as const,
                contentArtifactId: 'art-1',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                createdByAccountId: 'acct-1',
                createdAtMs: 1,
                updatedAtMs: 1,
            },
            certificateRenewal: {
                kind: 'observed' as const,
                observedAt: 1797421210213,
                lastAttemptAt: 1797421208974,
                failureCode: 'certificate_renewal_failed' as const,
                currentLeaf,
            },
        };
        expect(DeploymentDomainAttachedVerifyResultV1Schema.parse(verifyResult)).toEqual(verifyResult);
    });
});
