import { LOCAL_SERVICE_START_ACTION_ID_V1 as LAUNCH, MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    BROWSER_REQUEST_RULES_ACTION_IDS_V1,
    BROWSER_VIEW_OPEN_ACTION_ID_V1 as OPEN,
} from '@happier-dev/protocol/actions/actionIdsBrowser';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 as SCRIPT } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { BrowserRequestRulesV1Schema, type BrowserAnswerRecordingV1, type BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { BrowserViewTargetV1Schema, type BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import { BrowserPlatformV1Schema, type BrowserPlatformV1 } from '@happier-dev/protocol/browser/view/v1';
import {
    ProjectOutsideServiceVariablesV1Schema,
    ProjectTestInboxLaunchBindingV1Schema,
    type ProjectTestInboxLaunchBindingV1,
} from '@happier-dev/protocol/local/services/launcher/v1';
import {
    readSecretReferenceOverlayV1Reference,
    SecretReferenceOverlayV1Schema,
    type SavedSecretReferenceV1,
} from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { DeploymentRunBranchCreateInputV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import {
    collectWorkflowBlockIds,
    createWorkflowBlockId,
    createWorkflowReferenceMapper,
    getWorkflowBlockList,
    insertWorkflowBlock,
    moveWorkflowBlockToSlot,
    removeWorkflowBlock,
    rewriteWorkflowBlockReferences,
    updateWorkflowBlock,
    walkWorkflowBlocks,
    type WorkflowBlockListRef,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowMachineCommandInputV1Schema } from '@happier-dev/protocol/workflows/stepActionsV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowActionLeafV1, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowAnswerRecordingV1, WorkflowSuiteAnswerRecordingResultV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { WorkflowEditorDraft } from './workflowEditorDraft';
import {
    insertSuiteTestStep,
    readSuiteTestRows,
    removeSuiteTestRow,
    restoreSuiteTestRow,
    type WorkflowSuiteTestRemoval,
    sharedSuiteTestSteps,
    updateSuiteTestRows,
    updateSuiteBrowserSizeExecution,
    type PerTestMoment,
} from './workflowSuiteTestGroups';
import { LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1 as STOP } from '@happier-dev/protocol/local/services/actionIdsV1';
import { createProjectServiceDeclarationTargetIdV1, ProjectServiceDeclarationRefV1Schema, type ProjectServiceDeclarationRefV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { WorkspaceAddressV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';

export { addSuiteTest, moveSuiteTest } from './workflowSuiteTestGroups';

type Binding = WorkflowActionLeafV1['input'][string];

/** The Project place, when no authored Project step already supplies its workspace. */
export type SuiteStartingStateContext = Readonly<{
    workspace?: Binding;
    /** The step that starts the app under test, where a suite starts several services. */
    appStepId?: string;
}>;

export type SuiteDatabaseLink = Readonly<{
    environmentId: string;
    targetLinkId: string;
    copy: 'schema' | 'data';
    parentBranchId?: string;
}>;

export type SuiteTestData =
    | Readonly<{ kind: 'app' }>
    | Readonly<{ kind: 'script'; when: 'once' | 'each'; script: string }>
    | Readonly<{ kind: 'local'; service: ProjectServiceDeclarationRefV1['selection']; variable: string; scripts: readonly string[] }>
    | Readonly<{ kind: 'branch'; link: SuiteDatabaseLink; scripts: readonly string[] }>;

export type SuiteTestDataWriteResult = Readonly<{ kind: 'updated'; draft: WorkflowEditorDraft }>
    | Readonly<{
        kind: 'unavailable';
        draft: WorkflowEditorDraft;
        reason: 'missing_app_launch' | 'ambiguous_app_launch' | 'app_environment_already_bound' |
            'missing_project_workspace' | 'unsupported_data_layout';
    }>;

export type SuiteOutsideService = BrowserRequestRulesV1['services'][number] & Readonly<{
    launch?: { mode: 'test'; variable: string; secret: SavedSecretReferenceV1 }
        | ({ mode: 'caught' } & ProjectTestInboxLaunchBindingV1);
}>;
export type SuiteOutsideServices = readonly SuiteOutsideService[];
export type SuiteOutsideServicesWriteResult = Readonly<{ kind: 'updated'; draft: WorkflowEditorDraft }>
    | Readonly<{
        kind: 'unavailable';
        draft: WorkflowEditorDraft;
        reason: 'missing_app_launch' | 'app_environment_already_bound' | 'unsupported_browser_rules' | 'invalid_service_binding';
    }>
    | Readonly<{ kind: 'unavailable'; draft: WorkflowEditorDraft; reason: 'ambiguous_app_launch'; appStepIds: readonly string[] }>;
export type SuiteSignIn = string | null;

export type SuiteMoment = 'beforeAll' | 'beforeEach' | 'afterEach' | 'afterAll';

export type SuiteMomentStep = Readonly<{
    moment: SuiteMoment;
    block: WorkflowBlock;
    /** It starts the app on the run's own database, so it stays where it is while that choice stands. */
    held?: true;
    /** The one test it runs with, when the tests don't all have the same steps. */
    test?: WorkflowBlock;
}>;

export type SuiteStartingState = Readonly<{
    data: SuiteTestData;
    signedInAs: SuiteSignIn;
    services: SuiteOutsideServices;
    moments: readonly SuiteMomentStep[];
    availableMoments: readonly SuiteMoment[];
    stepIds: ReadonlySet<string>;
}>;

type Action = WorkflowActionLeafV1;
type Group = Extract<WorkflowBlock, { kind: 'group' }>;

type Place = Readonly<{ list: WorkflowBlockListRef; index: number }>;
type PlacedBlock = Place & Readonly<{ block: WorkflowBlock }>;

const ROOT = { kind: 'root' } as const;
const END = { kind: 'alwaysAtEnd' } as const;
const RULES = BROWSER_REQUEST_RULES_ACTION_IDS_V1.set;
const DATA_SCRIPT_NAME = 'Prepare test data';

const literal = (value: Extract<Binding, { kind: 'literal' }>['value']): Binding => ({ kind: 'literal', value });
const valueOf = (binding: Binding | undefined) => binding?.kind === 'literal' ? binding.value : undefined;
const asAction = (block: WorkflowBlock, actionId: string): Action | undefined =>
    block.kind === 'action' && block.actionId === actionId ? block : undefined;
const groupBody = (group: Group): WorkflowBlockListRef => ({ kind: 'groupBody', groupId: group.id });
const isSetup = (block: WorkflowBlock): block is Group => block.kind === 'group' && block.purpose === 'setup';
const placed = (blocks: readonly WorkflowBlock[], list: WorkflowBlockListRef): PlacedBlock[] =>
    blocks.map((block, index) => ({ block, list, index }));

function namedScript(block: WorkflowBlock): string | undefined {
    const selection = valueOf(asAction(block, SCRIPT)?.input.selection);
    if (selection === null || typeof selection !== 'object' || Array.isArray(selection)) return undefined;
    return 'kind' in selection && selection.kind === 'named' && 'name' in selection && typeof selection.name === 'string'
        ? selection.name : undefined;
}

function containsTest(block: WorkflowBlock): boolean {
    return listWorkflowSuiteTestsV1({ blocks: [block] }).length > 0;
}

function suiteLayout(draft: WorkflowEditorDraft) {
    const testRows = readSuiteTestRows(draft);
    const sizesLoop = testRows.sizes?.block;
    const firstTest = draft.blocks.findIndex(block => block === sizesLoop || containsTest(block));
    const before = draft.blocks.slice(0, firstTest < 0 ? draft.blocks.length : firstTest);
    const setup = before.find((block): block is Group => isSetup(block) && block.onlyWhen === undefined);
    const early = placed(before, ROOT).flatMap(entry => isSetup(entry.block) && entry.block.onlyWhen === undefined
        ? placed(entry.block.body, groupBody(entry.block)) : [entry]);
    const testContainers = draft.blocks.filter(containsTest);
    const loop = !sizesLoop && testContainers.length === 1 && testContainers[0]?.kind === 'loop' ? testContainers[0] : undefined;
    const repeating = loop?.repetition.kind === 'items' && loop.repetition.execution === 'sequential' && loop.onlyWhen === undefined;
    const container = repeating ? loop.body.filter(containsTest) : [];
    const rowGroup = container.length === 1 && container[0]?.kind === 'group' &&
        container[0].purpose === undefined && container[0].onlyWhen === undefined ? container[0] : undefined;
    const rowBody = repeating ? rowGroup?.body ?? loop.body : [];
    const rowTestIndex = rowBody.findIndex(block => block.kind === 'workflow' && containsTest(block));
    const row = rowTestIndex >= 0 && rowBody.filter(containsTest).length === 1 && loop
        ? { entries: placed(rowBody, rowGroup ? groupBody(rowGroup) : { kind: 'loopBody', loopId: loop.id }), rowTestIndex, rowGroup } : undefined;
    const eachSetup = row?.entries.slice(0, row.rowTestIndex)
        .map(entry => entry.block).find((block): block is Group => isSetup(block) && block.onlyWhen === undefined);
    const perTest = row?.entries.slice(0, row.rowTestIndex).flatMap(entry => isSetup(entry.block) && entry.block.onlyWhen === undefined
        ? placed(entry.block.body, groupBody(entry.block)) : [entry]) ?? [];
    const eachEnd = row?.rowGroup ? placed(row.rowGroup.always ?? [], { kind: 'groupAlways', groupId: row.rowGroup.id }) : [];
    const end = placed(draft.alwaysAtEnd ?? [], END);
    return { before, early, setup, row, eachSetup, perTest, eachEnd, end, testRows, shared: testRows.plain ? sharedSuiteTestSteps(testRows.rows) : undefined };
}

function browserSetup(draft: WorkflowEditorDraft, layout: ReturnType<typeof suiteLayout>) {
    const opens = layout.early.flatMap(entry => {
        const action = asAction(entry.block, OPEN);
        return action ? [{ ...entry, action }] : [];
    });
    const first = opens[0];
    if (!first) return undefined;
    const session = first.action.input.browserSessionId;
    const sharesSession = (action: Action) => action.input.browserSessionId === session ||
        pluginJsonValuesEqual(action.input.browserSessionId, session);
    if (opens.some(({ action }) => !sharesSession(action))) return undefined;

    return { opens, first, session };
}

function suiteBrowserRules(draft: WorkflowEditorDraft, layout: ReturnType<typeof suiteLayout>) {
    const browser = browserSetup(draft, layout);
    const calledTests = listWorkflowSuiteTestsV1(draft).length > 0;
    const setters = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft)).filter(block => asAction(block, RULES));
    const firstOpen = layout.early.findIndex(({ block }) => asAction(block, OPEN) !== undefined);
    const prior = firstOpen < 0 ? layout.early : layout.early.slice(0, firstOpen);
    const entry = setters.length === 1 ? prior.find(({ block }) => block.id === setters[0]?.id) : undefined;
    const candidate = entry && asAction(entry.block, RULES);
    const session = candidate?.input.browserSessionId;
    const setter = candidate && ((calledTests && session === undefined) ||
        (browser && pluginJsonValuesEqual(session, browser.session))) ? candidate : undefined;
    const rules = BrowserRequestRulesV1Schema.safeParse(valueOf(setter?.input.rules));
    const canSetRules = Boolean(calledTests || browser) &&
        (setters.length === 0 || Boolean(setter && (rules.success || valueOf(setter.input.rules) === null)));
    return { browser, calledTests, entry, setter, rules, canSetRules };
}

/** The scripts that may be the suite's data. A fresh branch is the data itself, so every other script beside it is a step. */
function suiteScripts(layout: ReturnType<typeof suiteLayout>, branch: DatabaseSelection) {
    if (branch) return [];
    const representative = layout.testRows.rows[0]?.setup;
    const wrapped = layout.shared && representative ? placed(layout.shared.beforeEach, groupBody(representative)) : [];
    return [
        ...layout.early.map(entry => ({ ...entry, when: 'once' as const })),
        ...[...layout.perTest, ...wrapped].map(entry => ({ ...entry, when: 'each' as const })),
    ].flatMap(entry => {
        if (entry.list.kind !== 'groupBody' || entry.block.kind !== 'action' || entry.block.input.environmentBindings) return [];
        const script = namedScript(entry.block);
        return script !== undefined ? [{ ...entry, action: entry.block, script }] : [];
    });
}

export function refreshSuiteBrowserSizeExecution(draft: WorkflowEditorDraft): WorkflowEditorDraft {
    const layout = suiteLayout(draft);
    if (!layout.testRows.sizes) return draft;
    const database = readDatabaseSelection(layout);
    return updateSuiteBrowserSizeExecution(draft, layout.testRows, database !== undefined ||
        suiteScripts(layout, database).some(script => script.when === 'once'));
}

export function removeSuiteTest(draft: WorkflowEditorDraft, blockId: string): ReturnType<typeof removeSuiteTestRow> {
    const removed = removeSuiteTestRow(draft, blockId);
    return removed.removal ? { ...removed, draft: refreshSuiteBrowserSizeExecution(removed.draft) } : removed;
}

export function restoreSuiteTest(draft: WorkflowEditorDraft, removal: WorkflowSuiteTestRemoval): WorkflowEditorDraft {
    const restored = restoreSuiteTestRow(draft, removal);
    return restored === draft ? draft : refreshSuiteBrowserSizeExecution(restored);
}

function setupPlace(draft: WorkflowEditorDraft, moment: 'beforeAll' | 'beforeEach'): Readonly<{ draft: WorkflowEditorDraft; list: WorkflowBlockListRef }> | undefined {
    const layout = suiteLayout(draft);
    const existing = moment === 'beforeAll' ? layout.setup : layout.eachSetup;
    if (existing) return { draft, list: groupBody(existing) };
    const placement = moment === 'beforeAll' ? { list: ROOT, index: layout.before.length }
        : layout.row?.entries[layout.row.rowTestIndex];
    if (!placement) return undefined;
    const group: Group = { kind: 'group', id: newId(draft, 'setup'), purpose: 'setup', body: [] };
    return { draft: insertWorkflowBlock(draft, { list: placement.list, index: placement.index, block: group }), list: groupBody(group) };
}

function newId(draft: WorkflowEditorDraft, prefix: string): string {
    return createWorkflowBlockId(prefix, collectWorkflowBlockIds(draft));
}

function patchAction(draft: WorkflowEditorDraft, action: Action, input: Action['input']): WorkflowEditorDraft {
    return updateWorkflowBlock(draft, action.id, () => ({ ...action, input }));
}

export function readSuiteStartingState(draft: WorkflowEditorDraft): SuiteStartingState {
    const layout = suiteLayout(draft);
    const services = suiteBrowserRules(draft, layout);
    const { browser } = services;
    const branch = readDatabaseSelection(layout);
    const scripts = suiteScripts(layout, branch);
    const script = scripts.length === 1 ? scripts[0] : undefined;
    const data: SuiteTestData = branch?.choice
        ?? (script ? { kind: 'script', when: script.when, script: script.script } : { kind: 'app' });
    const profile = valueOf(browser?.first.action.input.profileId);
    const authoredProfile = typeof profile === 'string' &&
        browser?.opens.every(({ action }) => valueOf(action.input.profileId) === profile) ? profile : null;
    const signedInAs = draft.defaults.browserProfileId ?? authoredProfile;
    const signInIds = authoredProfile === null ? [] : browser?.opens.map(({ block }) => block.id) ?? [];
    const hidden = new Set([script?.action.id, services.rules.success ? services.setter?.id : undefined, ...signInIds, ...branchOwnedIds(branch)]);
    const { shared } = layout;
    const perTestMoments = ['beforeEach', 'afterEach'] as const;
    const wrappedMoments: readonly SuiteMomentStep[] = shared
        ? perTestMoments.flatMap(moment => shared[moment].map(block => ({ moment, block })))
        : layout.testRows.rows.flatMap(({ leaf, steps }) => perTestMoments.flatMap(moment => steps[moment].map(block => ({ moment, block, test: leaf }))));
    const beforeIds = new Set(layout.before.map(block => block.id));
    const remaining = draft.blocks.filter(block => !beforeIds.has(block.id) && !containsTest(block));
    const represented = [
        ...layout.early.map(({ block }) => ({ moment: 'beforeAll' as const, block })),
        ...layout.perTest.map(({ block }) => ({ moment: 'beforeEach' as const, block })),
        ...(layout.row?.entries.slice(layout.row.rowTestIndex + 1).map(({ block }) => ({ moment: 'afterEach' as const, block })) ?? []),
        ...layout.eachEnd.map(({ block }) => ({ moment: 'afterEach' as const, block })),
        ...wrappedMoments,
        ...remaining.map(block => ({ moment: 'afterAll' as const, block })),
        ...(draft.onRunFailure ?? []).map(block => ({ moment: 'afterAll' as const, block })),
        ...layout.end.map(({ block }) => ({ moment: 'afterAll' as const, block })),
    ];
    const stepIds = new Set(walkWorkflowBlocks([
        ...represented.map(({ block }) => block),
        ...layout.testRows.rows.flatMap(({ steps }) => [...steps.beforeEach, ...steps.afterEach]),
    ]).map(block => block.id));
    for (const block of [
        ...layout.before.filter(block => isSetup(block) && block.onlyWhen === undefined),
        ...(layout.row?.entries.slice(0, layout.row.rowTestIndex)
            .map(({ block }) => block).filter(block => isSetup(block) && block.onlyWhen === undefined) ?? []),
        layout.row?.rowGroup,
        ...layout.testRows.rows.flatMap(({ group, setup }) => [group, setup]),
    ]) {
        if (block) stepIds.add(block.id);
    }
    const availableMoments: SuiteMoment[] = ['beforeAll'];
    if (layout.row || shared) availableMoments.push('beforeEach');
    if (layout.row?.rowGroup || shared) availableMoments.push('afterEach');
    availableMoments.push('afterAll');
    return {
        data, signedInAs, services: services.rules.success ? readOutsideServiceBindings(draft, branch, services.rules.data.services) : [],
        moments: represented.filter(({ block }) => !hidden.has(block.id))
            .map(step => step.block.id === branch?.app.id ? { ...step, held: true as const } : step),
        availableMoments, stepIds,
    };
}

/** A missing workspace or an unsupported test layout leaves the draft unchanged. */
export function setSuiteTestData(draft: WorkflowEditorDraft, choice: SuiteTestData, context?: SuiteStartingStateContext): WorkflowEditorDraft {
    return trySetSuiteTestData(draft, choice, context).draft;
}

/** Use when the caller presents the reason a data choice is unavailable. */
export function trySetSuiteTestData(draft: WorkflowEditorDraft, choice: SuiteTestData, context?: SuiteStartingStateContext): SuiteTestDataWriteResult {
    const result = trySetSuiteTestDataInLayout(draft, choice, context);
    return result.kind === 'updated' ? { ...result, draft: refreshSuiteBrowserSizeExecution(result.draft) } : result;
}

function trySetSuiteTestDataInLayout(draft: WorkflowEditorDraft, choice: SuiteTestData, context?: SuiteStartingStateContext): SuiteTestDataWriteResult {
    if (choice.kind === 'branch' || choice.kind === 'local') return writeDatabaseSelection(draft, choice, context);
    const next = writeNonBranchData(draft, choice, context);
    if (next === draft && choice.kind === 'script') return { kind: 'unavailable', reason: 'unsupported_data_layout', draft };
    return { kind: 'updated', draft: next };
}

function writeNonBranchData(draft: WorkflowEditorDraft, choice: Exclude<SuiteTestData, { kind: 'branch' | 'local' }>, context?: SuiteStartingStateContext): WorkflowEditorDraft {
    const layout = suiteLayout(draft);
    const branch = readDatabaseSelection(layout);
    const scripts = suiteScripts(layout, branch);
    const script = scripts.length === 1 ? scripts[0] : undefined;
    if (choice.kind === 'app') {
        return removeDataScript(removeDatabaseSelection(draft, branch), script);
    }

    const workspace = script?.action.input.workspace ?? branch?.app.input.workspace
        ?? layout.early.map(({ block }) => asAction(block, LAUNCH)?.input.workspace ?? asAction(block, SCRIPT)?.input.workspace)
            .find(binding => binding !== undefined)
        ?? context?.workspace;
    if (!workspace || scripts.length > 1 || (choice.when === 'each' && !layout.row && !layout.shared)) return draft;

    const next = removeDatabaseSelection(draft, branch);
    const input = {
        ...script?.action.input,
        workspace,
        selection: literal({ kind: 'named', name: choice.script }),
    };
    if (layout.shared && (choice.when === 'each' || script?.when === 'each')) {
        const rowIndex = layout.shared.beforeEach.findIndex(block => block.id === script?.action.id);
        if (choice.when === 'each' && rowIndex >= 0) {
            return updateSuiteTestRows(next, layout.testRows.rows, steps => ({
                ...steps,
                beforeEach: steps.beforeEach.map((block, index) => index === rowIndex && block.kind === 'action'
                    ? { ...block, input: { ...block.input, selection: input.selection } } : block),
            }));
        }
        const block: Action = script
            ? { ...script.action, input }
            : { kind: 'action', id: newId(next, 'test-data'), name: DATA_SCRIPT_NAME, actionId: SCRIPT, input };
        return addSuiteMomentStep(removeDataScript(next, script), choice.when === 'each' ? 'beforeEach' : 'beforeAll', block, 0);
    }
    if (script?.when === choice.when) return patchAction(next, script.action, input);

    const destination = setupPlace(next, choice.when === 'each' ? 'beforeEach' : 'beforeAll');
    if (!destination) return draft;
    if (script) {
        const moved = moveWorkflowBlockToSlot(destination.draft, script.action.id, { list: destination.list, index: 0 });
        if (moved === destination.draft) return draft;
        return patchAction(moved, script.action, input);
    }
    const block: Action = { kind: 'action', id: newId(next, 'test-data'), name: DATA_SCRIPT_NAME, actionId: SCRIPT, input };
    return insertWorkflowBlock(destination.draft, { list: destination.list, index: 0, block });
}

function removeDataScript(draft: WorkflowEditorDraft, script: ReturnType<typeof suiteScripts>[number] | undefined): WorkflowEditorDraft {
    if (!script) return draft;
    return editWrappedMoment(draft, script.action.id) ?? removeMomentBlock(draft, script.action.id);
}

function removeMomentBlock(draft: WorkflowEditorDraft, blockId: string): WorkflowEditorDraft {
    const setup = draft.blocks.find(block => isSetup(block) && block.body.length === 1 && block.body[0]?.id === blockId &&
        !block.name && !block.onlyWhen && !block.always?.length);
    return removeWorkflowBlock(draft, setup?.id ?? blockId).draft;
}

/** The app among the services a suite starts: the one that already carries its outside services, else the chosen one, else each that could be it. */
function selectSuiteApps(launches: readonly Action[], appStepId?: string, mailboxId?: string): readonly Action[] {
    const candidates = launches.filter(({ input }) => !input.runDatabase);
    const bound = candidates.filter(({ input }) => input.outsideServiceVariables);
    if (bound.length > 0) return bound;
    const apps = candidates.filter(({ input }) => mailboxId === undefined || valueOf(input.targetId) !== mailboxId);
    const chosen = apps.filter(({ id }) => id === appStepId);
    return chosen.length > 0 ? chosen : apps;
}

function outsideServiceApps(draft: WorkflowEditorDraft, branch: DatabaseSelection, appStepId?: string, mailboxId?: string) {
    if (branch) return [branch.app];
    const launches = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft)).flatMap(block => asAction(block, LAUNCH) ?? []);
    return selectSuiteApps(launches, appStepId, mailboxId);
}

function readOutsideServiceBindings(
    draft: WorkflowEditorDraft,
    branch: DatabaseSelection,
    services: BrowserRequestRulesV1['services'],
): SuiteOutsideServices {
    const [app, other] = outsideServiceApps(draft, branch);
    if (!app || other) return services;
    const variables = ProjectOutsideServiceVariablesV1Schema.safeParse(valueOf(app.input.outsideServiceVariables));
    if (!variables.success) return services;
    const testSecrets = SecretReferenceOverlayV1Schema.safeParse(valueOf(app.input.testSecrets));
    const inbox = ProjectTestInboxLaunchBindingV1Schema.safeParse(valueOf(app.input.testInbox));
    return services.map(service => {
        if (!Object.hasOwn(variables.data, service.id)) return service;
        const variable = variables.data[service.id];
        if (typeof variable !== 'string') return service;
        if (service.mode === 'block' && inbox.success && variable === inbox.data.variable) {
            return { ...service, launch: { mode: 'caught', ...inbox.data } };
        }
        const secret = testSecrets.success && readSecretReferenceOverlayV1Reference(testSecrets.data, variable);
        return service.mode === 'passThrough' && secret ? { ...service, launch: { mode: 'test', variable, secret } } : service;
    });
}

export function setSuiteOutsideServices(draft: WorkflowEditorDraft, services: SuiteOutsideServices): WorkflowEditorDraft {
    return trySetSuiteOutsideServices(draft, services).draft;
}

/** `appStepId` answers an `ambiguous_app_launch`: the step, of those it names, that starts the app under test. */
export function trySetSuiteOutsideServices(draft: WorkflowEditorDraft, services: SuiteOutsideServices, appStepId?: string): SuiteOutsideServicesWriteResult {
    const refuse = (reason: Exclude<Extract<SuiteOutsideServicesWriteResult, { kind: 'unavailable' }>['reason'], 'ambiguous_app_launch'>): SuiteOutsideServicesWriteResult =>
        ({ kind: 'unavailable', draft, reason });
    const selections = services.flatMap(({ id, launch }) => launch ? [{ id, launch }] : []);
    const layout = suiteLayout(draft);
    const mailboxId = selections.flatMap(({ launch }) => launch.mode === 'caught' ? [launch.serviceId] : [])[0];
    const apps = outsideServiceApps(draft, readDatabaseSelection(layout), appStepId, mailboxId);
    const [app, other] = apps;
    if (selections.length && !app) return refuse('missing_app_launch');
    if (selections.length && other) return { kind: 'unavailable', draft, reason: 'ambiguous_app_launch', appStepIds: apps.map(({ id }) => id) };
    const browserRules = suiteBrowserRules(draft, layout);
    if (!browserRules.canSetRules) return refuse('unsupported_browser_rules');
    const rules = BrowserRequestRulesV1Schema.safeParse({
        v: 1,
        services: services.map(({ launch, ...service }) => launch
            ? { ...service, mode: launch.mode === 'test' ? 'passThrough' : 'block' }
            : service),
    });
    if (!rules.success) return refuse('invalid_service_binding');
    const next = writeSuiteBrowserRules(draft, rules.data, browserRules);
    if (!app || other) return { kind: 'updated', draft: next };
    const { outsideServiceVariables, testSecrets, testInbox, ...previous } = app.input;
    if (!selections.length) {
        return { kind: 'updated', draft: outsideServiceVariables ? patchAction(next, app, previous) : next };
    }
    if (!outsideServiceVariables && (testSecrets || testInbox)) return refuse('app_environment_already_bound');
    const variables = ProjectOutsideServiceVariablesV1Schema.safeParse(Object.fromEntries(
        selections.map(({ id, launch }) => [id, launch.variable]),
    ));
    const tests = selections.flatMap(({ launch }) => launch.mode === 'test' ? [[launch.variable, launch.secret]] : []);
    const caught = selections.flatMap(({ launch }) => launch.mode === 'caught'
        ? [{ serviceId: launch.serviceId, variable: launch.variable }] : []);
    const overlay = tests.length ? SecretReferenceOverlayV1Schema.safeParse({ v: 1, bindings: Object.fromEntries(tests) }) : undefined;
    const inbox = caught.length ? ProjectTestInboxLaunchBindingV1Schema.safeParse(caught[0]) : undefined;
    if (!variables.success || new Set(Object.values(variables.data)).size !== selections.length || caught.length > 1 ||
        overlay?.success === false || inbox?.success === false) return refuse('invalid_service_binding');
    return { kind: 'updated', draft: patchAction(next, app, {
        ...previous,
        outsideServiceVariables: literal(variables.data),
        ...(overlay?.success ? { testSecrets: literal(overlay.data) } : {}),
        ...(inbox?.success ? { testInbox: literal(inbox.data) } : {}),
    }) };
}

/** Called tests get one suite Setup rule; a standalone Browser keeps its authored session. */
function writeSuiteBrowserRules(
    draft: WorkflowEditorDraft,
    rules: BrowserRequestRulesV1,
    { browser, calledTests, entry, setter }: ReturnType<typeof suiteBrowserRules>,
): WorkflowEditorDraft {
    if (rules.services.length === 0) return setter ? removeMomentBlock(draft, setter.id) : draft;
    const { browserSessionId: _session, ...previous } = setter?.input ?? {};
    const input = {
        ...previous,
        ...(!calledTests && browser?.session ? { browserSessionId: browser.session } : {}),
        rules: literal(rules),
    };
    const block: Action = setter ? { ...setter, input }
        : { kind: 'action', id: newId(draft, 'outside-services'), actionId: RULES, input };
    if (setter && (!calledTests || entry?.list.kind === 'groupBody')) return patchAction(draft, setter, input);
    if (!calledTests && browser) {
        return insertWorkflowBlock(draft, { list: browser.first.list, index: browser.first.index, block });
    }
    const next = setter ? removeWorkflowBlock(draft, setter.id).draft : draft;
    const nextLayout = suiteLayout(next);
    const firstOpen = nextLayout.early.find(({ block: step }) => asAction(step, OPEN));
    const suiteSetup = nextLayout.setup;
    const firstOpenRoot = firstOpen && next.blocks.findIndex(step =>
        step.id === (firstOpen.list.kind === 'groupBody' ? firstOpen.list.groupId : firstOpen.block.id));
    if (firstOpenRoot !== undefined &&
        (!suiteSetup || next.blocks.findIndex(step => step.id === suiteSetup.id) > firstOpenRoot)) {
        const setup: Group = { kind: 'group', purpose: 'setup', id: newId(next, 'setup'), body: [block] };
        return insertWorkflowBlock(next, { list: ROOT, index: firstOpenRoot, block: setup });
    }
    const place = setupPlace(next, 'beforeAll');
    return place ? insertWorkflowBlock(place.draft, { list: place.list, index: 0, block }) : draft;
}

export const hasSuiteServiceAnswers = (service: SuiteOutsideService): boolean => Boolean(service.recordingFile || service.answers?.length);

/** Faked, with nothing to answer from: neither answers of its own nor a file. */
export const isFakedWithoutAnswers = (service: SuiteOutsideService): boolean => service.mode === 'answers' && !hasSuiteServiceAnswers(service);

/** The other services a run that records `serviceId` would stop at, as it does at any request without an answer. */
export const listSuiteRecordingBlockers = (services: SuiteOutsideServices, serviceId: string): SuiteOutsideServices =>
    services.filter(service => service.id !== serviceId && isFakedWithoutAnswers(service) && service.unanswered !== 'pass');

/** Apply the intent only to the definition passed to Start with changes. */
export function prepareSuiteAnswerRecording(
    draft: WorkflowEditorDraft, serviceId: string, record: BrowserAnswerRecordingV1,
): WorkflowEditorDraft | null {
    if (draft.purpose !== 'suite' || listWorkflowSuiteTestsV1(draft).length === 0) return null;
    const services = readSuiteStartingState(draft).services;
    if (!services.some(service => service.id === serviceId)) return null;
    const changed = setSuiteOutsideServices(draft, services.map(service => {
        if (service.id !== serviceId) return service;
        const { answers: _answers, recordingFile: _file, unanswered: _unanswered, ...live } = service;
        return { ...live, mode: 'passThrough', record };
    }));
    return changed === draft ? null : changed;
}

export function readSuiteAnswerRecording(
    runState: string, recording: WorkflowAnswerRecordingV1 | null | undefined,
): WorkflowAnswerRecordingV1 | undefined {
    if (recording?.status !== 'recording') return recording ?? undefined;
    switch (runState) {
        case 'succeeded': return undefined;
        case 'interrupted':
        case 'outcome_uncertain':
        case 'failed':
        case 'cancelled':
        case 'skipped':
            return { status: 'unsaved', count: recording.count ?? 0, errorCode: 'browser_har_run_did_not_pass' };
        default:
            return recording;
    }
}

export function applySuiteRecordedAnswers(
    draft: WorkflowEditorDraft,
    outcome: WorkflowAnswerRecordingV1 | WorkflowSuiteAnswerRecordingResultV1 | null | undefined,
    expectedService?: SuiteOutsideService,
): WorkflowEditorDraft {
    if (!outcome || ('status' in outcome && outcome.status !== 'saved')) return draft;
    const services = readSuiteStartingState(draft).services;
    const service = services.find(item => item.id === outcome.serviceId);
    if (!service) return draft;
    if ('kind' in outcome) {
        if (service.mode === 'answers' && sameStrictJsonValue(service.answers, outcome.answers)) return draft;
        if (!expectedService || !sameStrictJsonValue(service, expectedService)) return draft;
        const { record: _record, recordingFile: _file, ...saved } = service;
        return setSuiteOutsideServices(draft, services.map(item => item === service
            ? { ...saved, mode: 'answers', answers: outcome.answers }
            : item));
    }
    if (service.mode === 'answers' && service.recordingFile === outcome.file) return draft;
    const { answers: _answers, record: _record, ...saved } = service;
    return setSuiteOutsideServices(draft, services.map(item => item === service
        ? { ...saved, mode: 'answers', recordingFile: outcome.file }
        : item));
}

export function setSuiteSignIn(draft: WorkflowEditorDraft, profile: SuiteSignIn): WorkflowEditorDraft {
    const browser = browserSetup(draft, suiteLayout(draft));
    const { browserProfileId, ...defaults } = draft.defaults;
    const callsTests = listWorkflowSuiteTestsV1(draft).length > 0;
    const next = (callsTests || browserProfileId !== undefined) && profile !== (browserProfileId ?? null)
        ? { ...draft, defaults: profile === null ? defaults : { ...defaults, browserProfileId: profile } }
        : draft;
    // Keep supporting authored Opens, including those with their own Browser ID.
    if (!browser || browser.opens.some(({ action }) =>
        (action.input.profileId && action.input.profileId.kind !== 'literal') ||
        ['embedded', 'userBrowser'].some(engine => valueOf(action.input.engineOverride) === engine))) return next;
    return browser.opens.reduce((updated, { action }) => {
        const { profileId: _profileId, ...input } = action.input;
        return patchAction(updated, action, profile === null ? input : { ...input, profileId: literal(profile) });
    }, next);
}

function momentPlace(draft: WorkflowEditorDraft, moment: SuiteMoment, index: number | undefined) {
    if (moment === 'beforeAll' || moment === 'beforeEach') {
        const setup = setupPlace(draft, moment);
        if (!setup) return undefined;
        return { ...setup, index: index ?? getWorkflowBlockList(setup.draft, setup.list)?.length ?? 0 };
    }
    const rowGroup = moment === 'afterEach' ? suiteLayout(draft).row?.rowGroup : undefined;
    if (moment === 'afterEach' && !rowGroup) return undefined;
    const list: WorkflowBlockListRef = rowGroup ? { kind: 'groupAlways', groupId: rowGroup.id } : END;
    return { draft, list, index: index ?? getWorkflowBlockList(draft, list)?.length ?? 0 };
}

export function addSuiteMomentStep(draft: WorkflowEditorDraft, moment: SuiteMoment, block: WorkflowBlock, index?: number): WorkflowEditorDraft {
    const next = addSuiteMomentStepInLayout(draft, moment, block, index);
    return next === draft ? draft : refreshSuiteBrowserSizeExecution(next);
}

function addSuiteMomentStepInLayout(draft: WorkflowEditorDraft, moment: SuiteMoment, block: WorkflowBlock, index?: number): WorkflowEditorDraft {
    const ids = collectWorkflowBlockIds(draft);
    if ([...collectWorkflowBlockIds({ ...draft, onRunFailure: [], alwaysAtEnd: [], blocks: [block] })].some(id => ids.has(id))) return draft;
    if (isPerTestMoment(moment)) {
        const { rows, plain } = readSuiteTestRows(draft);
        if (plain && sharedSuiteTestSteps(rows)) return insertSuiteTestStep(draft, rows, moment, block, index);
    }
    const place = momentPlace(draft, moment, index);
    return place ? insertWorkflowBlock(place.draft, { list: place.list, index: place.index, block }) : draft;
}

export function addSuiteCommand(draft: WorkflowEditorDraft, moment: SuiteMoment, command: string): WorkflowEditorDraft {
    if (!WorkflowMachineCommandInputV1Schema.shape.command.safeParse(command).success) return draft;
    return addSuiteMomentStep(draft, moment, {
        kind: 'action', id: newId(draft, 'command'), actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
        input: { command: literal(command) },
    });
}

/** The page of the app a suite opens itself. */
export type SuitePage = Readonly<{ target: BrowserViewTargetV1; platform: BrowserPlatformV1 }>;

/** The first page whose address stands in a step; null for a suite whose tests open the app, or that gets its address from a step. */
export function readSuitePage(draft: WorkflowEditorDraft): SuitePage | null {
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft))) {
        const input = asAction(block, OPEN)?.input;
        const target = BrowserViewTargetV1Schema.safeParse(valueOf(input?.target));
        if (!target.success) continue;
        const platform = BrowserPlatformV1Schema.safeParse(valueOf(input?.platform));
        return { target: target.data, platform: platform.success ? platform.data : 'web' };
    }
    return null;
}

/** The command of a step that runs one; null for every other step, and for one that takes its command from elsewhere. */
export function readSuiteCommand(block: WorkflowBlock): string | null {
    const command = valueOf(asAction(block, MACHINES_COMMAND_RUN_ACTION_ID_V1)?.input.command);
    return typeof command === 'string' ? command : null;
}

/** Tests that all have the same steps keep the same command. */
export function setSuiteCommand(draft: WorkflowEditorDraft, blockId: string, command: string): WorkflowEditorDraft {
    if (!WorkflowMachineCommandInputV1Schema.shape.command.safeParse(command).success) return draft;
    const change = (block: WorkflowBlock): WorkflowBlock => {
        const action = asAction(block, MACHINES_COMMAND_RUN_ACTION_ID_V1);
        return action ? { ...action, input: { ...action.input, command: literal(command) } } : block;
    };
    const wrapped = findWrappedStep(draft, blockId);
    if (!wrapped) return updateWorkflowBlock(draft, blockId, change);
    return updateSuiteTestRows(draft, wrapped.rows, steps => ({
        ...steps, [wrapped.from]: steps[wrapped.from].map((block, position) => position === wrapped.index ? change(block) : block),
    }));
}

/** `index` counts the moment's own steps as `readSuiteStartingState` lists them (for a step of one test, that test's), the moved one included. */
export function moveSuiteMomentStep(draft: WorkflowEditorDraft, blockId: string, moment: SuiteMoment, index?: number): WorkflowEditorDraft {
    const next = moveSuiteMomentStepInLayout(draft, blockId, moment, index);
    return next === draft ? draft : refreshSuiteBrowserSizeExecution(next);
}

function moveSuiteMomentStepInLayout(draft: WorkflowEditorDraft, blockId: string, moment: SuiteMoment, index?: number): WorkflowEditorDraft {
    const { moments } = readSuiteStartingState(draft);
    const entry = moments.find(({ block }) => block.id === blockId);
    if (!entry || entry.held) return draft;
    const shown = moments.filter(step => step.moment === moment && (!isPerTestMoment(moment) || step.test?.id === entry.test?.id)).map(({ block }) => block.id);
    if (index !== undefined && shown[index] === blockId) return draft;
    // The data step and others with a line of their own share these lists, so a place is found beside a listed step.
    const placeIn = (list: readonly WorkflowBlock[]) => {
        if (index === undefined) return undefined;
        const before = list.findIndex(({ id }) => id === shown[index]);
        if (before >= 0) return before;
        const after = list.findIndex(({ id }) => id === shown.filter(known => known !== blockId).at(-1));
        return after >= 0 ? after + 1 : Math.min(index, list.length);
    };
    const wrapped = editWrappedMoment(draft, blockId, isPerTestMoment(moment) ? { moment, placeIn } : undefined);
    if (wrapped) return isPerTestMoment(moment) ? wrapped : addSuiteMomentStep(wrapped, moment, entry.block, index);
    const { rows, plain } = readSuiteTestRows(draft);
    if (isPerTestMoment(moment) && plain && sharedSuiteTestSteps(rows)) {
        return addSuiteMomentStep(removeMomentBlock(draft, blockId), moment, entry.block, index);
    }
    const slot = momentPlace(draft, moment, undefined);
    if (!slot) return draft;
    const place = { ...slot, index: placeIn(getWorkflowBlockList(slot.draft, slot.list) ?? []) ?? slot.index };
    const moved = moveWorkflowBlockToSlot(place.draft, blockId, place);
    return moved === place.draft ? draft : moved;
}

export function removeSuiteMomentStep(draft: WorkflowEditorDraft, blockId: string): WorkflowEditorDraft {
    const next = removeSuiteMomentStepInLayout(draft, blockId);
    return next === draft ? draft : refreshSuiteBrowserSizeExecution(next);
}

function removeSuiteMomentStepInLayout(draft: WorkflowEditorDraft, blockId: string): WorkflowEditorDraft {
    return readSuiteStartingState(draft).moments.some(({ block, held }) => block.id === blockId && !held)
        ? editWrappedMoment(draft, blockId) ?? removeMomentBlock(draft, blockId) : draft;
}

function isPerTestMoment(moment: SuiteMoment): moment is PerTestMoment {
    return moment === 'beforeEach' || moment === 'afterEach';
}

/** A step inside the tests' own groups, and every test that has the same one. */
function findWrappedStep(draft: WorkflowEditorDraft, blockId: string) {
    const { rows, plain } = readSuiteTestRows(draft);
    const owner = rows.find(({ steps }) => [...steps.beforeEach, ...steps.afterEach].some(block => block.id === blockId));
    if (!owner) return undefined;
    const from: PerTestMoment = owner.steps.beforeEach.some(block => block.id === blockId) ? 'beforeEach' : 'afterEach';
    return { owner, from, index: owner.steps[from].findIndex(block => block.id === blockId), rows: plain && sharedSuiteTestSteps(rows) ? rows : [owner] };
}

function editWrappedMoment(
    draft: WorkflowEditorDraft,
    blockId: string,
    destination?: Readonly<{ moment: PerTestMoment; placeIn: (list: readonly WorkflowBlock[]) => number | undefined }>,
): WorkflowEditorDraft | undefined {
    const wrapped = findWrappedStep(draft, blockId);
    if (!wrapped) return undefined;
    const { from, index, owner } = wrapped;
    // Every test runs the same steps in the same order, so the place found in one holds for all.
    const target = destination?.placeIn(owner.steps[destination.moment].filter(block => block.id !== blockId));
    return updateSuiteTestRows(draft, wrapped.rows, steps => {
        const block = steps[from][index]!;
        const next = { ...steps, [from]: steps[from].filter((_, position) => position !== index) };
        if (!destination) return next;
        const to = next[destination.moment];
        const at = Math.min(target ?? to.length, to.length);
        return { ...next, [destination.moment]: [...to.slice(0, at), block, ...to.slice(at)] };
    });
}

/** Whose database a fresh branch is made on: the one platform the steps below know. */
export const SUITE_BRANCH_PLATFORM = 'Neon';
export const SUITE_BRANCH_PLUGIN_ID = 'happier.deploy.neon';
const CREATE_BRANCH = `${SUITE_BRANCH_PLUGIN_ID}/actions/branches-create`;
const REMOVE_BRANCH = `${SUITE_BRANCH_PLUGIN_ID}/actions/branches-delete`;

const result = (blockId: string, ...path: string[]) => ({
    kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path,
});

function readDatabaseSelection(layout: ReturnType<typeof suiteLayout>) {
    const creates = layout.early.flatMap(({ block, list }) => {
        const action = asAction(block, CREATE_BRANCH) ?? (asAction(block, LAUNCH)?.input.runDatabase ? asAction(block, LAUNCH) : undefined);
        return action && list.kind === 'groupBody' ? [{ action, list }] : [];
    });
    const [first] = creates;
    if (!first || creates.length !== 1) return undefined;
    const { action: create, list } = first;
    const environmentId = valueOf(create.input.environmentId);
    const targetLinkId = valueOf(create.input.targetLinkId);
    const initialization = valueOf(create.input.initialization);
    const isLocal = create.actionId === LAUNCH;
    const service = ProjectServiceDeclarationRefV1Schema.safeParse(valueOf(create.input.declaration));
    const localInput = valueOf(create.input.runDatabase);
    const variable = localInput && typeof localInput === 'object' && 'variable' in localInput ? localInput.variable : undefined;
    if (isLocal && (!service.success || typeof variable !== 'string')) return undefined;
    if (!isLocal && (typeof environmentId !== 'string' || typeof targetLinkId !== 'string' ||
        (create.input.initialization && initialization !== 'parent-schema' && initialization !== 'parent-data'))) return undefined;

    const compact = DeploymentRunBranchCreateInputV1Schema.safeParse(Object.fromEntries(
        Object.entries(create.input).map(([field, binding]) => [field, binding.kind === 'literal' ? binding.value : binding]),
    ));
    const short = isLocal || compact.success;
    const correlation = result(list.groupId, create.id, 'correlation');
    const removals = layout.end.flatMap(({ block }) => {
        const remove = asAction(block, isLocal ? STOP : REMOVE_BRANCH);
        if (!remove || !pluginJsonValuesEqual(remove.input.correlation, correlation)) return [];
        const paired = isLocal
            ? Object.keys(remove.input).length === 2 && pluginJsonValuesEqual(remove.input.machineId, create.input.machineId) &&
                pluginJsonValuesEqual(remove.onlyWhen, { kind: 'exists', value: correlation })
            : short
            ? Object.keys(remove.input).length === 2 && valueOf(remove.input.v) === 1 &&
                pluginJsonValuesEqual(remove.onlyWhen, { kind: 'exists', value: correlation })
            : pluginJsonValuesEqual(remove.input.branchId, result(list.groupId, create.id, 'branchId')) &&
                pluginJsonValuesEqual(remove.input.environmentId, create.input.environmentId) &&
                pluginJsonValuesEqual(remove.input.targetLinkId, create.input.targetLinkId);
        return paired ? [remove] : [];
    });
    const [remove] = removals;
    if (!remove || removals.length !== 1) return undefined;

    const bindings = result(create.id, 'environmentBindings');
    const consumers = layout.early.filter(entry => entry.list.kind === 'groupBody' && entry.list.groupId === list.groupId &&
        entry.block.kind === 'action' && pluginJsonValuesEqual(entry.block.input.environmentBindings, bindings));
    const apps = consumers.flatMap(({ block }) => asAction(block, LAUNCH) ?? []);
    const scripts = consumers.flatMap(({ block }) => {
        const name = namedScript(block);
        return name !== undefined && block.kind === 'action' ? [{ action: block, name }] : [];
    });
    const [app] = apps;
    if (!app || apps.length !== 1 || consumers.length !== scripts.length + 1 ||
        (short && consumers.at(-1)?.block.id !== app.id)) return undefined;

    const scriptNames = scripts.map(({ name }) => name);
    const choice: Extract<SuiteTestData, { kind: 'branch' | 'local' }> | undefined =
        isLocal && service.success && typeof variable === 'string'
            ? { kind: 'local', service: service.data.selection, variable, scripts: scriptNames }
            : typeof environmentId === 'string' && typeof targetLinkId === 'string'
                ? { kind: 'branch', scripts: scriptNames,
                    link: { environmentId, targetLinkId, copy: initialization === 'parent-data' ? 'data' : 'schema',
                        ...(compact.success && compact.data.parentBranchId !== undefined ? { parentBranchId: compact.data.parentBranchId } : {}) } }
                : undefined;
    if (!choice) return undefined;
    return { choice, create, remove, app, scripts, list, bindings, short };
}

type DatabaseSelection = ReturnType<typeof readDatabaseSelection>;

function branchOwnedIds(branch: DatabaseSelection): readonly string[] {
    return branch ? [branch.create.id, branch.remove.id, ...branch.scripts.map(({ action }) => action.id)] : [];
}

function removeDatabaseSelection(draft: WorkflowEditorDraft, branch: DatabaseSelection): WorkflowEditorDraft {
    if (!branch) return draft;
    const { environmentBindings: _branchBindings, ...appInput } = branch.app.input;
    return [branch.create, branch.remove, ...branch.scripts.map(({ action }) => action)].reduce(
        (next, action) => removeWorkflowBlock(next, action.id).draft,
        patchAction(draft, branch.app, appInput),
    );
}

function shortBranchInput(link: SuiteDatabaseLink): Action['input'] {
    return {
        v: literal(1), environmentId: literal(link.environmentId), targetLinkId: literal(link.targetLinkId),
        initialization: literal(link.copy === 'data' ? 'parent-data' : 'parent-schema'),
        ...(link.parentBranchId === undefined ? {} : { parentBranchId: literal(link.parentBranchId) }),
    };
}

function branchSeed(draft: WorkflowEditorDraft, workspace: Binding, environmentBindings: Binding, name: string): Action {
    return {
        kind: 'action', id: newId(draft, 'seed-data'), actionId: SCRIPT,
        input: { workspace, environmentBindings, selection: literal({ kind: 'named', name }) },
    };
}

function writeDatabaseSelection(
    draft: WorkflowEditorDraft,
    choice: Extract<SuiteTestData, { kind: 'branch' | 'local' }>,
    context?: SuiteStartingStateContext,
): SuiteTestDataWriteResult {
    const unavailable = (reason: Extract<SuiteTestDataWriteResult, { kind: 'unavailable' }>['reason']): SuiteTestDataWriteResult =>
        ({ kind: 'unavailable', draft, reason });
    const layout = suiteLayout(draft);
    const branch = readDatabaseSelection(layout);
    const invocations = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft));
    const launches = invocations.flatMap(block => asAction(block, LAUNCH) ?? []);
    const apps = layout.early.flatMap(entry => {
        const app = asAction(entry.block, LAUNCH);
        return app ? [{ ...entry, app }] : [];
    });
    if (!branch && launches.length === 0) return unavailable('missing_app_launch');
    const selected = selectSuiteApps(apps.map(({ app }) => app), context?.appStepId);
    if (!branch && selected.length > 1) return unavailable('ambiguous_app_launch');
    const launch = apps.find(({ app }) => app === selected[0]);
    if (!branch && (!launch || invocations.some(block => asAction(block, CREATE_BRANCH) || asAction(block, REMOVE_BRANCH) || asAction(block, LAUNCH)?.input.runDatabase))) {
        return unavailable('unsupported_data_layout');
    }
    if (!branch && launch?.app.input.environmentBindings) return unavailable('app_environment_already_bound');
    const app = branch?.app ?? launch!.app;
    const authoredScripts = suiteScripts(layout, branch);
    if (authoredScripts.length > 1) return unavailable('unsupported_data_layout');
    const workspace = app.input.workspace ?? authoredScripts[0]?.action.input.workspace ?? context?.workspace;
    if (choice.scripts.length > (branch?.scripts.length ?? 0) && !workspace) return unavailable('missing_project_workspace');

    let next = removeDataScript(draft, authoredScripts[0]);
    const place = WorkspaceAddressV1Schema.safeParse(valueOf(workspace));
    if (choice.kind === 'local' && (!place.success || !place.data.machineId || !workspace)) return unavailable('missing_project_workspace');
    const createInput: Action['input'] = choice.kind === 'branch' ? shortBranchInput(choice.link) : {
        workspace: workspace!,
        machineId: literal(place.data!.machineId!),
        declaration: literal({ workspaceRefId: place.data!.workspaceId, selection: choice.service }),
        targetId: literal(createProjectServiceDeclarationTargetIdV1({
            id: place.data!.workspaceId, serverId: place.data!.serverId, machineId: place.data!.machineId!,
        }, choice.service)),
        runDatabase: literal({ variable: choice.variable }),
    };
    if (branch && choice.kind === 'branch' && branch.choice.kind === 'branch') {
        const changedLink = choice.link.environmentId !== branch.choice.link.environmentId ||
            choice.link.targetLinkId !== branch.choice.link.targetLinkId;
        next = patchAction(next, branch.create, branch.short || changedLink ? createInput : {
            ...branch.create.input, initialization: createInput.initialization!,
        });
        if (changedLink && !branch.short) {
            const correlation = result(branch.list.groupId, branch.create.id, 'correlation');
            next = updateWorkflowBlock(next, branch.remove.id, () => ({
                ...branch.remove, input: { v: literal(1), correlation }, onlyWhen: { kind: 'exists', value: correlation },
            }));
        }
        next = updateBranchScripts(next, branch.list, app, branch.bindings, workspace, branch.scripts, choice.scripts);
        return { kind: 'updated', draft: next };
    }

    // Keep creation, scripts and launch in the same scope so the app receives the private connection.
    if (branch) next = removeDatabaseSelection(next, branch);
    const unboundApp = branch ? { ...app, input: Object.fromEntries(
        Object.entries(app.input).filter(([key]) => key !== 'environmentBindings'),
    ) } : app;
    const appPlace = branch?.list ?? launch!.list;
    const needsSetup = appPlace.kind === 'root';
    if (needsSetup && readsSuiteResult(draft, invocations, app.id)) return unavailable('unsupported_data_layout');
    const groupId = appPlace.kind === 'groupBody' ? appPlace.groupId : newId(next, 'setup');
    const list = { kind: 'groupBody', groupId } as const;
    if (needsSetup) {
        next = updateWorkflowBlock(next, app.id, () => ({ kind: 'group', id: groupId, purpose: 'setup', body: [app] }));
    }
    const create: Action = {
        kind: 'action', id: newId(next, 'create-database'), name: 'Create a database for this run',
        actionId: choice.kind === 'local' ? LAUNCH : CREATE_BRANCH, input: createInput,
    };
    const index = getWorkflowBlockList(next, list)?.findIndex(block => block.id === app.id) ?? -1;
    if (index < 0) return unavailable('unsupported_data_layout');
    next = insertWorkflowBlock(next, { list, index, block: create });
    const bindings = result(create.id, 'environmentBindings');
    next = patchAction(next, app, { ...unboundApp.input, environmentBindings: bindings });
    next = updateBranchScripts(next, list, app, bindings, workspace, [], choice.scripts);
    const correlation = result(groupId, create.id, 'correlation');
    next = insertWorkflowBlock(next, { list: END, block: {
        kind: 'action', id: newId(next, 'remove-database'), name: "Remove the run's database",
        actionId: choice.kind === 'local' ? STOP : REMOVE_BRANCH,
        onlyWhen: { kind: 'exists', value: correlation },
        input: choice.kind === 'local' ? { machineId: createInput.machineId!, correlation } : { v: literal(1), correlation },
    } });
    return { kind: 'updated', draft: next };
}

function readsSuiteResult(draft: WorkflowEditorDraft, blocks: readonly WorkflowBlock[], producerId: string): boolean {
    const reads = (ref: { blockId: string }) => ref.blockId === producerId;
    let found = false;
    const callbacks = {
        producer: <T extends { blockId: string }>(ref: T): T => {
            if (reads(ref)) found = true;
            return ref;
        },
        reference: <T>(ref: T): T => ref,
    };
    const roots = createWorkflowReferenceMapper(callbacks);
    if (draft.finalOutput) roots.reference(draft.finalOutput);
    if (draft.observationFingerprint) roots.reference(draft.observationFingerprint);
    return found || blocks.some(block => {
        rewriteWorkflowBlockReferences(block, { ...callbacks, child: child => child, inputName: name => name });
        return found;
    });
}

function updateBranchScripts(
    draft: WorkflowEditorDraft,
    list: WorkflowBlockListRef,
    app: Action,
    bindings: Binding,
    workspace: Binding | undefined,
    existing: readonly Readonly<{ action: Action }>[],
    scripts: readonly string[],
): WorkflowEditorDraft {
    let next = draft;
    for (const [index, name] of scripts.entries()) {
        const previous = existing[index]?.action;
        if (previous) {
            next = patchAction(next, previous, { ...previous.input, selection: literal({ kind: 'named', name }) });
        } else if (workspace) {
            const block = branchSeed(next, workspace, bindings, name);
            const appIndex = getWorkflowBlockList(next, list)?.findIndex(entry => entry.id === app.id) ?? -1;
            next = insertWorkflowBlock(next, { list, index: appIndex, block });
        }
    }
    return existing.slice(scripts.length).reduce((out, { action }) => removeWorkflowBlock(out, action.id).draft, next);
}
