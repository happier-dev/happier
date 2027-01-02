import type { BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { LOCAL_SERVICE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ProjectServiceDeclarationRefV1 } from '@happier-dev/protocol/local/services/actions/v1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type { IconName } from '@/components/ui/icons/Icon';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { workflowBlockCardName, workflowBlockCardSubtitle } from '@/sync/domains/workflows/workflowBlockLabel';
import {
    listSuiteRecordingBlockers, readSuiteCommand, readSuiteStartingState, setSuiteOutsideServices, setSuiteSignIn, SUITE_BRANCH_PLATFORM, trySetSuiteTestData,
    trySetSuiteOutsideServices, type SuiteMoment, type SuiteOutsideService, type SuiteOutsideServices, type SuiteOutsideServicesWriteResult, type SuiteStartingStateContext, type SuiteTestData, type SuiteTestDataWriteResult,
} from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { joinList } from '@/utils/text/joinList';

import { workflowBlockGlyph } from '../presentation/workflowBlockKindGlyph';
import type { readRecordedAnswerDetails } from './suiteRecordedAnswers';

export const momentLabel = (moment: SuiteMoment): string => t(`workflowSuites.start.moment.${moment}`);

/** What a line says: a name of its own first ("db:reset"), what goes on with it in the same ink, and quieter words after both. `quiet`: nothing was chosen. */
export type SuiteValue = Readonly<{ named?: string; text: string; detail: string | null; quiet?: boolean }>;

/** What the project calls the service. */
export const declaredServiceName = (service: ProjectServiceDeclarationRefV1['selection']): string => service.kind === 'manifest' ? service.name : service.source.target;

/** What the Data line says; null while the suite starts from the app's own data. */
export function describeTestData(data: SuiteTestData): SuiteValue | null {
    switch (data.kind) {
        case 'app': return null;
        case 'script': return { named: data.script, text: t(data.when === 'each' ? 'workflowSuites.start.each' : 'workflowSuites.start.once'), detail: null };
        case 'local': return { text: t('workflowSuites.start.local'), detail: [
            declaredServiceName(data.service),
            data.scripts.length > 0 ? t('workflowSuites.start.thenScript', { script: data.scripts.join(', ') }) : null,
        ].filter(Boolean).join(', ') };
        case 'branch': return { text: t('workflowSuites.start.branch'), detail: [
            SUITE_BRANCH_PLATFORM,
            data.link.copy === 'data' ? t('workflowSuites.start.withCopy') : null,
            data.scripts.length > 0 ? t('workflowSuites.start.thenScript', { script: data.scripts.join(', ') }) : null,
        ].filter(Boolean).join(', ') };
    }
}

function describeService(service: SuiteOutsideService): string {
    const name = { name: service.name };
    if (service.launch) return t(service.launch.mode === 'test' ? 'workflowSuites.start.isTest' : 'workflowSuites.start.isCaught', name);
    switch (service.mode) {
        case 'passThrough': return t('workflowSuites.start.isLive', name);
        case 'answers': return t('workflowSuites.start.isFaked', name);
        case 'block': return t('workflowSuites.start.isBlocked', name);
    }
}

/** The page's one line about them: what a run answers for them, else what it holds back, else what it reaches. */
export function describeServices(services: SuiteOutsideServices, recording: Readonly<{ serviceId: string | null }> | null = null): string {
    const stands = (service: SuiteOutsideService) => service.launch || service.mode === 'answers' ? 'answered' : service.mode;
    const named = (['answered', 'block', 'passThrough'] as const).map(kind => services.filter(service => stands(service) === kind)).find(some => some.length > 0);
    const line = (named ?? []).map(service => service.id === recording?.serviceId ? t('workflowSuites.start.whileRecording', { what: describeService(service) }) : describeService(service)).join(' · ');
    // Another device's recording is known before its service is.
    return recording !== null && !named?.some(service => service.id === recording.serviceId) ? t('workflowSuites.start.whileRecording', { what: line }) : line;
}

/** Why the service can't be recorded yet, with the way out; null when nothing stands in its way. */
export function describeRecordingBlocker(draft: WorkflowEditorDraft, serviceId: string): string | null {
    const blockers = listSuiteRecordingBlockers(readSuiteStartingState(draft).services, serviceId);
    return blockers.length === 0 ? null : t('workflowSuites.start.recordBlocked', { names: joinList(blockers.map(({ name }) => name)), count: blockers.length });
}

/** Why a recording left no new answers behind, and that the service keeps those it had (`kept`). The Run keeps its own verdict: one that passed is said to have passed. */
export function describeUnsavedAnswers(errorCode: string, name: string, count: number, kept: boolean): string {
    const reason = unsavedReason(errorCode, name, count);
    // A changed file already says that it stays.
    return kept && !FILE_CHANGED.has(errorCode) ? [reason, t('workflowSuites.start.unsavedKept')].join(' · ') : reason;
}

const FILE_CHANGED: ReadonlySet<string> = new Set(['hash_mismatch', 'expected_file_missing', 'expected_file_absent']);

function unsavedReason(errorCode: string, name: string, count: number): string {
    if (FILE_CHANGED.has(errorCode)) return t('workflowSuites.start.unsavedChanged');
    switch (errorCode) {
        case 'cancelled': return t('workflowSuites.start.unsavedStopped');
        case 'browser_har_run_did_not_pass': return t('workflowSuites.start.unsavedNotPassed');
        case 'browser_har_no_answers': return t('workflowSuites.start.unsavedNoAnswers', { name });
        case 'browser_har_recording_lost': case 'browser_request_rules_recording_unavailable': return t('workflowSuites.start.unsavedLost');
        case 'workflow_suite_answers_too_large': return t('workflowSuites.start.unsavedTooLarge');
        case 'browser_har_answers_withheld': return [t('workflowSuites.start.unsavedOther'), t('workflowSuites.start.answersWithheld', { count })].join(' · ');
        default: return t('workflowSuites.start.unsavedOther');
    }
}

/** The one plain sentence of what a run does with a service; once its file is read, how much is in it and from when. */
export function describeServiceRun(service: BrowserRequestServiceV1, recording: ReturnType<typeof readRecordedAnswerDetails> = null): string {
    if (service.mode === 'passThrough') return t('workflowSuites.start.liveLine');
    if (service.mode === 'block') return t('workflowSuites.start.blockedLine');
    if (service.recordingFile && recording && recording.answers.length > 0) {
        const count = recording.answers.length + (service.answers?.length ?? 0);
        return recording.firstRequestAt ? t('workflowSuites.start.savedFrom', { count, when: recordedAt(recording.firstRequestAt, 'day') }) : t('workflowSuites.start.savedCount', { count });
    }
    if (service.recordingFile) return t('workflowSuites.start.savedIn', { file: service.recordingFile });
    return service.answers?.length ? t('workflowSuites.start.savedCount', { count: service.answers.length }) : t('workflowSuites.start.notSaved');
}

/** What a step's line calls it: its own name, or the command it runs, as it was typed. */
export function momentStepName(block: WorkflowBlock): Readonly<{ text: string; mono: boolean }> {
    const command = block.name?.trim() ? null : readSuiteCommand(block);
    return command === null ? { text: workflowBlockCardName(block), mono: false } : { text: command, mono: true };
}

/** "12 December at 09:14": when answers were recorded, and the day alone where there is less room. */
export const recordedAt = (iso: string, only?: 'day'): string =>
    formatWithCachedDateTimeFormatter(Date.parse(iso), undefined, { day: 'numeric', month: 'long', ...(only ? {} : { hour: '2-digit', minute: '2-digit' }) });

export function momentStepGlyph(block: WorkflowBlock): IconName {
    if (block.kind === 'workflow') return 'check-square';
    if (block.kind === 'action' && (block.actionId === 'projects.script.run' || readSuiteCommand(block) !== null)) return 'terminal';
    if (block.kind === 'action' && block.actionId === 'localServices.launcher.start') return 'hard-drives';
    return workflowBlockGlyph(block);
}

/** What a step does, said beside its name only where its glyph doesn't say it already: a script, a service and a test do. */
export function describeMomentStep(block: WorkflowBlock, name: string): string | null {
    const said = block.kind === 'workflow' || (block.kind === 'action' && (block.actionId === 'projects.script.run' || block.actionId === 'localServices.launcher.start'));
    if (said) return null;
    const command = readSuiteCommand(block);
    return command === null ? workflowBlockCardSubtitle(block, name) : command === name ? null : command;
}

const PROBE_SERVICE: BrowserRequestServiceV1 = { id: 'probe', name: 'probe', origins: ['https://probe.invalid'], mode: 'block' };

const PROBE_BRANCH: SuiteTestData = { kind: 'branch', link: { environmentId: 'probe', targetLinkId: 'probe', copy: 'schema' }, scripts: [] };

const PROBE_LOCAL: SuiteTestData = { kind: 'local', service: { kind: 'manifest', name: 'probe' }, variable: 'PROBE', scripts: [] };

/** Why the suite can't take a data choice, as a sentence that says what to do; null when it can. */
export const dataRefusal = (result: SuiteTestDataWriteResult): string | null =>
    result.kind === 'updated' ? null : result.reason === 'ambiguous_app_launch' ? t('workflowSuites.start.whichApp') : t(`workflowSuites.start.dataUnavailable.${result.reason}`);

/** The suite could do it, once the person has said which of its services is the app. */
export const asksForApp = (result: Readonly<{ kind: 'updated' }> | Readonly<{ kind: 'unavailable'; reason: string }>): boolean =>
    result.kind === 'unavailable' && result.reason === 'ambiguous_app_launch';

/** The services a suite starts before its tests, in their order. */
export const readEarlyServiceSteps = (draft: WorkflowEditorDraft) => readSuiteStartingState(draft).moments
    .flatMap(({ block, moment }) => moment === 'beforeAll' && block.kind === 'action' && block.actionId === LOCAL_SERVICE_START_ACTION_ID_V1 ? [block] : []);

/** Why the suite can't give its app what a service needs, as a sentence that says what to do; null when it can. */
export const launchRefusal = (result: SuiteOutsideServicesWriteResult): string | null =>
    result.kind === 'updated' ? null : result.reason === 'ambiguous_app_launch' ? t('workflowSuites.start.whichApp') : t(`workflowSuites.start.launchUnavailable.${result.reason}`);

/** Why no service of this suite can have a test key or a project service in its place, whichever it would be. */
export function anyLaunchRefusal(draft: WorkflowEditorDraft): string | null {
    const result = trySetSuiteOutsideServices(draft, [{ ...PROBE_SERVICE, launch: { mode: 'test', variable: 'PROBE', secret: { ref: 'probe' } } }]);
    return asksForApp(result) ? null : launchRefusal(result);
}

/** Why this suite can't have a database of its own for each run, whichever database it would be. */
export const branchRefusal = (draft: WorkflowEditorDraft) => trySetSuiteTestData(draft, PROBE_BRANCH);

/** The same for a database service of the project; `context` names the project it is from. */
export const localRefusal = (draft: WorkflowEditorDraft, context: SuiteStartingStateContext | undefined) => trySetSuiteTestData(draft, PROBE_LOCAL, context);

/**
 * What this suite can take, asked of the owner of the draft: a choice it wouldn't write is never offered, so
 * nothing on the page can be pressed without effect.
 */
export function readSuiteOffers(draft: WorkflowEditorDraft) {
    const state = readSuiteStartingState(draft);
    return {
        moments: state.availableMoments,
        signIn: setSuiteSignIn(draft, 'probe') !== draft,
        services: setSuiteOutsideServices(draft, [PROBE_SERVICE]) !== draft,
    };
}
