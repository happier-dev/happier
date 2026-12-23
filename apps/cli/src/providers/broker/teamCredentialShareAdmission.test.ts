import { describe, expect, it, vi } from 'vitest';
import { projectTeamCredentialShareSourceV1, type TeamCredentialSharesV1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { ProviderConnectionIdSchema, ProviderLocalIdSchema } from '@happier-dev/protocol/providers/ids';
import { createTeamCredentialShareAdmission } from './teamCredentialShareAdmission';

const service = { pluginId: 'happier.jira', localId: 'jira' };
const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_account',
  target: { kind: 'account', account: { service, accountId: 'shared' } }, credentialIncarnation: 'sign-in' });
const pool = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool',
  target: { kind: 'group', service, groupId: 'pool' }, poolIncarnation: 'pool' });
const request = { teamId: 'team', resourceId: 'share', source, route: 'brokered' as const };
const record = (shared: TeamCredentialSharesV1['shares'][number]['source'] | null): TeamCredentialSharesV1 => ({
  v: 1, kind: 'team_credential_shares', shares: shared ? [{ statement: { v: 1, teamIds: ['team'] }, resourceId: 'share',
    source: shared, routes: ['brokered'], unencryptedRecipients: false }] : [],
});

describe('createTeamCredentialShareAdmission', () => {
  it('reads the record once for many requests and again after it changed', async () => {
    let shares = record(projectTeamCredentialShareSourceV1(source));
    const read = vi.fn(async () => ({ mode: 'e2ee' as const, shares }));
    const admission = createTeamCredentialShareAdmission({ read });
    await Promise.all([admission.admit(request), admission.admit(request), admission.admit(request)]);
    expect(read).toHaveBeenCalledTimes(1);

    shares = record(null);
    admission.invalidate();
    await expect(admission.admit(request)).rejects.toMatchObject({ code: 'share_again_required', resourceId: 'share', reason: 'not_shared' });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('opens nothing while the record is unreadable and recovers on the next request', async () => {
    let failing = true;
    const admission = createTeamCredentialShareAdmission({ read: async () => {
      if (failing) throw new Error('offline');
      return { mode: 'e2ee', shares: record(projectTeamCredentialShareSourceV1(source)) };
    } });
    await expect(admission.admit(request)).rejects.toMatchObject({ code: 'share_record_unavailable' });
    failing = false;
    await expect(admission.admit(request)).resolves.toMatchObject({ binding: source });
  });

  it('does not let a read that began before a change answer later requests', async () => {
    let finishOld!: () => void;
    const old = new Promise<void>(resolve => { finishOld = resolve; });
    let reads = 0;
    const admission = createTeamCredentialShareAdmission({ read: async () => {
      if (++reads > 1) return { mode: 'e2ee', shares: record(null) };
      await old;
      return { mode: 'e2ee', shares: record(projectTeamCredentialShareSourceV1(source)) };
    } });
    const before = admission.admit(request);
    admission.invalidate();
    const after = admission.admit(request);
    finishOld();
    await before;
    await expect(after).rejects.toMatchObject({ code: 'share_again_required' });
    await expect(admission.admit(request)).rejects.toMatchObject({ code: 'share_again_required' });
  });

  it('refuses a pool account that was added after sharing', async () => {
    const admission = createTeamCredentialShareAdmission({ read: async () => ({ mode: 'e2ee',
      shares: record(projectTeamCredentialShareSourceV1(pool, ['one'])) }) });
    const admitted = await admission.admit({ ...request, source: pool });
    expect(() => admitted.requireAccount({ service, accountId: 'one' })).not.toThrow();
    expect(() => admitted.requireAccount({ service, accountId: 'added' })).toThrow(expect.objectContaining({ code: 'share_again_required' }));
  });

  it('opens a chosen member only when it is of the shared kind and named', async () => {
    const slot = { kind: 'provider_credential_slot' as const, connectionId: ProviderConnectionIdSchema.parse('connection'), credentialSlotId: ProviderLocalIdSchema.parse('api-key') };
    const connection = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'provider_connection', connectionId: slot.connectionId,
      connectionSecurityFingerprint: 'connection-security:v1:test', credentialSlotId: slot.credentialSlotId });
    const member = (connectedAccountId: string) => ({ kind: 'connected_account' as const, service, connectedAccountId });
    const admit = (shared: typeof source) => createTeamCredentialShareAdmission({ read: async () => ({ mode: 'e2ee',
      shares: record(projectTeamCredentialShareSourceV1(shared, ['one'])) }) }).admit({ ...request, source: shared });
    const refused = expect.objectContaining({ code: 'share_again_required' });
    for (const [shared, named, others] of [
      [source, member('shared'), [member('other'), slot]],
      [pool, member('one'), [member('added'), slot]],
      [connection, slot, [member('one'), { ...slot, credentialSlotId: ProviderLocalIdSchema.parse('other') }]],
    ] as const) {
      const admitted = await admit(shared);
      expect(() => admitted.requireMember(named)).not.toThrow();
      for (const other of others) expect(() => admitted.requireMember(other)).toThrow(refused);
    }
  });

  it('leaves a Plain Account as it works today', async () => {
    const admission = createTeamCredentialShareAdmission({ read: async () => ({ mode: 'plain' }) });
    const admitted = await admission.admit({ ...request, source: pool });
    expect(() => admitted.requireAccount({ service, accountId: 'anything' })).not.toThrow();
  });
});
