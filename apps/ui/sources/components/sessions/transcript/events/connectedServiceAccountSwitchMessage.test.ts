import { describe, expect, it } from 'vitest';

import { t } from '@/text';
import { presentConnectedAccountIdentity } from '@/sync/domains/connectedServices/maskAccountEmail';

import { buildConnectedServiceAccountSwitchMessage } from './connectedServiceAccountSwitchMessage';

describe('buildConnectedServiceAccountSwitchMessage', () => {
    it.each([null, 'Previous pool'])('describes a switch out of a pool whose display name is %s', (previousName) => {
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const event = {
            serviceId: 'happier.agent.codex/openai-codex', groupId: 'replacement', fromGroupId: 'previous',
            fromProfileId: null, toProfileId: 'member',
        };
        const message = buildConnectedServiceAccountSwitchMessage({
            event, labelsByKey: undefined,
            groups: [
                { ref: { service, groupId: 'replacement' }, displayName: 'Replacement pool' },
                ...(previousName ? [{ ref: { service, groupId: 'previous' }, displayName: previousName }] : []),
            ],
        });

        expect(message).toContain('Replacement pool');
        expect(message).not.toContain(t('connectedServices.authModal.nativeAuthTitle'));
        if (previousName) expect(message).toContain(`from ${previousName}`);
        else expect(message).not.toContain(' from ');
    });
    it('renders a pool switch with the names the reading Account has, without pool-to-account wording', () => {
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const message = buildConnectedServiceAccountSwitchMessage({
            groups: [{ ref: { service, groupId: 'codex-main' }, displayName: 'Happier' }],
            event: {
                serviceId: 'openai-codex',
                groupId: 'codex-main',
                fromProfileId: 'work',
                toProfileId: 'backup',
            },
            labelsByKey: { 'openai-codex/work': 'team@happier.dev', 'openai-codex/backup': 'leeroy.brun@gmail.com' },
        });

        expect(message).toBe('Switched ChatGPT pool Happier from team@happier.dev to leeroy.brun@gmail.com');
        expect(message).not.toContain('from pool');
        expect(message).not.toContain('to profile');
    });

    it('shows a guest only the service when an old notice carries stored names', () => {
        const oldNotice = {
            serviceId: 'claude-subscription',
            groupId: 'team-pool',
            groupLabel: 'Team Pool',
            fromProfileId: 'work',
            toProfileId: 'backup',
            fromProfileLabel: 'owner@example.com',
            toProfileLabel: 'leeroy',
        };
        const message = buildConnectedServiceAccountSwitchMessage({ event: oldNotice, labelsByKey: undefined });

        expect(message).toBe('Switched Claude account from Claude account to Claude account 2');
    });

    it('numbers unnamed accounts as the Account lists them, not by which side of the switch they are on', () => {
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        expect(buildConnectedServiceAccountSwitchMessage({
            event: { serviceId: 'openai-codex', groupId: null, fromProfileId: 'b', toProfileId: 'z' },
            labelsByKey: undefined,
            accounts: ['z', 'a', 'b'].map(accountId => ({ ref: { service, accountId } })),
        })).toBe('Switched ChatGPT account from ChatGPT account 3 to ChatGPT account');
    });

    it('describes both sides as profiles for a direct (non-group) switch', () => {
        const message = buildConnectedServiceAccountSwitchMessage({
            event: {
                serviceId: 'openai-codex',
                groupId: null,
                fromProfileId: 'work',
                toProfileId: 'backup',
            },
            labelsByKey: { 'openai-codex/work': 'Work', 'openai-codex/backup': 'Backup' },
        });

        expect(message).toBe('Switched ChatGPT account from Work to Backup');
    });

    it('describes a Session-owned sign-in without inventing a historical account', () => {
        const message = buildConnectedServiceAccountSwitchMessage({
            event: {
                serviceId: 'openai-codex',
                groupId: 'team',
                fromProfileId: null,
                toProfileId: 'team',
            },
            labelsByKey: {},
        });

        expect(message).toContain(t('connectedServices.authModal.nativeAuthTitle'));
        expect(message).not.toContain(t('connectedServices.authChip.nativeLabel'));
        expect(message).not.toContain('from null');
    });

    it('uses canonical numbered account fallbacks without exposing routing ids', () => {
        const message = buildConnectedServiceAccountSwitchMessage({
            event: {
                serviceId: 'openai-codex',
                groupId: null,
                fromProfileId: 'work',
                toProfileId: 'backup',
            },
            labelsByKey: undefined,
        });

        expect(message).toContain('ChatGPT account');
        expect(message).not.toContain('work');
        expect(message).not.toContain('backup');
    });

    it.each([false, true])('presents both exact accounts together with privacy-aware collision identity: hidden=%s', (hidden) => {
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const message = buildConnectedServiceAccountSwitchMessage({
            event: { serviceId: 'openai-codex', groupId: null, fromProfileId: 'work', toProfileId: 'backup' },
            labelsByKey: undefined,
            accounts: [
                { ref: { service, accountId: 'work' }, displayName: 'Same name', providerIdentity: { email: 'work@example.com' } },
                { ref: { service, accountId: 'backup' }, displayName: 'Same name', providerIdentity: { email: 'personal@example.com' } },
            ],
            presentIdentity: input => presentConnectedAccountIdentity({ hidden, label: input.label ?? null,
                email: input.email ?? null, accountId: input.accountId ?? null, labelKind: input.labelKind }),
        });
        expect(message).toBe(hidden
            // The provider's own name for an account is hidden with its address (a240e5b9711).
            ? 'Switched ChatGPT account from wo•••@e•••.com to pe•••@e•••.com'
            : 'Switched ChatGPT account from Same name · work@example.com to Same name · personal@example.com');
        if (hidden) expect(message).not.toContain('@example.com');
    });

    it.each([false, true])('uses same-service accounts outside the switch as collision context: hidden=%s', (hidden) => {
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const accounts = [
            { ref: { service, accountId: 'work' }, displayName: 'Same name', providerIdentity: { email: 'work@example.com' } },
            { ref: { service, accountId: 'personal' }, displayName: 'Same name', providerIdentity: { email: 'personal@example.com' } },
            { ref: { service, accountId: 'other' }, displayName: 'Happier', providerIdentity: { email: 'other@example.com' } },
        ];
        for (const [fromProfileId, toProfileId] of [['work', 'other'], ['other', 'work']] as const) {
            const message = buildConnectedServiceAccountSwitchMessage({
                event: { serviceId: 'openai-codex', groupId: null, fromProfileId, toProfileId },
                labelsByKey: undefined,
                accounts,
                presentIdentity: input => presentConnectedAccountIdentity({ hidden, label: input.label ?? null,
                    email: input.email ?? null, accountId: input.accountId ?? null, labelKind: input.labelKind }),
            });
            const work = hidden ? 'wo•••@e•••.com' : 'Same name · work@example.com';
            const other = hidden ? 'ot•••@e•••.com' : 'Happier';
            expect(message).toContain(fromProfileId === 'work' ? `from ${work} to ${other}` : `from ${other} to ${work}`);
            expect(message).not.toContain(hidden ? 'pe•••@e•••.com' : 'personal@example.com');
        }
    });

    it('excludes other services from the switch collision context', () => {
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const message = buildConnectedServiceAccountSwitchMessage({
            event: { serviceId: 'openai-codex', groupId: null, fromProfileId: null, toProfileId: 'work' },
            labelsByKey: undefined,
            accounts: [
                { ref: { service, accountId: 'work' }, displayName: 'Same name', providerIdentity: { email: 'work@example.com' } },
                { ref: { service: { pluginId: 'another.plugin', localId: 'another-service' }, accountId: 'work' },
                    displayName: 'Same name', providerIdentity: { email: 'other@example.com' } },
            ],
        });
        expect(message).toContain('to Same name');
        expect(message).not.toContain('@example.com');
    });
});
