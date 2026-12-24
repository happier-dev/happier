import { expect, it } from 'vitest';
import { sshPublicKey } from './bootstrapSshPublicKey';

it('says the sign-in is unavailable when a computer the Home made keeps a provider token instead of an SSH key', () => {
    expect(() => sshPublicKey('a-provider-token')).toThrow(expect.objectContaining({ code: 'credential_unavailable' }));
});
