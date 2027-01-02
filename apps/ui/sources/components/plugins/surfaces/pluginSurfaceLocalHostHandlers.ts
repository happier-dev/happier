import { router, type Href } from 'expo-router';
import { PluginUiDeviceStateRequestV1Schema } from '@happier-dev/protocol/plugins/ui';
import { PortableComposerAttachmentV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { isInternalTaskReferenceV1, readTriageEntryComposerAttachmentRefV1 } from '@happier-dev/triage-protocol/v1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactDocumentV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { createDataViewScheduleRoute } from '@/components/workflows/workflowsRoutes';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { buildDiscussionRouteHref } from '@/components/discussions/discussionRoutes';
import { buildComposerEntityReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';
import { readArtifactTitleProjection } from '@/components/artifacts/useArtifactTitleProjections';
import { storage } from '@/sync/domains/state/storageStore';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { createPluginDeviceState } from './pluginDeviceState';
import {
    PluginUiHostApiDiagnosticV1Schema,
    PluginUiHostApiOpenExternalLinkRequestV1Schema,
    PluginUiHostApiWriteClipboardImageRequestV1Schema,
    PluginUiHostApiWriteClipboardRequestV1Schema,
    parsePluginUiOpenResourceRequestV1,
    type PluginUiOpenResourceAnchorV1,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiJsonValueV1,
    type PluginUiSurfaceContextV1,
} from '@happier-dev/protocol/plugins/ui';

import { openAssignmentStart } from '@/components/automations/assignment/assignmentStartPresentation';
import { isApprovalHref } from '@/components/approvals/approvalNavigation';
import { logPluginSurfaceDiagnostic } from '@/components/plugins/shared/pluginSurfaceDiagnosticLog';
import { requestOpenResource, type OpenResourceContext } from '@/utils/url/openResource';
import { uncoverDiscussion } from '@/components/discussions/coveredDiscussion';
import { artifactResourceRoute } from '@/utils/url/resourceRoute';
import type { ShareSheetAnchor } from '@/components/sharing/presentShareSheet';
import { resolvePublicPackAssetStoreReference } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { entityHostedRectToWindow } from '@/components/ui/treeDragDrop/geometry/entityDragCoordinateSpace';
import { t } from '@/text';
import {
    canCopyImageFromUi,
    getClipboardStringSafe,
    setClipboardImageSafe,
    writeClipboardStringFromUi,
} from '@/utils/ui/clipboard';

import {
    createPluginSurfaceHostApiError,
    readPluginSurfaceHostApiErrorPayload,
    type PluginSurfaceHostApiHandlers,
    type PluginSurfaceHostApiMethodHandler,
    type PluginSurfaceHostApiRequestOptions,
} from './createPluginSurfaceHostApi';

type LocalHostHandlerInput = Readonly<{
    surfaceContext: PluginUiSurfaceContextV1;
    deviceScope?: ServerAccountScope;
    accountLifetime?: ServerAccountScopeLifetime;
    /** The computer this mount currently runs its Actions on. */
    readMachineId?: () => string | undefined;
    mountSignal?: AbortSignal;
    /** The bound controller remains the only mount-currentness owner. */
    isCurrent?: () => boolean;
    /** Reuse this mount's Action admission and plugin caller, never host UI authority. */
    executeAction?: PluginSurfaceHostApiMethodHandler;
    resourceContext?: Pick<OpenResourceContext, 'navigation' | 'projection'>;
}>;

/**
 * Map the hosted opening control through its measured frame. With no anchor or frame, the presenter uses its default.
 */
async function readHostedResourceAnchor(
    anchor: PluginUiOpenResourceAnchorV1 | undefined,
    options: PluginSurfaceHostApiRequestOptions | undefined,
): Promise<ShareSheetAnchor | undefined> {
    if (!anchor || !options?.getHostedFrameBounds) return undefined;
    const frame = await options.getHostedFrameBounds();
    const rect = frame && entityHostedRectToWindow(anchor.rect,
        { bounds: frame, localWidth: anchor.viewport.width, localHeight: anchor.viewport.height });
    return rect ? { kind: 'rect', rect: { left: rect.x, top: rect.y, width: rect.width, height: rect.height }, coordinateSpace: 'window' } : undefined;
}

function unavailable(reason: string): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('unavailable', [reason]);
}

function staleSurface(): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('stale_surface', ['plugin_surface_retired']);
}

function invalidPayload(reason: string): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('invalid_payload', [reason]);
}

function preflight(
    input: LocalHostHandlerInput,
    options: PluginSurfaceHostApiRequestOptions | undefined,
    cancellationReason: string,
): PluginUiJsonValueV1 | null {
    if (options?.signal?.aborted) return unavailable(cancellationReason);
    if (input.isCurrent?.() === false) return staleSurface();
    return null;
}

/**
 * Mounted local Host API producers that already belong to the UI process.
 *
 * This is deliberately only a handler bundle. `createPluginSurfaceHostApi`
 * remains the sole factual-method, currentness, and request facade owner; the
 * bound controller supplies its exact lifetime rather than this module making
 * another policy or host API factory.
 */
export function createPluginSurfaceLocalHostHandlers(
    input: LocalHostHandlerInput,
): Pick<
    PluginSurfaceHostApiHandlers,
    'deviceState' | 'diagnostic' | 'readClipboard' | 'writeClipboard' | 'writeClipboardImage' | 'openExternalLink' | 'openResource' | 'openAssignmentStart'
> {
    return Object.freeze({
        ...(input.surfaceContext.placement === 'appSurface' && input.accountLifetime ? {
            openAssignmentStart: (request: PluginUiHostApiRequestEnvelopeV1, options?: PluginSurfaceHostApiRequestOptions): PluginUiJsonValueV1 => {
                if (request.payload !== undefined) return invalidPayload('assignment_start_payload_invalid');
                const refusal = preflight(input, options, 'assignment_start_open_cancelled');
                if (refusal) return refusal;
                return input.accountLifetime && openAssignmentStart(input.accountLifetime, input.readMachineId?.())
                    ? null : unavailable('assignment_start_open_unavailable');
            },
        } : {}),
        deviceState: (request: PluginUiHostApiRequestEnvelopeV1): PluginUiJsonValueV1 => {
            const parsed = PluginUiDeviceStateRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_device_state_invalid');
            if (!input.deviceScope) return { status: 'unavailable', reason: 'scope_unavailable' };
            const namespace = [input.deviceScope.serverId, input.deviceScope.accountId, input.surfaceContext.pluginId];
            try { return createPluginDeviceState(getPersistenceStorage(), namespace, input.surfaceContext.contributionId)(parsed.data); }
            catch { return { status: 'unavailable', reason: 'storage_unavailable' }; }
        },
        openResource: async (request: PluginUiHostApiRequestEnvelopeV1, options?: PluginSurfaceHostApiRequestOptions): Promise<PluginUiJsonValueV1> => {
            const parsed = parsePluginUiOpenResourceRequestV1(request.payload);
            if (!parsed) return invalidPayload('plugin_surface_resource_payload_invalid');
            const refusal = preflight(input, options, 'plugin_surface_resource_open_cancelled');
            if (refusal) return refusal;
            const { resource } = parsed;
            if (resource.kind === 'workflow_reading') {
                const { accountLifetime } = input;
                const machineId = input.readMachineId?.();
                if (!accountLifetime?.isCurrent() || !machineId
                    || !areServerAccountScopesEqual(accountLifetime.scope, getActiveServerAccountScope())) {
                    return unavailable('plugin_surface_resource_open_unavailable');
                }
                const { showQualifiedCheckSheet } = await import('@/components/workflows/checks/ViewCheckSheet');
                const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                if (retired) return retired;
                showQualifiedCheckSheet({
                    source: { kind: 'qualified', binding: resource.binding, machineId },
                    name: resource.name,
                    lifetime: accountLifetime,
                });
                return null;
            }
            if (resource.kind === 'artifact' && 'task' in resource) {
                const serverId = input.deviceScope?.serverId;
                if (!serverId) return unavailable('plugin_surface_resource_open_unavailable');
                router.push(reviewViewRoute(resource.artifactId, { serverId, task: resource.task }) as Href);
                return { status: 'opened' };
            }
            if (resource.kind === 'discussion') {
                if (resource.reportDraft) {
                    const { accountLifetime } = input;
                    if (!accountLifetime?.isCurrent() || accountLifetime.scope.serverId !== resource.serverId) {
                        return unavailable('plugin_surface_resource_open_unavailable');
                    }
                    const scope = accountLifetime.scope;
                    const draft = resource.reportDraft;
                    const task = PortableComposerAttachmentV1Schema.safeParse(draft.taskAttachment);
                    const entry = task.success ? readTriageEntryComposerAttachmentRefV1(task.data, scope.accountId) : null;
                    if (!task.success || entry === null || !isInternalTaskReferenceV1(entry)) {
                        return invalidPayload('plugin_surface_resource_payload_invalid');
                    }
                    const address = { kind: 'discussion', discussionId: resource.discussionId } as const;
                    const [{ seedDiscussionDraft }, { whenSyncRuntimeReady }] = await Promise.all([
                        import('@/components/discussions/useDiscussionDraft'), import('@/sync/sync'),
                    ]);
                    const { sync } = await whenSyncRuntimeReady();
                    const current = () => preflight(input, options, 'plugin_surface_resource_open_cancelled') === null;
                    const hydrated = await sync.prepareSessionDraftSurface(accountLifetime, [address], { demand: 'held', isDemandCurrent: current });
                    const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                    if (retired) return retired;
                    if (!hydrated || !accountLifetime.isCurrent()) return unavailable('plugin_surface_resource_open_unavailable');
                    const state = storage.getState();
                    const cacheIsScoped = areServerAccountScopesEqual(state.profileScope, scope);
                    const titles = new Map(draft.artifactIds.map(id => [
                        id, cacheIsScoped ? readArtifactTitleProjection(state, scope, id) : undefined,
                    ] as const));
                    const unread = [...titles.keys()].filter(id => titles.get(id) === undefined);
                    if (unread.length > 0) {
                        try {
                            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                            const account = await captureLazyActionAccountContext(scope.serverId, options?.signal, undefined, scope);
                            try {
                                const opened = await account.readArtifactTitles(unread, options?.signal);
                                for (const [id, title] of opened) titles.set(id, title);
                            } finally { account.dispose(); }
                        } catch { /* The composer can still name the document with its untitled label. */ }
                        const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                        if (retired) return retired;
                        if (!accountLifetime.isCurrent()) return unavailable('plugin_surface_resource_open_unavailable');
                    }
                    let text = draft.text;
                    const mentions = draft.artifactIds.map(artifactId => {
                        const label = titles.get(artifactId)?.trim() || t('artifacts.untitled');
                        const { token, payload } = buildComposerEntityReferenceSelection('artifact', artifactId, label);
                        if (text) text += '\n';
                        const start = text.length;
                        text += token;
                        return { ...payload, tokenText: token, start, end: text.length };
                    });
                    seedDiscussionDraft({ scope, address, text, mentions, attachments: [task.data], appendTaskReport: true });
                }
                if (uncoverDiscussion(resource)) return null;
                router.push(buildDiscussionRouteHref({ target: {
                    kind: 'discussion', address: { serverId: resource.serverId }, discussionId: resource.discussionId,
                } }) as Href);
                return null;
            }
            const anchor = await readHostedResourceAnchor(parsed.anchor, options);
            if (resource.kind === 'expression_pack') {
                const { accountLifetime, mountSignal } = input;
                if (!accountLifetime?.isCurrent()) return unavailable('plugin_surface_resource_open_unavailable');
                if (!options?.activeHostedWebUi) return createPluginSurfaceHostApiError('inactive_surface');
                const listing = resolvePublicPackAssetStoreReference(resource, accountLifetime.scope.serverId);
                if (!listing) return unavailable('plugin_surface_resource_open_unavailable');
                const { showHostedPackListingCallout } = await import('@/components/expressions/PackListingCallout');
                const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                if (retired) return retired;
                await showHostedPackListingCallout({ listing, accountLifetime, mountSignal, anchor, signal: options.signal });
                return preflight(input, options, 'plugin_surface_resource_open_cancelled') ?? null;
            }
            if (resource.kind === 'artifact_shared_folder') {
                const scope = input.deviceScope;
                if (!scope) return unavailable('plugin_surface_resource_open_unavailable');
                const { showSharedFolderShareSheet } = await import('@/components/sharing/folders/showSharedFolderShareSheet');
                const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                if (retired) return retired;
                showSharedFolderShareSheet({ scope, folder: resource.folder });
                return null;
            }
            if (resource.kind === 'design_repo_work') {
                const scope = input.deviceScope;
                if (!scope) return unavailable('plugin_surface_resource_open_unavailable');
                const { showDesignRepoShareSheet } = await import('@/components/sharing/documents/showDocumentShareSheet');
                const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                if (retired) return retired;
                showDesignRepoShareSheet(scope, resource, anchor);
                return null;
            }
            if (resource.kind === 'artifact' && 'presentation' in resource && (resource.presentation === 'schedule' || resource.presentation === 'check')) {
                // Workflows and checks belong to the active Account; a View of another one would not be there to read.
                if (!input.deviceScope || !areServerAccountScopesEqual(input.deviceScope, getActiveServerAccountScope())) {
                    return unavailable('plugin_surface_resource_open_unavailable');
                }
                if (resource.presentation === 'schedule') {
                    router.push(createDataViewScheduleRoute(resource));
                    return null;
                }
                const { showViewCheckSheet } = await import('@/components/workflows/checks/ViewCheckSheet');
                const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                if (retired) return retired;
                showViewCheckSheet({ artifactId: resource.artifactId, name: resource.name });
                return null;
            }
            if (resource.kind === 'artifact' && 'presentation' in resource && resource.presentation === 'share') {
                const scope = input.deviceScope;
                if (!scope || !input.executeAction) return unavailable('plugin_surface_resource_open_unavailable');
                const { artifactId, projectSourceId } = resource;
                const result = await input.executeAction({ ...request, method: 'executeAction',
                    payload: { action: 'artifact.get', input: { artifactId, ...(projectSourceId ? { projectSourceId } : {}) } } }, options);
                if (readPluginSurfaceHostApiErrorPayload(result)) return result;
                const artifact = ArtifactDocumentV1Schema.safeParse(
                    result && typeof result === 'object' && 'artifact' in result ? result.artifact : undefined);
                if (!artifact.success || artifact.data.artifactId !== artifactId || artifact.data.availability?.kind === 'locked') {
                    return unavailable('plugin_surface_resource_open_unavailable');
                }
                const { showDocumentShareSheet } = await import('@/components/sharing/documents/showDocumentShareSheet');
                const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                if (retired) return retired;
                const { kind, title, reviewQuestion } = artifact.data.header;
                const projectKey = artifact.data.provenance?.projectKey;
                const photoCount = 'photoCount' in resource ? resource.photoCount : undefined;
                showDocumentShareSheet({
                    artifactId, scope, kind: typeof kind === 'string' ? kind : null,
                    name: typeof title === 'string' && title ? title : t('artifacts.untitled'),
                    linkPath: artifactResourceRoute(resource),
                    revision: artifact.data.revision,
                    ...(kind === DESIGN_WORK_ARTIFACT_KIND_V1 && photoCount !== undefined ? { designAlbum: {
                        photoCount, ...(typeof reviewQuestion === 'string' ? { reviewQuestion } : {}),
                    } } : {}),
                    ...(projectSourceId ? { projectSourceId } : {}),
                    ...(artifact.data.access === 'owner' && projectKey ? { projectKey } : {}),
                    ...(anchor ? { anchor } : {}),
                });
                return null;
            }
            if (resource.kind === 'session_board_item') {
                const { sessionId } = input.surfaceContext;
                const { readSessionPresentationAdapterAtAddress } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
                const retired = preflight(input, options, 'plugin_surface_resource_open_cancelled');
                if (retired) return retired;
                const presentation = sessionId && input.deviceScope
                    ? readSessionPresentationAdapterAtAddress({ serverId: input.deviceScope.serverId, sessionId }) : null;
                const status = presentation?.apply({ kind: 'board.item.reveal', widgetId: resource.itemId }).status;
                return status === 'applied' || status === 'unchanged'
                    ? null : unavailable('plugin_surface_resource_open_unavailable');
            }
            if (resource.kind === 'workspace_file') {
                if (!input.executeAction) return unavailable('plugin_surface_resource_open_unavailable');
                return input.executeAction({ ...request, method: 'executeAction',
                    payload: { action: 'workspace.tabs.open', input: { resource } } }, options);
            }
            let failure: PluginUiJsonValueV1 = unavailable('plugin_surface_resource_open_unavailable');
            const opened = await requestOpenResource(resource, {
                ...input.resourceContext,
                serverId: input.deviceScope?.serverId,
                accountScope: input.deviceScope,
                openExternal: async url => {
                    if (!input.executeAction) return false;
                    const result = await input.executeAction({ ...request, method: 'executeAction',
                        payload: { action: 'links.openExternal', input: { url } } }, options);
                    failure = result;
                    return result !== null && typeof result === 'object' && !Array.isArray(result)
                        && 'status' in result && result.status === 'opened';
                },
            });
            return opened ? null : failure;
        },
        diagnostic: (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): PluginUiJsonValueV1 => {
            const refusal = preflight(input, options, 'plugin_surface_diagnostic_cancelled');
            if (refusal) return refusal;
            const parsed = PluginUiHostApiDiagnosticV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_surface_diagnostic_payload_invalid');
            return logPluginSurfaceDiagnostic(input.surfaceContext, parsed.data)
                ? null
                : unavailable('plugin_surface_diagnostic_unavailable');
        },
        readClipboard: async (
            _request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): Promise<PluginUiJsonValueV1> => {
            const refusal = preflight(input, options, 'plugin_surface_clipboard_read_cancelled');
            if (refusal) return refusal;
            const value = await getClipboardStringSafe();
            const afterRead = preflight(input, options, 'plugin_surface_clipboard_read_cancelled');
            if (afterRead) return afterRead;
            return value === null
                ? unavailable('plugin_surface_clipboard_unavailable')
                : { value };
        },
        writeClipboard: async (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): Promise<PluginUiJsonValueV1> => {
            const parsed = PluginUiHostApiWriteClipboardRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_surface_clipboard_write_payload_invalid');
            const refusal = preflight(input, options, 'plugin_surface_clipboard_write_cancelled');
            if (refusal) return refusal;
            // A successful platform write is already an outward effect; do not
            // rewrite it as stale/cancelled after settlement and invite a retry.
            let failure: PluginUiJsonValueV1 = unavailable('plugin_surface_clipboard_unavailable');
            const copied = await writeClipboardStringFromUi(parsed.data.value, async (action, actionInput) => {
                if (!input.executeAction) return { ok: false, errorCode: 'clipboard_unavailable', error: 'clipboard_unavailable' };
                const result = await input.executeAction({ ...request, method: 'executeAction',
                    payload: { action, input: actionInput } }, options);
                if (result !== null && typeof result === 'object' && !Array.isArray(result)
                    && 'status' in result && result.status === 'copied') return { ok: true, result };
                failure = result ?? unavailable('plugin_surface_clipboard_unavailable');
                return { ok: false, errorCode: 'clipboard_unavailable', error: 'clipboard_unavailable' };
            });
            return copied.ok ? null : failure;
        },
        ...(canCopyImageFromUi() ? { writeClipboardImage: async (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): Promise<PluginUiJsonValueV1> => {
            const parsed = PluginUiHostApiWriteClipboardImageRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_surface_clipboard_write_payload_invalid');
            const refusal = preflight(input, options, 'plugin_surface_clipboard_write_cancelled');
            if (refusal) return refusal;
            return await setClipboardImageSafe(parsed.data.pngBase64) ? null : unavailable('plugin_surface_clipboard_unavailable');
        } } : {}),
        openExternalLink: async (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): Promise<PluginUiJsonValueV1> => {
            const parsed = PluginUiHostApiOpenExternalLinkRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_surface_external_link_payload_invalid');
            const refusal = preflight(input, options, 'plugin_surface_external_link_cancelled');
            if (refusal) return refusal;
            // The surface's own waiting approval is a page of this App.
            if (isApprovalHref(parsed.data.url)) {
                router.push(parsed.data.url);
                return null;
            }
            if (!input.executeAction) return unavailable('plugin_surface_external_link_unavailable');
            const result = await input.executeAction({ ...request, method: 'executeAction',
                payload: { action: 'links.openExternal', input: { url: parsed.data.url } } }, options);
            return result !== null && typeof result === 'object' && !Array.isArray(result)
                && 'status' in result && result.status === 'opened' ? null : result;
        },
    });
}
