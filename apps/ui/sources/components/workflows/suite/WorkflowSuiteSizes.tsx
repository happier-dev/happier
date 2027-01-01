import type { WorkflowBrowserSizeV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { browserSizeId, describeBrowserSize, NAMED_BROWSER_SIZES } from '@/components/browser/browserSizePresentation';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SelectionList, SelectionListFilterChip, type SelectionListOption } from '@/components/ui/selectionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readSuiteTestInputs, readWorkflowSuiteBrowserSizes, setWorkflowSuiteBrowserSizes } from '@/sync/domains/workflows/workflowSuiteDraft';
import { readSuiteTestRows } from '@/sync/domains/workflows/workflowSuiteTestGroups';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { WorkflowBlockEditActionContext } from '../editor/workflowBlockEditActions';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { useCalledWorkflowNames } from '../presentation/useCalledWorkflowNames';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { showAnotherBrowserSizeSheet } from './AnotherBrowserSizeSheet';
import { describeSizesRefusal } from './suiteSizeRefusals';

type Inputs = WorkflowDefinitionV1['inputs'];
type Sizes = readonly WorkflowBrowserSizeV1[];

const readWholeDraft = (draft: WorkflowEditorDraft) => draft;
const ANOTHER = 'another';
const NAMED_IDS = NAMED_BROWSER_SIZES.map(browserSizeId);
/** The named sizes in their own order, then the others as they were added. */
const rankOf = (size: WorkflowBrowserSizeV1) => { const at = NAMED_IDS.indexOf(browserSizeId(size)); return at < 0 ? NAMED_IDS.length : at; };
const ordered = (sizes: Sizes): Sizes => [...sizes].sort((left, right) => rankOf(left) - rankOf(right));
const withSize = (sizes: Sizes, size: WorkflowBrowserSizeV1): Sizes => sizes.some((own) => browserSizeId(own) === browserSizeId(size)) ? sizes
    : ordered([...sizes, { ...size, name: describeBrowserSize(size).name }]);
const withoutSize = (sizes: Sizes, id: string): Sizes => sizes.filter((own) => browserSizeId(own) !== id);

/** The browser sizes a suite runs its tests at (lab `qsuite-devs`): one chip, and a list to tick them in. */
export function WorkflowSuiteSizes(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: WorkflowBlockEditActionContext['onChange'];
    editable: boolean;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    /** The checkout the suite is a file of: its other files can be its tests. */
    project: WorkflowProjectTargetV1 | undefined;
    testIDPrefix: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { accountLifetime, draftStore, onChange, project } = props;
    const testID = `${props.testIDPrefix}-suite-sizes`;
    const draft = useWorkflowEditorSelector(draftStore, readWholeDraft);
    const sizes = React.useMemo(() => readWorkflowSuiteBrowserSizes(draft), [draft]);
    const calledNames = useCalledWorkflowNames(draft, accountLifetime);
    const [open, setOpen] = React.useState(false);
    const [refusal, setRefusal] = React.useState<string | null>(null);
    // A size of one's own stays in the list once it is unticked, so a slip is ticked back.
    const [own, setOwn] = React.useState<Sizes>([]);
    const shown = React.useRef(true);
    React.useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);

    // What the tests ask for is read once per opening; a failed read is asked again by the next press.
    const reads = React.useRef(new Map<string, Promise<Inputs>>());
    const readInputs = async (): Promise<Readonly<Record<string, Inputs>>> => {
        const refs = [...new Set(readSuiteTestRows(draftStore.get()).rows.map((row) => row.leaf.workflowRef))];
        return Object.fromEntries(await Promise.all(refs.map(async (ref) => {
            const read = reads.current.get(ref) ?? readSuiteTestInputs(ref, { accountLifetime, project });
            reads.current.set(ref, read);
            try { return [ref, await read] as const; } catch (error) { reads.current.delete(ref); throw error; }
        })));
    };
    const change = async (next: (sizes: Sizes) => Sizes): Promise<string | null> => {
        try {
            // Without a size there is nothing to check the tests for.
            const inputs = next(readWorkflowSuiteBrowserSizes(draftStore.get())).length === 0 ? {} : await readInputs();
            if (!shown.current) return null;
            const current = draftStore.get();
            const result = setWorkflowSuiteBrowserSizes(current, next(readWorkflowSuiteBrowserSizes(current)), inputs);
            if (result.kind === 'unavailable') return describeSizesRefusal(result, calledNames);
            onChange(result.draft, t('workflowSuites.sizes.change'));
            return null;
        } catch (error) {
            return formatWorkflowProblemMessage(error);
        }
    };
    const press = async (next: (sizes: Sizes) => Sizes) => {
        setRefusal(null);
        const refused = await change(next);
        if (shown.current) setRefusal(refused);
    };
    const openChange = (next: boolean) => {
        setOpen(next);
        if (!next) return;
        setRefusal(null);
        reads.current.clear();
        void readInputs().catch(() => {});
    };

    const chosen = new Set(sizes.map(browserSizeId));
    const others = [...sizes, ...own].filter((size, index, all) => !NAMED_IDS.includes(browserSizeId(size)) && all.findIndex((other) => browserSizeId(other) === browserSizeId(size)) === index);
    const option = (size: WorkflowBrowserSizeV1): SelectionListOption => {
        const id = browserSizeId(size);
        const { icon, name, width } = describeBrowserSize(size);
        return { id, testID: `${testID}:${id}`, label: name, ...(width === null ? {} : { subtitle: width }),
            icon: () => <Icon name={icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
            onSelect: () => {
                if (chosen.has(id) && !NAMED_IDS.includes(id)) setOwn((current) => [...current, size]);
                void press((current) => current.some((entry) => browserSizeId(entry) === id) ? withoutSize(current, id) : withSize(current, size));
            } };
    };
    const openAnother = () => {
        setOpen(false);
        showAnotherBrowserSizeSheet({ testID: `${testID}-another`, onUse: (size) => change((current) => withSize(current, size)) });
    };
    return (
        <SelectionListFilterChip filter={{
            id: 'workflow-suite-sizes', testID, label: t('workflowSuites.page.runsOn'),
            valueLabel: sizes.length === 0 ? t('workflowSuites.sizes.own') : sizes.map((size) => describeBrowserSize(size).name).join(', '),
            muted: sizes.length === 0,
            icon: <Icon name="desktop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
            disabled: !props.editable, open, onOpenChange: openChange,
            renderPopoverContent: ({ close, maxHeight }) => (
                <View style={phone ? null : styles.list}>
                    <SelectionList testID={`${testID}.list`} listAccessibilityLabel={t('workflowSuites.sizes.title')} maxHeight={maxHeight} disableTransitions currentUiContextForegroundOverlay
                        selection={{ kind: 'multiple', selectedIds: chosen }} partedSectionId={ANOTHER} onSelect={() => undefined} onRequestClose={close}
                        rootStep={{ id: 'sizes', sections: [
                            { kind: 'static', id: 'sizes', options: [...NAMED_BROWSER_SIZES, ...others].map(option) },
                            { kind: 'static', id: ANOTHER, options: [{ id: ANOTHER, testID: `${testID}:${ANOTHER}`, label: t('workflowSuites.sizes.another'), command: true,
                                icon: () => <Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, onSelect: openAnother }] },
                        ] }}
                        bodyFooter={refusal === null ? undefined : (
                            <View style={styles.refusal} accessibilityLiveRegion="polite"><SurfaceStateCard testID={`${testID}-refused`} kind="warning" size="line" title={refusal} /></View>
                        )} />
                </View>
            ),
        }} />
    );
}

const styles = StyleSheet.create((theme) => ({
    // Lab: the list beneath the chip.
    list: { width: 300 },
    refusal: { paddingHorizontal: theme.space.s8, paddingBottom: theme.space.s8 },
}));
