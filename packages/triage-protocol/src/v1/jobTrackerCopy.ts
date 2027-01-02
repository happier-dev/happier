import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    InternalTaskPlanCreateInputV1ProtocolSchema, TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1,
    TriageEntryRefV1Schema, TriageTaskCreationDestinationV1Fields, type TriageEntryRefV1,
} from '@happier-dev/plugin-sdk/protocol';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from './constants.js';
import { TriageSourceFailureV1Schema } from './diagnostics.js';
import { TriageTaskCreateFieldsV1Schema } from './tasks.js';

export const TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1 = {
    pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1,
} as const;

const taskIdentifier = defineProtocolString({ minLength: 1 });
const copyDestination = defineProtocolObject(TriageTaskCreationDestinationV1Fields, { policy: 'closed' });
const copyTaskText = defineProtocolObject({
    taskId: taskIdentifier, title: defineProtocolString(), notes: defineProtocolString().optional(),
}, { policy: 'closed' });
const copyItems = defineProtocolArray(defineProtocolObject({
    taskId: taskIdentifier,
    fields: TriageTaskCreateFieldsV1Schema,
}, { policy: 'closed' }), { minItems: 1 });
export const TriageCopyJobInputV1Schema = defineProtocolUnion([
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        jobTaskId: taskIdentifier,
        taskIds: defineProtocolArray(taskIdentifier, { minItems: 1 }).optional(),
        automaticTasks: defineProtocolArray(copyTaskText, { minItems: 1 }).optional(),
        destination: copyDestination,
        items: copyItems.optional(),
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        draft: InternalTaskPlanCreateInputV1ProtocolSchema,
        destination: copyDestination,
        jobFields: TriageTaskCreateFieldsV1Schema,
        items: copyItems,
    }, { policy: 'closed' }),
]);
const copyPartOutcomeV1 = defineProtocolObject({
    taskId: taskIdentifier,
    outcome: defineProtocolUnion([
        defineProtocolObject({ kind: defineProtocolLiteral('made'), entryRef: TriageEntryRefV1Schema, number: defineProtocolString().optional(), url: defineProtocolString().optional() }, { policy: 'closed' }),
        defineProtocolObject({ kind: defineProtocolLiteral('refused'), reason: taskIdentifier, failure: TriageSourceFailureV1Schema.optional() }, { policy: 'closed' }),
        defineProtocolObject({ kind: defineProtocolLiteral('alreadyCopying'), place: taskIdentifier.optional() }, { policy: 'closed' }),
        defineProtocolObject({ kind: defineProtocolLiteral('unknown'), failure: TriageSourceFailureV1Schema.optional() }, { policy: 'closed' }),
    ]),
}, { policy: 'closed' });
export const TriageCopyJobResultV1Schema = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('copied'), jobTaskId: taskIdentifier, items: defineProtocolArray(copyPartOutcomeV1) }, { policy: 'closed' }),
    defineProtocolObject({ kind: defineProtocolLiteral('refused'), reason: taskIdentifier }, { policy: 'closed' }),
]);
export type TriageCopyJobInputV1 = ReturnType<typeof TriageCopyJobInputV1Schema.parse>;
export type TriageCopyJobResultV1 = ReturnType<typeof TriageCopyJobResultV1Schema.parse>;

export type SavedJobTrackerPress = Readonly<{ kind: 'making' | 'waiting' | 'unknown'; targets?: readonly string[]; repeat?: boolean; previous?: TriageCopyJobResultV1 }>
    | Readonly<{ kind: 'settled'; result: TriageCopyJobResultV1 }>;

export function mergeSavedJobTrackerCopy(
    previous: TriageCopyJobResultV1 | undefined,
    result: TriageCopyJobResultV1,
    press: Readonly<{ jobTaskId: string; targets: readonly string[] }>,
): TriageCopyJobResultV1 {
    const current = result.kind === 'copied' ? result : {
        kind: 'copied' as const, jobTaskId: press.jobTaskId,
        items: press.targets.map(taskId => ({ taskId, outcome: result })),
    };
    if (previous?.kind !== 'copied' || previous.jobTaskId !== current.jobTaskId) return current;
    const items = new Map(previous.items.map(item => [item.taskId, item]));
    for (const item of current.items) {
        const earlier = items.get(item.taskId)?.outcome;
        const outcome = item.outcome;
        items.set(item.taskId, earlier?.kind === 'made' && outcome.kind === 'made'
            ? { ...item, outcome: { ...earlier, ...outcome } } : item);
    }
    return { ...current, items: [...items.values()] };
}

export type SavedJobTrackerDestination = ReturnType<typeof copyDestination.parse>;
export type SavedJobTrackerTask = Readonly<{
    taskId: string;
    title: string;
    about?: TriageEntryRefV1;
    creationIntent?: 'ordinary' | 'adopted' | 'tracker_copy';
    trackerCopyAttempt?: Omit<SavedJobTrackerDestination, 'placeId' | 'initialStatusId'> & Readonly<{ refused?: true; recoveryScope?: string; addressUnavailable?: true }>;
    designation?: string;
    url?: string;
}>;

type TrackerSource = Pick<SavedJobTrackerDestination, 'source' | 'kindId'> &
    Partial<Pick<SavedJobTrackerDestination, 'sourceInstanceId'>>;

export function isSavedJobTrackerCopyDestination(
    attempt: NonNullable<SavedJobTrackerTask['trackerCopyAttempt']>,
    destination: TrackerSource,
): boolean {
    return attempt.sourceInstanceId === destination.sourceInstanceId && attempt.kindId === destination.kindId
        && attempt.source.pluginId === destination.source.pluginId && attempt.source.localId === destination.source.localId;
}

export function readSavedJobTrackerSource(tasks: readonly SavedJobTrackerTask[]) {
    const attempt = tasks.find(task => task.about === undefined && task.trackerCopyAttempt)?.trackerCopyAttempt
        ?? tasks.find(task => task.trackerCopyAttempt)?.trackerCopyAttempt;
    const link = tasks.find(task => task.creationIntent === 'tracker_copy' && task.about)?.about;
    return { attempt, source: attempt ?? link };
}

export type SavedJobTrackerIssue = Readonly<{ kind: 'made'; number: string }>
    | Readonly<{ kind: 'making' | 'missing' | 'unknown' }>;

/**
 * Why there is no issue, where the person can do something about it. Codes are for diagnosis and are never shown.
 * `computer`: no computer was there to ask the tracker.
 */
export type SavedJobTrackerRefusal = 'computer' | 'authentication' | 'permission' | 'rateLimit' | 'address';

export function isSavedJobTrackerAddressRefusal(reason: string): boolean {
    return reason === 'scope_required' || reason === 'github_repository_not_included' || reason === 'unsupported_address';
}

type TrackerNews = Readonly<{ kind: 'waiting' }>
    | Readonly<{ kind: 'alreadyCopying'; titles: readonly string[]; place?: string }>
    /** `unsent`: saved for the tracker, but the press ended before it reached them, so no issue can be there. */
    | Readonly<{ kind: 'refused' | 'unsent' | 'unknown'; titles: readonly string[]; reason?: SavedJobTrackerRefusal; url?: string; sending?: boolean; onSend?: () => void }>;

function readIssueUrl(value: string | undefined) {
    if (!value) return undefined;
    try {
        const { protocol } = new URL(value);
        return protocol === 'https:' || protocol === 'http:' ? value : undefined;
    } catch {
        return undefined;
    }
}

export function projectSavedJobTrackerCopy(input: Readonly<{
    destination: TrackerSource;
    job: string;
    place: string;
    tasks: readonly SavedJobTrackerTask[];
    press?: SavedJobTrackerPress;
    send?: (taskIds: readonly string[]) => void;
}>) {
    const { destination, tasks, press } = input;
    const inFlight = press?.kind === 'making' || press?.kind === 'waiting';
    const result = press?.kind === 'settled' ? press.result : press?.previous;
    const outcomes = new Map(result?.kind === 'copied' ? result.items.map(item => [item.taskId, item.outcome]) : []);
    const issues = new Map<string, SavedJobTrackerIssue>();
    const refused: SavedJobTrackerTask[] = [];
    const wrongAddress: string[] = [];
    const unsent: SavedJobTrackerTask[] = [];
    const uncertain: SavedJobTrackerTask[] = [];
    const otherPlaces = new Map<string | undefined, string[]>();
    const recoverable: string[] = [];
    const targets = press?.kind !== 'settled' && press?.targets ? new Set(press.targets) : undefined;
    const keepProgress = result !== undefined || (press?.kind !== 'settled' && press?.repeat === true);
    let made = 0;
    let url: string | undefined;
    let reason: SavedJobTrackerRefusal | undefined;
    for (const task of tasks) {
        const previous = outcomes.get(task.taskId);
        const targeted = targets?.has(task.taskId) === true;
        const sending = inFlight && targeted;
        const lostReply = press?.kind === 'unknown' && targeted;
        const { about, trackerCopyAttempt: attempt } = task;
        const copiedHere = about !== undefined && (destination.sourceInstanceId === undefined
            ? about.source.pluginId === destination.source.pluginId && about.source.localId === destination.source.localId
                && about.kindId === destination.kindId
            : attempt !== undefined && !attempt.refused && isSavedJobTrackerCopyDestination(attempt, destination));
        const outcome = (lostReply && previous?.kind !== 'made')
            || (previous?.kind === 'made' && about && attempt && !copiedHere) ? undefined : previous;
        if (outcome?.kind === 'alreadyCopying') {
            const titles = otherPlaces.get(outcome.place);
            if (titles) titles.push(task.title);
            else otherPlaces.set(outcome.place, [task.title]);
            issues.set(task.taskId, { kind: sending && press.kind === 'making' ? 'making' : 'unknown' });
            continue;
        }
        if (outcome?.kind === 'made' || (copiedHere && !(sending && keepProgress && outcome))) {
            made++;
            const number = task.designation ?? (outcome?.kind === 'made' ? outcome.number : undefined);
            url ??= readIssueUrl(task.url) ?? (outcome?.kind === 'made' ? readIssueUrl(outcome.url) : undefined);
            if (number !== undefined) issues.set(task.taskId, { kind: 'made', number });
            continue;
        }
        if (sending && !keepProgress) {
            if (press.kind === 'making') issues.set(task.taskId, { kind: 'making' });
            continue;
        }
        const pending = about === undefined && attempt !== undefined && !attempt.refused;
        // The attempt is stored before anything is sent. One that appears while this press runs belongs to the press.
        if (task.creationIntent === 'tracker_copy' && about === undefined && !outcome && !lostReply
            && (attempt === undefined || (sending && pending))) {
            unsent.push(task);
            issues.set(task.taskId, { kind: sending && press.kind === 'making' ? 'making' : 'missing' });
            continue;
        }
        if ((outcome?.kind === 'refused' && (!pending || sending))
            || (!outcome && !lostReply && about === undefined && attempt?.refused)) {
            if (outcome?.kind === 'refused'
                ? isSavedJobTrackerAddressRefusal(outcome.reason)
                : attempt?.addressUnavailable === true && isSavedJobTrackerCopyDestination(attempt, destination)) {
                wrongAddress.push(task.title);
                issues.set(task.taskId, { kind: 'missing' });
                continue;
            }
            const why = outcome?.kind === 'refused' ? outcome.failure?.class : undefined;
            if (outcome?.kind === 'refused' && outcome.reason === 'plugin_action_machine_required') reason ??= 'computer';
            else if (why === 'authentication' || why === 'permission' || why === 'rateLimit') reason ??= why;
            refused.push(task);
            issues.set(task.taskId, { kind: sending && press.kind === 'making' ? 'making' : 'missing' });
        } else if (pending || outcome?.kind === 'unknown' || lostReply) {
            uncertain.push(task);
            issues.set(task.taskId, { kind: sending && press.kind === 'making' ? 'making' : 'unknown' });
            if (pending && attempt.recoveryScope !== undefined && isSavedJobTrackerCopyDestination(attempt, destination)) {
                recoverable.push(task.taskId);
            }
        } else if (sending && press.kind === 'making') {
            issues.set(task.taskId, { kind: 'making' });
        }
    }
    const news: TrackerNews[] = [];
    if (press?.kind === 'waiting') news.push({ kind: 'waiting' });
    const add = (kind: 'refused' | 'unsent' | 'unknown', rows: readonly SavedJobTrackerTask[]) => {
        if (!rows.length) return;
        const taskIds = rows.map(task => task.taskId);
        // A pending copy can only be checked by its exact tracker identity.
        const sendIds = kind === 'unknown' ? (press ? recoverable : []) : taskIds;
        const onSend = input.send && !inFlight && sendIds.length ? () => input.send?.(sendIds) : undefined;
        news.push({ kind, titles: rows.map(task => task.title),
            ...(onSend === undefined ? {} : { onSend }),
            ...(kind === 'refused' && reason !== undefined ? { reason } : {}),
            ...(kind === 'unknown' && url !== undefined ? { url } : {}),
            ...(inFlight && targets && taskIds.some(id => targets.has(id)) ? { sending: true } : {}),
        });
    };
    if (wrongAddress.length) news.push({ kind: 'refused', reason: 'address', titles: wrongAddress });
    add('refused', refused);
    add('unsent', unsent);
    add('unknown', uncertain);
    for (const [place, titles] of otherPlaces) {
        news.push({ kind: 'alreadyCopying', titles, ...(place === undefined ? {} : { place }) });
    }
    return { issues, copy: {
        place: input.place, mark: null, pluginId: destination.source.pluginId, job: input.job, total: tasks.length,
        ...(!inFlight || keepProgress ? { made } : {}),
        ...(news.length ? { news } : {}),
    } };
}
