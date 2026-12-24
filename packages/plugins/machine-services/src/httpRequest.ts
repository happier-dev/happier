import { PluginError, SharedSavedSecretReferenceSelectionV1Schema, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { HttpMethod } from '@happier-dev/plugin-sdk/http';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject,
    defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const satisfies readonly HttpMethod[];
const [firstMethod, secondMethod, ...remainingMethods] = methods;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();
const SECRET_READ_CONCURRENCY = 6;

export const httpRequestInput = defineProtocolObject({
    destination: defineProtocolString({ pattern: '^https?://' }),
    method: defineProtocolUnion([
        defineProtocolLiteral(firstMethod), defineProtocolLiteral(secondMethod),
        ...remainingMethods.map(method => defineProtocolLiteral(method)),
    ]),
    headers: defineProtocolArray(defineProtocolObject({ name: defineProtocolString({ minLength: 1 }),
        secret: SharedSavedSecretReferenceSelectionV1Schema }, { policy: 'closed' })).optional(),
    body: defineProtocolString().optional(),
}, { policy: 'closed' });

export const httpRequestResult = defineProtocolObject({
    statusCode: defineProtocolNumber({ integer: true }),
    bodyExcerpt: defineProtocolString(),
    durationMs: defineProtocolNumber({ minimum: 0 }),
}, { policy: 'closed' });

/** Workflow Action leaves and direct callers share the same finite SDK request. */
export const httpRequestActions = {
    'http/request': {
        title: { key: 'plugins.machine.services.actions.http.request', fallback: 'Send an HTTP request' },
        description: 'Send to the explicit destination using Saved Secrets for header values. Returns status, the HTTP-service-bounded response text and elapsed milliseconds; non-2xx responses fail. Redirects are not followed.',
        execution: { target: 'daemon' as const }, scopes: ['global', 'machine'] as const,
        surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const, dangerLevel: 'writesRemote' as const,
        // Sending a Saved Secret to an address of the caller's choice gives it away.
        changesAccount: { op: 'truthy' as const, path: 'headers.0' },
        confirmation: { title: { key: 'plugins.machineServices.text.sendThisHttpRequestQuestion', fallback: 'Send this HTTP request?' }, body: { key: 'plugins.machineServices.text.sendTheRequestBodyAndSelectedSaved', fallback: 'Send the request body and selected Saved Secret header values to the destination URL.' } },
        inputSchema: httpRequestInput, resultSchema: httpRequestResult,
        inputHints: { fields: [
            { path: 'destination', title: { key: 'plugins.machineServices.text.destinationUrl', fallback: 'Destination URL' }, widget: 'text' as const, required: true },
            { path: 'method', title: { key: 'plugins.machineServices.text.httpMethod', fallback: 'HTTP method' }, widget: 'select' as const, required: true,
                options: methods.map(method => ({ value: method, label: method })) },
            { path: 'headers', title: { key: 'plugins.machineServices.text.savedSecretHeaders', fallback: 'Saved Secret headers' }, widget: 'json' as const,
                description: { key: 'plugins.machineServices.text.headerEntriesContainNameAndSecretRef', fallback: 'Header entries contain name and secret: { ref, resourceRevision }. Use exact Saved Secret references and revisions.' } },
            { path: 'body', title: { key: 'plugins.machineServices.text.requestBody', fallback: 'Request body' }, widget: 'textarea' as const },
        ] },
        async run(input: unknown, context: PluginInvocationContext) {
            const draft = httpRequestInput.parse(input);
            const draftHeaders = draft.headers ?? [];
            const resolvedValues = new Array<string>(draftHeaders.length);
            let nextIndex = 0;
            await Promise.all(Array.from({ length: Math.min(SECRET_READ_CONCURRENCY, draftHeaders.length) }, async () => {
                while (nextIndex < draftHeaders.length) {
                    const index = nextIndex++;
                    const header = draftHeaders[index]!;
                    resolvedValues[index] = await context.services.secrets.readSavedSecret(header.secret.ref,
                        { resourceRevision: header.secret.resourceRevision, signal: context.signal });
                }
            }));
            const headers: Record<string, string> = Object.create(null);
            for (let i = 0; i < draftHeaders.length; i++) {
                headers[draftHeaders[i]!.name] = resolvedValues[i]!;
            }
            const startedAt = performance.now();
            // No local budget: the HTTP service bounds the body and the invoking
            // Action/Workflow lifetime owns cancellation and timeout.
            const response = await context.services.http.request({ url: draft.destination, method: draft.method satisfies HttpMethod,
                headers, redirect: 'manual',
                ...(draft.body === undefined ? {} : { body: UTF8_ENCODER.encode(draft.body) }),
            }, { signal: context.signal });
            const result = { statusCode: response.status, bodyExcerpt: UTF8_DECODER.decode(response.body),
                durationMs: performance.now() - startedAt };
            if (response.status < 200 || response.status >= 300) {
                throw new PluginError({ code: 'http_response_failed', message: 'The destination returned a non-success HTTP status.',
                    retryable: false, details: result });
            }
            return result;
        },
    },
};
