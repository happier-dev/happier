import * as React from 'react';
import { PluginUiBrowseMediaRequestV1Schema } from '@happier-dev/protocol/plugins/contributions/media-source';
import type { PluginUiExpressionPickV1 } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenExpressionPickerRequestV1Schema, PluginUiResolveExpressionRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { DiscussionReactionMutationInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';

import { readDiscussionAssetMembers } from '@/components/discussions/readDiscussionAssetMember';
import { ExpressionPicker, ExpressionPickerView } from '@/components/expressions/ExpressionPicker';
import { browseMediaSources } from '@/components/plugins/mediaSources/browseMediaSources';
import { resolveLinkedGif, type PluginMediaSourceHostContext } from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import { encodeBase64 } from '@/encryption/base64';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { getStorage } from '@/sync/domains/state/storageStore';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { createPluginSurfaceHostApiError, type PluginSurfaceHostApiHandlers } from './createPluginSurfaceHostApi';

function HostedExpressionPicker(props: CustomModalInjectedProps & Readonly<{
    mode: 'compose' | 'react';
    onPick(choice: PluginUiExpressionPickV1): void;
    scope: ServerAccountScope;
}>) {
    const presentScope = useAccountSettingsScope();
    const onClose = () => { props.onPick(null); props.onClose(); };
    const onPick = (choice: Exclude<PluginUiExpressionPickV1, null>) => {
        props.onPick(choice);
        props.onClose();
    };
    if (!areServerAccountScopesEqual(presentScope, props.scope)) {
        // The installed inventory belongs to the active Account. Another mount can still pick offline emoji.
        const viewProps = { gifSource: null, askBeforeLoadingExternalGifs: true, onAlwaysLoadGifs: onClose,
            onManagePacks: onClose, recentsScope: null, onPick, onClose };
        return props.mode === 'react' ? <ExpressionPickerView mode="react" {...viewProps} />
            : <ExpressionPickerView mode="compose" attachments={false} {...viewProps} />;
    }
    return props.mode === 'react' ? <ExpressionPicker mode="react" onClose={onClose} onPick={onPick} />
        : <ExpressionPicker mode="compose" onClose={onClose} onPick={onPick} />;
}

export function createHostedExpressionHandlers(input: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    isCurrent: () => boolean;
    readMediaContext: () => PluginMediaSourceHostContext;
}>): Readonly<{ handlers: PluginSurfaceHostApiHandlers; dispose: () => void }> {
    const { accountLifetime, isCurrent, readMediaContext } = input;
    const canRespond = () => isCurrent() && accountLifetime.isCurrent();
    let closePicker: (() => void) | null = null;
    const openExpressionPicker: PluginSurfaceHostApiHandlers['openExpressionPicker'] = (request, options) => {
        const parsed = PluginUiOpenExpressionPickerRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
        if (!canRespond() || options?.signal?.aborted || closePicker) return null;
        if (!options?.activeHostedWebUi && !options?.activeMountedUi) {
            return createPluginSurfaceHostApiError('inactive_surface');
        }
        return new Promise<PluginUiExpressionPickV1>(resolve => {
            let id: string | undefined;
            const close = () => { finish(null); if (id) Modal.hide(id); };
            const finish = (choice: PluginUiExpressionPickV1) => {
                if (closePicker !== close) return;
                closePicker = null;
                options?.signal?.removeEventListener('abort', close);
                resolve(canRespond() ? choice : null);
            };
            closePicker = close;
            options?.signal?.addEventListener('abort', close, { once: true });
            id = Modal.show({
                component: HostedExpressionPicker, props: { mode: parsed.data?.mode ?? 'compose', onPick: finish, scope: accountLifetime.scope },
                chrome: { kind: 'card', title: t('agentInput.expressions.open'), testID: 'hosted-expression-picker' },
                onRequestClose: () => finish(null), onHostUnmount: () => finish(null),
            });
            if (!id) finish(null);
        });
    };
    const browseMedia: PluginSurfaceHostApiHandlers['browseMedia'] = async (request, options) => {
        const parsed = PluginUiBrowseMediaRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
        if (!canRespond()) return createPluginSurfaceHostApiError('inactive_surface');
        const result = await browseMediaSources(parsed.data, { accountLifetime, readMediaContext }, options?.signal);
        return canRespond() ? result : createPluginSurfaceHostApiError('inactive_surface');
    };
    const resolveExpression: PluginSurfaceHostApiHandlers['resolveExpression'] = async (request, options) => {
        if (!canRespond() || options?.signal?.aborted) return { kind: 'unavailable' };
        const parsed = PluginUiResolveExpressionRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload', ['invalid_expression_reference']);
        const { expression, consent = false } = parsed.data;
        const { scope } = accountLifetime;
        if (expression.kind === 'pack_asset') {
            const [member] = await readDiscussionAssetMembers(scope, [expression], options?.signal);
            return canRespond() && !options?.signal?.aborted && member ? { kind: 'pack_asset', mediaType: member.mediaType, contentBase64: encodeBase64(member.bytes) }
                : { kind: 'unavailable' };
        }
        const media = readMediaContext();
        if (!areServerAccountScopesEqual(media.accountLifetime?.scope, scope)) return { kind: 'unavailable' };
        const state = getStorage().getState();
        const settings = readAccountSettingsForScope({ scope, focusedScope: state.settingsScope, focusedSettings: state.settings });
        const result = await resolveLinkedGif(media, expression,
            { askBeforeLoadingExternalGifs: settings.askBeforeLoadingExternalGifs, consent }, options?.signal);
        if (!canRespond() || options?.signal?.aborted) return { kind: 'unavailable' };
        return result.kind === 'linked' ? { kind: 'linked_gif', url: result.url, alt: result.label, attribution: result.attribution }
            : { kind: result.kind };
    };
    const mutateDiscussionReaction: PluginSurfaceHostApiHandlers['mutateDiscussionReaction'] = async (request, options) => {
        if (!options?.activeHostedWebUi) return createPluginSurfaceHostApiError('inactive_surface');
        const parsed = DiscussionReactionMutationInputV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
        const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
        if (!canRespond() || options.signal?.aborted) return createPluginSurfaceHostApiError('inactive_surface');
        const { discussionId, messageId, change } = parsed.data;
        const outcome = await createDiscussionClient({ scope: accountLifetime.scope, availability: 'available' })
            .mutateReaction(discussionId, messageId, change, options.signal);
        if (outcome.kind === 'failed') return createPluginSurfaceHostApiError(outcome.errorCode, [], undefined, {
            requestId: outcome.requestId, failureCause: outcome.failureCause,
        });
        if (outcome.kind === 'approval_request_created') return createPluginSurfaceHostApiError('present_user_required');
        return projectNativeJsonValueForTransport({ ok: true, reactions: outcome.value });
    };
    return { handlers: {
        openExpressionPicker, browseMedia, resolveExpression, mutateDiscussionReaction,
    }, dispose: () => closePicker?.() };
}
