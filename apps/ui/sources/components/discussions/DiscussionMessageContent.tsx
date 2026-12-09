import * as React from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import {
    CommunityIndexSlugV1Schema,
    CommunityIndexVersionV1Schema,
    HAPPIER_COMMUNITY_SOURCE_ID,
    type RegistryAssetMessageReferenceV1,
} from '@happier-dev/protocol/registries';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import type { StoreListingReference } from '@/components/settings/plugins/model/storeListingSelection';
import { MarkdownView, type MarkdownInlineReferences } from '@/components/markdown/MarkdownView';
import { Text } from '@/components/ui/text/Text';
import { referenceChipFill } from '@/components/ui/referenceChip/referenceChipFill';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { LinkedGifView } from '@/components/expressions/LinkedGifView';
import { View } from 'react-native';

import { projectDiscussionMessageReferences } from './discussionTimelineProjection';
import type { DiscussionTaskSource } from './useDiscussionTaskSources';

/** Canonical Store listing reference for a public pack asset; private Artifact packs have no public Store listing. */
export function resolvePublicPackAssetStoreReference(
    reference: RegistryAssetMessageReferenceV1,
): Extract<StoreListingReference, { type: 'registryItem'; kind: 'asset' }> | null {
    if (ArtifactCreateIdV1Schema.safeParse(reference.packId).success) return null;
    const slug = CommunityIndexSlugV1Schema.safeParse(reference.packId);
    const version = CommunityIndexVersionV1Schema.safeParse(reference.version);
    if (!slug.success || slug.data !== reference.packId || !version.success || version.data !== reference.version) {
        return null;
    }
    return {
        type: 'registryItem',
        kind: 'asset',
        sourceId: HAPPIER_COMMUNITY_SOURCE_ID,
        itemId: slug.data,
        version: version.data,
    };
}

/** Discussion parts use the same inline reference presentation as the Session transcript. */
export function DiscussionMessageContent(props: Readonly<{
    message: Pick<DiscussionOpenedMessageV1, 'id' | 'content'>;
    serverId: string;
    accountLifetime?: ServerAccountScopeLifetime;
    resolveAccountLabel?: (accountId: string) => string | null;
    resolveSessionLabel?: (sessionId: string) => string | null;
    resolveTaskSource?: (entry: TriageEntryRefV1) => DiscussionTaskSource | null;
    onOpenTaskSource?: (entry: TriageEntryRefV1) => void;
    textStyle?: StyleProp<TextStyle>;
    /** A thread page renders bodies as a Session transcript does; a compact card keeps the default step. */
    profile?: 'transcript';
    /** The row draws the message's files below the body, so they are not repeated as trailing chips. */
    attachmentsBelow?: boolean;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const projection = React.useMemo(() => props.message.content
        ? projectDiscussionMessageReferences(props.message.content, {
            account: props.resolveAccountLabel, session: props.resolveSessionLabel,
            task: entry => props.resolveTaskSource?.(entry)?.title ?? null,
        }, undefined, props.attachmentsBelow ? 'omit' : 'append') : null,
        [props.attachmentsBelow, props.message.content, props.resolveAccountLabel, props.resolveSessionLabel, props.resolveTaskSource]);
    const ink = theme.colors.text.primary;
    const lifetime = props.accountLifetime;
    const [openedAssets, setOpenedAssets] = React.useState<Readonly<{
        projection: typeof projection;
        lifetime: ServerAccountScopeLifetime;
        thumbnails: ReadonlyMap<string, Readonly<{ uri: string }>>;
    }> | null>(null);
    React.useEffect(() => {
        if (!projection || !lifetime?.isCurrent()) return;
        const assets = [...projection.inline].flatMap(([ref, reference]) => reference.packAsset
            ? [{ ref, asset: reference.packAsset }] : []);
        if (!assets.length) return;
        const abort = new AbortController();
        const retire = lifetime.onRetire(() => {
            abort.abort();
            setOpenedAssets(null);
        });
        void import('./readDiscussionAssetMember').then(async ({ readDiscussionAssetMembers }) => {
            if (abort.signal.aborted) return;
            const members = await readDiscussionAssetMembers(lifetime.scope, assets.map(({ asset }) => asset), abort.signal);
            const thumbnails = assets.flatMap(({ ref }, index) => {
                const member = members[index];
                return member ? [[ref, { uri: `data:${member.mediaType};base64,${encodeBase64(member.bytes)}` }] as const] : [];
            });
            if (!abort.signal.aborted) {
                setOpenedAssets({ projection, lifetime, thumbnails: new Map(thumbnails) });
            }
        }).catch(() => { /* An unavailable image leaves its authored label in the body. */ });
        return () => { abort.abort(); retire.dispose(); };
    }, [lifetime, projection]);
    const inlineReferences = React.useMemo<MarkdownInlineReferences | undefined>(() => {
        if (!projection?.inline.size) return undefined;
        return {
            resolve: (ref, sourceToken) => {
                const reference = projection.inline.get(ref);
                if (reference?.packAsset) {
                    const thumbnail = openedAssets?.projection === projection && openedAssets.lifetime === lifetime
                        && reference.token === sourceToken ? openedAssets.thumbnails.get(ref) : undefined;
                    return thumbnail ? { label: reference.packAsset.label, thumbnail, foreground: ink, background: referenceChipFill(ink) } : null;
                }
                return reference ? {
                    label: reference.label, glyph: reference.glyph,
                    foreground: ink, background: referenceChipFill(ink),
                } : null;
            },
            onPress: (ref) => {
                const reference = projection.inline.get(ref);
                if (reference?.sessionId && props.resolveSessionLabel?.(reference.sessionId)) {
                    router.push(buildScopedSessionRouteHref({ serverId: props.serverId, sessionId: reference.sessionId }) as Href);
                } else if (reference?.entry) {
                    props.onOpenTaskSource?.(reference.entry);
                } else if (reference?.packAsset) {
                    const storeReference = resolvePublicPackAssetStoreReference(reference.packAsset);
                    if (storeReference) {
                        router.push(buildStoreListingRoute(storeReference) as Href);
                    }
                }
            },
        };
    }, [ink, lifetime, openedAssets, projection, props.onOpenTaskSource, props.resolveSessionLabel, props.serverId, router]);
    const testID = `session-discussion-message-content-${props.message.id}`;
    // Every message body is Markdown, with or without mentions: an Agent's answer keeps its emphasis and code blocks.
    if (!projection) return <Text testID={testID} selectable style={props.textStyle}>
        {t('session.collaboration.discussion.contentUnavailable')}
    </Text>;
    const body = <MarkdownView testID={testID} markdown={projection.text} textStyle={props.textStyle}
        selectable inlineReferences={inlineReferences} {...(props.profile ? { profile: props.profile } : {})} />;
    if (!projection.linkedGifs.length) return body;
    // A posted GIF stands under the words it came with, one frame each, resolved by the media-source owner.
    return <View style={{ gap: theme.space.s8 }}>
        {projection.text.trim() ? body : null}
        {projection.linkedGifs.map((expression, index) => (
            <LinkedGifView key={`${expression.providerId}:${expression.vendorId}:${index}`} expression={expression}
                testID={`${testID}-gif-${index}`} />
        ))}
    </View>;
}
