import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { HappierPictureComparison, HappierPressable, type HappierPictureComparisonColors, type HappierPictureComparisonSide } from '@happier-dev/plugin-ui/presentation';
import { designBuiltPairPicture, type DesignBuiltPairPicture } from '@happier-dev/plugins-design/build-pair';
import { loadDesignBuildPairModel, type DesignBuildActionResultReference as Reference, type DesignBuildPairModel } from '@happier-dev/plugins-design/build-result';
import { z } from 'zod';

import { ArtifactPicturePreview } from '@/components/artifacts/ArtifactCardPreview';
import { createPluginSurfaceActionFailureError } from '@/components/plugins/surfaces/actionFailure';
import { runDesignPreviewAction } from '@/components/sharing/documents/runDesignPreviewAction';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useFilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { decodeBase64 } from '@/encryption/base64';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useArtifact } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { readDesignBuildActionResultReference } from './transcriptToolResultCardModel';
import { useDesignStudioOpener } from './useDesignStudioOpener';

type Ready = Extract<DesignBuildPairModel, { kind: 'ready' }>;
const pictureResult = z.object({ picture: z.object({ data: z.string(), mime: z.string() }) });

async function run(binding: ServerCredentialAccountScopeBinding, action: 'builtList' | 'builtRead', input: Parameters<typeof runDesignPreviewAction>[2], signal: AbortSignal) {
    const outcome = await runDesignPreviewAction(binding.scope, action, input, () => !signal.aborted && binding.isCurrent(),
        signal, { waitForAccountReadiness: true });
    if (!outcome.ok) throw createPluginSurfaceActionFailureError(outcome);
    return outcome.result;
}

/** What was built, small beside its design, under the answer that saved it. A press opens the comparison. */
export default React.memo(function DesignBuildActionResultReference({ tool, contentDemand }: Readonly<{ tool: ToolCall; contentDemand: boolean }>) {
    const reference = React.useMemo(() => readDesignBuildActionResultReference(tool), [tool]);
    return reference ? <BuildPair reference={reference} contentDemand={contentDemand} /> : null;
});

function BuildPair({ reference, contentDemand }: Readonly<{ reference: Reference; contentDemand: boolean }>) {
    const design = reference.designArtifactRef;
    const number = 'number' in reference ? reference.number : undefined;
    const { binding } = useServerCredentialAccountScopeBinding(design.serverId);
    const [model, setModel] = React.useState<DesignBuildPairModel | null>(null);
    const { open, refusal } = useDesignStudioOpener(design, 'transcript.design-build.open');
    React.useEffect(() => {
        if (!contentDemand || !binding || model) return;
        const reading = new AbortController();
        void loadDesignBuildPairModel(reference, {
            readBuild: input => run(binding, 'builtRead', input, reading.signal),
            canOpenDesign: designArtifactRef => run(binding, 'builtList', { designArtifactRef, projection: 'newest' }, reading.signal).then(() => true),
        }).then(next => { if (!reading.signal.aborted) setModel(next); });
        return () => reading.abort();
    }, [binding, contentDemand, model, reference]);

    const pair = React.useMemo(() => model?.kind === 'ready' ? readPair(model) : null, [model]);
    if (model?.kind === 'unavailable') return <SurfaceStateCard kind="unavailable" size="line" title={t('common.unavailable')} />;
    if (!binding || (model && !pair)) return null;
    const missed = pair?.kind === 'not-looked-at';
    const picture = pair?.kind === 'pair' ? pair.picture : null;
    const content = missed || number === undefined ? <NotLookedAt design={design} />
        : <Pair design={design} number={number} picture={picture} binding={binding} demand={contentDemand} />;
    return <View style={styles.row}>
        {open ? <HappierPressable accessibilityRole="button" testID="transcript-design-build" style={({ hovered, pressed }) => [styles.card, hovered || pressed ? styles.cardHovered : null]}
            accessibilityLabel={number === undefined ? t('artifacts.browser.designBuild.notLookedAt') : t('artifacts.browser.designBuild.compare', { n: number })}
            onPress={() => open(number === undefined ? {} : { built: { number, ...(picture ? { viewId: picture.viewId } : {}) } })}>{content}</HappierPressable>
            : <View testID="transcript-design-build" style={styles.card}>{content}</View>}
        {refusal ? <Text variant="meta" style={styles.refusal} accessibilityLiveRegion="polite">{refusal}</Text> : null}
    </View>;
}

function readPair({ cards, build }: Ready) {
    if (cards.some(card => card.state === 'failed-look')) return { kind: 'not-looked-at' as const };
    const settled = cards.flatMap(card => card.state === 'repaired' || card.state === 'dropped'
        ? card.observation && card.current ? [{ ...card.observation, viewId: card.current.view.id }] : [] : []);
    const known = new Set(cards.flatMap(card => card.state !== 'failed-look' && card.continuedObservation ? [card.continuedObservation.id] : []));
    const picture = build && designBuiltPairPicture(build, settled, known);
    return picture ? { kind: 'pair' as const, picture } : null;
}

type Design = Reference['designArtifactRef'];

/** The size of both pictures until the pair is known: the card keeps its place in the chat. */
const WAITING: DesignBuiltPairPicture = { viewId: '', design: { width: 1, height: 1 }, built: { width: 1, height: 1 }, shape: 1.25 };

function Pair({ design, number, picture, binding, demand }: Readonly<{
    design: Design; number: number; picture: DesignBuiltPairPicture | null; binding: ServerCredentialAccountScopeBinding; demand: boolean;
}>) {
    const read = (kind: 'reference' | 'built') => ({
        design, number, viewId: picture?.viewId ?? null, kind, binding, demand, reference: picture?.references?.[kind],
    });
    const drawn = useBuildPicture(read('reference'));
    const built = useBuildPicture(read('built'));
    const { look, designLook, shape, ...sizes } = picture ?? WAITING;
    return <Small shape={shape} look={look}
        before={{ label: t('artifacts.browser.designBuild.design'), size: sizes.design, picture: drawn, ...(designLook ? { look: designLook } : {}) }}
        after={{ label: t('artifacts.browser.designBuild.built', { n: number }), size: sizes.built, picture: built }} />;
}

/** The agent built it and couldn't look: the design as it is, beside an empty place. */
function NotLookedAt({ design }: Readonly<{ design: Design }>) {
    const { theme } = useUnistyles();
    const held = useArtifact(design.artifactId);
    const size = { width: 1, height: 1 / WAITING.shape };
    return <Small shape={WAITING.shape}
        before={{ label: t('artifacts.browser.designBuild.design'), size, picture: { draw: () => <ArtifactPicturePreview entry={design} held={held}
            fallback={<View style={styles.empty}><Icon name="pencil-simple" size={ICON_SIZE.md} color={theme.colors.text.tertiary} /></View>} /> } }}
        after={{ label: t('artifacts.browser.designBuild.noPictureYet'), size, placeholder: <View style={styles.empty}>
            <View style={styles.eye}><Icon name="eye" size={18} color={theme.colors.text.secondary} /></View>
            <Text variant="body" emphasis="semiBold" style={styles.notLookedAt}>{t('artifacts.browser.designBuild.notLookedAt')}</Text>
        </View> }} />;
}

function Small({ shape, ...props }: Pick<React.ComponentProps<typeof HappierPictureComparison>, 'look'> & Readonly<{
    shape: number; before: HappierPictureComparisonSide; after: HappierPictureComparisonSide;
}>) {
    const { theme } = useUnistyles();
    const { text, surface, border, accent } = theme.colors;
    const colors: HappierPictureComparisonColors = { text: text.primary, secondaryText: text.secondary, inset: surface.inset, edge: border.default,
        mark: accent.blue, onMark: surface.base, handle: surface.base, onHandle: text.primary };
    return <HappierPictureComparison {...props} view="small" colors={colors} sliderLabel="" narrowestFrame={shape} narrowestLook={shape} />;
}

/** One stored picture of a saved build. It never changes, so the App's picture cache holds it. */
function useBuildPicture({ design, number, viewId, kind, binding, demand, reference }: Readonly<{
    design: Design; number: number; viewId: string | null; kind: 'reference' | 'built'; binding: ServerCredentialAccountScopeBinding; demand: boolean;
    reference?: NonNullable<DesignBuiltPairPicture['references']>['reference'];
}>): string | undefined {
    const { serverId, artifactId } = design;
    const source = React.useMemo(() => ({
        kind: 'resource' as const, name: kind, lifetime: binding,
        id: JSON.stringify(['design-build', binding.scope.serverId, binding.scope.accountId, artifactId, number, viewId, kind]),
        async readBytes(signal: AbortSignal) {
            const { picture } = pictureResult.parse(await run(binding, 'builtRead', {
                designArtifactRef: { serverId, artifactId }, number, picture: { viewId, kind, ...(reference ? { reference } : {}) },
            }, signal));
            return { bytes: decodeBase64(picture.data), mimeType: picture.mime };
        },
    }), [artifactId, binding, kind, number, reference, serverId, viewId]);
    const preview = useFilePreviewSource({ enabled: viewId !== null, cacheOnly: !demand, source, cacheKey: 'saved' });
    return preview.status === 'loaded' ? preview.uri : undefined;
}

const styles = StyleSheet.create(theme => ({
    row: { paddingTop: theme.space.s8, gap: theme.space.s8 },
    card: {
        width: '100%', maxWidth: 520, padding: 7, borderRadius: 16,
        borderWidth: 1, borderColor: theme.colors.border.default,
    },
    cardHovered: { backgroundColor: theme.colors.surface.hover },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
    eye: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.base },
    notLookedAt: { color: theme.colors.text.secondary },
    refusal: { color: theme.colors.text.secondary },
}));
