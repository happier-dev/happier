import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig } from '@/modal/types';

import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowEditorDraftStore, WorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import type { SuiteStartingStateSources } from './suiteStartingStateSources';
import type { SuiteAnswerRecording } from './useSuiteAnswerRecording';

/** What every sheet of the Starting state works on: the page's own draft, and the reads of the place it runs in. */
export type SuiteSheetTarget = Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    /** Null while nobody chose where the suite runs. */
    sources: SuiteStartingStateSources | null;
    /** The recording of a service's answers: the section runs it, its sheets show it. */
    recording: WorkflowEditorReadable<SuiteAnswerRecording>;
    testID: string;
}>;
export type SuiteSheetProps = SuiteSheetTarget & SuiteSheetFrame;
/** What a sheet is given whatever it works on. */
export type SuiteSheetFrame = Partial<CustomModalInjectedProps> & Readonly<{ onClose: () => void; testID: string }>;
type SuiteSheetHead = Readonly<{
    title: string;
    subtitle: string | null;
    /** How wide the sheet stands on a computer: a list to pick from, a question, or rows that hold a choice beside their name. */
    width: SuiteSheetWidth;
}>;
type SuiteSheetWidth = 'list' | 'question' | 'rows';
const SHEET_PX: Readonly<Record<SuiteSheetWidth, number>> = { list: 560, question: 600, rows: 640 };

const chromeOf = (head: SuiteSheetHead, testID: string, footer?: React.ReactNode): CustomModalChromeCardConfig => ({
    kind: 'card', header: 'question', title: head.title, subtitle: head.subtitle, testID, screenKey: testID, phonePresentation: 'sheet',
    scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: head.width === 'rows' ? 'lg' : 'md', width: SHEET_PX[head.width] },
    // Null takes an earlier footer away again; left out, the card would keep it.
    footer: footer ?? null,
});

/** One question of a suite: the App's flow sheet, a bottom sheet on a phone. */
export function showSuiteSheet<P extends SuiteSheetFrame>(component: React.ComponentType<P>, head: SuiteSheetHead, props: Omit<P, 'onClose' | 'setChrome'>): void {
    Modal.show({ component: component as React.ComponentType<SuiteSheetFrame>, props: props as Omit<SuiteSheetFrame, 'onClose'>,
        chrome: chromeOf(head, props.testID), webPlacement: 'top' });
}

/** The sheet's body on the head's own edge, and its footer once the body knows what it can do. */
export function SuiteSheetBody(props: Readonly<{
    setChrome: CustomModalInjectedProps['setChrome'] | undefined;
    title: string;
    subtitle: string | null;
    width: SuiteSheetWidth;
    testID: string;
    footer?: React.ReactNode;
    children: React.ReactNode;
}>): React.ReactElement {
    const { footer, subtitle, testID, title, width } = props;
    const gutter = useFlowSheetGutterPx();
    const chrome = React.useMemo(() => chromeOf({ title, subtitle, width }, testID, footer), [footer, subtitle, testID, title, width]);
    useModalCardChrome(props.setChrome, chrome);
    return (
        <CorePluginUiPresentationScope inherit>
            <ListPresentationProvider value="page" pageInsets="contained">
                <View testID={`${testID}-body`} style={[styles.body, { paddingHorizontal: gutter }]}>
                    {props.children}
                    {props.setChrome ? null : footer}
                </View>
            </ListPresentationProvider>
        </CorePluginUiPresentationScope>
    );
}

const styles = StyleSheet.create(theme => ({
    body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
}));
