import { describe, expect, it } from 'vitest';

import type { SshCredentialsDraft } from '@/components/ssh/SshCredentialsFields';

import { resolveRemoteSshBootstrapFormState } from './resolveRemoteSshBootstrapFormState';

describe('resolveRemoteSshBootstrapFormState', () => {
    it.each([
        { label: 'padded', password: '  fixture-ssh  ' },
        { label: 'spaces only', password: '   ' },
        { label: 'empty', password: '' },
    ])('resolves a $label draft password with and without a saved host', async ({ password }) => {
        const savedPassword = ' saved-fixture ';
        const selectedSavedHost = {
            id: 'host-a', name: 'Host', createdAt: 1, updatedAt: 1, lastUsedAt: null,
            ssh: { target: 'dev@example.test', authMode: 'password' as const,
                passwordSecretRef: 'happier:shared-secret:v1:ssh-password' },
        };
        for (const usingSavedHost of [false, true]) {
            await expect(resolveRemoteSshBootstrapFormState({
                draft: { username: ' dev ', host: ' example.test ', port: '', authMode: 'password',
                    password, identityFilePath: '' },
                usingSavedHost, selectedSavedHost, privateKeyMaterialDraft: '', saveSecretMaterial: false,
                installRelayRuntime: false, remoteHostsSecretMaterialEnabled: true,
                readSavedSecretValue: async () => ({ ok: true, value: savedPassword }),
            })).resolves.toMatchObject({
                sshUsername: 'dev', sshHost: 'example.test',
                sshPassword: usingSavedHost ? password || savedPassword : password,
                passwordSource: usingSavedHost && password === '' ? 'saved_host' : 'draft',
            });
        }
    });

    it('includes pasted private key material even when it is not being saved', async () => {
        const draft: SshCredentialsDraft = {
            username: 'ubuntu',
            host: 'example.test',
            port: '22',
            authMode: 'keyfile',
            identityFilePath: '',
            password: '',
        };

        await expect(resolveRemoteSshBootstrapFormState({
            draft,
            usingSavedHost: false,
            selectedSavedHost: null,
            privateKeyMaterialDraft: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
            saveSecretMaterial: false,
            installRelayRuntime: true,
            remoteHostsSecretMaterialEnabled: false,
            readSavedSecretValue: async () => ({ ok: false, reason: 'unavailable' }),
        })).resolves.toEqual(expect.objectContaining({
            sshAuth: 'keyfile',
            identityPrivateKey: expect.stringContaining('BEGIN OPENSSH PRIVATE KEY'),
        }));
    });
});
