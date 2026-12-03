import { describe, expect, it, vi } from 'vitest';

import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { bindBackgroundTaskGeneration, bindManagedBackgroundTaskBrokerRequest } from './backgroundTaskRequest';
import { providerBrokerApplicationFailureBody, providerBrokerApplicationFailureHeaders } from './providerBrokerApplicationFailure';
import { readProviderBrokerGenerationRouteV1 } from './requestPolicyV1';

const signal = new AbortController().signal;

async function requestBackgroundTaskText(input: Omit<Parameters<typeof bindBackgroundTaskGeneration>[0], 'route'> & { protocol: string }) {
    const route = readProviderBrokerGenerationRouteV1(input.protocol);
    if (!route) throw new Error('Expected supported fixture route');
    return await bindBackgroundTaskGeneration({ ...input, route })('Task prompt', signal);
}

describe('brokered background task generation', () => {
    it.each([
        { protocol: 'openai-responses', path: '/v1/responses', input: { input: 'Task prompt' },
            output: { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'Task result' }] }] } },
        { protocol: 'openai-chat', path: '/v1/chat/completions', input: { messages: [{ role: 'user', content: 'Task prompt' }] },
            output: { choices: [{ message: { content: 'Task result' } }] } },
        { protocol: 'anthropic', path: '/v1/messages', input: { messages: [{ role: 'user', content: 'Task prompt' }] },
            output: { content: [{ type: 'thinking' }, { type: 'text', text: 'Task result' }] } },
    ])('uses the admitted $protocol route with one tool-free request', async ({ protocol, path, input, output }) => {
        const request = vi.fn(async (_path: string, _init: RequestInit) => Response.json(output));
        await expect(requestBackgroundTaskText({ protocol, modelId: 'selected-model', request })).resolves.toBe('Task result');
        expect(request).toHaveBeenCalledTimes(1);
        const [requestPath, init] = request.mock.calls[0]!;
        expect(requestPath).toBe(path);
        const body = JSON.parse(String(init.body));
        expect(body).toMatchObject({ model: 'selected-model', stream: false, ...input });
        expect(body).not.toHaveProperty('tools');
    });

    it('settles rate limiting on the first attempt', async () => {
        const request = vi.fn(async () => new Response('provider-owned detail', { status: 429 }));
        await expect(requestBackgroundTaskText({ protocol: 'openai-chat', modelId: 'selected-model', request }))
            .rejects.toMatchObject({ code: 'provider_endpoint_rate_limited' });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('uses the admitted Anthropic model settings and reasoning effort', async () => {
        const request = vi.fn(async (_path: string, _init: RequestInit) => Response.json({ content: [{ type: 'text', text: 'Task result' }] }));
        await expect(requestBackgroundTaskText({ protocol: 'anthropic', modelId: 'selected-model', request,
            modelSettings: { maxTokens: 192, temperature: 0.3 },
            configOptions: { v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: 'low', updatedAt: 1 } } },
        })).resolves.toBe('Task result');
        expect(JSON.parse(String(request.mock.calls[0]?.[1].body))).toMatchObject({
            max_tokens: 192, temperature: 0.3, output_config: { effort: 'low' },
        });
    });

    it('keeps broker authority refusals as their typed reason', async () => {
        const request = vi.fn(async () => new Response(null, { status: 403, headers: { 'x-happier-provider-broker-error-code': 'transport_identity_mismatch' } }));
        await expect(requestBackgroundTaskText({ protocol: 'openai-chat', modelId: 'selected-model', request }))
            .rejects.toMatchObject({ code: 'transport_identity_mismatch' });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('passes the safe cause from a trusted Broker refusal', async () => {
        const cause = projectActionFailureCauseV1(Object.assign(new Error('private upstream text'), { code: 'ECONNREFUSED' }), 'providers.background_task');
        const refusal = { ok: false as const, reasonCode: 'source_unavailable' as const, failureCause: cause };
        const request = async () => Response.json(providerBrokerApplicationFailureBody(refusal, undefined),
            { status: 503, headers: providerBrokerApplicationFailureHeaders(refusal) });
        await expect(requestBackgroundTaskText({ protocol: 'openai-chat', modelId: 'selected-model', request })).rejects.toMatchObject({
            code: 'source_unavailable', failureCause: cause,
            details: { ...refusal, providerError: { code: 'provider_endpoint_unavailable', failureCause: cause } },
        });
    });

    it('does not interpret raw managed upstream headers as Broker authority', async () => {
        const request = bindManagedBackgroundTaskBrokerRequest({ endpointUrl: 'http://127.0.0.1/v1', signal,
            request: async () => ({ ok: false, status: 429, statusText: '', body: null,
                headers: { 'x-happier-provider-broker-error-code': 'transport_identity_mismatch' } }),
        });
        await expect(requestBackgroundTaskText({ protocol: 'openai-chat', modelId: 'selected-model', request }))
            .rejects.toMatchObject({ code: 'provider_endpoint_rate_limited' });
    });
});
