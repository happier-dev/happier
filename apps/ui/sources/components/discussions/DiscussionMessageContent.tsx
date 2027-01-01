import * as React from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { readDiscussionReturnedEditions, readDiscussionReturnedTask, readReturnedTaskEditionPart } from '@happier-dev/protocol/discussions/content';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { packAssetKey } from '@happier-dev/plugin-ui/presentation';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { resolvePublicPackAssetStoreReference, type PublicPackListing } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { MarkdownView, type MarkdownInlineReferences } from '@/components/markdown/MarkdownView';
import { Text } from '@/components/ui/text/Text';
import { referenceChipFill } from '@/components/ui/referenceChip/referenceChipFill';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { PackListingCallout } from '@/components/expressions/PackListingCallout';
import { ReturnedEdition } from '@/components/results/ReturnedEdition';
import { PostedExpressionList } from '@/components/expressions/PostedExpressionList';
import { useExactPackAssetUris } from '@/components/expressions/useExactPackAssetUris';
import { View } from 'react-native';

import { projectDiscussionMessageReferences } from './discussionTimelineProjection';
import type { DiscussionTaskSource } from './useDiscussionTaskSources';

/** Discussion parts use the same inline reference presentation as the Session transcript. */
export function DiscussionMessageContent(props: Readonly<{
    message: Pick<DiscussionOpenedMessageV1, 'id' | 'content'>
        & Partial<Pick<DiscussionOpenedMessageV1, 'producerV1'>>;
    serverId: string;
    accountLifetime?: ServerAccountScopeLifetime;
    resolveAccountLabel?: (accountId: string) => string | null;
    resolveSessionLabel?: (sessionId: string) => string | null;
    resolveTaskSource?: (entry: TriageEntryRefV1) => DiscussionTaskSource | null;
    onOpenTaskSource?: (entry: TriageEntryRefV1) => void;
    textStyle?: StyleProp<TextStyle>;
    /** A thread page renders bodies, posted stickers and GIFs as a Session transcript does; a compact card keeps the default step. */
    profile?: 'transcript';
    /** The row draws the message's files below the body, so they are not repeated as trailing chips. */
    attachmentsBelow?: boolean;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const returnedTask = React.useMemo(() => readDiscussionReturnedTask(props.message),
        [props.message.content, props.message.producerV1]);
    // A version returned to a Task stands under the sentence as its own row, not as a chip inside it.
    const returned = React.useMemo(() => readDiscussionReturnedEditions(props.message.content), [props.message.content]);
    const content = React.useMemo(() => {
        const authored = props.message.content;
        return !returned.length || !authored || !('parts' in authored) ? authored
            : { ...authored, parts: authored.parts.filter(part => !readReturnedTaskEditionPart(part)) };
    }, [props.message.content, returned]);
    const projection = React.useMemo(() => content
        ? projectDiscussionMessageReferences(content, {
            account: props.resolveAccountLabel, session: props.resolveSessionLabel,
            task: entry => entry === returnedTask?.entry ? returnedTask.title : props.resolveTaskSource?.(entry)?.title ?? null,
            omitTask: entry => entry === returnedTask?.entry && !props.resolveTaskSource?.(entry)?.href,
            ...(returnedTask ? { omitTextAt: 1 } : {}),
        }, undefined, props.attachmentsBelow ? 'omit' : 'append',
        props.profile === 'transcript' ? 'below' : 'label') : null,
        [props.attachmentsBelow, content, props.profile, props.resolveAccountLabel, props.resolveSessionLabel, props.resolveTaskSource, returnedTask]);
    const ink = theme.colors.text.primary;
    // A pressed public pack image in the text names its pack beside the body and offers Get pack (Plan E).
    const bodyRef = React.useRef<View>(null);
    const [packListing, setPackListing] = React.useState<PublicPackListing | null>(null);
    const closePackListing = React.useCallback(() => setPackListing(null), []);
    const packAssets = React.useMemo(() => projection
        ? [...projection.inline.values()].flatMap(reference => reference.packAsset ? [reference.packAsset] : [])
        : [], [projection]);
    const lifetime = props.accountLifetime;
    const openedAssets = useExactPackAssetUris(packAssets, lifetime);
    const testID = `session-discussion-message-content-${props.message.id}`;
    const expressions = React.useMemo(() => projection?.expressions.map((expression, index) => ({
        key: String(index), testID: `${testID}-expression-${index}`, expression,
    })) ?? [], [projection, testID]);
    const inlineReferences = React.useMemo<MarkdownInlineReferences | undefined>(() => {
        if (!projection?.inline.size) return undefined;
        return {
            resolve: (ref, sourceToken) => {
                const reference = projection.inline.get(ref);
                if (reference?.packAsset) {
                    const uri = reference.token === sourceToken ? openedAssets.get(packAssetKey(reference.packAsset)) : undefined;
                    return uri ? { label: reference.packAsset.label, thumbnail: { uri }, foreground: ink, background: referenceChipFill(ink) } : null;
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
                    const storeReference = resolvePublicPackAssetStoreReference(reference.packAsset, lifetime?.scope.serverId);
                    if (storeReference) setPackListing(storeReference);
                }
            },
        };
    }, [ink, lifetime, openedAssets, projection, props.onOpenTaskSource, props.resolveSessionLabel, props.serverId, router]);
    // Every message body is Markdown, with or without mentions: an Agent's answer keeps its emphasis and code blocks.
    if (!projection) return <Text testID={testID} selectable style={props.textStyle}>
        {t('session.collaboration.discussion.contentUnavailable')}
    </Text>;
    const markdown = <MarkdownView testID={testID} markdown={projection.text} textStyle={props.textStyle}
        selectable inlineReferences={inlineReferences} {...(props.profile ? { profile: props.profile } : {})} />;
    // Only a body that carries a pack image gets the anchor its Get pack callout hangs from.
    const body = packAssets.length > 0 ? <View ref={bodyRef} collapsable={false}>
        {markdown}
        {packListing ? <PackListingCallout testID={`${testID}-pack`} listing={packListing} anchorRef={bodyRef}
            onClose={closePackListing} accountLifetime={lifetime} /> : null}
    </View> : markdown;
    if (!expressions.length && !returnedTask && !returned.length) return body;
    const editions = returned.length ? <DiscussionReturnedEditions editions={returned} testID={testID} serverId={props.serverId}
        posted={Boolean(content && 'parts' in content && content.parts.length === 0)} /> : null;
    if (returnedTask) return <View style={{ gap: theme.space.s8 }}>
        <Text testID={`${testID}-task-title`} selectable style={props.textStyle}>{returnedTask.title}</Text>
        {body}
        {expressions.length ? <PostedExpressionList expressions={expressions} accountLifetime={lifetime} /> : null}
        {editions}
    </View>;
    // A posted sticker or GIF, and a returned version, stand under the words they came with.
    return <View style={{ gap: expressions.length ? theme.space.s8 : 0 }}>
        {projection.text.trim() ? body : null}
        {expressions.length ? <PostedExpressionList expressions={expressions} accountLifetime={lifetime} /> : null}
        {editions}
    </View>;
}

export function DiscussionReturnedEditions({ editions, testID, serverId, posted }: {
    editions: ReturnType<typeof readDiscussionReturnedEditions>;
    testID: string;
    serverId: string;
    posted?: boolean;
}) {
    return editions.map((edition, index) => <ReturnedEdition key={edition.artifactId}
        testID={`${testID}-returned${index === 0 ? '' : `-${index}`}`} serverId={serverId} posted={posted} {...edition} />);
}
