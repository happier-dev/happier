import { describe, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { activate as activateEmail, PLUGIN_MANIFEST as emailManifest } from '@happier-dev/plugins-channel-email';

import {
    IMAP_SMTP_CONNECTED_ACCOUNT_ID,
    IMAP_SMTP_CREDENTIAL_PURPOSE,
    imapSmtpConnectedAccountRuntime,
} from '../../../../../../../packages/plugins/channel-email/src/transports/imapSmtp/connectedAccount';

import {
    createStablePluginConnectedAccountsHost,
    type StablePluginConnectedAccountsOwner,
} from './connectedAccounts';
import type {
    PluginConnectedAccountBindingScope,
    PluginInvocationServicesSeed,
} from './types';

type ChannelProviderPurpose = Readonly<{
    pluginId: string;
    actionId: string;
    purpose: string;
    serviceId: string;
}>;

const TELEGRAM_PROVIDER_PURPOSE: ChannelProviderPurpose = Object.freeze({
    pluginId: 'happier.channel.telegram',
    actionId: 'telegram/prepare-bot',
    purpose: 'telegram-bot-credential',
    serviceId: 'telegram-bot',
});

const DISCORD_PROVIDER_PURPOSE: ChannelProviderPurpose = Object.freeze({
    pluginId: 'happier.channel.discord',
    actionId: 'discord/prepare-bot',
    purpose: 'discord-bot-credential',
    serviceId: 'discord-bot',
});

function connectedAccountScope(provider: ChannelProviderPurpose): PluginConnectedAccountBindingScope {
    return Object.freeze({
        purpose: provider.purpose,
        serviceRefs: Object.freeze([Object.freeze({
            pluginId: provider.pluginId,
            localId: provider.serviceId,
        })]),
        operations: Object.freeze(['use'] as const),
        materializationKinds: Object.freeze(['environment'] as const),
    });
}

function createActionSeed(provider: ChannelProviderPurpose, signal = new AbortController().signal): PluginInvocationServicesSeed {
    return Object.freeze({
        plugin: Object.freeze({ id: provider.pluginId, version: '0.0.0' }),
        contribution: Object.freeze({
            id: provider.actionId,
            qualifiedId: `${provider.pluginId}/actions/${provider.actionId}`,
        }),
        occurrenceId: 'channel-provider-occurrenceId',
        correlationId: `channel-provider:${provider.actionId}`,
        surface: 'plugin',
        signal,
        isOccurrenceCurrent: () => true,
    });
}

function createConnectedAccountsService(
    provider: ChannelProviderPurpose,
    environment: Readonly<Record<string, string>>,
    options?: Readonly<{ materialize: StablePluginConnectedAccountsOwner['materialize']; signal: AbortSignal }>,
) {
    const scope = connectedAccountScope(provider);
    const materialize = vi.fn(options?.materialize ?? (async () => Object.freeze({
        kind: 'environment' as const,
        env: Object.freeze({ ...environment }),
    })));
    const owner: StablePluginConnectedAccountsOwner = Object.freeze({
        getBinding: async () => null,
        requestSelection: async () => {
            throw new Error('Channel provider setup does not select an account.');
        },
        materialize,
        listAccounts: async () => Object.freeze({ status: 'complete' as const, accounts: Object.freeze([]) }),
        materializeListedAccount: async () => {
            throw new Error('Channel provider setup does not materialize a listed account.');
        },
        watch: () => Object.freeze({ dispose() {} }),
    });
    const host = createStablePluginConnectedAccountsHost(owner);
    const service = host.bind(createActionSeed(provider, options?.signal), [scope]);
    return { scope, materialize, service, retire: () => host.retire() };
}

describe('Channel provider Connected Account purposes', () => {
    it.each([
        { status: 401, reason: 'credentialInvalid' },
        { status: 429, reason: 'network' },
        { status: 503, reason: 'network' },
        { status: 'cancelled', reason: null },
    ] as const)('settles an Email poll when the fresh mailbox grant returns $status', async ({ status, reason }) => {
        const cancellation = new AbortController();
        const provider = {
            pluginId: emailManifest.id,
            actionId: 'transport/imap-smtp/list-since-v1',
            serviceId: IMAP_SMTP_CONNECTED_ACCOUNT_ID,
            purpose: IMAP_SMTP_CREDENTIAL_PURPOSE,
        };
        const credentialRef = { service: { pluginId: provider.pluginId, localId: provider.serviceId }, accountId: 'mailbox@example.test' };
        const grant = vi.fn<HttpService['request']>(async request => {
            if (status === 'cancelled') {
                // Yield so the in-flight provider request has a cancellation waiter before it is stopped.
                await Promise.resolve();
                cancellation.abort(new Error('Stopped while opening mailbox credentials'));
            }
            return { status: status === 'cancelled' ? 503 : status, finalUrl: request.url, headers: {}, body: new Uint8Array() };
        });
        const values: Record<string, string> = {
            authenticationMode: 'microsoft-app-only', tenantId: 'fixture.example',
            clientId: String(status), clientSecret: 'fixture-secret',
        };
        const { service, retire } = createConnectedAccountsService(provider, {}, {
            signal: cancellation.signal,
            materialize: ({ request, signal }) => {
                // Stored configuration, vault values and HTTP are fixture boundaries.
                const context = {
                    signal, account: credentialRef,
                    configuration: { values: { mailbox: credentialRef.accountId, imapHost: 'imap.example.test', smtpHost: 'smtp.example.test' } },
                    credentials: { get: async (key: string) => values[key] },
                    services: { http: { request: grant } },
                } as unknown as Parameters<typeof imapSmtpConnectedAccountRuntime.materialize>[1];
                return imapSmtpConnectedAccountRuntime.materialize(request, context);
            },
        });
        const kit = await createPluginTestkit({ manifest: emailManifest, module: { activate: activateEmail }, services: { connectedAccounts: service } });
        try {
            const result = kit.invokeAction(provider.actionId, { credentialRef, config: {}, checkpoint: null, waitMs: 0, limit: 1 }, {
                surface: 'plugin', signal: cancellation.signal,
                caller: { kind: 'plugin', pluginId: provider.pluginId, occurrenceId: 'email-fixture-caller',
                    contribution: { id: 'channel/observations-poll-v1', qualifiedId: `${provider.pluginId}/actions/channel/observations-poll-v1` },
                    sourceCustody: { kind: 'development', registeredRootId: 'email-fixture-root' } },
            });
            if (reason === null) await expect(result).rejects.toBeDefined();
            else await expect(result).resolves.toMatchObject({ kind: 'notReady', reason });
            expect(grant).toHaveBeenCalledTimes(1);
        } finally {
            retire();
            await kit.dispose();
        }
    });

    it('rejects a descriptor service id before it reaches the Connected Account owner', async () => {
        const { scope, materialize, service } = createConnectedAccountsService(
            TELEGRAM_PROVIDER_PURPOSE,
            { TELEGRAM_BOT_TOKEN: 'telegram-token' },
        );

        await expect(service.materialize(scope.serviceRefs[0]!.localId, {
            kind: 'environment',
            keys: ['TELEGRAM_BOT_TOKEN'],
        })).rejects.toMatchObject({ code: 'plugin_connected_account_purpose_undeclared' });
        expect(materialize).not.toHaveBeenCalled();
    });

    it('passes each declared provider purpose to the canonical owner', async () => {
        const telegram = createConnectedAccountsService(
            TELEGRAM_PROVIDER_PURPOSE,
            { TELEGRAM_BOT_TOKEN: 'telegram-token' },
        );
        const discord = createConnectedAccountsService(
            DISCORD_PROVIDER_PURPOSE,
            { DISCORD_BOT_TOKEN: 'discord-token' },
        );

        await expect(telegram.service.materialize(TELEGRAM_PROVIDER_PURPOSE.purpose, {
            kind: 'environment',
            keys: ['TELEGRAM_BOT_TOKEN'],
        })).resolves.toMatchObject({
            kind: 'environment',
            env: { TELEGRAM_BOT_TOKEN: 'telegram-token' },
        });
        await expect(discord.service.materialize(DISCORD_PROVIDER_PURPOSE.purpose, {
            kind: 'environment',
            keys: ['DISCORD_BOT_TOKEN'],
        })).resolves.toMatchObject({
            kind: 'environment',
            env: { DISCORD_BOT_TOKEN: 'discord-token' },
        });

        expect(telegram.materialize).toHaveBeenCalledWith(expect.objectContaining({
            purpose: {
                consumer: { pluginId: 'happier.channel.telegram', localId: 'telegram/prepare-bot' },
                purpose: TELEGRAM_PROVIDER_PURPOSE.purpose,
            },
        }));
        expect(discord.materialize).toHaveBeenCalledWith(expect.objectContaining({
            purpose: {
                consumer: { pluginId: 'happier.channel.discord', localId: 'discord/prepare-bot' },
                purpose: DISCORD_PROVIDER_PURPOSE.purpose,
            },
        }));
    });
});
