import { describe, expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { setupDiscordAutomationMessageSource } from './discordAutomationEvent.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('Discord automation source setup concurrency cost contract (W74)', () => {
    it('overlaps Discord identity verification with Channels connectionsList before channel lookup', async () => {
        const credentialRef = {
            service: { pluginId: 'happier.channel.discord', localId: 'discord-bot' },
            accountId: 'bot:100',
        };
        let identityActive = 0;
        let connectionsActive = 0;
        let overlapped = false;
        let channelLookupStartedAfterVerified = false;
        let connectionsListDone = false;

        const context = {
            plugin: { id: 'happier.channel.discord', version: '0.0.0' },
            surface: 'ui',
            contribution: { id: 'setup', qualifiedId: 'happier.channel.discord/actions/setup' },
            invokedAtMs: 1000,
            signal: new AbortController().signal,
            services: {
                connectedAccounts: {
                    async materialize() {
                        return { kind: 'environment', env: { DISCORD_BOT_TOKEN: 'bot-secret' } };
                    },
                },
                http: {
                    async request(req: { url: string }) {
                        if (req.url.includes('/channels/4242')) {
                            channelLookupStartedAfterVerified = connectionsListDone;
                            return {
                                status: 200,
                                headers: {},
                                finalUrl: req.url,
                                body: encode({ id: '4242', type: 0, guild_id: '777', name: 'deploys' }),
                            };
                        }
                        identityActive += 1;
                        if (connectionsActive > 0) overlapped = true;
                        await delay(20);
                        if (connectionsActive > 0) overlapped = true;
                        identityActive -= 1;
                        if (req.url.includes('/oauth2/applications/@me')) {
                            return {
                                status: 200,
                                headers: {},
                                finalUrl: req.url,
                                body: encode({ id: '555', name: 'Happier' }),
                            };
                        }
                        return {
                            status: 200,
                            headers: {},
                            finalUrl: req.url,
                            body: encode({ id: '100', username: 'HappierBot', bot: true }),
                        };
                    },
                },
                actions: {
                    async execute() {
                        connectionsActive += 1;
                        if (identityActive > 0) overlapped = true;
                        await delay(20);
                        if (identityActive > 0) overlapped = true;
                        connectionsListDone = true;
                        connectionsActive -= 1;
                        return {
                            'disc-1': {
                                v: 1,
                                connectionId: 'disc-1',
                                authorityEpoch: 1,
                                enabled: true,
                                deletionState: 'none',
                                requiresFullSharedMessageContent: false,
                                providerConnectionKey: 'discord:application:555',
                                providerConfigVersion: 1,
                                providerConfig: { applicationId: '555', botUserId: '100' },
                                credentialRef,
                            },
                        };
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const result = await setupDiscordAutomationMessageSource({ credentialRef, channelId: '4242' }, context);
        expect(result).toMatchObject({
            v: 1,
            sourceInstanceId: 'discord:application:555:channel:4242',
            displayLabel: '#deploys',
        });
        expect(channelLookupStartedAfterVerified).toBe(true);
        expect(overlapped).toBe(true);
    });
});
