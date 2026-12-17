import * as React from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { encodeBase64 } from '@/encryption/base64';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { resolvePublicPackAssetStoreReference, type PublicPackListing } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { MarkdownView, type MarkdownInlineReferences } from '@/components/markdown/MarkdownView';
import { Text } from '@/components/ui/text/Text';
import { referenceChipFill } from '@/components/ui/referenceChip/referenceChipFill';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { PackListingCallout } from '@/components/expressions/PackListingCallout';
import { PostedExpressionList } from '@/components/expressions/PostedExpressionList';
import { View } from 'react-native';

import { projectDiscussionMessageReferences } from './discussionTimelineProjection';
import type { DiscussionTaskSource } from './useDiscussionTaskSources';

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
    /** A thread page renders bodies, posted stickers and GIFs as a Session transcript does; a compact card keeps the default step. */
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
        }, undefined, props.attachmentsBelow ? 'omit' : 'append',
        props.profile === 'transcript' ? 'below' : 'label') : null,
        [props.attachmentsBelow, props.message.content, props.profile, props.resolveAccountLabel, props.resolveSessionLabel, props.resolveTaskSource]);
    const ink = theme.colors.text.primary;
    // A pressed public pack image in the text names its pack beside the body and offers Get pack (Plan E).
    const bodyRef = React.useRef<View>(null);
    const [packListing, setPackListing] = React.useState<PublicPackListing | null>(null);
    const closePackListing = React.useCallback(() => setPackListing(null), []);
    const carriesPackAsset = React.useMemo(() => projection !== null
        && [...projection.inline.values()].some(reference => reference.packAsset !== undefined), [projection]);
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
    const body = carriesPackAsset ? <View ref={bodyRef} collapsable={false}>
        {markdown}
        {packListing ? <PackListingCallout testID={`${testID}-pack`} listing={packListing} anchorRef={bodyRef}
            onClose={closePackListing} /> : null}
    </View> : markdown;
    if (!expressions.length) return body;
    // A posted sticker or GIF stands under the words it came with.
    return <View style={{ gap: theme.space.s8 }}>
        {projection.text.trim() ? body : null}
        <PostedExpressionList expressions={expressions} accountLifetime={lifetime} />
    </View>;
}
