import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { collectWorkflowBlockIds, createWorkflowLeafBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addSuiteMomentStep, trySetSuiteTestData, type SuiteMoment } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { useWorkflowReferenceLibrary } from '../presentation/workflowReferenceOptions';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { dataRefusal, readSuiteOffers } from './suiteStartingStatePresentation';
import { useSuiteRead, type SuiteReadState } from './useSuiteRead';

const SEARCH_FROM = 8;
type PickRow = Readonly<{ id: string; title: string; detail: string | null; tag?: string | null }>;

/** One list to choose from: pressing a row takes it and closes the sheet. */
function PickList(props: Readonly<{
    rows: SuiteReadState<readonly PickRow[]>;
    empty: string;
    icon: IconName;
    onPick: (id: string) => void;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [query, setQuery] = React.useState('');
    const { error, retry, value } = props.rows;
    if (error !== null) return <SurfaceStateCard testID={`${props.testID}-failed`} kind="error" size="line" title={error} action={{ label: t('common.retry'), onPress: retry }} />;
    if (value === null) return <SurfaceStateCard testID={`${props.testID}-loading`} kind="loading" size="line" title={t('common.loading')} />;
    if (value.length === 0) return <SurfaceStateCard testID={`${props.testID}-empty`} kind="empty" size="line" title={props.empty} />;
    const wanted = query.trim().toLocaleLowerCase();
    const shown = wanted === '' ? value : value.filter(row => `${row.title} ${row.detail ?? ''}`.toLocaleLowerCase().includes(wanted));
    return (
        <>
            {value.length < SEARCH_FROM ? null : (
                <CompactSearchField testID={`${props.testID}-search`} value={query} onChangeText={setQuery} placeholder={t('common.search')} />
            )}
            <ItemGroup header="none" surface="sheet" constrainToContentWidth={false}>
                {shown.map(row => (
                    <Item key={row.id} testID={`${props.testID}-pick:${row.id}`} title={row.title} {...(row.detail ? { subtitle: row.detail, subtitleStyle: Typography.mono() } : {})}
                        titleQualifier={row.tag ?? null} showChevron={false} onPress={() => props.onPick(row.id)}
                        icon={<Icon name={props.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                        rightElement={<Icon name="plus" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />} />
                ))}
            </ItemGroup>
        </>
    );
}

export const SuiteNoPlace = (props: Readonly<{ testID: string }>) => (
    <SurfaceStateCard testID={`${props.testID}-no-place`} kind="empty" size="line" title={t('workflowSuites.start.noPlace')} reason={t('workflowSuites.start.noPlaceNote')} />
);

/** Under a list: when what is picked will run, and the way out without picking. */
const PickFooter = (props: Readonly<{ moment: SuiteMoment; onClose: () => void; testID: string }>) => (
    <ModalCardFooterActions cancel={{ onPress: props.onClose, testID: `${props.testID}-cancel` }} note={t(`workflowSuites.start.runs.${props.moment}`)} />
);

/** `data`: the script becomes what the suite's data comes from. A moment: it is one more thing done around the tests, then. */
type ScriptSheetProps = SuiteSheetProps & Readonly<{ use: 'data' | SuiteMoment }>;
const scriptTitle = (use: ScriptSheetProps['use']) => t(use === 'data' ? 'workflowSuites.start.scriptTitle' : 'workflowSuites.start.addScriptTitle');

function ScriptSheet(props: ScriptSheetProps): React.ReactElement {
    const { draftStore, onChange, onClose, sources, testID, use } = props;
    const [moment] = React.useState<SuiteMoment>(() => use !== 'data' ? use : readSuiteOffers(draftStore.get()).moments.includes('beforeEach') ? 'beforeEach' : 'beforeAll');
    const [failure, setFailure] = React.useState<string | null>(null);
    const scripts = useSuiteRead(sources?.readScripts ?? null);
    const rows = React.useMemo(() => ({ ...scripts, value: scripts.value?.map(script => ({ id: script.name, title: script.name, detail: script.command, tag: script.source })) ?? null }), [scripts]);
    const pick = (name: string) => {
        const draft = draftStore.get();
        const workspace = sources?.context.workspace;
        if (use === 'data') {
            const next = trySetSuiteTestData(draft, { kind: 'script', when: moment === 'beforeEach' ? 'each' : 'once', script: name }, sources?.context);
            setFailure(dataRefusal(next));
            if (next.kind !== 'updated') return;
            onChange(next.draft);
        } else if (workspace) {
            const block = createWorkflowLeafBlock({ kind: 'action', actionId: 'projects.script.run', name }, collectWorkflowBlockIds(draft));
            onChange(addSuiteMomentStep(draft, moment, { ...block, input: { workspace, selection: { kind: 'literal', value: { kind: 'named', name } } } } as WorkflowBlock));
        }
        onClose();
    };
    const footer = React.useMemo(() => <PickFooter moment={moment} onClose={onClose} testID={testID} />, [moment, onClose, testID]);
    return (
        <SuiteSheetBody width="list" setChrome={props.setChrome} title={scriptTitle(use)} subtitle={sources?.directory ?? null} testID={testID} footer={footer}>
            {sources === null ? <SuiteNoPlace testID={testID} /> : (
                <>
                    {failure === null ? null : <SurfaceStateCard testID={`${testID}-refused`} kind="warning" size="line" title={failure} />}
                    <PickList rows={rows} empty={t('workflowSuites.start.noScripts')} icon="terminal" onPick={pick} testID={testID} />
                </>
            )}
        </SuiteSheetBody>
    );
}

export const showSuiteScriptSheet = (target: SuiteSheetTarget, use: ScriptSheetProps['use']): void =>
    showSuiteSheet<ScriptSheetProps>(ScriptSheet, { title: scriptTitle(use), subtitle: target.sources?.directory ?? null, width: 'list' }, { ...target, use });

type StepSheetProps = SuiteSheetProps & Readonly<{ moment: SuiteMoment }>;

function ServiceSheet(props: StepSheetProps): React.ReactElement {
    const { draftStore, moment, onChange, onClose, sources, testID } = props;
    const services = useSuiteRead(sources?.readServices ?? null);
    const rows = React.useMemo(() => ({ ...services, value: services.value?.map(service => ({ id: service.id, title: service.name, detail: service.command })) ?? null }), [services]);
    const pick = (id: string) => {
        const service = services.value?.find(entry => entry.id === id);
        if (!service) return;
        const draft = draftStore.get();
        const block = createWorkflowLeafBlock({ kind: 'action', actionId: 'localServices.launcher.start', name: service.name }, collectWorkflowBlockIds(draft));
        onChange(addSuiteMomentStep(draft, moment, { ...block, input: service.input } as WorkflowBlock));
        onClose();
    };
    const footer = React.useMemo(() => <PickFooter moment={moment} onClose={onClose} testID={testID} />, [moment, onClose, testID]);
    return (
        <SuiteSheetBody width="list" setChrome={props.setChrome} title={t('workflowSuites.start.newService')} subtitle={sources?.directory ?? null} testID={testID} footer={footer}>
            {sources === null ? <SuiteNoPlace testID={testID} />
                : <PickList rows={rows} empty={t('workflowSuites.start.noServices')} icon="hard-drives" onPick={pick} testID={testID} />}
        </SuiteSheetBody>
    );
}

export const showSuiteServiceSheet = (target: SuiteSheetTarget, moment: SuiteMoment): void =>
    showSuiteSheet<StepSheetProps>(ServiceSheet, { title: t('workflowSuites.start.newService'), subtitle: target.sources?.directory ?? null, width: 'list' }, { ...target, moment });

type TestSheetProps = StepSheetProps & Readonly<{ accountLifetime: ServerAccountScopeLifetime | null | undefined }>;

function TestSheet(props: TestSheetProps): React.ReactElement {
    const { accountLifetime, draftStore, moment, onChange, onClose, testID } = props;
    const library = useWorkflowReferenceLibrary({ enabled: true, ...(accountLifetime === undefined ? {} : { accountLifetime }) });
    const tests = React.useMemo(() => library.options.filter(option => option.purpose === 'test' && option.unavailableReason === undefined), [library.options]);
    const { failure, hasMore, loadMore, loadMoreFailed, loadingMore, retry, status } = library;
    // The library comes in pages; its tests are only all here once every page is.
    React.useEffect(() => { if (hasMore && !loadingMore && !loadMoreFailed) loadMore(); }, [hasMore, loadMore, loadMoreFailed, loadingMore]);
    const pending = tests.length === 0 && (status === 'loading' || loadingMore);
    const rows = React.useMemo((): SuiteReadState<readonly PickRow[]> => ({ value: pending ? null : tests.map(test => ({ id: test.ref, title: test.title, detail: null })),
        error: tests.length === 0 && failure ? failure.title : null, retry }), [failure, pending, retry, tests]);
    const pick = (ref: string) => {
        const test = tests.find(entry => entry.ref === ref);
        if (!test) return;
        const draft = draftStore.get();
        onChange(addSuiteMomentStep(draft, moment, { ...createWorkflowLeafBlock({ kind: 'workflow', workflowRef: ref }, collectWorkflowBlockIds(draft)), name: test.title }));
        onClose();
    };
    const footer = React.useMemo(() => <PickFooter moment={moment} onClose={onClose} testID={testID} />, [moment, onClose, testID]);
    return (
        <SuiteSheetBody width="list" setChrome={props.setChrome} title={t('workflowSuites.start.testTitle')} subtitle={null} testID={testID} footer={footer}>
            <PickList rows={rows} empty={t('workflowSuites.start.noTests')} icon="check-square" onPick={pick} testID={testID} />
        </SuiteSheetBody>
    );
}

export const showSuiteTestSheet = (target: SuiteSheetTarget, moment: SuiteMoment, accountLifetime: TestSheetProps['accountLifetime']): void =>
    showSuiteSheet<TestSheetProps>(TestSheet, { title: t('workflowSuites.start.testTitle'), subtitle: null, width: 'list' }, { ...target, moment, accountLifetime });
