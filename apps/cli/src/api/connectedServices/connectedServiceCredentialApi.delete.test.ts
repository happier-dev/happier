import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('axios');
vi.mock('../client/serverHttpBaseUrl', () => ({
  resolveServerHttpBaseUrl: () => 'https://server.example',
}));
vi.mock('../client/serverEndpointFailureLog', () => ({
  logServerEndpointFailure: vi.fn(),
}));

import {
  ConnectedServiceCredentialReferencedByGroupError,
  deleteConnectedServiceCredential,
} from './connectedServiceCredentialApi';

const base = {
  token: 'token',
  serviceId: 'claude-subscription',
  profileId: 'Claude2',
  expectedCredentialRevision: 'rev-1',
} as unknown as Parameters<typeof deleteConnectedServiceCredential>[0];

function axiosError(status: number, data?: unknown) {
  return Object.assign(new Error(`status ${status}`), { isAxiosError: true, response: { status, data } });
}

describe('deleteConnectedServiceCredential', () => {
  beforeEach(() => {
    vi.mocked(axios.delete).mockReset();
    vi.mocked(axios.isAxiosError).mockImplementation((error: unknown): error is import('axios').AxiosError => Boolean((error as { isAxiosError?: boolean })?.isAxiosError));
  });

  it('deletes through the v2 route for e2ee accounts with the revision guard', async () => {
    vi.mocked(axios.delete).mockResolvedValue({ status: 200, data: { success: true } });

    await deleteConnectedServiceCredential({ ...base, mode: 'e2ee' });

    expect(vi.mocked(axios.delete).mock.calls[0]?.[0]).toBe(
      'https://server.example/v2/connect/claude-subscription/profiles/Claude2/credential?expectedCredentialRevision=rev-1',
    );
  });

  it('uses the v3 route for plain accounts and can clean up pool references', async () => {
    vi.mocked(axios.delete).mockResolvedValue({ status: 200, data: { success: true } });

    await deleteConnectedServiceCredential({ ...base, mode: 'plain', cleanupGroupReferences: true });

    expect(vi.mocked(axios.delete).mock.calls[0]?.[0]).toBe(
      'https://server.example/v3/connect/claude-subscription/profiles/Claude2/credential?cleanupGroupReferences=true&expectedCredentialRevision=rev-1',
    );
  });

  it('treats an already-missing credential as removed', async () => {
    vi.mocked(axios.delete).mockRejectedValue(axiosError(404, { error: 'connect_credential_not_found' }));

    await expect(deleteConnectedServiceCredential({ ...base, mode: 'e2ee' })).resolves.toBeUndefined();
  });

  it('asks for another run when the credential changed in the meantime', async () => {
    vi.mocked(axios.delete).mockRejectedValue(axiosError(409, { error: 'connect_credential_mutation_superseded', reason: 'revision_mismatch' }));

    await expect(deleteConnectedServiceCredential({ ...base, mode: 'e2ee' })).rejects.toThrow('nothing was removed');
  });

  it('reports a credential that an account pool still references', async () => {
    vi.mocked(axios.delete).mockRejectedValue(axiosError(409, { error: 'connect_credential_referenced_by_group' }));

    await expect(deleteConnectedServiceCredential({ ...base, mode: 'e2ee' }))
      .rejects.toBeInstanceOf(ConnectedServiceCredentialReferencedByGroupError);
  });
});
