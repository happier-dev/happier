import { readPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';

import type { PluginUiResourceSubscriptionEventV1 } from '@happier-dev/protocol/plugins/ui/subscriptions';
import type { PluginUiHostApiRenderContextSnapshotV1 } from '@happier-dev/protocol/plugins/ui/surfaceContext';

import type { JsonValue, PluginReference } from '../identity.js';
import type { PluginUiActionExecutionOptions, PluginUiHostApi, ResourceContent, ResourceSubscriptionEvent } from './hostApi.js';
import { PluginUiHostApiClientError } from './clientError.js';
import type { connectPluginUiHostApiTransport, CreatePluginUiHostApiClientFromTransportOptions, SelectedActionInputCarrier } from './clientTransportConnection.js';

type WatchAdmission = Readonly<{ admittedDigest?: string; initialSnapshot?: ResourceContent; initialActionResult?: JsonValue }>;

export type HostedHtmlHostApiDecoders = Readonly<{
    executeAction(value: Readonly<Record<string, unknown>>): JsonValue;
    selectedActionInput(value: unknown): SelectedActionInputCarrier | undefined;
    context(value: JsonValue): PluginUiHostApiRenderContextSnapshotV1;
    resourceReference(value: Parameters<PluginUiHostApi['watchResource']>[0]): JsonValue;
    resourceContent(value: JsonValue | undefined): ResourceContent;
    resourceEvent(value: JsonValue): PluginUiResourceSubscriptionEventV1 | null;
    watchAdmission(value: JsonValue | undefined, subscriptionId: string, selected: boolean): WatchAdmission;
}>;

export function readResourceSubscriptionEvent(
    value: JsonValue,
    subscriptionId: string,
    decodeEvent: HostedHtmlHostApiDecoders['resourceEvent'],
): ResourceSubscriptionEvent {
    const event = decodeEvent(value);
    if (!event || event.subscriptionId !== subscriptionId) {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid resource subscription event.');
    }
    if (event.kind === 'pages') {
        return { ...event, pages: event.pages.map(({ bytesBase64, ...page }) => ({
            ...page, bytes: decodeBase64(bytesBase64),
        })) };
    }
    return event;
}

function readRenderContextSnapshot(value: JsonValue, decodeContext: HostedHtmlHostApiDecoders['context']) {
    const { surface, activity } = decodeContext(value);
    return Object.freeze({ surface, activity: Object.freeze({ active: activity.active }) });
}
export function decodeBase64(value: string): Uint8Array {
    if (readPaddedBase64DecodedLength(value) === null) {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned malformed resource bytes.');
    }
    try {
        if (typeof Buffer !== 'undefined') {
            const decoded = Buffer.from(value, 'base64');
            const bytes = new Uint8Array(decoded.byteLength);
            bytes.set(decoded);
            return bytes;
        }
        const decoded = globalThis.atob(value);
        const bytes = new Uint8Array(decoded.length);
        for (let i = 0; i < decoded.length; i += 1) {
            bytes[i] = decoded.charCodeAt(i);
        }
        return bytes;
    } catch {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned malformed resource bytes.');
    }
}

type HostedHtmlHostApi = Pick<PluginUiHostApi,
    'context' | 'watchContext' | 'executeAction' | 'readResource' | 'watchResource' | 'openResource' | 'notify' | 'version'>;

export function composeHostedHtmlHostApi(
    connection: Awaited<ReturnType<typeof connectPluginUiHostApiTransport>>,
    decoders: HostedHtmlHostApiDecoders,
    options: Pick<CreatePluginUiHostApiClientFromTransportOptions, 'onContextActivity'> = {},
    selectedOperationByAction?: WeakMap<object, SelectedActionInputCarrier>,
): HostedHtmlHostApi {
    const { request, subscribe, version } = connection;
    return {
        version,
        context: async (requestOptions) => {
            const result = await request('context', undefined, requestOptions?.signal);
            if (result === undefined) {
                throw new PluginUiHostApiClientError('invalid_payload', 'Host context response is missing.');
            }
            const next = readRenderContextSnapshot(result, decoders.context);
            options.onContextActivity?.(next.activity);
            return next.surface;
        },
        watchContext: async (listener, requestOptions) => {
            const subscription = await subscribe(
                'watchContext',
                undefined,
                (value) => {
                    const next = readRenderContextSnapshot(value, decoders.context);
                    options.onContextActivity?.(next.activity);
                    listener(next.surface);
                },
                requestOptions?.signal,
            );
            return Object.freeze({ dispose: subscription.dispose });
        },
        // The public interface carries typed overloads for host ActionSpecs; the
        // transport is uniform, so it implements the general JSON signature once.
        executeAction: (async (
            action: PluginReference,
            input?: JsonValue,
            requestOptions?: PluginUiActionExecutionOptions,
        ) => {
            const explicitSelectedActionInput = requestOptions?.selectedActionInput;
            const selectedActionInput = explicitSelectedActionInput === undefined
                ? (typeof action === 'object' && action !== null
                    ? selectedOperationByAction?.get(action)
                    : undefined)
                : decoders.selectedActionInput(explicitSelectedActionInput);
            if (explicitSelectedActionInput !== undefined && !selectedActionInput) {
                return Promise.reject(new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Selected Action input is invalid.',
                ));
            }
            // This is a closed mounted-host request fact, not an author API
            // option. A plugin cannot gain authority by asserting it: only an
            // exact host-selected carrier can make it onto the strict wire arm.
            const consumeSelectedActionInput = (
                requestOptions as (PluginUiActionExecutionOptions & Readonly<{
                    consumeSelectedActionInput?: unknown;
                }>) | undefined
            )?.consumeSelectedActionInput === true;
            if (consumeSelectedActionInput && !selectedActionInput) {
                return Promise.reject(new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Selected Action input is required for terminal consumption.',
                ));
            }
            return (await request(
                'executeAction',
                decoders.executeAction({
                    action,
                    ...(input === undefined ? {} : { input }),
                    ...(requestOptions?.sessionAddress === undefined ? {} : { sessionAddress: requestOptions.sessionAddress }),
                    ...(requestOptions?.externalActionTarget === undefined ? {} : { externalActionTarget: requestOptions.externalActionTarget }),
                }),
                requestOptions?.signal,
                selectedActionInput,
                consumeSelectedActionInput ? true : undefined,
                requestOptions?.onIssued,
                requestOptions?.requestId,
                requestOptions?.file,
            )) ?? null;
        }
        ) as PluginUiHostApi['executeAction'],
        readResource: async (resource, requestOptions): Promise<ResourceContent> => {
            return decoders.resourceContent(await request('readResource', { resource: decoders.resourceReference(resource),
                ...(requestOptions?.input === undefined ? {} : { input: requestOptions.input }),
                ...(requestOptions?.fresh ? { fresh: requestOptions.fresh } : {}) }, requestOptions?.signal));
        },
        watchResource: async (resource, listener, requestOptions) => {
            const selected = requestOptions?.selectedActionInput === undefined ? undefined
                : decoders.selectedActionInput(requestOptions.selectedActionInput);
            if (requestOptions?.selectedActionInput !== undefined && !selected) {
                throw new PluginUiHostApiClientError('invalid_payload', 'Selected Action input is invalid.');
            }
            const subscription = await subscribe(
                'watchResource',
                { resource: decoders.resourceReference(resource),
                    ...(requestOptions?.input === undefined ? {} : { input: requestOptions.input }) },
                (value, subscriptionId) => listener(readResourceSubscriptionEvent(value, subscriptionId, decoders.resourceEvent)),
                requestOptions?.signal,
                undefined,
                selected,
            );
            const admission = decoders.watchAdmission(
                subscription.establishment,
                subscription.subscriptionId,
                selected !== undefined,
            );
            return Object.freeze({
                dispose: subscription.dispose,
                subscriptionId: subscription.subscriptionId,
                ...admission,
            });
        },
        notify: async (message, notifyOptions) => { await request('notify', { message, ...(notifyOptions?.severity === undefined ? {} : { severity: notifyOptions.severity }) }, notifyOptions?.signal); },
        openResource: async (resource, requestOptions) => {
            const anchor = requestOptions?.anchor;
            // The anchor rides beside the intent's own fields; the intent itself never carries screen coordinates.
            await request('openResource', anchor ? { ...resource, anchor: { rect: { x: anchor.rect.x, y: anchor.rect.y,
                width: anchor.rect.width, height: anchor.rect.height }, viewport: { width: anchor.viewport.width, height: anchor.viewport.height } } }
                : resource, requestOptions?.signal);
        },
    };
}
