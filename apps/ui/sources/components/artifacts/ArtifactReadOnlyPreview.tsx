import * as React from 'react';
import { ScrollView, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { artifactHtmlBundleFromBodyV1, type ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { WorkflowDefinitionArtifactBodyV1ReadSchema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { HtmlDocumentFrame } from '@/components/ui/surfaces/framed/HtmlDocumentFrame';
import { WorkflowFlowView } from '@/components/workflows/flow/WorkflowFlowView';
import { projectWorkflowFlow } from '@/components/workflows/flow/workflowFlowProjection';
import { projectWorkflowPreview } from '@/components/workflows/preview/workflowStepDetails';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ArtifactProseBody } from './ArtifactProseBody';
import { resolveArtifactReadOnlyViewer } from './artifactReadOnlyViewer';

// Both bring the Workflow editor, which leads back to the transcript's tool views. A question's card reaches this
// preview too, so an import here would register that card before it exists.
const WorkflowStepDetailsPage = React.lazy(async () => ({
    default: (await import('@/components/workflows/preview/WorkflowStepDetailsPage')).WorkflowStepDetailsPage,
}));
const WorkflowReadOnlySentence = React.lazy(async () => ({
    default: (await import('@/components/workflows/preview/WorkflowReadOnlySentence')).WorkflowReadOnlySentence,
}));

type WorkflowPreviewView = 'map' | 'list' | 'sentence';

/**
 * What a read-only viewer opens: an opened Artifact, or a frozen copy held only in memory (a Store payload under
 * review). A binary body names its type; its bytes come beside it.
 */
export type ArtifactReadOnlyPreviewSource = Readonly<{
    id: string;
    title: string | null;
    headerVersion: number;
    bodyVersion?: number;
    header?: DecryptedArtifact['header'];
    rawHeader?: DecryptedArtifact['rawHeader'];
    body?: string | Readonly<{ mime: string }> | null;
}>;

export type ArtifactReadOnlyPreviewProps = React.PropsWithChildren<Readonly<{
    artifact: ArtifactReadOnlyPreviewSource;
    binaryBytes?: Uint8Array;
    /** The inset of text the viewer draws itself, where the host's frame has none. */
    textStyle?: StyleProp<ViewStyle>;
}>>;

export function ArtifactReadOnlyPreview({ artifact, binaryBytes, textStyle, children }: ArtifactReadOnlyPreviewProps) {
    const header = artifact.rawHeader ?? artifact.header;
    if (!header) return children;
    const viewer = resolveArtifactReadOnlyViewer(header.kind);
    if (viewer === 'workflow') {
        return <NativeWorkflowReadOnlyPreview title={artifact.title} body={artifact.body} textStyle={textStyle}>{children}</NativeWorkflowReadOnlyPreview>;
    }
    if (viewer === 'design-system') {
        return (
            <NativeDesignSystemReadOnlyPreview body={artifact.body} binaryBytes={binaryBytes} textStyle={textStyle}>
                {children}
            </NativeDesignSystemReadOnlyPreview>
        );
    }
    if (viewer === 'design') {
        return (
            <NativeDesignReadOnlyPreview
                key={JSON.stringify([artifact.id, artifact.headerVersion, artifact.bodyVersion])}
                frameKey={`${artifact.id}:${artifact.headerVersion}:${artifact.bodyVersion ?? ''}`}
                title={artifact.title || t('artifacts.untitled')}
                header={header}
                body={artifact.body}
                binaryBytes={binaryBytes}
            >
                {children}
            </NativeDesignReadOnlyPreview>
        );
    }
    return children;
}

function NativeWorkflowReadOnlyPreview({
    title,
    body,
    textStyle,
    children,
}: React.PropsWithChildren<Pick<ArtifactReadOnlyPreviewSource, 'title' | 'body'> & Pick<ArtifactReadOnlyPreviewProps, 'textStyle'>>) {
    const isPhone = useDeviceType() === 'phone';
    const [chosenView, setView] = React.useState<WorkflowPreviewView | null>(null);
    const view = chosenView ?? (isPhone ? 'list' : 'map');
    const [openStep, setOpenStep] = React.useState<string | null>(null);
    const closeStep = React.useCallback(() => setOpenStep(null), []);
    const workflow = React.useMemo(() => {
        if (typeof body !== 'string') return null;
        let parsedJson: unknown;
        try {
            parsedJson = JSON.parse(body);
        } catch {
            return null;
        }
        const parsed = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(parsedJson);
        if (!parsed.success) return null;
        const { definition } = parsed.data;
        return { definition, map: projectWorkflowFlow(definition), ...projectWorkflowPreview(definition) };
    }, [body]);

    if (!workflow) return children;
    const { definition, map, steps, details } = workflow;
    const open = openStep === null ? undefined : details.get(openStep);
    const index = open === undefined ? -1 : steps.indexOf(open.blockId);
    const readBlockId = (node: (typeof map.nodes)[number]) => node.editTarget?.blockId ?? node.blockId;
    // A tablet's pane leaves the steps in view, so the open one is marked there.
    const markedBlockId = open === undefined || isPhone ? null : open.blockId;
    const markedNode = markedBlockId === null ? undefined : map.nodes.find(node => readBlockId(node) === markedBlockId);
    return <>
        {/* A bounded frame scrolls the steps; on a page that scrolls itself they take their own height. */}
        <ScrollView nestedScrollEnabled alwaysBounceVertical={false} contentContainerStyle={textStyle}>
            <View style={styles.views}>
                <SegmentedTabBar<WorkflowPreviewView>
                    testIDPrefix="workflow-preview-view"
                    accessibilityLabel={t('workflowPreview.view')}
                    // A phone's views fill one bar of words, as in the editor.
                    {...(isPhone ? { segmentSizing: 'equal-or-label', overflow: { label: t('common.more') } } : { segmentSizing: 'content' })}
                    tabs={[
                        { id: 'map', label: t('workflows.tabs.map') },
                        { id: 'list', label: t('workflowPreview.list') },
                        { id: 'sentence', label: t('workflows.tabs.sentence') },
                    ]}
                    activeTabId={view}
                    onSelectTab={setView}
                />
            </View>
            {/* The bar changes views in a transition, so the shown one stays until the sentence has loaded. */}
            <React.Suspense fallback={null}>
                {view === 'sentence'
                    ? <WorkflowReadOnlySentence definition={definition} selectedBlockId={markedBlockId} onSelectBlock={setOpenStep} />
                    : <WorkflowFlowView projection={map} selectedNodeId={markedNode?.nodeId ?? null} preview previewLayout={view === 'list' ? 'list' : undefined}
                        onSelectNode={nodeId => {
                            const node = map.nodes.find(candidate => candidate.nodeId === nodeId);
                            if (node) setOpenStep(readBlockId(node));
                        }} />}
            </React.Suspense>
        </ScrollView>
        {open === undefined ? null : <React.Suspense fallback={null}><WorkflowStepDetailsPage
            details={open}
            workflowName={title || t('workflows.page.untitled')}
            compact={isPhone}
            onClose={closeStep}
            {...(index > 0 ? { onPrevious: () => setOpenStep(steps[index - 1]!) } : {})}
            {...(index < steps.length - 1 ? { onNext: () => setOpenStep(steps[index + 1]!) } : {})}
        /></React.Suspense>}
    </>;
}

/** A Design System is its written guidance first; the full studio page needs a browser. */
function NativeDesignSystemReadOnlyPreview({
    body,
    binaryBytes,
    textStyle,
    children,
}: React.PropsWithChildren<Readonly<{
    body: ArtifactReadOnlyPreviewSource['body'];
    binaryBytes?: Uint8Array;
    textStyle?: StyleProp<ViewStyle>;
}>>) {
    const [guidance, setGuidance] = React.useState<string | null | undefined>(undefined);
    React.useEffect(() => {
        let active = true;
        void import('@happier-dev/plugins-design/project-prompt')
            .then(({ readProjectDesignSystem }) => readProjectDesignSystem(body, binaryBytes)?.designMarkdown || null)
            .catch(() => null)
            .then((next) => {
                if (active) setGuidance(next);
            });
        return () => {
            active = false;
        };
    }, [binaryBytes, body]);

    if (guidance === undefined) return null;
    if (guidance === null) return children;
    return (
        <ScrollView testID="artifact:designSystemReadOnlyPreview" nestedScrollEnabled contentContainerStyle={textStyle}>
            <ArtifactProseBody markdown={guidance} />
        </ScrollView>
    );
}

type DesignPreviewState =
    | Readonly<{ phase: 'loading' }>
    | Readonly<{ phase: 'ready'; bundle: ArtifactHtmlBundleV1 }>
    | Readonly<{ phase: 'failed' }>;

function NativeDesignReadOnlyPreview({
    frameKey,
    title,
    header,
    body,
    binaryBytes,
    children,
}: React.PropsWithChildren<Readonly<{
    frameKey: string;
    title: string;
    header: Readonly<Record<string, unknown>>;
    body: ArtifactReadOnlyPreviewSource['body'];
    binaryBytes?: Uint8Array;
}>>) {
    const [state, setState] = React.useState<DesignPreviewState>({ phase: 'loading' });

    React.useEffect(() => {
        let active = true;
        if (!body) {
            setState({ phase: 'failed' });
            return;
        }
        setState({ phase: 'loading' });
        void import('@happier-dev/plugins-design/published-content')
            .then(({ compilePublishedDesignPreviewHtmlV1 }) => {
                if (!active) return;
                const html = compilePublishedDesignPreviewHtmlV1({ header, body }, binaryBytes);
                if (!html) {
                    setState({ phase: 'failed' });
                    return;
                }
                setState({ phase: 'ready', bundle: artifactHtmlBundleFromBodyV1(html) });
            })
            .catch(() => {
                if (active) setState({ phase: 'failed' });
            });
        return () => {
            active = false;
        };
    }, [binaryBytes, body, header]);

    const handleError = React.useCallback(() => {
        setState({ phase: 'failed' });
    }, []);

    if (state.phase === 'failed') return children;
    return (
        <HtmlDocumentFrame
            testID="artifact:designReadOnlyPreview"
            frameTestID="artifact:designReadOnlyPreviewFrame"
            frameKey={frameKey}
            title={title}
            state={state}
            onError={handleError}
            failure={children}
            loading={null}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    views: { marginBottom: theme.space.s12 },
}));
