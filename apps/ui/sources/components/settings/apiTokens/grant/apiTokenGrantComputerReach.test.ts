import { describe, expect, it } from 'vitest';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { readApiTokenGrantComputerReach } from './apiTokenGrantComputerReach';
import { API_TOKEN_READ_ONLY_GRANT_V1, setApiTokenGrantProfile } from './apiTokenGrantDraft';

const picked = (ids: string[], families: NonNullable<ApiTokenGrantV1['actions']>['families'] = []) =>
    readApiTokenGrantComputerReach({ ...API_TOKEN_FULL_GRANT_V1, actions: { families, ids } });
const profile = (unlistedDefault: 'off' | 'inherit', actions: Record<string, { enabled: boolean }>): ReadableApprovalProfileV1 =>
    ({ id: 'p', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, profile: { id: 'p', name: 'P', unlistedDefault, actions } });

describe('whether a grant lets an assistant run commands or read files on a computer', () => {
    it('says Full reaches it and Read only does not', () => {
        expect(readApiTokenGrantComputerReach(API_TOKEN_FULL_GRANT_V1)).toBe('reaches');
        expect(readApiTokenGrantComputerReach(API_TOKEN_READ_ONLY_GRANT_V1)).toBe('none');
    });

    it('counts Actions that run commands or read files on a computer, not every change', () => {
        expect(picked(['session.list'])).toBe('none');
        // Changes that run nothing: tags on a Session, stopping one, archiving one.
        expect(picked(['session.list', 'session.tags.set', 'session.stop', 'session.archive'])).toBe('none');
        expect(picked(['daemon.filesystem.readFile'])).toBe('reaches');
        expect(picked(['machines.command.run'])).toBe('reaches');
        expect(picked(['session.terminals.run_script'])).toBe('reaches');
        expect(picked(['session.spawn_new'])).toBe('reaches');
        // A message to a Session's agent is work that agent does on its computer.
        expect(picked(['session.message.send'])).toBe('reaches');
    });

    it('says the grant may reach the computer when its catalog capability is unresolved', () => {
        expect.soft(picked(['com.acme.tools/actions/unread'])).toBe('unknown');
        expect.soft(picked([], ['usage'])).toBe('unknown');
        expect(picked([], ['filesystem'])).toBe('reaches');
    });

    it('ignores a computer Action that the grant turns off for the connection', () => {
        const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1,
            oauth: { resource: 'https://home.example.test/mcp', scope: 'mcp' },
            actions: { families: [], ids: ['daemon.filesystem.readFile'] },
            actionPolicy: { 'daemon.filesystem.readFile': { disabledSurfaces: ['mcp'] } },
        };
        expect(readApiTokenGrantComputerReach(grant)).toBe('none');
    });

    it.each([
        'workflow.trigger.run_now',
        'tools.call',
        'mcp.servers.create',
        'mcp.servers.update',
        'mcp.servers.duplicate',
    ])('warns when a Limited grant selects %s', actionId => {
        expect(picked([actionId])).toBe('reaches');
    });

    it('uses the materialized rules of a bound profile and leaves inheritance conditional', () => {
        const bound = (row: ReadableApprovalProfileV1) => setApiTokenGrantProfile(API_TOKEN_FULL_GRANT_V1, row);
        const docs = profile('off', { 'session.list': { enabled: true }, 'daemon.filesystem.readFile': { enabled: false } });
        expect(readApiTokenGrantComputerReach(bound(docs))).toBe('none');
        const files = profile('off', { 'daemon.filesystem.readFile': { enabled: true } });
        expect(readApiTokenGrantComputerReach(bound(files))).toBe('reaches');
        const everything = profile('inherit', {});
        expect.soft(readApiTokenGrantComputerReach(bound(everything))).toBe('unknown');
    });
});
