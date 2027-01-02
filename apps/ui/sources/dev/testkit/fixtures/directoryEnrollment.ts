import {
    AccountPqEnrollmentMutationRequestV1Schema,
    verifyAccountPqEnrollmentV1,
    type AccountPqEnrollmentV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

/** The enrollment route for a fresh encrypted Account and its one Directory bearer. */
export function createDirectoryEnrollmentFixture(homeId: string, accountId: string, token: string) {
    let ed25519Pk: string | undefined;
    let enrollment: AccountPqEnrollmentV1 | null = null;
    return {
        created(publicKey: string) {
            ed25519Pk = encodeBase64(decodeBase64(publicKey), 'base64url');
        },
        read: () => enrollment,
        async request(init?: RequestInit): Promise<Response> {
            if (init?.method !== 'PATCH' || new Headers(init.headers).get('authorization') !== `Bearer ${token}`) {
                return Response.json({ error: 'invalid_token' }, { status: 401 });
            }
            if (!ed25519Pk) return Response.json({ error: 'account-not-found' }, { status: 404 });
            const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
            const body = AccountPqEnrollmentMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
            if (body.operation === 'prepare_pq_enrollment') {
                return Response.json(enrollment ? { status: 'enrolled', enrollment } : { status: 'ready', ...facts });
            }
            if (body.operation === 'enroll_pq') {
                const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = body;
                const proof = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
                enrollment = await verifyAccountPqEnrollmentV1(proof, facts);
                if (enrollment) return Response.json({ status: 'enrolled', enrollment });
            }
            return Response.json({ error: 'account_pq_enrollment_conflict' }, { status: 409 });
        },
    };
}
