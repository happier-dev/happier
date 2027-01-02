import * as React from 'react';
import { View } from 'react-native';
import { readExplicitActionApprovalPreferenceV1 } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowResolvedInputsV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { WORKFLOW_METRIC_CROSSING_INPUT_SOURCES_V1, type WorkflowDefinitionV1, type WorkflowInputDefinition, type WorkflowMetricCrossingInputsV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { isManagedWorkspaceRefV2, WorkspaceAddressV1Schema, type WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { HappierBodyEdgeContext, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { normalizeActionsSettings } from '@/components/settings/actions/normalizeActionsSettings';
import { readProjectScriptName } from '@/components/projects/projectSetup/projectScriptPresentation';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { isWorkflowChoiceInput, isWorkflowHostBoundInput, isWorkflowPersonInput, resolveWorkflowInputTitle } from '@/components/workflows/presentation/workflowBuiltinInputPresentation';
import { BesideField, BesideSelect, type TriggerWorkflowOption } from '@/components/workflows/triggers/TriggerPopover';
import { WorkflowCheckoutField } from '@/components/workflows/editor/WorkflowCheckoutValue';
import { isProjectScriptGone, useProjectScriptChoices, WorkflowProjectScriptField, type ProjectScriptChoices } from '@/components/workflows/editor/WorkflowProjectScriptValue';
import { usePromptStackDocuments } from '@/components/settings/prompts/stacks/usePromptStackDocuments';
import { useTriggerThenOptions, useTriggerWorkflowDefinition } from '@/components/workflows/triggers/useTriggerThenOptions';
import { describeAccountWorkflowLibraryRecord } from '@/components/workflows/library/workflowLibraryCollection';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { WorkflowAccountLifetimeProvider } from '@/components/workflows/workflowAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { projectWorkflowRunInputFields } from '@/sync/domains/workflows/workflowAuthoring';
import { parseWorkflowInputTextDraft } from '@/sync/domains/workflows/workflowInputText';
import { resolveWorkflowProjectWorkspaceRefId } from '@/sync/domains/workflows/workflowProjectTarget';
import { storage, useSetting } from '@/sync/domains/state/storage';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { readCurrentProjectAccountRows } from '@/sync/store/domains/projectAccountRows';
import { t } from '@/text';

import { CheckStartsWhenOn } from './CheckLookInto';
import { projectMonitoringMetricChecks } from './monitoringMetricChecks';
import { createCheckLookStep } from './useCheckEdit';
import type { CheckAutomationInputSource, CheckLookStep, CheckOwnWorkflow, CheckSavedResponse } from './viewCheck';

const RunInputs = retryableLazy(async () => ({ default: (await import('../run/WorkflowRunComposer')).WorkflowRunInputs }));

type CrossingSource = (typeof WORKFLOW_METRIC_CROSSING_INPUT_SOURCES_V1)[number];
/** In the order a person thinks of them. */
const SOURCE_WORDS = { value: 'viewChecks.fromNumber', limit: 'viewChecks.fromLimit', period: 'viewChecks.fromDay', view: 'viewChecks.fromChart' } as const satisfies Record<CrossingSource, string>;
const SOURCES = Object.keys(SOURCE_WORDS) as readonly CrossingSource[];
const SOURCES_WITHOUT_VIEW = SOURCES.filter(source => source !== 'view');
const NUMBER_SOURCES: readonly CrossingSource[] = ['value', 'limit'];
const NO_SOURCES: readonly CrossingSource[] = [];
const FIXED = 'fixed';

/** What a check knows that this field can take as it is: a number field a number, a field of any shape everything. */
function sourcesFor(input: WorkflowInputDefinition, hasView: boolean): readonly CrossingSource[] {
    if (isWorkflowChoiceInput(input) || isWorkflowHostBoundInput(input)) return NO_SOURCES;
    return input.valueType === 'number' ? NUMBER_SOURCES : input.valueType === 'json' ? (hasView ? SOURCES : SOURCES_WITHOUT_VIEW) : NO_SOURCES;
}

const SOURCE_NAMES = {
    limit: /\b(limit|threshold|target|allowed|max|maximum|min|minimum)\b/u,
    value: /\b(value|number|count|amount|current|measured|observed|actual|reading)\b/u,
    view: /\b(chart|view|graph|diagram)\b/u,
    period: /\b(day|date|period|week|month|when|range)\b/u,
} as const satisfies Record<CrossingSource, RegExp>;
const SUGGEST_ORDER: readonly CrossingSource[] = ['limit', 'value', 'view', 'period'];

/** What goes into which field while nobody chose: by the field's name, and the number into the one number the Workflow can't do without. */
export function suggestCrossingInputs(inputs: readonly WorkflowInputDefinition[], hasView = true): WorkflowMetricCrossingInputsV1 {
    const suggested: Record<string, CrossingSource> = {};
    const isFree = (source: CrossingSource) => !Object.values(suggested).includes(source);
    for (const input of inputs) {
        const name = input.name.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/[_-]+/gu, ' ').toLowerCase();
        const source = SUGGEST_ORDER.find(candidate => sourcesFor(input, hasView).includes(candidate) && isFree(candidate) && SOURCE_NAMES[candidate].test(name));
        if (source) suggested[input.name] = source;
    }
    const left = inputs.filter(input => input.valueType === 'number' && input.required && input.default === undefined && sourcesFor(input, hasView).length > 0 && !suggested[input.name]);
    if (left.length === 1 && isFree('value')) suggested[left[0]!.name] = 'value';
    return suggested;
}

const ACCOUNT_AUTOMATIONS = { scope: 'account_all' } as const;
const AUTOMATION = 'automation:';
const PROMPT = 'prompt:';
const SCRIPT = 'script';
const NOTHING_LEFT_OUT = [] as const;
const NO_VALUES: WorkflowResolvedInputsV1 = {};
/** A script or a prompt has no fields to choose from, so all a check knows goes along under names of its own. */
const handedOverInputs = (hasView: boolean): WorkflowMetricCrossingInputsV1 =>
    Object.fromEntries((hasView ? SOURCES : SOURCES_WITHOUT_VIEW).map(source => [source, source]));

/** The check's own project, if the Account knows it as one. */
function readOwnProject(project: WorkflowTriggerSetV1['project'] | null, lifetime: ServerAccountScopeLifetime | null): WorkspaceAddressV1 | null {
    if (project?.machineId === undefined || !lifetime) return null;
    const rows = readCurrentProjectAccountRows(storage.getState());
    if (!rows || !areServerAccountScopesEqual(rows.scope, lifetime.scope)) return null;
    const id = resolveWorkflowProjectWorkspaceRefId({ machineId: project.machineId, directory: project.directory, serverId: rows.scope.serverId, workspaceRefs: rows.workspaceRefs });
    const ref = rows.workspaceRefs.find(candidate => candidate.id === id);
    return ref && !isManagedWorkspaceRefV2(ref) ? workspaceAddressFromRefV1(ref) : null;
}

/** What looks into a check of the Home is a saved Workflow that only this check starts. */
const looksIntoHomeCheck = (set: WorkflowTriggerSetV1) => set.triggers.some(trigger => trigger.kind === 'pluginEvent' && trigger.homeViewCheck !== undefined);

/**
 * The Workflows, and what starts by itself, each named as its row on the Workflows page is: one that runs a saved Workflow by that Workflow, with when it starts beside it.
 * A check isn't started by another, and what belongs to one stands in neither list.
 */
function useOwnChoices(enabled: boolean, lifetime: ServerAccountScopeLifetime | null, checkId: string | undefined): Pick<CheckOwnReads, 'options' | 'automations'> {
    const { workflowOptions } = useTriggerThenOptions({ libraryEnabled: enabled, accountLifetime: lifetime });
    const { sets } = useWorkflowTriggerSets(enabled ? ACCOUNT_AUTOMATIONS : null, lifetime, { demanded: enabled });
    return React.useMemo(() => {
        const ofChecks = new Set(sets.flatMap(set => set.target?.kind === 'workflow' && looksIntoHomeCheck(set) ? [set.target.ref] : []));
        const automations = sets.flatMap(set => {
            const { target } = set;
            if (!target || set.automationId === checkId || set.scopeSessionId || set.observationOnly || set.turnOffPending
                || looksIntoHomeCheck(set) || projectMonitoringMetricChecks([set]).length > 0) return [];
            const { name, sourceGone, triggerSummary, triggerSetOff } = describeAccountWorkflowLibraryRecord(set);
            if (sourceGone) return [];
            const workflow = target.kind === 'workflow' ? workflowOptions.find(({ ref }) => ref === target.ref)?.title : undefined;
            return [{ id: set.automationId, values: set.context?.inputs ?? NO_VALUES, ...(target.kind === 'workflow' ? { workflowRef: target.ref } : { inputs: target.definition.inputs }),
                title: workflow ?? name, subtitle: joinHappierFacts(triggerSetOff ? t('workflows.triggers.row.off') : null, triggerSummary) }];
        });
        return { options: workflowOptions.filter(({ ref }) => !ofChecks.has(ref)), automations };
    }, [sets, checkId, workflowOptions]);
}

/** What there is to choose from, and the chosen Workflow as it reads now. */
export type CheckOwnReads = Readonly<{
    options: readonly TriggerWorkflowOption[];
    automations: readonly Readonly<{
        id: string; title: string; subtitle: string;
        /** What its fields were saved with. */
        values: WorkflowResolvedInputsV1;
        /** Its fields stand in the saved Workflow it runs, or in its own. */
        workflowRef?: string; inputs?: WorkflowDefinitionV1['inputs'];
    }>[];
    prompts: Readonly<{ items: readonly Readonly<{ id: string; title: string }>[]; status: 'loading' | 'failed' | 'ready'; retry: () => void }>;
    /** Those of the chosen script's project. */
    scripts: ProjectScriptChoices;
    title: string | null;
    definition: WorkflowDefinitionV1 | null;
    status: 'idle' | 'loading' | 'failed' | 'ready';
    retry: () => void;
}>;

function useCheckOwnReads(ownRef: string | null, automationId: string | null, workspace: WorkspaceAddressV1 | null, enabled: boolean, lifetime: ServerAccountScopeLifetime | null, checkId: string | undefined): CheckOwnReads {
    const { options, automations } = useOwnChoices(enabled, lifetime, checkId);
    const ref = ownRef ?? automations.find(({ id }) => id === automationId)?.workflowRef ?? null;
    const { definition, title, status, retry } = useTriggerWorkflowDefinition(enabled ? ref : null, true, lifetime);
    const library = usePromptStackDocuments({ enabled, serverId: lifetime?.scope.serverId ?? '', purpose: 'instructions', attachedRefs: NOTHING_LEFT_OUT });
    const prompts = React.useMemo(() => ({ items: library.choices.map(({ id, label }) => ({ id, title: label })),
        status: library.admitted && library.unavailable ? 'failed' as const : library.admitted && library.loaded ? 'ready' as const : 'loading' as const, retry: library.retry }), [library.choices, library.admitted, library.unavailable, library.loaded, library.retry]);
    const scripts = useProjectScriptChoices(enabled && workspace ? { serverId: workspace.serverId, machineId: workspace.machineId, directory: workspace.rootPath } : null, true);
    return { options, automations, prompts, scripts, title, definition, status, retry };
}

/** The chosen Workflow with what goes into each of its fields. It is only read; what is set here belongs to the check. */
export function useCheckRunOwn(props: Readonly<{
    own: CheckOwnWorkflow | null;
    /** Something else that was chosen. Of these only an Automation has fields here. */
    saved: CheckSavedResponse | null;
    enabled: boolean;
    lifetime: ServerAccountScopeLifetime | null;
    onConfigure: (own: CheckOwnWorkflow) => boolean;
    onSaved: (saved: CheckSavedResponse) => boolean;
    /** The check itself, which can't start itself. */
    checkId: string | undefined;
    /** What the check is called, and who looks, for an Agent that gets a saved prompt. */
    name: string;
    home: boolean;
    hasView?: boolean;
    /** The project the check already has, which a script starts from. */
    project: WorkflowTriggerSetV1['project'] | null;
    /** Answered instead of the Account's own Workflows, to look at each state. */
    reads?: CheckOwnReads;
}>) {
    const { enabled, onConfigure, onSaved: configureSaved, hasView = true } = props;
    // A script is two choices, and until both are made nothing else has been chosen instead.
    const [started, setStarted] = React.useState<Readonly<{ workspace: WorkspaceAddressV1 | null }> | null>(null);
    const own = started ? null : props.own;
    const saved = started ? null : props.saved;
    const script = started ? { workspace: started.workspace, name: '' } : saved?.kind === 'script' ? { workspace: saved.workspace, name: saved.scriptName } : null;
    const live = useCheckOwnReads(own?.workflowRef ?? null, saved?.kind === 'automation' ? saved.automationId : null, script?.workspace ?? null, enabled && props.reads === undefined, props.lifetime, props.checkId);
    const { definition, options, automations, prompts, scripts, status, retry, title } = props.reads ?? live;
    const [rawText, setRawText] = React.useState<Readonly<Record<string, string>>>({});
    // Just chosen: once its fields are read, the ones that fit are filled in.
    const [fresh, setFresh] = React.useState<string | null>(null);
    const chosen = options.find(option => option.ref === own?.workflowRef);
    const ofAutomation = saved?.kind === 'automation' ? saved : null;
    const automation = ofAutomation ? automations.find(({ id }) => id === ofAutomation.automationId) : undefined;
    const automationInputs = React.useMemo((): CheckAutomationInputSource | null => {
        const inputs = automation?.inputs ?? (automation?.workflowRef ? definition?.inputs : undefined);
        return automation && inputs ? { automationId: automation.id, inputs } : null;
    }, [automation, definition]);
    React.useEffect(() => {
        if (fresh === null) return;
        if (own && definition && own.workflowRef === fresh) {
            setFresh(null);
            onConfigure({ ...own, crossingInputs: suggestCrossingInputs(definition.inputs, hasView) });
        } else if (automation && automationInputs && AUTOMATION + automation.id === fresh) {
            setFresh(null);
            // What it was saved with stays until somebody chooses otherwise.
            const suggested = suggestCrossingInputs(automationInputs.inputs.filter(({ name }) => automation.values[name] === undefined), hasView);
            if (Object.keys(suggested).length > 0) configureSaved({ kind: 'automation', automationId: automation.id, crossingInputs: suggested });
        }
    }, [fresh, definition, own, onConfigure, automation, automationInputs, configureSaved, hasView]);
    const crossing = own?.crossingInputs ?? ofAutomation?.crossingInputs;
    const fields = React.useMemo(() => own ? !definition ? [] : projectWorkflowRunInputFields({ inputs: definition.inputs, definition, values: own.inputs, rawTextValues: rawText })
        // Only what a check knows can be set here; its other fields stay as the Automation has them.
        : automation && automationInputs ? projectWorkflowRunInputFields({ inputs: automationInputs.inputs, values: automation.values }).filter(field => sourcesFor(field.definition, hasView).length > 0) : [],
    [own, definition, rawText, automation, automationInputs, hasView]);
    const open = React.useMemo(() => fields.filter(field => field.blocking && !crossing?.[field.definition.name]), [fields, crossing]);
    const prompt = saved?.kind === 'prompt' ? prompts.items.find(({ id }) => id === saved.promptArtifactId) : undefined;
    // Only a list that was read to its end says that something isn't there.
    const gone = own && status === 'failed' ? t('viewChecks.ownGone')
        : saved?.kind === 'prompt' && prompts.status === 'ready' && !prompt ? t('viewChecks.promptGone')
            : script?.name && isProjectScriptGone(scripts, { kind: 'named', name: script.name }) ? t('viewChecks.scriptGone') : null;
    const agent = saved?.kind === 'prompt' ? saved.step.execution : undefined;
    const onSaved = (next: CheckSavedResponse) => { if (configureSaved(next)) setStarted(null); };
    const handedOver = saved && saved.kind !== 'automation' ? saved.crossingInputs : handedOverInputs(hasView);
    const update = (name: string, next: Readonly<{ source?: CrossingSource; value?: JsonValue }>) => {
        if (!own || !definition) return;
        // A field the Workflow has no longer goes with the next change.
        const kept = <T,>(record: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(record).filter(([key]) => key !== name && definition.inputs.some(input => input.name === key)));
        onConfigure({ ...own, inputs: { ...kept(own.inputs), ...(next.value === undefined ? {} : { [name]: next.value }) },
            crossingInputs: { ...kept(own.crossingInputs), ...(next.source ? { [name]: next.source } : {}) } });
    };
    return {
        own, crossing, savedValues: automation?.values ?? null, options, automations, prompts, script, scripts, status, retry, fields, rawText, gone, handedOver, hasView,
        /** The picker's own id for what is chosen. */
        chosen: own?.workflowRef ?? (started ? SCRIPT : saved === null ? null : saved.kind === 'automation' ? AUTOMATION + saved.automationId : saved.kind === 'prompt' ? PROMPT + saved.promptArtifactId : SCRIPT),
        name: automation?.title ?? prompt?.title ?? (script?.name || null) ?? chosen?.title ?? title ?? null,
        /** The chosen prompt, which an Agent gets. */
        prompt: saved?.kind === 'prompt' ? saved : null,
        /** What still keeps it from being saved, in words; `waiting` while its fields are read. */
        problem: !enabled ? null : script && !script.workspace ? t('viewChecks.needsProject') : script && !script.name ? t('viewChecks.needsScript')
            : own === null && saved === null ? t('viewChecks.needsOwn') : gone ? gone : saved?.kind === 'prompt' && !agent?.agentTarget && !agent?.participant ? t('viewChecks.needsAgent')
            : open.length > 0 ? t('viewChecks.needsFields', { fields: open.map(field => resolveWorkflowInputTitle(field.definition)).join(', ') }) : null,
        waiting: enabled && (own !== null || automation?.workflowRef !== undefined) && status !== 'ready' && status !== 'failed',
        choose: (ref: string) => {
            const found = automations.find(({ id }) => AUTOMATION + id === ref);
            if (found) {
                if (found.id === ofAutomation?.automationId) return;
                onSaved({ kind: 'automation', automationId: found.id });
                return setFresh(ref);
            }
            if (ref === SCRIPT) return script ? undefined : setStarted({ workspace: readOwnProject(props.project, props.lifetime) });
            const document = prompts.items.find(({ id }) => PROMPT + id === ref);
            if (document) return onSaved({ kind: 'prompt', promptArtifactId: document.id, crossingInputs: handedOver,
                // The Agent stays when another prompt is chosen.
                step: saved?.kind === 'prompt' ? saved.step : { ...createCheckLookStep(props.name, props.home), document: { text: '', references: [], attachments: [] }, input: [] } });
            if (ref === own?.workflowRef || !options.some(option => option.ref === ref && option.unavailableReason === undefined)) return;
            if (!onConfigure({ workflowRef: ref, inputs: {}, crossingInputs: {} })) return;
            setStarted(null);
            setRawText({});
            setFresh(ref);
        },
        setProject: (workspace: WorkspaceAddressV1) => setStarted({ workspace }),
        setScript: (scriptName: string) => {
            if (!script?.workspace) return;
            if (!scriptName) return setStarted({ workspace: script.workspace });
            onSaved({ kind: 'script', workspace: script.workspace, scriptName, crossingInputs: handedOver });
        },
        setAgent: ({ promptArtifactId: _prompt, ...step }: CheckLookStep) => { if (saved?.kind === 'prompt') onSaved({ ...saved, step }); },
        setSource: (name: string, source: CrossingSource | null) => {
            if (!ofAutomation) return update(name, source ? { source, value: own?.inputs[name] } : { value: own?.inputs[name] });
            const kept = Object.entries(ofAutomation.crossingInputs ?? {}).filter(([key]) => key !== name && automationInputs?.inputs.some(input => input.name === key));
            const next: WorkflowMetricCrossingInputsV1 = { ...Object.fromEntries(kept), ...(source ? { [name]: source } : {}) };
            onSaved({ kind: 'automation', automationId: ofAutomation.automationId, ...(Object.keys(next).length > 0 ? { crossingInputs: next } : {}) });
        },
        setValue: (name: string, value: JsonValue | undefined) => {
            setRawText(({ [name]: _written, ...rest }) => rest);
            update(name, { value });
        },
        setText: (name: string, text: string) => {
            const input = definition?.inputs.find(candidate => candidate.name === name);
            if (!input) return;
            setRawText(current => ({ ...current, [name]: text }));
            update(name, { value: parseWorkflowInputTextDraft(input, text).value });
        },
    };
}

/** What runs, and what goes into it. */
export function CheckRunOwnFields(props: Readonly<{
    choice: ReturnType<typeof useCheckRunOwn>;
    machineId: string | null;
    computer: string;
    /** Another computer can be chosen for it. */
    change?: React.ReactNode;
    lifetime: ServerAccountScopeLifetime | null;
    pending: boolean;
    /** Beside the message the column is too narrow for a label and its field on one line. */
    beneath: boolean;
}>) {
    const { choice, computer, lifetime, beneath } = props;
    const { own, crossing, savedValues, options, automations, prompts, script, chosen, status, fields, gone, hasView } = choice;
    const styles = stylesheet;
    // One group for each kind of thing that can run.
    const items = React.useMemo(() => [...options.map(option => ({ id: option.ref, title: option.title,
        category: option.origin === 'builtin' ? t('workflows.page.blocks.builtin') : t('workflows.title'),
        ...(option.unavailableReason === undefined ? {} : { disabled: true, subtitle: option.unavailableReason }) })),
        ...automations.map(({ id, title, subtitle }) => ({ id: AUTOMATION + id, title, category: t('settingsAccount.encryptionMigrationItemKinds.automationPlural'), ...(subtitle ? { subtitle } : {}) })),
        { id: SCRIPT, title: t('viewChecks.ownScript'), category: t('viewChecks.scripts') },
        ...prompts.items.map(({ id, title }) => ({ id: PROMPT + id, title, category: t('promptLibrary.prompts') }))], [options, automations, prompts.items]);
    const mapped = fields.filter(({ definition }) => sourcesFor(definition, hasView).length > 0);
    const written = own ? fields.filter(({ definition }) => crossing?.[definition.name] === undefined && isWorkflowPersonInput(definition)) : [];
    return <View style={styles.part}>
        <WorkflowAccountLifetimeProvider value={lifetime}><ItemGroup header="none" testID="view-check.own">
            <BesideSelect testID="view-check.own.workflow" beneath={beneath} title={t('viewChecks.ownWhich')} items={items} selectedId={chosen}
                placeholder={t('common.choose')} {...(chosen === null || items.some(({ id }) => id === chosen) ? {} : { selectedLabel: choice.name ?? t(gone ? 'common.unavailable' : 'viewChecks.ownThing') })}
                invalid={gone !== null && !script} onSelect={choice.choose} />
            {script ? <BesideField beneath={beneath} title={t('sessionsList.library.project')}>
                <WorkflowCheckoutField testID="view-check.own.project" label={t('sessionsList.library.project')} value={script.workspace ?? ''} machineId={props.machineId ?? undefined}
                    onChange={next => { const workspace = WorkspaceAddressV1Schema.safeParse(next); if (workspace.success) choice.setProject(workspace.data); }} />
            </BesideField> : null}
            {script?.workspace ? <BesideField beneath={beneath} title={t('tools.script.title')}>
                <WorkflowProjectScriptField listedOnly testID="view-check.own.script" label={t('tools.script.title')} value={script.name ? { kind: 'named', name: script.name } : ''}
                    checkout={{ kind: 'literal', value: script.workspace }} scripts={choice.scripts}
                    onChange={({ selection }) => choice.setScript(readProjectScriptName(selection) ?? '')} />
            </BesideField> : null}
        </ItemGroup></WorkflowAccountLifetimeProvider>
        <HappierBodyEdgeContext.Provider value>{gone ? <SurfaceStateCard testID="view-check.own.gone" kind="error" size="line" title={gone} {...(own ? { action: { label: t('common.retry'), onPress: choice.retry } } : {})} />
            : choice.waiting ? <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /> : null}</HappierBodyEdgeContext.Provider>
        {(own && status === 'ready') || mapped.length > 0 ? <>
            <Text testID="view-check.own.fields" variant="meta" style={styles.quiet}>{t(mapped.length + written.length > 0 ? 'viewChecks.ownFields' : 'viewChecks.ownNoFields')}</Text>
            {mapped.length === 0 ? null : <ItemGroup header="none">{mapped.map(({ definition }) => {
                const { name } = definition;
                return <BesideSelect key={name} beneath={beneath} testID={`view-check.own.from.${name}`} title={resolveWorkflowInputTitle(definition)} selectedId={crossing?.[name] ?? FIXED}
                    items={[...sourcesFor(definition, hasView).map(source => ({ id: source, title: t(SOURCE_WORDS[source]) })),
                        { id: FIXED, title: savedValues?.[name] !== undefined ? t('viewChecks.savedValue') : own && isWorkflowPersonInput(definition) ? t('viewChecks.fixedValue') : t('workflows.page.blocks.notSet') }]}
                    onSelect={id => choice.setSource(name, sourcesFor(definition, hasView).find(source => source === id) ?? null)} />;
            })}</ItemGroup>}
            {!own || written.length === 0 ? null : <React.Suspense fallback={null}><WorkflowAccountLifetimeProvider value={lifetime}>
                <RunInputs flush fields={written} values={own.inputs} rawTextValues={choice.rawText} optionsConsumer={{ kind: 'workflow', workflow: own.workflowRef }}
                    onChangeText={choice.setText} onChangeValue={choice.setValue} pending={props.pending} machineId={props.machineId}
                    serverId={lifetime?.scope.serverId ?? null} prefix="view-check.own.input" />
            </WorkflowAccountLifetimeProvider></React.Suspense>}
        </> : null}
        {prompts.status === 'failed' ? <HappierBodyEdgeContext.Provider value><SurfaceStateCard testID="view-check.own.prompts" kind="error" size="line" title={t('viewChecks.promptsFailed')} action={{ label: t('common.retry'), onPress: prompts.retry }} /></HappierBodyEdgeContext.Provider> : null}
        {(script?.name || choice.prompt) && !gone ? <Text testID="view-check.own.handed" variant="meta" style={styles.quiet}>{script ? t('viewChecks.scriptGets', { names: Object.keys(choice.handedOver).join(', '), variable: 'HAPPIER_SCRIPT_INPUT' }) : t('viewChecks.promptGets', { chart: 'view' in choice.handedOver })}</Text> : null}
        {script?.name && !gone ? <CheckScriptAsks lifetime={lifetime} /> : null}
        <CheckStartsWhenOn testID="view-check.own.computer" computer={computer} change={props.change} />
    </View>;
}

/** A script that a check starts runs as one an Agent starts, so a saved "Ask first" holds for it, too. Without one, one's own check runs it at once. */
function CheckScriptAsks({ lifetime }: Readonly<{ lifetime: ServerAccountScopeLifetime | null }>) {
    // The setting here is the active Account's; for a check of another one nothing is said.
    const active = useActiveServerAccountScopeLifetime();
    const settings = useSetting('actionsSettingsV1');
    const asks = readExplicitActionApprovalPreferenceV1(PROJECT_SCRIPT_RUN_ACTION_ID_V1, normalizeActionsSettings(settings), { surface: 'agent' }) === true;
    if (!asks || !lifetime || !active || !areServerAccountScopesEqual(lifetime.scope, active.scope)) return null;
    return <Text testID="view-check.own.asks" variant="meta" style={stylesheet.quiet}>{t('viewChecks.scriptAsks')}</Text>;
}

/** What comes under the message: what runs, and that its result stands there. */
export function CheckOwnReturns({ name, icon, apart }: Readonly<{ name: string; icon: IconName; apart: boolean }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    return <View testID="view-check.own.returns" style={styles.returns}>
        <View style={styles.returnsHead}>
            <Icon name={icon} size={14} color={theme.colors.text.primary} />
            <Text variant="meta" emphasis="semiBold" style={styles.words}>{name}</Text>
        </View>
        {/* A notice the Home writes for an encrypted Account can't name its check; what came back stands with the check. */}
        <Text variant="meta" style={styles.quiet}>{t(apart ? 'viewChecks.ownReturnsApart' : 'viewChecks.ownReturns')}</Text>
    </View>;
}

const stylesheet = StyleSheet.create(theme => ({
    part: { gap: theme.space.s12 },
    // It looks out from under the message, as it follows it in the same entry.
    returns: { gap: theme.space.s4, marginTop: -theme.space.s8, marginHorizontal: theme.space.s8, padding: theme.space.s12, borderWidth: 1, borderTopWidth: 0,
        borderBottomLeftRadius: 12, borderBottomRightRadius: 12, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    returnsHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    words: { flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary },
}));
