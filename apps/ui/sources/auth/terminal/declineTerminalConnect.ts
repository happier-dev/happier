import { buildEstablishedHomeTransportDescriptor, resolveHomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { buildHomeConnectionDescriptorForProfile } from '@/sync/domains/server/serverProfiles';

import type { AdmittedTerminalConnect } from './terminalConnectContinuation';

/**
 * `declined`: the Home ended the request, so the waiting computer stops and the link is dead.
 * `link_open`: the Home couldn't be told; the link can still connect that computer until it expires.
 * `already_completed`: the computer was approved before this answer.
 */
export type TerminalConnectDeclineOutcome = 'declined' | 'link_open' | 'already_completed';

/** Tell the link's Home that a person said no. The link is enough for that, so no sign-in is sent. */
export async function declineTerminalConnect(admitted: AdmittedTerminalConnect): Promise<TerminalConnectDeclineOutcome> {
    const { request, admittedProfile } = admitted;
    try {
        const descriptor = request.homeConnectionDescriptor
            ?? (admittedProfile ? buildHomeConnectionDescriptorForProfile(admittedProfile) : null)
            ?? buildEstablishedHomeTransportDescriptor({
                canonicalServerUrl: admitted.serverUrl, homeServerIdentityId: request.serverIdentityId,
            });
        if (!descriptor) return 'link_open';
        const resolution = await resolveHomeEnrollmentTransport(descriptor);
        if (!resolution.ok) return 'link_open';
        const { transport } = resolution;
        try {
            const response = await transport.createRequest({ credentials: null })('/v1/auth/request/decline', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ publicKey: encodeBase64(decodeBase64(request.publicKeyB64Url, 'base64url')) }),
            }, { includeAuth: false });
            if (response.ok) return 'declined';
            return response.status === 409 ? 'already_completed' : 'link_open';
        } finally {
            await transport.close().catch(() => {});
        }
    } catch {
        return 'link_open';
    }
}
