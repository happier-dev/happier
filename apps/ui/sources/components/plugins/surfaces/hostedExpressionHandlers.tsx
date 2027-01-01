import * as React from 'react';
import { PluginUiBrowseMediaRequestV1Schema } from '@happier-dev/protocol/plugins/contributions/media-source';
import type { PluginUiExpressionPickV1 } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenExpressionPickerRequestV1Schema, PluginUiQuickReactionsRequestV1Schema, PluginUiResolveExpressionRequestV1Schema, PluginUiSuggestExpressionsRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { DiscussionReactionMutationInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';

import { findActiveWord } from '@/components/autocomplete/findActiveWord';
import { parseComposerSuggestionQuery } from '@/components/autocomplete/composerSuggestionGrammar';
import { EXPRESSION_SHORTCODE_RESULT_LIMIT, readExpressionShortcodeSuggestions } from '@/components/expressions/readExpressionShortcodeSuggestions';

import { readDiscussionAssetMembers } from '@/components/discussions/readDiscussionAssetMember';
import { ExpressionPicker } from '@/components/expressions/ExpressionPicker';
import { DISCUSSION_QUICK_REACTIONS } from '@happier-dev/protocol/expressions/quickReactionsV1';
import { projectQuickReactions } from '@/components/expressions/expressionCatalog';
import { readExpressionRecents, recordExpressionRecent } from '@/components/expressions/expressionRecents';
import { readInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';
import type { ComposeExpressionChoice, ExpressionAttachmentDelivery } from '@/components/expressions/expressionChoice';
import { browseMediaSources } from '@/components/plugins/mediaSources/browseMediaSources';
import { requiresExternalGifConsent, resolveLinkedGif, type PluginMediaSourceHostContext } from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import { resolvePublicPackAssetStoreReference } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { encodeBase64 } from '@/encryption/base64';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { createPluginSurfaceHostApiError, type PluginSurfaceHostApiHandlers } from './createPluginSurfaceHostApi';
import { resolvePluginDiscussionRepository } from './pluginDiscussionHostRead';

function HostedExpressionPicker(props: CustomModalInjectedProps & Readonly<{
    mode: 'compose' | 'react' | undefined;
    onPick(choice: PluginUiExpressionPickV1): void;
    accountLifetime: ServerAccountScopeLifetime;
}>) {
    const onClose = () => { props.onPick(null); props.onClose(); };
    const onPick = (choice: ComposeExpressionChoice, delivery: ExpressionAttachmentDelivery = 'draft') => {
        props.onPick(props.mode === 'compose' ? { kind: 'compose', choice, delivery } : choice);
        props.onClose();
    };
    const pickerProps = { accountLifetime: props.accountLifetime, onClose, onPick };
    return props.mode === 'react' ? <ExpressionPicker mode="react" {...pickerProps} />
        : <ExpressionPicker mode="compose" {...pickerProps} />;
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
                component: HostedExpressionPicker, props: { mode: parsed.data?.mode, onPick: finish, accountLifetime },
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
    const quickReactions: PluginSurfaceHostApiHandlers['quickReactions'] = async (request, options) => {
        if (!canRespond() || !options?.activeHostedWebUi || options.signal?.aborted) {
            return createPluginSurfaceHostApiError('inactive_surface');
        }
        const parsed = PluginUiQuickReactionsRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
        if (parsed.data.op === 'record') {
            recordExpressionRecent(accountLifetime.scope, parsed.data.reaction);
            return null;
        }
        const recents = readExpressionRecents(accountLifetime.scope);
        const packIds = recents.flatMap(recent => recent.kind === 'pack_asset' ? [recent.packId] : []);
        const packs = await readInstalledAssetPacks(options.signal, undefined, packIds, accountLifetime, 'emoji');
        if (!canRespond() || options.signal?.aborted) return createPluginSurfaceHostApiError('inactive_surface');
        return projectNativeJsonValueForTransport(
            projectQuickReactions(recents, packs, DISCUSSION_QUICK_REACTIONS).map(([, choice]) => choice.reaction),
        );
    };
    const suggestExpressions: PluginSurfaceHostApiHandlers['suggestExpressions'] = async (request, options) => {
        const parsed = PluginUiSuggestExpressionsRequestV1Schema.safeParse(request.payload);
        if (!parsed.success || parsed.data.selection.end > parsed.data.text.length || parsed.data.selection.start > parsed.data.selection.end) {
            return createPluginSurfaceHostApiError('invalid_payload');
        }
        if (!canRespond() || !options?.activeHostedWebUi || options.signal?.aborted) return createPluginSurfaceHostApiError('inactive_surface');
        const { text, selection, includeItemType } = parsed.data;
        const word = findActiveWord(text, selection, ['expression']);
        if (!word) return { rows: [] };
        const query = parseComposerSuggestionQuery(word.activeWord);
        if (!query) return { rows: [] };
        const rows = await readExpressionShortcodeSuggestions(
            query.query, EXPRESSION_SHORTCODE_RESULT_LIMIT, options.signal, undefined, accountLifetime,
        );
        if (!canRespond() || options.signal?.aborted) return createPluginSurfaceHostApiError('inactive_surface');
        return { rows: rows.map(row => ({
            key: row.key,
            label: row.label ?? row.text,
            choice: row.expressionRef ?? { kind: 'unicode', emoji: row.text },
            ...(includeItemType && row.expressionItemType ? { expressionItemType: row.expressionItemType } : {}),
            replacement: { start: word.offset, end: word.endOffset, text: row.expressionRef ? '' : row.text },
        })) };
    };
    const resolveExpression: PluginSurfaceHostApiHandlers['resolveExpression'] = async (request, options) => {
        if (!canRespond() || options?.signal?.aborted) return { kind: 'unavailable' };
        const parsed = PluginUiResolveExpressionRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload', ['invalid_expression_reference']);
        const { expression, consent = false, includePackAction } = parsed.data;
        const { scope } = accountLifetime;
        if (expression.kind === 'pack_asset') {
            const [member] = await readDiscussionAssetMembers(scope, [expression], options?.signal);
            if (!canRespond() || options?.signal?.aborted) return { kind: 'unavailable' };
            const opensPack = includePackAction && resolvePublicPackAssetStoreReference(expression, scope.serverId) !== null;
            return member
                ? { kind: 'pack_asset', mediaType: member.mediaType, contentBase64: encodeBase64(member.bytes),
                    ...(opensPack ? { canOpenPack: true as const } : {}) }
                : { kind: 'unavailable', ...(opensPack ? { canOpenPack: true as const } : {}) };
        }
        const media = readMediaContext();
        if (!areServerAccountScopesEqual(media.accountLifetime?.scope, scope)) return { kind: 'unavailable' };
        const state = getStorage().getState();
        const settings = readAccountSettingsForScope({
            scope, focusedScope: state.settingsScope, focusedSettings: state.settings,
            requireAccepted: true, focusedSettingsVersion: state.settingsVersion,
        });
        const askBeforeLoadingExternalGifs = requiresExternalGifConsent(settings?.askBeforeLoadingExternalGifs);
        const result = await resolveLinkedGif(media, expression,
            { askBeforeLoadingExternalGifs, consent }, options?.signal);
        if (!canRespond() || options?.signal?.aborted) return { kind: 'unavailable' };
        return result.kind === 'linked' ? { kind: 'linked_gif', url: result.url, alt: result.label, attribution: result.attribution }
            : { kind: result.kind };
    };
    const mutateDiscussionReaction: PluginSurfaceHostApiHandlers['mutateDiscussionReaction'] = async (request, options) => {
        if (!options?.activeHostedWebUi) return createPluginSurfaceHostApiError('inactive_surface');
        const parsed = DiscussionReactionMutationInputV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
        const repository = await resolvePluginDiscussionRepository(accountLifetime);
        if (!canRespond() || options.signal?.aborted) return createPluginSurfaceHostApiError('inactive_surface');
        const { discussionId, messageId, change } = parsed.data;
        const outcome = await repository.mutateReaction(discussionId, messageId, change, options.signal);
        if (outcome.kind === 'failed') return createPluginSurfaceHostApiError(outcome.errorCode, [], undefined, {
            requestId: outcome.requestId, failureCause: outcome.failureCause,
        });
        if (outcome.kind === 'approval_request_created') return createPluginSurfaceHostApiError('present_user_required');
        return projectNativeJsonValueForTransport({ ok: true, reactions: outcome.value });
    };
    return { handlers: {
        openExpressionPicker, browseMedia, suggestExpressions, resolveExpression, mutateDiscussionReaction, quickReactions,
    }, dispose: () => closePicker?.() };
}
