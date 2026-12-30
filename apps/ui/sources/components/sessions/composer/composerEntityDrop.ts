import { ComposerOperationV1Schema, type ComposerOperationV1, type ComposerSnapshotV1 } from '@happier-dev/protocol/plugins/ui/composer';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { validatePluginDragSourceReferenceV1 } from '@happier-dev/protocol/plugins/contributions/entityDragDrop';
import { readComposerReferenceMentionV1 } from '@happier-dev/protocol/runtime/input/composerReferenceProviderV1';
import type { PluginContributionClientPlatform } from '@happier-dev/protocol/plugins/contributions/catalog';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { EntityDragItemV1, EntityDragScopeV1, EntityDropAdmissionV1, EntityDropPreviewV1 } from '@happier-dev/protocol/plugins/ui';
import { entityDragScopesEqualV1 } from '@happier-dev/protocol/plugins/ui';
import { composerRefsV1Equal } from '@happier-dev/protocol/plugins/ui/composerRef';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { listCurrentComposerReferences, type ComposerReferenceSearchHost } from '@/components/autocomplete/composerSuggestionKinds';
import type { ComposerSessionSuggestionItem } from '@/sync/domains/input/suggestionSession';
import type { FileSuggestionScope } from '@/sync/domains/input/suggestionFile';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { resolveWorkspaceRefByAddress, resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { buildComposerEntityReferenceSelection, buildComposerFileReferenceSelection, buildComposerSessionReferenceSelection, buildComposerWorkflowReferenceSelection, buildComposerWidgetReferenceSelection, buildContributedComposerReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';
import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { widgetEntitySourceRef } from '@/components/ui/treeDragDrop/widgetLayoutEntityDrop';
import { isAbsoluteLocalPath, normalizeLocalPathForComparison, resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { resolvePluginUiClientDragSourceRegistration, type PluginUiClientExecutableRegistrationReader } from '@/components/plugins/reactNative/clientExecutableContributions';
import type { ComposerPresentationAttachmentComposition } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { planComposerReferenceInsertion } from './composerReferenceInsertion';

export type ComposerEntityDropContext = Readonly<{
    scope: EntityDragScopeV1;
    ref: ComposerRefV1;
    snapshot: ComposerSnapshotV1 | null;
    sessions: readonly ComposerSessionSuggestionItem[];
    workspace: FileSuggestionScope | null;
    readWorkspaceRefs?: () => readonly WorkspaceRefV1[];
    referenceHost?: ComposerReferenceSearchHost | null;
    attachmentComposition?: ComposerPresentationAttachmentComposition | null;
    platform?: PluginContributionClientPlatform;
    dragSourceReader?: PluginUiClientExecutableRegistrationReader;
    dragSources?: PluginUiProjectionModel['dragSourcesById'];
    /** Account-scoped currency check when composerAttachments resolve without a daemon referenceHost (e.g. Discussions). */
    isDragSourcesCurrent?: () => boolean;
    resolveDestinationFile?: (href: string) => Extract<EntityDragItemV1, { kind: 'repository-file' }> | null;
    resolveWorkspaceTab?: (tabId: string) => Readonly<{ item: EntityDragItemV1; label?: string }> | null;
    preview: EntityDropPreviewV1;
    at?: Parameters<typeof planComposerReferenceInsertion>[0]['at'];
    itemLabel?: string;
    reason: (code: string) => string;
}>;

/** Attach and drag/drop insert the same typed reference, preserving the draft. */
export function buildFileReferenceOperation(path: string, snapshot: ComposerSnapshotV1,
    at: Parameters<typeof planComposerReferenceInsertion>[0]['at'] = { kind: 'caret' }): ComposerOperationV1[] {
    const folder = path.endsWith('/');
    const basename = (folder ? path.slice(0, -1) : path).split('/').at(-1) ?? path;
    const selection = buildComposerFileReferenceSelection(path, basename + (folder ? '/' : ''));
    if (!selection.payload) {
        return planComposerReferenceInsertion({ snapshot, reference: { plainText: selection.token }, at });
    }
    return planComposerReferenceInsertion({ snapshot, reference: { ...selection.payload, payload: selection.payload }, at });
}

function readDestinationServerId(href: string): string | null | undefined {
    try { return new URL(href, 'https://happier.invalid').searchParams.get('serverId'); }
    catch { return undefined; }
}

/** A Board, Discussion or Artifact/Review page carried as a destination names its entity through the route owner. */
function readMentionableDestination(href: string, scope: EntityDragScopeV1): Readonly<{ kind: 'board' | 'discussion' | 'artifact'; id: string }> | null {
    const route = matchWorkspaceDestinationRoute(href);
    const kind = route?.routeKey === 'boards/[boardId]' ? 'board' as const
        : route?.routeKey === 'discussions/[discussionId]' ? 'discussion' as const
        : route?.routeKey === 'artifacts/[id]' || route?.routeKey === 'reviews/[id]' ? 'artifact' as const : null;
    const id = kind === 'board' ? route?.params.boardId
        : kind === 'discussion' ? route?.params.discussionId
        : kind === 'artifact' ? route?.params.id : undefined;
    if (!kind || !id) return null;
    const serverId = readDestinationServerId(href);
    if (serverId === undefined) return null;
    // A Discussion address always names its Home; a reference must never cross to another one.
    if (kind === 'discussion' ? !serverId || !areServerProfileIdentifiersEquivalent(serverId, scope.serverId)
        : serverId !== null && !areServerProfileIdentifiersEquivalent(serverId, scope.serverId)) return null;
    return { kind, id };
}

/** A Workflow or Session route carried as a destination delegates to the canonical entity admission branch. */
function readDelegatedDestinationItem(href: string, scope: EntityDragScopeV1): EntityDragItemV1 | null {
    const route = matchWorkspaceDestinationRoute(href);
    if (!route) return null;
    const serverId = readDestinationServerId(href);
    if (serverId === undefined) return null;
    if (serverId !== null && !areServerProfileIdentifiersEquivalent(serverId, scope.serverId)) return null;
    if (route.routeKey === 'workflows/[id]' && route.params.id) {
        return { kind: 'workflow', scope, workflowId: route.params.id };
    }
    if (route.routeKey === 'session/[id]' && route.params.id) {
        return { kind: 'session', scope, address: { serverId: scope.serverId, sessionId: route.params.id } };
    }
    return null;
}

export function resolveComposerEntityDrop(item: EntityDragItemV1, context: ComposerEntityDropContext): EntityDropAdmissionV1 {
    const refuse = (code: string): EntityDropAdmissionV1 => ({ status: 'refused',
        reason: { code, message: context.reason(code) }, preview: context.preview });
    if (!entityDragScopesEqualV1(item.scope, context.scope)) return refuse('scopeMismatch');
    const snapshot = context.snapshot;
    if (!snapshot || !composerRefsV1Equal(snapshot.ref, context.ref)) return refuse('composerUnavailable');
    if (!snapshot.state.editable || snapshot.state.inputLock?.mode === 'editAndSubmit') return refuse('notEditable');
    if (item.kind === 'workspace-tab') {
        const resolved = context.resolveWorkspaceTab?.(item.tabId);
        if (!resolved || resolved.item.kind === 'workspace-tab') return refuse('referenceUnavailable');
        return resolveComposerEntityDrop(resolved.item, {
            ...context,
            itemLabel: resolved.label ?? context.itemLabel,
        });
    }
    if (item.kind === 'plugin') {
        const host = context.referenceHost;
        const hostCurrent = Boolean(host && host.serverId === context.scope.serverId && host.isCurrent());
        const accountSourcesCurrent = Boolean(context.dragSources && context.isDragSourcesCurrent?.());
        if (!hostCurrent && !accountSourcesCurrent) return refuse('referenceUnavailable');
        const platform = context.platform ?? resolvePluginUiClientExecutablePlatform();
        const sources = context.dragSources ?? host?.pluginUiProjection.dragSourcesById;
        const source = sources?.[buildQualifiedPluginContributionKey(item.contribution)];
        const localId = source?.definition.composerAttachment;
        if (source && localId) {
            if (!snapshot.capabilities.attachments) return refuse('referenceUnavailable');
            const identity = { pluginId: source.pluginId, localId };
            const attachment = context.attachmentComposition?.composerAttachmentsById[buildQualifiedPluginContributionKey(identity)];
            const registrationInput = { source, platform, reader: context.dragSourceReader };
            const registration = resolvePluginUiClientDragSourceRegistration(registrationInput);
            if (!attachment || attachment.occurrenceId !== source.occurrenceId || attachment.identity.pluginId !== identity.pluginId
                || attachment.identity.localId !== identity.localId || !registration?.runtime.toComposerAttachment) return refuse('referenceUnavailable');
            try {
                if (!validatePluginDragSourceReferenceV1(source.definition, item.reference)) return refuse('referenceUnavailable');
                const value = registration.runtime.toComposerAttachment(item.reference);
                const at = context.at ?? { kind: 'caret' };
                const mentionAt = at.kind === 'offset' ? { start: at.offset, end: at.offset }
                    : at.kind === 'activeWord' ? at.range
                    : snapshot.selection ?? { start: snapshot.text.length, end: snapshot.text.length };
                const operation = ComposerOperationV1Schema.safeParse({ kind: 'attachment.add', attachmentLocalId: localId, value, mentionAt });
                const stillCurrent = hostCurrent ? host!.isCurrent() : context.isDragSourcesCurrent?.() === true;
                if (!operation.success || operation.data.kind !== 'attachment.add' || !attachment.valueValidator?.(operation.data.value.value)
                    || !stillCurrent || resolvePluginUiClientDragSourceRegistration(registrationInput)?.registration !== registration.registration) return refuse('referenceUnavailable');
                return { status: 'allowed', effect: { actionId: 'composer.transaction.apply', input: {
                    scope: context.scope, ref: context.ref, attachmentContributor: identity,
                    transaction: { expectedRevision: snapshot.revision, operations: [operation.data] },
                }, preview: context.preview } };
            } catch { return refuse('referenceUnavailable'); }
        }
        if (!hostCurrent) return refuse('referenceUnavailable');
    }
    if (!snapshot.capabilities.references) return refuse('referenceUnavailable');
    let entity: Readonly<{ kind: 'board' | 'discussion' | 'artifact'; id: string }> | null = null;
    if (item.kind === 'destination') {
        const file = context.resolveDestinationFile?.(item.href);
        if (file) return resolveComposerEntityDrop(file, context);
        const delegated = readDelegatedDestinationItem(item.href, context.scope);
        if (delegated) return resolveComposerEntityDrop(delegated, context);
        entity = readMentionableDestination(item.href, context.scope);
        if (!entity) return refuse('referenceUnavailable');
        // Like a Session, a Discussion isn't mentioned to itself.
        if (entity.kind === 'discussion' && context.ref.kind === 'discussion' && context.ref.discussionId === entity.id) return refuse('referenceUnavailable');
    } else if (item.kind === 'artifact') entity = { kind: 'artifact', id: item.artifactId };

    let operations: ComposerOperationV1[];
    if (entity) {
        const selection = buildComposerEntityReferenceSelection(entity.kind, entity.id, context.itemLabel ?? entity.id);
        operations = planComposerReferenceInsertion({ snapshot,
            reference: { ...selection.payload, payload: selection.payload }, at: context.at ?? { kind: 'caret' } });
    } else if (item.kind === 'session') {
        if (item.address.serverId !== context.scope.serverId) return refuse('scopeMismatch');
        const candidate = context.sessions.find(candidate => candidate.id === item.address.sessionId && candidate.serverId === item.address.serverId);
        if (!candidate) return refuse('referenceUnavailable');
        const selection = buildComposerSessionReferenceSelection(candidate);
        operations = planComposerReferenceInsertion({ snapshot, reference: { label: selection.label, ref: selection.ref, kind: selection.payload.kind, payload: selection.payload }, at: context.at ?? { kind: 'caret' } });
    } else if (item.kind === 'workflow') {
        const selection = buildComposerWorkflowReferenceSelection(item.workflowId, context.itemLabel ?? item.workflowId);
        operations = planComposerReferenceInsertion({ snapshot,
            reference: { ...selection.payload, payload: selection.payload }, at: context.at ?? { kind: 'caret' } });
    } else if (item.kind === 'work-board-widget' || item.kind === 'widget-area-instance') {
        const identity = widgetEntitySourceRef(item);
        if (!identity) return refuse('referenceUnavailable');
        const selection = buildComposerWidgetReferenceSelection(identity, context.itemLabel ?? identity.instanceId);
        operations = planComposerReferenceInsertion({ snapshot,
            reference: { ...selection.payload, payload: selection.payload }, at: context.at ?? { kind: 'caret' } });
    } else if (item.kind === 'repository-file') {
        const workspace = context.workspace;
        if (!workspace || workspace.serverId !== item.scope.serverId || workspace.machineId !== item.machineId) return refuse('workspaceMismatch');
        // A controller and its guests can share absolute paths. Resolve the carried
        // checkout before deriving a reference relative to the composing workspace.
        if (item.workspaceId) {
            const source = resolveWorkspaceRefById(context.readWorkspaceRefs?.() ?? [], item.workspaceId, item.scope.serverId);
            if (source.kind !== 'resolved' || (workspace.workspace
                ? resolveWorkspaceRefByAddress([source.ref], workspace.workspace).kind !== 'resolved'
                : isManagedWorkspaceRefV2(source.ref))) return refuse('workspaceMismatch');
        } else if (workspace.workspace) return refuse('workspaceMismatch');
        const path = normalizeLocalPathForComparison(item.path, { preserveWhitespace: true });
        if (!path || !isAbsoluteLocalPath(path) || path.split('/').some(part => part === '..')) return refuse('workspaceMismatch');
        const relative = resolvePathRelativeToRoot({ path: item.path, root: workspace.rootPath, preservePathSpelling: true });
        if (!relative || relative === '.') return refuse('workspaceMismatch');
        operations = buildFileReferenceOperation(item.entryKind === 'directory' ? `${relative.replace(/\/$/, '')}/` : relative, snapshot, context.at);
    } else if (item.kind === 'plugin') {
        const host = context.referenceHost;
        if (!host || host.serverId !== context.scope.serverId || !host.isCurrent()) return refuse('referenceUnavailable');
        // The source's schema admits its reference. Only the incumbent MentionRef
        // provider identity is interpreted here; arbitrary data and carried Actions refuse.
        if (item.reference === null || typeof item.reference !== 'object' || Array.isArray(item.reference)) return refuse('referenceUnavailable');
        const reference = readComposerReferenceMentionV1({ ...item.reference, token: '@' });
        if (!reference || reference.reference.pluginId !== item.contribution.pluginId) return refuse('referenceUnavailable');
        const current = listCurrentComposerReferences(host.projection).find(current => (
            current.reference.pluginId === reference.reference.pluginId && current.reference.localId === reference.reference.localId
        ));
        const trigger = current?.presentation.kind === 'composerReference' ? current.presentation.triggers[0] : undefined;
        if (!trigger || !reference.label) return refuse('referenceUnavailable');
        const selection = buildContributedComposerReferenceSelection({ reference: reference.reference,
            candidate: { id: reference.candidateId, label: reference.label }, trigger });
        if (!selection) return refuse('referenceUnavailable');
        operations = planComposerReferenceInsertion({ snapshot, reference: { label: selection.label, ref: selection.ref, kind: selection.payload.kind, payload: selection.payload }, at: context.at ?? { kind: 'caret' } });
    } else return refuse('referenceUnavailable');

    return { status: 'allowed', effect: { actionId: 'composer.transaction.apply', input: {
        scope: context.scope, ref: context.ref, transaction: { expectedRevision: snapshot.revision, operations },
    }, preview: context.preview } };
}
