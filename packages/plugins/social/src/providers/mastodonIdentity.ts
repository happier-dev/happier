import { field, jsonBody, request, type Transport } from './contract.js';

export async function mastodonIdentity(io: Transport, origin: string, token: string) {
    const profile = jsonBody(await request(io, { url: origin + '/api/v1/accounts/verify_credentials' }, { token }));
    const handle = field(profile.acct);
    return { id: field(profile.id), handle, displayName: typeof profile.display_name === 'string' && profile.display_name || handle,
        profileUrl: field(profile.url) };
}
