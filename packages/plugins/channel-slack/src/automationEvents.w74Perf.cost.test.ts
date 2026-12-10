import { describe, expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { setupSlackAutomationMessageSource } from './automationEvents.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('Slack automation source setup concurrency cost contract (W74)', () => {
    it('overlaps Slack identity verification with Channels connectionsList while keeping channel lookup gated', async () => {
        const credentialRef = {
            service: { pluginId: 'happier.channel.slack', localId: 'slack-bot' },
            accountId: 'slack-test',
        };
        let inFlight = 0;
        let maxOverlap = 0;
        let connectionsListDone = false;
        let channelLookupStartedAfterVerified = false;

        const context = {
            plugin: { id: 'happier.channel.slack', version: '0.0.0' },
            surface: 'ui',
            contribution: { id: 'setup', qualifiedId: 'happier.channel.slack/actions/setup' },
            invokedAtMs: 1000,
            signal: new AbortController().signal,
            services: {
                connectedAccounts: {
                    async materialize() {
                        return { kind: 'environment', env: { SLACK_BOT_TOKEN: 'xoxb-test', SLACK_APP_TOKEN: 'xapp-test' } };
                    },
                },
                http: {
                    async request(req: { url: string }) {
                        const method = new URL(req.url).pathname.split('/').at(-1);
                        if (method === 'conversations.info') {
                            channelLookupStartedAfterVerified = connectionsListDone;
                            return {
                                status: 200,
                                headers: {},
                                finalUrl: req.url,
                                body: encode({ ok: true, channel: { id: 'C1', name: 'deploys', is_im: false, is_mpim: false, is_private: false, is_archived: false } }),
                            };
                        }
                        inFlight += 1;
                        maxOverlap = Math.max(maxOverlap, inFlight);
                        await delay(20);
                        inFlight -= 1;
                        const body = method === 'auth.test'
                            ? { ok: true, team_id: 'T1', user_id: 'U1', bot_id: 'B1' }
                            : { ok: true, bot: { id: 'B1', user_id: 'U1', app_id: 'A1', name: 'Happier' } };
                        return { status: 200, headers: {}, finalUrl: req.url, body: encode(body) };
                    },
                },
                actions: {
                    async execute() {
                        inFlight += 1;
                        maxOverlap = Math.max(maxOverlap, inFlight);
                        await delay(20);
                        connectionsListDone = true;
                        inFlight -= 1;
                        return {
                            'slack-1': {
                                v: 1,
                                connectionId: 'slack-1',
                                authorityEpoch: 1,
                                enabled: true,
                                deletionState: 'none',
                                requiresFullSharedMessageContent: false,
                                providerConnectionKey: 'slack:team:T1:app:A1',
                                providerConfigVersion: 1,
                                providerConfig: { teamId: 'T1', appId: 'A1', botUserId: 'U1', botId: 'B1', label: 'Happier' },
                                credentialRef,
                            },
                        };
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const result = await setupSlackAutomationMessageSource({ credentialRef, channelId: 'C1' }, context);
        expect(result).toMatchObject({
            v: 1,
            sourceInstanceId: 'slack:team:T1:app:A1:channel:C1',
            displayLabel: '#deploys',
        });
        expect(channelLookupStartedAfterVerified).toBe(true);
        expect(maxOverlap).toBeGreaterThanOrEqual(2);
    });
});
