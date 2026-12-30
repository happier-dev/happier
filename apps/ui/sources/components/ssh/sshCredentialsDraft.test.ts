import { describe, expect, it } from 'vitest';
import { applyConfiguredSshHostSuggestionToDraft, createDefaultSshCredentialsDraft, isSshCredentialsDraftReady, parseSshPortNumber } from './sshCredentialsDraft';

describe('SSH draft contract', () => {
    it('allows an SSH-config alias without a username, but requires a host', () => {
        const draft = createDefaultSshCredentialsDraft();
        expect(isSshCredentialsDraftReady(draft)).toBe(false);
        expect(isSshCredentialsDraftReady({ ...draft, host: 'build-box' })).toBe(true);
    });
    it('keeps optional ports within the transport and saved-host boundary', () => {
        expect(parseSshPortNumber('65535')).toBe(65535);
        for (const port of ['', '22', '65535']) {
            expect(isSshCredentialsDraftReady({ ...createDefaultSshCredentialsDraft(), host: 'box', port })).toBe(true);
        }
        for (const port of ['0', '-1', '65536', '70000', 'invalid']) {
            expect(parseSshPortNumber(port)).toBeNull();
            expect(isSshCredentialsDraftReady({ ...createDefaultSshCredentialsDraft(), host: 'box', port })).toBe(false);
        }
    });
    it('takes the port only from known hosts, and never carries it over to another host', () => {
        const known = { id: 'known', alias: 'box.test', hostname: 'box.test', port: 2203, username: null, source: 'known-hosts' as const };
        const config = { id: 'config', alias: 'devbox', hostname: '10.0.0.5', port: 2222, username: 'ubuntu', source: 'ssh-config' as const };
        const fromKnown = applyConfiguredSshHostSuggestionToDraft(createDefaultSshCredentialsDraft(), known);
        expect(fromKnown).toMatchObject({ host: 'box.test', port: '2203' });
        expect(applyConfiguredSshHostSuggestionToDraft(fromKnown, config)).toMatchObject({ host: 'devbox', username: '', port: '' });
        const typed = { ...createDefaultSshCredentialsDraft(), username: 'root', port: '2299' };
        const picked = applyConfiguredSshHostSuggestionToDraft(typed, config);
        expect(picked).toMatchObject({ host: 'devbox', username: 'root', port: '2299' });
        expect(applyConfiguredSshHostSuggestionToDraft(picked, config)).toEqual(picked);
    });
    it('lets a transport select its supported default auth mode without recreating the draft', () => {
        expect(createDefaultSshCredentialsDraft().authMode).toBe('agent');
        expect(createDefaultSshCredentialsDraft('password')).toEqual({
            ...createDefaultSshCredentialsDraft(), authMode: 'password',
        });
    });
});
