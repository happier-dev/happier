import { describe, expect, it } from 'vitest';
import {
    createConnectedAccountHttpPurposeHost,
    createFetchPluginHttpRuntime,
    createStablePluginHttpHost,
} from '@happier-dev/cli-common/plugins/http';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { bindAgentExternalSessionsManagedEndpointRead } from './agentExternalSessionsInvocation';
import { createExternalSessionConnectedAccountHttpRead } from './externalSessionConnectedAccountHttpRead';

describe('External Sessions Connected Account HTTP reader', () => {
    it('uses the admitted organization and reuses materialization across GETs without exposing credentials', async () => {
        const origin = 'https://api.example.test';
        const authorization = 'Bearer synthetic-external-reader-token';
        const requests: { url: string; method: string | undefined; authorization: string | null }[] = [];
        let materializations = 0;
        const signal = new AbortController().signal;
        const http = createStablePluginHttpHost({
            purposeHost: createConnectedAccountHttpPurposeHost({
                bind: () => ({
                    async materialize() {
                        materializations += 1;
                        return { kind: 'httpHeaders', headers: { authorization }, facts: { organizationId: 'selected-org' } };
                    },
                }),
            }),
            adapter: createFetchPluginHttpRuntime(async (url, init) => {
                requests.push({ url: String(url), method: init?.method, authorization: new Headers(init?.headers).get('authorization') });
                return new Response(`transcript ${authorization}`, { status: 200 });
            }),
        }).bind({
            plugin: { id: 'example.agent' },
            signal,
            isOccurrenceCurrent: () => true,
        }, {});
        const read = await bindAgentExternalSessionsManagedEndpointRead({
            identity: {
                pluginId: 'example.agent',
                agentId: 'example',
                occurrenceId: 'example-1',
                contributionQualifiedId: 'example.agent/agents/example',
                sourceCustody: { kind: 'development', registeredRootId: 'fixture' },
            },
            source: { kind: 'hosted', accountId: 'selected-account' },
            signal,
            isCurrent: () => true,
            retirementSignal: signal,
            connectedAccount: true,
            host: async () => createExternalSessionConnectedAccountHttpRead({
                http, purpose: 'browse', signal,
                materialization: { kind: 'httpHeaders', origin, headerNames: ['authorization'] },
            }),
        });

        const response = await read.fromConnectedAccount!({
            pathAndQuery(facts) {
                expect(facts).toEqual({ organizationId: 'selected-org' });
                return `/orgs/${facts.organizationId}/sessions?limit=2`;
            },
        });
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Expected a transcript body');
        const decoder = new TextDecoder();
        let transcript = '';
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) transcript += decoder.decode(chunk.value, { stream: true });
        expect(transcript + decoder.decode()).toBe('transcript [REDACTED]');
        const legacyResponse = await read({ pathAndQuery: '/status' });
        await legacyResponse.body?.cancel();
        const refusal = await read.fromConnectedAccount!({ pathAndQuery: () => '//different.example.test/transcript' }).catch(parseActionExecuteFailure);
        expect(refusal).toMatchObject({ ok: false, errorCode: 'plugin_connected_account_binding_out_of_scope' });
        expect(requests).toEqual([
            { url: `${origin}/orgs/selected-org/sessions?limit=2`, method: 'GET', authorization },
            { url: `${origin}/status`, method: 'GET', authorization },
        ]);
        expect(materializations).toBe(1);
    });
});
