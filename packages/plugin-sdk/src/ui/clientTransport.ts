import { PluginUiDeviceStateRequestV1Schema, PluginUiDeviceStateResultV1Schema, PluginUiPresenceLocationV1Schema, PluginUiPresenceSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import {
    PluginUiExpressionPickV1Schema,
    PluginUiQuickReactionsRequestV1Schema,
    PluginUiQuickReactionsResultV1Schema,
    PluginUiSuggestExpressionsRequestV1Schema,
    PluginUiSuggestExpressionsResultV1Schema,
    PluginUiResolveExpressionRequestV1Schema,
    PluginUiResolveExpressionResultV1Schema,
} from '@happier-dev/protocol/plugins/ui/client';
import { describePluginUiSelectActionInputRefusalV1 } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiCurrentUiActionResultV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { DiscussionReactionMutationResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { PluginUiPresentActionFailureRequestV1Schema, PluginUiActionFailurePresentationV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1, PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1 } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiWidgetAreaRequestV1Schema, PluginUiWidgetAreaResultV1Schema, PluginUiWatchEntityDragDropRequestV1Schema, PluginUiEntityDragDropStateV1Schema, PLUGIN_UI_HOST_API_WIRE_VERSION_V1, PluginUiReadEntityDragItemRequestV1Schema, PluginUiReadEntityDragItemResultV1Schema, PluginUiUpdateEntityDragDropRequestV1Schema, PluginUiUpdateEntityDragDropResultV1Schema, PluginUiAcquireComposerInputLockRequestV1Schema, PluginUiActiveComposerResultV1Schema, PluginUiApplyComposerRequestV1Schema, PluginUiFocusComposerRequestV1Schema, PluginUiInspectComposerContentRequestV1Schema, PluginUiJsonObjectV1Schema, PluginUiOpenNewSessionRequestV1Schema, PluginUiOpenConnectedAccountsRequestV1Schema, PluginUiReadComposerRequestV1Schema, PluginUiPickComposerMediaRequestV1Schema, PluginUiPublishCurrentUiContextRequestV1Schema, PluginUiReleaseComposerContentRequestV1Schema, PluginUiReplacePageLocationRequestV1Schema, PluginUiReplacePageLocationResultV1Schema, PluginUiSetComposerDecorationsRequestV1Schema, PluginUiWatchComposerRequestV1Schema, PluginUiReadSessionRequestV1Schema, PluginUiReadStoredImageRequestV1Schema, PluginUiReadStoredImageResultV1Schema, PluginUiReadSessionResultV1Schema, PluginUiRespondToSessionPermissionRequestV1Schema, PluginUiRespondToSessionPermissionResultV1Schema, PluginUiWatchSessionRequestV1Schema, PluginLiveStreamReferenceV1Schema, PluginUiLiveStreamViewingV1Schema, PluginUiExecuteActionRequestV1Schema, PluginUiSelectActionInputRequestV1Schema, PluginUiSelectActionInputResultV1Schema, PluginUiEphemeralInputSettlementV1Schema, PluginUiSelectedActionInputCarrierV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { ComposerDecorationResultV1Schema, ComposerFocusResultV1Schema, ComposerReadResultV1Schema, ComposerSnapshotV1Schema, ComposerTransactionResultV1Schema } from '@happier-dev/protocol/plugins/ui/composer';
import { ComposerContentHandleV1Schema, ComposerContentInspectWireResultV1Schema } from '@happier-dev/protocol/runtime/input/composerContentV1';
import { AttachOpenableContentToSessionResultV1Schema, OpenableContentReadResultV1Schema, OpenableContentSaveResultV1Schema, OpenableContentStatResultV1Schema } from '@happier-dev/protocol/plugins/openableContent';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginUiHostedFileHeadPressV1Schema, PluginUiSetHeadRequestV1Schema, PluginUiSetUnsavedChangesRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiSetPageNavigationRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiActionControlRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { createPluginUiActionControlBinding } from '@happier-dev/cli-common/plugins/ui';

import { PluginUiHostApiClientError } from './clientError.js';
export { PluginUiHostApiClientError };
import { projectNativeJsonValueForTransport } from '../protocol/strictJsonValue.js';
import { PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1, PluginUiBrowseMediaRequestV1Schema, type PluginUiBrowseMediaRequestV1, type PluginUiBrowseMediaResultV1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import { PluginUiOpenSideChatRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenPageMachinePickerRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenAutomationEventRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenManagedMachineConfigurationRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenDeploymentRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiRevealSessionInputRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiReadMachineDisplayNameRequestV1Schema, PluginUiReadMachineDisplayNameResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiDownloadFileRequestV1Schema, FilesystemDownloadOutputSchema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiPickWorkspaceFileResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenConnectedAccountsResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import {
    decodePluginUiClipboardReadResult, decodePluginUiConfirmResult, encodePluginUiDiagnostic
} from '@happier-dev/cli-common/plugins/ui';
import type { JsonValue, PluginReference } from '../identity.js';
import { PluginUiActionAdmissionResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import type { PluginCancellationOptions } from '../lifecycle.js';
import type {
    PluginUiHostApi, ComposerDecorationResultV1, ComposerContentHandleV1, ComposerContentInspectRequestV1, ComposerContentInspectResultV1, ComposerContentPickMediaRequestV1, ComposerFocusResultV1, ComposerReadResultV1, ComposerRefV1, ComposerSnapshotV1, ComposerTransactionResultV1, OpenableContentReadRequest, OpenableContentReadResult, OpenableContentRef, OpenableContentStatResult, SessionPermissionResponseV1, SessionStateV1
} from './hostApi.js';

import {
    connectPluginUiHostApiTransport,
    type CreatePluginUiHostApiClientFromTransportOptions,
    type SelectedActionInputCarrier,
} from './clientTransportConnection.js';
import { strictHostApiClientDecoders } from './clientTransportCodecs.js';
import { composeHostedHtmlHostApi, decodeBase64, readResourceSubscriptionEvent } from './clientTransportHostedHtml.js';

export type {
    CreatePluginUiHostApiClientFromTransportOptions,
    PluginUiCanonicalHostMethodFor,
    PluginUiHostApiClientTransport,
} from './clientTransportConnection.js';

function asJsonReference(reference: PluginReference): JsonValue {
    return typeof reference === 'string' ? reference : { pluginId: reference.pluginId, localId: reference.localId };
}
function isJsonRecord(value: JsonValue | undefined): value is Readonly<Record<string, JsonValue>> {
    return value !== undefined && value !== null && !Array.isArray(value) && typeof value === 'object';
}
function requireRecord(value: JsonValue | undefined, label: string): Readonly<Record<string, JsonValue>> {
    if (!isJsonRecord(value)) throw new PluginUiHostApiClientError('invalid_payload', `${label} must be an object.`);
    return value;
}
function requireTransportJsonObject(value: unknown, label: string): JsonValue {
    const parsed = PluginUiJsonObjectV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError('invalid_payload', `${label} must be transport-safe JSON.`);
    }
    return parsed.data;
}
function cloneJsonValue<T>(value: T): T {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(cloneJsonValue) as T;
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (entry !== undefined) copy[key] = cloneJsonValue(entry);
    }
    return copy as T;
}

/**
 * The host owns ref admission and request normalization. The client merely
 * preserves the public opaque fields in a JSON-safe envelope; it never turns a
 * handle into a path or supplies an implicit read ceiling.
 */
function openableContentRefToJson(ref: OpenableContentRef): JsonValue {
    return { kind: ref.kind, handle: ref.handle };
}

function readOpenableContentStatResult(value: JsonValue | undefined): OpenableContentStatResult {
    const parsed = OpenableContentStatResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid openable-content stat result.',
        );
    }
    return parsed.data;
}

function readOpenableContentReadResult(value: JsonValue | undefined): OpenableContentReadResult {
    const parsed = OpenableContentReadResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid openable-content read result.',
        );
    }
    return parsed.data;
}

function readActiveComposerResult(value: JsonValue | undefined) {
    const parsed = PluginUiActiveComposerResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid active Composer result.',
        );
    }
    return parsed.data;
}

function readSessionReadResult(value: JsonValue | undefined): SessionStateV1 | null {
    const parsed = PluginUiReadSessionResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid Session state.');
    }
    return parsed.data;
}

function readSessionPermissionResponse(value: JsonValue | undefined): SessionPermissionResponseV1 {
    const parsed = PluginUiRespondToSessionPermissionResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Session permission response.',
        );
    }
    return parsed.data;
}

function readComposerReadResult(value: JsonValue | undefined): ComposerReadResultV1 {
    const parsed = ComposerReadResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer read result.',
        );
    }
    return parsed.data;
}

function readComposerSnapshot(value: JsonValue | undefined): ComposerSnapshotV1 {
    const parsed = ComposerSnapshotV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer observation.',
        );
    }
    return parsed.data;
}

function readComposerTransactionResult(value: JsonValue | undefined): ComposerTransactionResultV1 {
    const parsed = ComposerTransactionResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer transaction result.',
        );
    }
    return parsed.data;
}

function readComposerFocusResult(value: JsonValue | undefined): ComposerFocusResultV1 {
    const parsed = ComposerFocusResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer focus result.',
        );
    }
    return parsed.data;
}

function readComposerDecorationResult(value: JsonValue | undefined): ComposerDecorationResultV1 {
    const parsed = ComposerDecorationResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer decoration result.',
        );
    }
    return parsed.data;
}

function readComposerContentHandle(value: JsonValue | undefined): ComposerContentHandleV1 {
    const parsed = ComposerContentHandleV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer content handle.',
        );
    }
    return parsed.data;
}

function readComposerContentInspection(value: JsonValue | undefined): ComposerContentInspectResultV1 {
    const parsed = ComposerContentInspectWireResultV1Schema.safeParse(value);
    if (!parsed.success) {
        throw new PluginUiHostApiClientError(
            'invalid_payload',
            'Host returned an invalid Composer content inspection.',
        );
    }
    return Object.freeze({
        offset: parsed.data.offset,
        bytes: decodeBase64(parsed.data.bytesBase64),
        eof: parsed.data.eof,
    });
}

export async function createPluginUiHostApiClientFromTransport(
    options: CreatePluginUiHostApiClientFromTransportOptions,
): Promise<PluginUiHostApi> {
    const connection = await connectPluginUiHostApiTransport(options, strictHostApiClientDecoders);
    const { request, send, subscribe, advertises, createRequestId, lifetime } = connection;

    function assertComposerScopeSupported(ref: ComposerRefV1): void {
        if (ref.kind === 'discussion' && !advertises('readDiscussionComposer')) {
            throw new PluginUiHostApiClientError('unsupported_method', 'Discussion Composer operations are unavailable.');
        }
    }

    async function readComposerScope(
        ref: ComposerRefV1,
        signal?: AbortSignal,
    ): Promise<ComposerReadResultV1> {
        const payload = PluginUiReadComposerRequestV1Schema.safeParse({ ref });
        if (!payload.success) {
            throw new PluginUiHostApiClientError('invalid_payload', 'readComposer request is invalid.');
        }
        assertComposerScopeSupported(payload.data.ref);
        return readComposerReadResult(await request(
            payload.data.ref.kind === 'discussion' ? 'readDiscussionComposer' : 'readComposer',
            payload.data,
            signal,
        ));
    }
    /**
     * A returned structured Action object is the sole author-visible value that
     * can retain a selected-operation currentness expectation. The association
     * is private to this client and never becomes Action input, a result field,
     * caller provenance, or a replayable token.
     */
    const selectedOperationByAction = new WeakMap<object, SelectedActionInputCarrier>();

    const saveOpenableContent: NonNullable<PluginUiHostApi['saveOpenableContent']> = async (openableRequest, requestOptions) => {
        const result = await request('saveOpenableContent', {
            ref: openableContentRefToJson(openableRequest.ref),
            expectedRevision: openableRequest.expectedRevision,
            base64: openableRequest.base64,
            as: openableRequest.as,
            ...(openableRequest.as === 'copy' && openableRequest.copyNameSuffix !== undefined
                ? { copyNameSuffix: openableRequest.copyNameSuffix } : {}),
        }, requestOptions?.signal);
        const parsed = OpenableContentSaveResultV1Schema.safeParse(result);
        if (!parsed.success) {
            throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid openable-content save result.');
        }
        return parsed.data;
    };

    const attachOpenableContentToSession: NonNullable<PluginUiHostApi['attachOpenableContentToSession']> =
        async (attachmentRequest, options) => {
            const result = await request('attachOpenableContentToSession', {
                ...attachmentRequest,
                ref: openableContentRefToJson(attachmentRequest.ref),
            }, options?.signal);
            const parsed = AttachOpenableContentToSessionResultV1Schema.safeParse(result);
            if (!parsed.success) {
                throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid Session attachment result.');
            }
            return parsed.data;
        };

    const api = {
        ...composeHostedHtmlHostApi(connection, strictHostApiClientDecoders, options, selectedOperationByAction),
        actionControl: async (control, controller, requestOptions) => {
            const parsed = PluginUiActionControlRequestV1Schema.safeParse({ kind: 'bind', subscriptionId: 'binding', ...control });
            if (!parsed.success || parsed.data.kind !== 'bind') throw new PluginUiHostApiClientError('invalid_payload');
            const payload = parsed.data;
            return await createPluginUiActionControlBinding({ controller, signal: requestOptions?.signal,
                withdrawalSignal: requestOptions?.withdrawalSignal, lifetimeSignal: lifetime.signal,
                subscribe: (listener, onRetire, signal) => subscribe('actionControl', subscriptionId => ({ ...payload, subscriptionId }), listener, signal, onRetire),
                request: (requestPayload, signal) => request('actionControl', requestPayload, signal),
            });
        },
        presentActionFailure: async (failure, options) => {
            const payload = PluginUiPresentActionFailureRequestV1Schema.parse(failure);
            return PluginUiActionFailurePresentationV1Schema.parse(await request('presentActionFailure', requireTransportJsonObject(payload, 'Action failure'), options?.signal));
        },
        watchCurrentUiAction: async (listener, requestOptions) => {
            const subscription = await subscribe('watchCurrentUiAction', undefined, value =>
                listener(PluginUiCurrentUiActionResultV1Schema.parse(value)), requestOptions?.signal);
            return Object.freeze({ dispose: subscription.dispose });
        },
        publishCurrentUiContext: (enrichment) => {
            const payload = PluginUiPublishCurrentUiContextRequestV1Schema.safeParse({ enrichment });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Current UI context enrichment is invalid.',
                );
            }
            void request('publishCurrentUiContext', payload.data).catch(() => undefined);
        },
        downloadFile: async (download, requestOptions) => {
            const payload = PluginUiDownloadFileRequestV1Schema.safeParse(download);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Download request is invalid.');
            const result = FilesystemDownloadOutputSchema.safeParse(await request('downloadFile', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Download result is invalid.');
            return result.data;
        },
        selectActionInput: async (selectionRequest, requestOptions) => {
            const payload = PluginUiSelectActionInputRequestV1Schema.safeParse(selectionRequest);
            if (!payload.success) {
                const refusal = describePluginUiSelectActionInputRefusalV1(payload.error.issues, createRequestId());
                throw new PluginUiHostApiClientError(
                    refusal.code,
                    'selectActionInput request is invalid.',
                    refusal.retryable,
                    refusal,
                );
            }
            let selectionRequestId: string | undefined;
            const result = PluginUiSelectActionInputResultV1Schema.safeParse(await request(
                'selectActionInput',
                payload.data,
                requestOptions?.signal,
                undefined,
                undefined,
                (requestId) => { selectionRequestId = requestId; },
            ));
            if (!result.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Host returned an invalid selectActionInput result.',
                );
            }
            if (result.data.kind === 'submitted' && 'operation' in payload.data) {
                // Strict admission above establishes this JSON-only shape; detach the private settlement without admitting it again.
                const retainedResult = cloneJsonValue(result.data);
                const selectedActionInput = Object.freeze({
                    operation: payload.data.operation,
                    result: retainedResult,
                });
                selectedOperationByAction.set(result.data.action, selectedActionInput);
                // `settleWithHost` correctly removes its in-flight abort
                // listener when the select request answers. The selected
                // settlement remains active after that answer, though, so its
                // original mount/account lifetime must still retire the exact
                // host entry. The request id is already the host's one
                // correlation key; no second selection registry is created.
                if (requestOptions?.signal && selectionRequestId !== undefined) {
                    const admittedSelectionRequestId = selectionRequestId;
                    const cancelSelection = () => send({
                        wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
                        kind: 'cancel',
                        identity: options.identity,
                        requestId: admittedSelectionRequestId,
                    });
                    if (requestOptions.signal.aborted) cancelSelection();
                    else requestOptions.signal.addEventListener('abort', cancelSelection, { once: true });
                }
            }
            return result.data;
        },
        openNewSession: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenNewSessionRequestV1Schema.safeParse(openRequest);
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'openNewSession request is invalid.',
                );
            }
            const selected = requestOptions?.preparedReviewWorkspace === undefined
                ? undefined
                : PluginUiSelectedActionInputCarrierV1Schema.safeParse(
                    requestOptions.preparedReviewWorkspace,
                );
            if (
                (selected !== undefined && !selected.success)
                || (payload.data.checkoutIntent === 'preparedReviewWorkspace')
                    !== (selected !== undefined && selected.success)
            ) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'A prepared review-workspace request requires its exact selected operation.',
                );
            }
            const { record, ...withoutRecord } = payload.data;
            const { pageOwned, taskComposer, ...ordinarySeed } = withoutRecord;
            const version = connection.version().apiVersion;
            const seed = version === PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1 ? payload.data
                : version === PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1 ? withoutRecord
                : ordinarySeed;
            await request(
                'openNewSession',
                projectNativeJsonValueForTransport(seed),
                requestOptions?.signal,
                selected?.success ? selected.data : undefined,
                selected?.success ? true : undefined,
                undefined,
                requestOptions?.requestId,
            );
        },
        browseMedia: async <TRequest extends PluginUiBrowseMediaRequestV1>(input: TRequest, options?: PluginCancellationOptions) => {
            const payload = PluginUiBrowseMediaRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Media request is invalid.');
            const result = await request('browseMedia', payload.data, options?.signal);
            const parsed = PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1[input.op].safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Media result is invalid.');
            // The result schema is selected by the request's own operation.
            return parsed.data as PluginUiBrowseMediaResultV1<TRequest['op']>;
        },
        openPageMachinePicker: async (input, options) => {
            const payload = PluginUiOpenPageMachinePickerRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Machine picker request is invalid.');
            await request('openPageMachinePicker', payload.data, options?.signal);
        },
        pageBack: async options => {
            await request('pageBack', {}, options?.signal);
        },
        openExpressionPicker: async options => {
            const result = await request('openExpressionPicker', options?.mode ? { mode: options.mode } : null, options?.signal);
            const parsed = PluginUiExpressionPickV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Expression choice is invalid.');
            return parsed.data;
        },
        mutateDiscussionReaction: async (input, options) => {
            const result = await request('mutateDiscussionReaction', input, options?.signal);
            const parsed = DiscussionReactionMutationResultV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Discussion reaction result is invalid.');
            return parsed.data;
        },
        quickReactions: async (input, options) => {
            const payload = PluginUiQuickReactionsRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Quick reaction request is invalid.');
            const result = await request('quickReactions', payload.data, options?.signal);
            const parsed = PluginUiQuickReactionsResultV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Quick reaction choices are invalid.');
            return parsed.data;
        },
        suggestExpressions: async (input, options) => {
            const payload = PluginUiSuggestExpressionsRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Expression suggestion input is invalid.');
            const result = await request('suggestExpressions', payload.data, options?.signal);
            const parsed = PluginUiSuggestExpressionsResultV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Expression suggestions are invalid.');
            return parsed.data;
        },
        resolveExpression: async (input, options) => {
            const payload = PluginUiResolveExpressionRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Expression reference is invalid.');
            const result = await request('resolveExpression', payload.data, options?.signal);
            const parsed = PluginUiResolveExpressionResultV1Schema.safeParse(result);
            if (!parsed.success) throw new PluginUiHostApiClientError('malformed_response', 'Resolved expression is invalid.');
            return parsed.data;
        },
        openSideChat: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenSideChatRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Side Chat request is invalid.');
            await request('openSideChat', projectNativeJsonValueForTransport(payload.data), requestOptions?.signal);
        },
        ...(advertises('openAssignmentStart') ? {
            openAssignmentStart: async (requestOptions?: Parameters<NonNullable<PluginUiHostApi['openAssignmentStart']>>[0]) => {
                await request('openAssignmentStart', undefined, requestOptions?.signal);
            },
        } : {}),
        openAutomationEvent: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenAutomationEventRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Automation Event seed is invalid.');
            await request('openAutomationEvent', payload.data, requestOptions?.signal);
        },
        revealSessionInput: async (input, requestOptions) => {
            const payload = PluginUiRevealSessionInputRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Session input reveal is invalid.');
            await request('revealSessionInput', payload.data, requestOptions?.signal);
        },
        settleEphemeralInput: async (settlement, requestOptions) => {
            const payload = PluginUiEphemeralInputSettlementV1Schema.safeParse(settlement);
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'Ephemeral input settlement is invalid.',
                );
            }
            await request('settleEphemeralInput', payload.data, requestOptions?.signal);
        },
        statOpenableContent: async (ref, requestOptions): Promise<OpenableContentStatResult> => (
            readOpenableContentStatResult(await request(
                'statOpenableContent',
                { ref: openableContentRefToJson(ref) },
                requestOptions?.signal,
            ))
        ),
        readOpenableContent: async (
            openableRequest: OpenableContentReadRequest,
            requestOptions,
        ): Promise<OpenableContentReadResult> => (
            readOpenableContentReadResult(await request(
                'readOpenableContent',
                {
                    ref: openableContentRefToJson(openableRequest.ref),
                    expectedRevision: openableRequest.expectedRevision,
                    ...(openableRequest.maxBytes === undefined ? {} : { maxBytes: openableRequest.maxBytes }),
                },
                requestOptions?.signal,
            ))
        ),
        ...(advertises('writeClipboardImage') ? { writeClipboardImage: async (pngBase64: string, requestOptions?: PluginCancellationOptions) => {
            await request('writeClipboardImage', { pngBase64 }, requestOptions?.signal);
        } } : {}),
        ...(advertises('saveOpenableContent') ? { saveOpenableContent } : {}),
        ...(advertises('attachOpenableContentToSession') ? { attachOpenableContentToSession } : {}),
        watchOpenableContent: async (ref, listener, options) => {
            const subscription = await subscribe('watchOpenableContent', { ref: openableContentRefToJson(ref) }, event => {
                if (event === 'invalidated') listener();
            }, options?.signal);
            return { dispose: subscription.dispose };
        },
        readSession: async (sessionId, requestOptions) => {
            const payload = PluginUiReadSessionRequestV1Schema.safeParse({ sessionId,
                ...(requestOptions?.includeActivity !== undefined ? { includeActivity: requestOptions.includeActivity } : {}),
                ...(requestOptions?.includeModelSelection !== undefined ? { includeModelSelection: requestOptions.includeModelSelection } : {}),
                ...(requestOptions?.includeArchivedStop ? { includeArchivedStop: requestOptions.includeArchivedStop } : {}),
                ...(requestOptions?.taskClaimRunIds?.length ? { taskClaimRunIds: [...requestOptions.taskClaimRunIds] } : {}),
                ...(requestOptions?.includeWaitingAnswer ? { includeWaitingAnswer: requestOptions.includeWaitingAnswer } : {}),
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError('invalid_payload', 'readSession request is invalid.');
            }
            return readSessionReadResult(await request('readSession', payload.data, requestOptions?.signal));
        },
        readMachineDisplayName: async (readRequest, requestOptions) => {
            const payload = PluginUiReadMachineDisplayNameRequestV1Schema.safeParse(readRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Machine display request is invalid.');
            const result = PluginUiReadMachineDisplayNameResultV1Schema.safeParse(await request('readMachineDisplayName', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Machine display response is invalid.');
            return result.data;
        },
        readStoredImage: async (image, requestOptions) => {
            const payload = PluginUiReadStoredImageRequestV1Schema.safeParse({ image });
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Stored image reference is invalid.');
            const result = PluginUiReadStoredImageResultV1Schema.safeParse(await request('readStoredImage', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Stored image response is invalid.');
            return result.data;
        },
        readEntityDragItem: async (readRequest, requestOptions) => {
            const payload = PluginUiReadEntityDragItemRequestV1Schema.safeParse(readRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Entity identity request is invalid.');
            const result = PluginUiReadEntityDragItemResultV1Schema.safeParse(await request('readEntityDragItem', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Entity identity response is invalid.');
            return result.data;
        },
        widgetArea: async (input, requestOptions) => {
            const payload = PluginUiWidgetAreaRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Widget area request is invalid.');
            const result = PluginUiWidgetAreaResultV1Schema.safeParse(await request('widgetArea', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Widget area response is invalid.');
            return result.data;
        },
        updateEntityDragDrop: async (update, requestOptions) => {
            const payload = PluginUiUpdateEntityDragDropRequestV1Schema.safeParse(update);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Hosted drag event is invalid.');
            const result = PluginUiUpdateEntityDragDropResultV1Schema.safeParse(await request('updateEntityDragDrop', payload.data, requestOptions?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Hosted drag response is invalid.');
            return result.data;
        },
        watchEntityDragDrop: async (input, listener, requestOptions) => {
            const payload = PluginUiWatchEntityDragDropRequestV1Schema.safeParse(input);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload');
            const subscription = await subscribe('watchEntityDragDrop', payload.data, value => listener(PluginUiEntityDragDropStateV1Schema.parse(value)), requestOptions?.signal);
            return Object.freeze({ dispose: subscription.dispose });
        },
        watchSession: async (sessionId, listener, requestOptions) => {
            const payload = PluginUiWatchSessionRequestV1Schema.safeParse({ sessionId,
                ...(requestOptions?.includeActivity !== undefined ? { includeActivity: requestOptions.includeActivity } : {}),
                ...(requestOptions?.includeArchivedStop ? { includeArchivedStop: requestOptions.includeArchivedStop } : {}),
                ...(requestOptions?.taskClaimRunIds?.length ? { taskClaimRunIds: [...requestOptions.taskClaimRunIds] } : {}),
                ...(requestOptions?.includeWaitingAnswer ? { includeWaitingAnswer: requestOptions.includeWaitingAnswer } : {}),
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError('invalid_payload', 'watchSession request is invalid.');
            }
            const subscription = await subscribe(
                'watchSession',
                payload.data,
                (value, subscriptionId) => listener(readResourceSubscriptionEvent(value, subscriptionId, strictHostApiClientDecoders.resourceEvent)),
                requestOptions?.signal,
            );
            return Object.freeze({ dispose: subscription.dispose });
        },
        watchLiveStream: async (reference, listener, requestOptions) => {
            const parsed = PluginLiveStreamReferenceV1Schema.safeParse(reference);
            if (!parsed.success) throw new PluginUiHostApiClientError('invalid_payload', 'Live stream reference is invalid.');
            const subscription = await subscribe('watchLiveStream', { reference: parsed.data },
                (value, subscriptionId) => listener(readResourceSubscriptionEvent(value, subscriptionId, strictHostApiClientDecoders.resourceEvent)), requestOptions?.signal);
            const admitted = PluginUiLiveStreamViewingV1Schema.safeParse(subscription.establishment);
            if (!admitted.success || admitted.data.subscriptionId !== subscription.subscriptionId) {
                subscription.dispose();
                throw new PluginUiHostApiClientError('invalid_payload', 'Live stream admission is invalid.');
            }
            return Object.freeze({ dispose: subscription.dispose });
        },
        watchPresence: async (location, listener, requestOptions) => {
            const parsed = PluginUiPresenceLocationV1Schema.safeParse(location);
            if (!parsed.success) throw new PluginUiHostApiClientError('invalid_payload');
            const subscription = await subscribe('watchPresence', { location: parsed.data },
                value => listener(PluginUiPresenceSnapshotV1Schema.parse(value)), requestOptions?.signal);
            return Object.freeze({ dispose: subscription.dispose });
        },
        respondToSessionPermission: async (responseRequest, requestOptions) => {
            const payload = PluginUiRespondToSessionPermissionRequestV1Schema.safeParse(responseRequest);
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'respondToSessionPermission request is invalid.',
                );
            }
            return readSessionPermissionResponse(await request(
                'respondToSessionPermission',
                payload.data,
                requestOptions?.signal,
            ));
        },
        activeComposer: async (requestOptions) => {
            const ref = readActiveComposerResult(await request(
                'activeComposer',
                undefined,
                requestOptions?.signal,
            ));
            if (ref !== null) assertComposerScopeSupported(ref);
            return ref;
        },
        readComposer: (ref, requestOptions) => readComposerScope(ref, requestOptions?.signal),
        readDiscussionComposer: (ref, requestOptions) => {
            if (ref.kind !== 'discussion') {
                return Promise.reject(new PluginUiHostApiClientError('invalid_payload', 'A Discussion Composer scope is required.'));
            }
            return readComposerScope(ref, requestOptions?.signal);
        },
        watchComposer: async (ref, listener, requestOptions) => {
            const payload = PluginUiWatchComposerRequestV1Schema.safeParse({ ref });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'watchComposer request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            const subscription = await subscribe(
                'watchComposer',
                payload.data,
                (value) => listener(readComposerSnapshot(value)),
                requestOptions?.signal,
            );
            return Object.freeze({ dispose: subscription.dispose });
        },
        applyComposer: async (ref, transaction, requestOptions): Promise<ComposerTransactionResultV1> => {
            const payload = PluginUiApplyComposerRequestV1Schema.safeParse({ ref, transaction });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'applyComposer request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            return readComposerTransactionResult(await request(
                'applyComposer',
                requireTransportJsonObject(payload.data, 'applyComposer request'),
                requestOptions?.signal,
            ));
        },
        focusComposer: async (ref, requestOptions): Promise<ComposerFocusResultV1> => {
            const payload = PluginUiFocusComposerRequestV1Schema.safeParse({ ref });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'focusComposer request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            return readComposerFocusResult(await request(
                'focusComposer',
                payload.data,
                requestOptions?.signal,
            ));
        },
        setComposerDecorations: async (ref, key, decorations, requestOptions): Promise<ComposerDecorationResultV1> => {
            const payload = PluginUiSetComposerDecorationsRequestV1Schema.safeParse({
                ref,
                key,
                decorations,
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'setComposerDecorations request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            return readComposerDecorationResult(await request(
                'setComposerDecorations',
                payload.data,
                requestOptions?.signal,
            ));
        },
        acquireComposerInputLock: async (ref, lockRequest, requestOptions) => {
            const payload = PluginUiAcquireComposerInputLockRequestV1Schema.safeParse({
                ref,
                request: lockRequest,
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'acquireComposerInputLock request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            const subscription = await subscribe(
                'acquireComposerInputLock',
                payload.data,
                () => {
                    throw new PluginUiHostApiClientError(
                        'invalid_payload',
                        'A Composer input lock must not emit subscription events.',
                    );
                },
                requestOptions?.signal,
            );
            return Object.freeze({ dispose: subscription.dispose });
        },
        pickComposerMedia: async (
            ref,
            mediaRequest: ComposerContentPickMediaRequestV1,
            requestOptions,
        ): Promise<ComposerContentHandleV1> => {
            const payload = PluginUiPickComposerMediaRequestV1Schema.safeParse({
                ref,
                request: mediaRequest,
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'pickComposerMedia request is invalid.',
                );
            }
            assertComposerScopeSupported(payload.data.ref);
            return readComposerContentHandle(await request(
                'pickComposerMedia',
                payload.data,
                requestOptions?.signal,
            ));
        },
        inspectComposerContent: async (
            handle,
            inspectRequest: ComposerContentInspectRequestV1,
            requestOptions,
        ): Promise<ComposerContentInspectResultV1> => {
            const payload = PluginUiInspectComposerContentRequestV1Schema.safeParse({
                handle,
                request: inspectRequest,
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'inspectComposerContent request is invalid.',
                );
            }
            return readComposerContentInspection(await request(
                'inspectComposerContent',
                payload.data,
                requestOptions?.signal,
            ));
        },
        releaseComposerContent: async (handle, requestOptions): Promise<void> => {
            const payload = PluginUiReleaseComposerContentRequestV1Schema.safeParse({ handle });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'releaseComposerContent request is invalid.',
                );
            }
            await request('releaseComposerContent', payload.data, requestOptions?.signal);
        },
        // `destination`, `subPath`, and `instanceKey` all ride the one mounted
        // open request. The Protocol schema remains the owner of its bounded
        // values; this client only binds a bare local id to its own plugin. A
        // qualified destination stays intact for the host Surface Registry.
        openSurface: async (view, input, requestOptions) => {
            if (typeof view === 'string' && options.authorPlugin === undefined) {
                throw new PluginUiHostApiClientError('unavailable', 'A local destination requires an installed plugin source.');
            }
            const destination = typeof view === 'string'
                ? qualifyPluginContributionReferenceV1(view, options.authorPlugin!.id)
                : view;
            await request('openSurface', {
                destination,
                ...(input === undefined ? {} : { input }),
                ...(requestOptions?.subPath === undefined ? {} : { subPath: requestOptions.subPath }),
                ...(requestOptions?.backLocation === undefined ? {} : { backLocation: requestOptions.backLocation }),
                ...(requestOptions?.instanceKey === undefined ? {} : { instanceKey: requestOptions.instanceKey }),
                ...(requestOptions?.presentation === undefined ? {} : { presentation: requestOptions.presentation }),
            }, requestOptions?.signal);
        },
        openManagedMachineConfiguration: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenManagedMachineConfigurationRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload');
            await request('openManagedMachineConfiguration', payload.data, requestOptions?.signal);
        },
        openDeployment: async (openRequest, requestOptions) => {
            const payload = PluginUiOpenDeploymentRequestV1Schema.safeParse(openRequest);
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload');
            await request('openDeployment', payload.data, requestOptions?.signal);
        },
        pickWorkspaceFile: async (options) => {
            const result = PluginUiPickWorkspaceFileResultV1Schema.safeParse(
                await request('pickWorkspaceFile', options?.content ? { content: true } : {}, options?.signal),
            );
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'pickWorkspaceFile_response_invalid');
            return result.data;
        },
        openConnectedAccounts: async (openRequest = {}, requestOptions) => {
            const payload = PluginUiOpenConnectedAccountsRequestV1Schema.safeParse(openRequest);
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'openConnectedAccounts request is invalid.',
                );
            }
            const result = PluginUiOpenConnectedAccountsResultV1Schema.safeParse(
                await request('openConnectedAccounts', payload.data, requestOptions?.signal),
            );
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Host returned an invalid Connected Accounts result.');
            return result.data;
        },
        // The page's own location, replaced in place. The request schema is the
        // sole normalizer and bound: an illegal or over-long location is
        // refused HERE rather than sent, so a page can never make the host
        // decide whether an escape attempt is a route.
        replacePageLocation: async (subPath, replaceOptions) => {
            const payload = PluginUiReplacePageLocationRequestV1Schema.safeParse({
                subPath,
                ...(replaceOptions?.backLocation === undefined
                    ? {}
                    : { backLocation: replaceOptions.backLocation }),
                ...(replaceOptions?.preserveUnsavedChanges === undefined ? {} : { preserveUnsavedChanges: replaceOptions.preserveUnsavedChanges }),
                ...(replaceOptions?.view === undefined ? {} : { view: replaceOptions.view }),
            });
            if (!payload.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'replacePageLocation request is invalid.',
                );
            }
            const settled = PluginUiReplacePageLocationResultV1Schema.safeParse(
                await request('replacePageLocation', payload.data, replaceOptions?.signal),
            );
            if (!settled.success) {
                throw new PluginUiHostApiClientError(
                    'invalid_payload',
                    'replacePageLocation result is invalid.',
                );
            }
            return Object.freeze(settled.data);
        },
        setPageNavigation: async (navigation, options) => {
            const payload = PluginUiSetPageNavigationRequestV1Schema.parse({ navigation });
            await request('setPageNavigation', payload, options?.signal);
        },
        deviceState: async (input, options) => {
            const payload = PluginUiDeviceStateRequestV1Schema.parse(input);
            return PluginUiDeviceStateResultV1Schema.parse(await request('deviceState', payload, options?.signal));
        },
        setUnsavedChanges: async (isDirty, options) => {
            const payload = PluginUiSetUnsavedChangesRequestV1Schema.safeParse({ isDirty });
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Unsaved changes must be a boolean.');
            await request('setUnsavedChanges', payload.data, options?.signal);
        },
        ...(advertises('setHead') ? {
            setHead: async (head, options) => {
                const payload = PluginUiSetHeadRequestV1Schema.safeParse({ head });
                if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'File head is invalid.');
                await request('setHead', projectNativeJsonValueForTransport(payload.data), options?.signal);
            },
        } satisfies Pick<PluginUiHostApi, 'setHead'> : {}),
        ...(advertises('setHead') && advertises('onHeadPress') ? {
            onHeadPress: async (listener, options) => {
                const subscription = await subscribe('onHeadPress', undefined, event => {
                    const press = PluginUiHostedFileHeadPressV1Schema.safeParse(event);
                    if (!press.success) throw new PluginUiHostApiClientError('invalid_payload', 'File head press is invalid.');
                    listener(press.data);
                }, options?.signal);
                return { dispose: subscription.dispose };
            },
        } satisfies Pick<PluginUiHostApi, 'onHeadPress'> : {}),
        admitAction: async (action, input, options) => {
            const payload = PluginUiExecuteActionRequestV1Schema.safeParse({ action, ...(input === undefined ? {} : { input }) });
            if (!payload.success) throw new PluginUiHostApiClientError('invalid_payload', 'Action admission input is invalid.');
            const result = PluginUiActionAdmissionResultV1Schema.safeParse(await request('admitAction', payload.data, options?.signal));
            if (!result.success) throw new PluginUiHostApiClientError('invalid_payload', 'Action admission result is invalid.');
            return result.data.admitted;
        },
        confirm: async (message, confirmOptions) => {
            const decoded = decodePluginUiConfirmResult(await request('confirm', { message,
                ...(confirmOptions?.title === undefined ? {} : { title: confirmOptions.title }),
                ...(confirmOptions?.action === undefined ? {} : { action: confirmOptions.action }),
            }, confirmOptions?.signal));
            if (!decoded.ok) throw new PluginUiHostApiClientError('invalid_payload', decoded.diagnostic);
            return decoded.value;
        },
        diagnostic: (data) => { void request('diagnostic', encodePluginUiDiagnostic(data)).catch(() => undefined); },
        readClipboard: async (requestOptions) => {
            const decoded = decodePluginUiClipboardReadResult(
                await request('readClipboard', undefined, requestOptions?.signal),
            );
            if (!decoded.ok) throw new PluginUiHostApiClientError('invalid_payload', decoded.diagnostic);
            return decoded.value;
        },
        writeClipboard: async (value, requestOptions) => { await request('writeClipboard', { value }, requestOptions?.signal); },
        openExternalLink: async (url, requestOptions) => { await request('openExternalLink', { url }, requestOptions?.signal); },
    } satisfies PluginUiHostApi;
    return api;
}
