import { asObject, field, jsonBody, request, type Transport } from './contract.js';

export const X_API = 'https://api.x.com';

export async function xIdentity(transport: Transport, token: string) {
    const response = await request(transport, { url: X_API + '/2/users/me' }, { token });
    const data = asObject(jsonBody(response).data);
    const handle = field(data.username);
    return { id: field(data.id), handle, displayName: field(data.name), profileUrl: 'https://x.com/' + encodeURIComponent(handle) };
}
