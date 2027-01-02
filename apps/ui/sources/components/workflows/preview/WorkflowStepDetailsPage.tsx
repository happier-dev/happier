import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useDestinationFocus } from '@/components/appShell/workspace/destinationInstanceContext';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { CopyIconButton } from '@/components/ui/copy/CopyIconButton';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useNativeBackLayerBackHandler } from '@/components/ui/overlays/NativeBackLayerBoundary';
import { POPOVER_Z_INDEX, resolveBodyFloatingZIndex } from '@/components/ui/overlays/overlayLayers';
import { useLayerOverlayPortal, useOverlayPortal } from '@/components/ui/popover/OverlayPortal';
import { useNativeOverlayPortalNode } from '@/components/ui/popover/portal';
import { useRetainedPluginSurfaceFocusNode } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { useModalLayerZIndex } from '@/modal/portal/ModalPortalTarget';
import { t } from '@/text';
import { RouteRemovalStepConsumer } from '@/utils/navigation/RouteRemovalStepConsumer';

import { WorkflowFieldPair } from '../editor/WorkflowStepDataEditor';
import { WorkflowStepIoFrame } from '../editor/stepIo/WorkflowStepIoOverlay';
import { workflowEditorStyles } from '../editor/workflowEditorStyles';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '../presentation/workflowBlockKindGlyph';
import type { WorkflowStepDetails, WorkflowStepDetailSection } from './workflowStepDetails';

const TEST_ID = 'workflow-preview-step';

/** One step of a Workflow nobody can change from here, in the page (phone) or pane (tablet) the editor opens a step in. */
export function WorkflowStepDetailsPage(props: Readonly<{
    details: WorkflowStepDetails;
    /** The Workflow this page goes back to. */
    workflowName: string;
    compact: boolean;
    onClose: () => void;
    onPrevious?: () => void;
    onNext?: () => void;
}>): React.ReactElement {
    const { details, compact, onClose } = props;
    const anchorRef = React.useRef<View | null>(null);
    const statusBarInset = useChromeSafeAreaInsets().top;
    // A Share card hangs in a popover of this same host: the page it opens lies above that card's content.
    const layerZIndex = resolveBodyFloatingZIndex(POPOVER_Z_INDEX, useModalLayerZIndex()) + 2;
    const closeStep = React.useCallback(() => {
        onClose();
        return true;
    }, [onClose]);
    // Both stand here, in the page this one covers: a portal's content has neither its route nor its pane.
    useNativeBackLayerBackHandler(useDestinationFocus(), closeStep);
    return <>
        <RouteRemovalStepConsumer active keepsPage consume={closeStep} />
        <FullPagePortal>
            <WorkflowStepIoFrame
                testID={TEST_ID}
                // The frame clears the status bar itself only as a phone's page.
                layerStyle={compact ? { zIndex: layerZIndex } : { zIndex: layerZIndex, top: statusBarInset }}
                label={details.title}
                glyph={WORKFLOW_BLOCK_KIND_GLYPH[details.kind]}
                kindLine={details.ordinal === null ? details.kindLabel
                    : `${details.kindLabel} · ${t('workflows.sentence.stepOf', { index: details.ordinal, count: details.count })}`}
                initialTab="settings"
                compact={compact}
                anchorRef={anchorRef}
                onClose={onClose}
                backLabel={props.workflowName}
                headerActions={<View style={styles.stepNav}>
                    <IconButton iconName="caret-left" variant="plain" testID={`${TEST_ID}-previous`}
                        accessibilityLabel={t('workflowPreview.previous')} tooltip={t('workflowPreview.previous')}
                        disabled={props.onPrevious === undefined} onPress={() => props.onPrevious?.()} />
                    <IconButton iconName="caret-right" variant="plain" testID={`${TEST_ID}-next`}
                        accessibilityLabel={t('workflowPreview.next')} tooltip={t('workflowPreview.next')}
                        disabled={props.onNext === undefined} onPress={() => props.onNext?.()} />
                </View>}
                inputPane={null}
                settings={<ScrollView key={details.blockId} testID={`${TEST_ID}-sections`} style={styles.fill} contentContainerStyle={styles.sections}>
                    {details.sections.map((section, index) => <StepSection key={`${section.id}-${index}`} section={section} />)}
                </ScrollView>}
            />
        </FullPagePortal>
    </>;
}

/** Over the whole screen or dialog the preview is on, whose own list keeps its place beneath. */
function FullPagePortal({ children }: React.PropsWithChildren): React.ReactNode {
    const portalId = React.useId();
    const layerPortal = useLayerOverlayPortal();
    const nearestPortal = useOverlayPortal();
    const overlayPortal = layerPortal ?? nearestPortal;
    const content = useRetainedPluginSurfaceFocusNode(children);
    // Another screen can open over this one (a link from a notification): the step waits there with its page.
    useNativeOverlayPortalNode({ overlayPortal, portalId, enabled: useDestinationFocus(), content });
    return overlayPortal === null ? children : null;
}

function StepSection({ section }: Readonly<{ section: WorkflowStepDetailSection }>): React.ReactElement {
    const { text, rows, note } = section;
    return (
        <ItemGroup title={section.title} {...(text === undefined || text.code ? {} : {
            action: <CopyIconButton text={text.copy} testID={`${TEST_ID}-${section.id}-copy`} />,
        })}>
            <SectionContentRow showDivider={false} testID={`${TEST_ID}-${section.id}`}>
                <View style={styles.content}>
                    {text === undefined ? null : text.code
                        ? <CodeBlockView code={text.copy} wrap showCopyButton />
                        : <Text variant="body" selectable style={styles.text}>
                            {text.parts.map((part, index) => part.reference
                                ? <Text key={index} variant="body" emphasis="semiBold">{part.text}</Text> : part.text)}
                        </Text>}
                    {rows?.map((row, index) => row.value === '' && row.note === undefined
                        ? <Text key={index} variant="body" selectable style={styles.text}>{row.label}</Text>
                        : <View key={index} style={workflowEditorStyles.actionFieldRow}>
                            <WorkflowFieldPair label={row.label} trackKey={`${section.id}-${index}`} labelLines={2}
                                note={row.note === undefined ? undefined : <Text variant="meta" selectable style={styles.note}>{row.note}</Text>}>
                                {row.value === '' ? null : <Text variant="body" selectable style={styles.text}>{row.value}</Text>}
                            </WorkflowFieldPair>
                        </View>)}
                    {note === undefined ? null : <Text variant="meta" selectable style={styles.note}>{note}</Text>}
                </View>
            </SectionContentRow>
        </ItemGroup>
    );
}

const styles = StyleSheet.create((theme) => ({
    fill: { flex: 1, minHeight: 0 },
    sections: { paddingBottom: theme.space.s16 },
    content: { gap: theme.space.s8 },
    stepNav: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    text: { color: theme.colors.text.primary },
    note: { color: theme.colors.text.secondary },
}));
