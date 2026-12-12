import * as React from 'react';
import { ScrollView, View } from 'react-native';
import {
    PluginUiBrowseMediaRequestV1Schema,
    PluginUiOpenMediaSourcePickerRequestV1Schema,
    UNSPLASH_MEDIA_SOURCE_ID_V1,
    type PluginUiMediaSourcePickWithLinkedImagesV1,
    type PluginUiUnsplashMediaSourcePickV1,
    type PluginMediaKindV1,
    type PluginMediaSourceSearchResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import type { PluginUiExpressionPickV1 } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiOpenExpressionPickerRequestV1Schema, PluginUiResolveExpressionRequestV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { DiscussionReactionMutationInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';

import { readDiscussionAssetMembers } from '@/components/discussions/readDiscussionAssetMember';
import { ExpressionPicker, ExpressionPickerView } from '@/components/expressions/ExpressionPicker';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text, TextInput } from '@/components/ui/text/Text';
import { browseMediaSources } from '@/components/plugins/mediaSources/browseMediaSources';
import { readHomeBuiltInMediaServicesEnabled, resolveLinkedGif, resolvePluginMediaSources, type PluginMediaSource, type PluginMediaSourceHostContext } from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import { encodeBase64 } from '@/encryption/base64';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { createUnsplashMediaClient } from '@/sync/api/mediaSources/unsplashMediaClient';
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

type PickerSource = Pick<PluginMediaSource, 'id' | 'providerName' | 'search'> & Readonly<{
    acquire(itemRef: string, signal?: AbortSignal): Promise<Awaited<ReturnType<PluginMediaSource['acquire']>>
        | Readonly<{ ok: true; result: PluginUiUnsplashMediaSourcePickV1['result'] }>>;
}>;
type SourceChoice = Readonly<{ kind: PluginMediaKindV1; source: PickerSource }>;

function createUnsplashPickerSource(lifetime: ServerAccountScopeLifetime): PickerSource {
    const client = createUnsplashMediaClient(lifetime);
    return {
        id: UNSPLASH_MEDIA_SOURCE_ID_V1, providerName: 'Unsplash',
        async search({ query, cursor }, signal) {
            if (!query.trim()) return { ok: true, result: { kind: 'results', items: [] } };
            const result = await client.search({ query, ...(cursor ? { cursor } : {}) }, signal);
            if (result.kind === 'refused') return { ok: true, result };
            return { ok: true, result: { kind: 'results',
                items: result.value.items.map(photo => ({ itemRef: photo.photoId, label: photo.label, previewUrl: photo.previewUrl })),
                ...(result.value.nextCursor ? { nextCursor: result.value.nextCursor } : {}),
            } };
        },
        async acquire(photoId, signal) {
            const result = await client.acquire(photoId, signal);
            return result.kind === 'refused' ? { ok: true, result }
                : { ok: true, result: { kind: 'linked_image', image: result.value } };
        },
    };
}
const mediaKindLabel = {
    icon: 'agentInput.expressions.mediaIcon',
    illustration: 'agentInput.expressions.mediaIllustration',
    photo: 'agentInput.expressions.mediaPhoto',
    sticker: 'agentInput.expressions.typeSticker',
    emoji: 'agentInput.expressions.typeEmoji',
    gif: 'agentInput.expressions.typeGif',
} as const satisfies Record<PluginMediaKindV1, string>;

type SearchPage = Extract<PluginMediaSourceSearchResultV1, { kind: 'results' }>;

function MediaSourceSearch(props: Readonly<{
    choice: SourceChoice;
    signal: AbortSignal;
    onPick(choice: PluginUiMediaSourcePickWithLinkedImagesV1): void;
}>) {
    const { source } = props.choice;
    const searchLifetime = React.useRef<AbortSignal>(props.signal);
    React.useEffect(() => {
        const lifetime = new AbortController();
        searchLifetime.current = AbortSignal.any([props.signal, lifetime.signal]);
        return () => lifetime.abort();
    }, [props.signal]);
    const [query, setQuery] = React.useState('');
    const [page, setPage] = React.useState<SearchPage>();
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string>();
    const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
        const signal = searchLifetime.current;
        setBusy(true);
        setError(undefined);
        try { await operation(signal); }
        catch { if (!signal.aborted) setError(t('common.error')); }
        finally { if (!signal.aborted) setBusy(false); }
    };
    const search = (cursor?: string) => {
        if (!cursor) setPage(undefined);
        void run(async signal => {
            const outcome = await source.search({ query, ...(cursor ? { cursor } : {}) }, signal);
            if (signal.aborted) return;
            if (!outcome.ok) { setError(outcome.message ?? outcome.reason); return; }
            const result = outcome.result;
            if (result.kind === 'refused') { setError(result.code); return; }
            setPage(previous => cursor && previous ? { ...result, items: [...previous.items, ...result.items] } : result);
        });
    };
    const acquire = (item: SearchPage['items'][number]) => void run(async signal => {
        const outcome = await source.acquire(item.itemRef, signal);
        if (signal.aborted) return;
        if (!outcome.ok) { setError(outcome.message ?? outcome.reason); return; }
        if (outcome.result.kind === 'refused') { setError(outcome.result.code); return; }
        const result = outcome.result;
        if (result.kind === 'linked_image') {
            props.onPick({ label: item.label, providerId: UNSPLASH_MEDIA_SOURCE_ID_V1, result });
        } else {
            props.onPick({ label: item.label, providerId: source.id, result });
        }
    });
    return <View>
        <TextInput value={query} editable={!busy} accessibilityLabel={t('common.search')}
            onChangeText={value => { setQuery(value); setPage(undefined); setError(undefined); }}
            onSubmitEditing={() => { if (!busy) search(); }} />
        <RoundButton size="small" title={t('common.search')} disabled={busy} loading={busy} onPress={() => search()} />
        {error ? <Text accessibilityLiveRegion="polite">{error}</Text> : null}
        {page && !page.items.length ? <Text>{t('common.noMatches')}</Text> : null}
        {page?.items.map(item => <RoundButton key={item.itemRef} size="small" title={item.label}
            disabled={busy} onPress={() => acquire(item)} />)}
        {page?.nextCursor ? <RoundButton size="small" title={t('common.loadMore')} disabled={busy}
            onPress={() => search(page.nextCursor)} /> : null}
    </View>;
}

function HostedMediaSourcePicker(props: CustomModalInjectedProps & Readonly<{
    sources: readonly SourceChoice[];
    signal: AbortSignal;
    onPick(choice: PluginUiMediaSourcePickWithLinkedImagesV1): void;
}>) {
    const [choice, setChoice] = React.useState<SourceChoice>();
    return <ScrollView keyboardShouldPersistTaps="handled">
        {props.sources.length === 0 ? <Text>{t('agentInput.expressions.mediaSourcesEmpty')}</Text> : null}
        <ItemGroup accessibilityRole="radiogroup" accessibilityLabel={t('agentInput.expressions.mediaSources')}>
            {props.sources.map(candidate => <Item key={JSON.stringify([candidate.kind, candidate.source.id])}
                title={candidate.source.providerName} subtitle={t(mediaKindLabel[candidate.kind])} accessibilityRole="radio" webRole="radio"
                selected={choice === candidate} showChevron={false} onPress={() => setChoice(candidate)} />)}
        </ItemGroup>
        {choice ? <MediaSourceSearch key={JSON.stringify([choice.kind, choice.source.id])} choice={choice}
            signal={props.signal} onPick={picked => { props.onPick(picked); props.onClose(); }} /> : null}
    </ScrollView>;
}

export function createHostedExpressionHandlers(input: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    isCurrent: () => boolean;
    readMediaContext: () => PluginMediaSourceHostContext;
}>): Readonly<{ handlers: PluginSurfaceHostApiHandlers; dispose: () => void }> {
    const { accountLifetime, isCurrent, readMediaContext } = input;
    const canRespond = () => isCurrent() && accountLifetime.isCurrent();
    let closePicker: (() => void) | null = null;
    const openPicker = <T,>(
        options: Parameters<NonNullable<PluginSurfaceHostApiHandlers['openExpressionPicker']>>[1],
        show: (finish: (choice: T | null) => void, signal: AbortSignal) => string | undefined,
    ) => {
        if (!canRespond() || options?.signal?.aborted || closePicker) return null;
        if (!options?.activeHostedWebUi && !options?.activeMountedUi) {
            return createPluginSurfaceHostApiError('inactive_surface');
        }
        return new Promise<T | null>(resolve => {
            const lifetime = new AbortController();
            let id: string | undefined;
            const close = () => { finish(null); if (id) Modal.hide(id); };
            const finish = (choice: T | null) => {
                if (closePicker !== close) return;
                closePicker = null;
                options?.signal?.removeEventListener('abort', close);
                lifetime.abort();
                resolve(canRespond() ? choice : null);
            };
            closePicker = close;
            options?.signal?.addEventListener('abort', close, { once: true });
            id = show(finish, lifetime.signal);
            if (!id) finish(null);
        });
    };
    const openExpressionPicker: PluginSurfaceHostApiHandlers['openExpressionPicker'] = (request, options) => {
        const parsed = PluginUiOpenExpressionPickerRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
        return openPicker<PluginUiExpressionPickV1>(options, finish => Modal.show({
            component: HostedExpressionPicker, props: { mode: parsed.data?.mode ?? 'compose', onPick: finish, scope: accountLifetime.scope },
            chrome: { kind: 'card', title: t('agentInput.expressions.open'), testID: 'hosted-expression-picker' },
            onRequestClose: () => finish(null), onHostUnmount: () => finish(null),
        }));
    };
    const createMediaSourcePickerHandler = (linkedImages: boolean): NonNullable<PluginSurfaceHostApiHandlers['openMediaSourcePicker']> => (request, options) => {
        const parsed = PluginUiOpenMediaSourcePickerRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
        return openPicker<PluginUiMediaSourcePickWithLinkedImagesV1>(options, (finish, signal) => {
            const media = readMediaContext();
            if (!areServerAccountScopesEqual(media.accountLifetime?.scope, accountLifetime.scope)) return;
            const sources: SourceChoice[] = parsed.data.kinds.flatMap(kind => resolvePluginMediaSources({ ...media, kind })
                .map(source => ({ kind, source })));
            if (linkedImages && parsed.data.kinds.includes('photo') && readHomeBuiltInMediaServicesEnabled(accountLifetime.scope.serverId)) {
                sources.unshift({ kind: 'photo', source: createUnsplashPickerSource(accountLifetime) });
            }
            return Modal.show({
                component: HostedMediaSourcePicker, props: { sources, signal, onPick: finish },
                chrome: { kind: 'card', title: t('agentInput.expressions.mediaSources'), testID: 'hosted-media-source-picker' },
                onRequestClose: () => finish(null), onHostUnmount: () => finish(null),
            });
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
        openExpressionPicker, openMediaSourcePicker: createMediaSourcePickerHandler(false),
        openMediaSourcePickerWithLinkedImages: createMediaSourcePickerHandler(true), browseMedia, resolveExpression, mutateDiscussionReaction,
    }, dispose: () => closePicker?.() };
}
