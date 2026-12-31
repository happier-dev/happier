import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildTaskAddressKeyV1, InternalTaskAccessOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { readTodoResponsibleAccountIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { buildTriageEntryPageV1 } from '@happier-dev/triage-protocol/v1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { readArtifactMakerSessionId } from '@/components/artifacts/artifactBrowserModel';
import { DiscussionAudienceLine } from '@/components/discussions/DiscussionAudienceLine';
import { useDiscussionReviewedAudience } from '@/components/discussions/discussionAudience';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { ReturnedEdition } from '@/components/results/ReturnedEdition';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Text } from '@/components/ui/text/Text';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { retryAccountTaskInventory, useAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readTaskReturnAudience, returnTaskEdition } from '@/sync/ops/discussions/returnTaskEdition';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { presentSharePrincipal, sharePrincipalKey } from '../sharePrincipalPresentation';
import type { SharePrincipalPresentation } from '../shareSheetTypes';
import { VersionCopyNote, type ShareableVersion } from './ArtifactVersionShare';
import type { DocumentShareKind } from './documentShareAdapter';
import { ReviewedDocumentShareSheet, type DocumentShareSelection } from './ReviewedDocumentShareSheet';

type ReturnableTask = Readonly<{ key: string; taskId: string; ownerAccountId: string; ownerName: string | null; title: string }>;

const NO_TASKS: readonly ReturnableTask[] = [];
type ReturnableTasks = Readonly<{ tasks: readonly ReturnableTask[]; /** They couldn't be read, so the way back is missing. */ failed: boolean; retry: () => void }>;
const NO_READERS: readonly SharePrincipalPresentation[] = [];
const readContext = (scope: ServerAccountScope) => ({ surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId }) as const;

/** Other people's open Tasks the person is Responsible for, as the App's own list of Tasks has them now. */
export function useReturnableTasks(scope: ServerAccountScope): ReturnableTasks {
    const { serverId, accountId } = scope;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const lifetime = binding?.accountId === accountId ? binding : null;
    const read = useAccountTaskInventory(lifetime);
    const inventory = 'inventory' in read ? read.inventory : null;
    const tasks = React.useMemo(() => inventory?.todos.flatMap(task => {
        if (task.done || readTodoResponsibleAccountIdV1(task) !== accountId || !task.ownerAccountId || task.ownerAccountId === accountId) return [];
        const address = { taskId: task.id, ownerAccountId: task.ownerAccountId };
        return [{ ...address, key: buildTaskAddressKeyV1(address), ownerName: task.ownerDisplayName ?? null, title: task.title }];
    }) ?? NO_TASKS, [inventory, accountId]);
    const retry = React.useCallback(() => { if (lifetime) retryAccountTaskInventory(lifetime); }, [lifetime]);
    // Without the list there is nowhere to return to; the other two ways to share stand on their own.
    return { tasks, failed: read.status === 'unavailable' && inventory === null, retry };
}

/** Who reads the Task: whoever it belongs to and everyone it is shared with. A suggestion the person changes freely. */
function useTaskReaders(task: ReturnableTask | null, scope: ServerAccountScope): readonly SharePrincipalPresentation[] | null {
    const { serverId, accountId } = scope;
    const [read, setRead] = React.useState<Readonly<{ key: string; readers: readonly SharePrincipalPresentation[] }> | null>(null);
    React.useEffect(() => {
        if (!task) return undefined;
        let shown = true;
        const { taskId, ownerAccountId } = task;
        const settle = (grants: readonly Readonly<{ principal: PrincipalRefV1; display?: Readonly<{ name?: string | null }> }>[]) => {
            if (!shown) return;
            const readers = new Map<string, SharePrincipalPresentation>();
            for (const { ref, name } of [{ ref: { kind: 'account', accountId: ownerAccountId } as PrincipalRefV1, name: task.ownerName },
                ...grants.map(grant => ({ ref: grant.principal, name: grant.display?.name ?? null }))]) {
                if (ref.kind === 'account' && ref.accountId === accountId) continue;
                const key = sharePrincipalKey(ref);
                if (!readers.has(key)) readers.set(key, presentSharePrincipal({ ref, name, viewerAccountId: accountId }));
            }
            setRead({ key: task.key, readers: [...readers.values()] });
        };
        void createFrontDoorActionExecute()('tasks.internal.grants', { taskId, ownerAccountId }, readContext({ serverId, accountId })).then(result => {
            const access = result.ok ? InternalTaskAccessOutputSchema.safeParse(result.result) : null;
            settle(access?.success && access.data.status === 'access' ? access.data.grants : []);
        }, () => settle([]));
        return () => { shown = false; };
    }, [task, serverId, accountId]);
    return task && read?.key === task.key ? read.readers : null;
}

/** `copied`: this version went out as its own document to the people in `given`, although it isn't on the Task yet: `saved` until all of them can open it. */
type Submission = Readonly<{
    localId: string;
    copyId: string;
    sent?: string;
    uncertainReceipt?: string;
    copied?: 'saved' | 'shared';
    given?: readonly string[];
}>;
const newSubmission = (): Submission => ({ localId: randomUUID(), copyId: randomUUID() });

/** One version back to the Task: the person's sentence and exactly this version, under their own name. */
export function ReturnVersionToTask(props: Readonly<{
    version: ShareableVersion; kind: DocumentShareKind; scope: ServerAccountScope; tasks: readonly ReturnableTask[]; onRequestClose: () => void;
}>) {
    const { version, scope, tasks } = props;
    const router = useRouter();
    // The list follows the Home; the Task somebody is writing to stays, and sending says if it isn't theirs anymore.
    const [task, setTask] = React.useState<ReturnableTask | null>(null);
    if (!task && tasks.length === 1) setTask(tasks[0]!);
    const readers = useTaskReaders(task, scope);
    const [words, setWords] = React.useState('');
    const [submission, setSubmission] = React.useState(newSubmission);
    const [returned, setReturned] = React.useState<Readonly<{ artifactId: string; bodyVersion: number }> | null>(null);
    const [pending, setPending] = React.useState(false);
    const held = pending || returned !== null;
    const { serverId, accountId } = scope;
    const taskId = task?.taskId;
    const ownerAccountId = task?.ownerAccountId;
    const readAudience = React.useCallback((signal?: AbortSignal) => taskId && ownerAccountId
        ? readTaskReturnAudience({ serverId, accountId }, { taskId, ownerAccountId }, signal)
        : Promise.resolve(null), [serverId, accountId, taskId, ownerAccountId]);
    const { audience, retry: retryAudience } = useDiscussionReviewedAudience({
        subject: task && !returned ? JSON.stringify([serverId, accountId, task.key]) : null,
        readAudience, requirePreview: true,
    });
    const text = words.trim();
    const sentTo = (people: string[]) => JSON.stringify([task?.key, text, people.sort()]);
    const readyReceipt = readers !== null && audience.status === 'ready' ? audience.receipt : undefined;
    const ready = (selected: readonly SharePrincipalPresentation[]) => Boolean(task && text && (readyReceipt ||
        (submission.uncertainReceipt && submission.sent === sentTo(selected.map(person => person.key)))));

    const onSubmit = async ({ recipients }: DocumentShareSelection) => {
        if (!task) return undefined;
        const people = recipients.map(sharePrincipalKey);
        const sent = sentTo(people);
        // Replay the reviewed intent before asking for a new review. The previous post may be on the Task already.
        const replayReceipt = submission.sent === sent ? submission.uncertainReceipt : undefined;
        const reviewedAudience = replayReceipt ?? readyReceipt;
        if (reviewedAudience === undefined) return { failure: t('session.collaboration.discussion.reviewedAudience.unavailable') };
        // The same words to the same people go on where they stopped; anything changed is a post of its own, with the copy that went out already.
        const current: Submission = submission.sent === undefined || submission.sent === sent ? submission
            : submission.copied ? { ...submission, localId: randomUUID(), uncertainReceipt: undefined } : newSubmission();
        setPending(true);
        setSubmission({ ...current, sent });
        try {
            const result = await returnTaskEdition({ scope, task: { taskId: task.taskId, ownerAccountId: task.ownerAccountId },
                edition: { artifactId: version.artifact.id, bodyVersion: version.bodyVersion, shown: version.artifact },
                text, recipients, reviewedAudience, localId: current.localId, copyId: current.copyId, ...(replayReceipt ? { retry: true } : {}) });
            if (result.kind === 'returned') { setReturned(result.edition); return undefined; }
            const { failure, postMayHaveReachedHome, copied } = result;
            setSubmission({ ...current, sent, uncertainReceipt: postMayHaveReachedHome ? reviewedAudience : undefined,
                ...(copied ? { copied, given: people } : {}) });
            if (postMayHaveReachedHome) return { failure: t('sessionWork.cameBack.toTask.unknown') };
            if (failure.errorCode === 'discussion_audience_changed') {
                retryAudience();
                return { failure: t('session.collaboration.discussion.reviewedAudience.changed') };
            }
            if (failure.errorCode === 'task_not_responsible') return { failure: t('sessionWork.cameBack.toTask.givenAway') };
            // The reason first, where the Home gave one, then what it means for this return.
            const reason = resolveActionExecutionErrorMessage(createActionExecuteFailureError(failure), '', { closedCodesOnly: true });
            return { failure: [reason, t('sessionWork.cameBack.toTask.failed')].filter(Boolean).join(' ') };
        } finally { setPending(false); }
    };
    const openTask = () => {
        if (!task) return;
        props.onRequestClose();
        router.push(buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1,
            ...internalTaskLocalRefV1(task.taskId, task.ownerAccountId) })) as never);
    };
    /** Who can read it, and who can't open it: for them the words are the result. */
    const reach = (selected: readonly SharePrincipalPresentation[], readiness: ReadonlyMap<string, ResourceRecipientReadinessSummaryV1>) => {
        // A document written by hand has no Session behind it.
        const ownSession = readArtifactMakerSessionId({ ...version.artifact, bodyVersion: version.bodyVersion }) !== null;
        const sessionPrivate = ownSession ? t('sessionWork.cameBack.toTask.sessionPrivate') : null;
        if (selected.length === 0) return [t('sessionWork.cameBack.toTask.noReaders'), sessionPrivate].filter(Boolean).join(' ');
        const closed = selected.filter(person => readiness.get(person.key)?.readyCount === 0);
        const able = selected.filter(person => !closed.includes(person));
        const facts = (people: readonly SharePrincipalPresentation[]) => ({ names: joinList(people.map(person => person.displayName)), count: people.length });
        return [
            closed.length > 0 ? t('sessionWork.cameBack.toTask.cantOpen', facts(closed)) : null,
            able.length === 0 ? ownSession ? t('sessionWork.cameBack.toTask.ownBody') : null
                : t(submission.copied === 'shared' && able.every(person => submission.given?.includes(person.key))
                    ? 'sessionWork.cameBack.toTask.readers' : 'sessionWork.cameBack.toTask.willRead', facts(able)),
            able.length > 0 ? sessionPrivate : null,
        ].filter(Boolean).join(' ');
    };
    const shown = (selected: readonly SharePrincipalPresentation[], readiness: ReadonlyMap<string, ResourceRecipientReadinessSummaryV1>) => <View style={styles.form}>
        {returned && task ? <>
            <View style={styles.done}>
                <Text variant="body" style={styles.doneWords} accessibilityLiveRegion="polite" testID="document-return:done">
                    {t('sessionWork.cameBack.toTask.done', { title: task.title })}
                </Text>
                <RoundButton testID="document-return:open-task" size="small" display="secondary"
                    title={t('sessionWork.cameBack.toTask.openTask')} onPress={openTask} />
            </View>
            <ReturnedEdition testID="document-return:edition" serverId={scope.serverId} title={version.artifact.title ?? null}
                artifactId={returned.artifactId} bodyVersion={returned.bodyVersion} onOpen={props.onRequestClose} />
        </> : <>
            <FlowSelectField testID="document-return:task" label={t('sessionWork.cameBack.toTask.task')}
                items={tasks.map(item => ({ id: item.key, title: item.title, ...(item.ownerName ? { subtitle: item.ownerName } : {}) }))}
                selectedId={task?.key ?? null} value={task?.title ?? t('sessionWork.cameBack.toTask.chooseTask')} prompt={task === null}
                readOnly={held || submission.copied !== undefined || tasks.every(item => item.key === task?.key)} onSelect={key => setTask(tasks.find(item => item.key === key) ?? null)} />
            <FieldTextInput testID="document-return:words" value={words} onChangeText={setWords} multiline minLines={2} growWithText
                editable={!held} autoCapitalize="sentences" accessibilityLabel={t('sessionWork.cameBack.toTask.words')}
                placeholder={t('sessionWork.cameBack.toTask.words')} />
            <HappierBodyEdgeContext.Provider value>
                <DiscussionAudienceLine testID="document-return:visible-to" audience={audience} viewerAccountId={accountId} onRetry={retryAudience} />
            </HappierBodyEdgeContext.Provider>
            {readers !== null ? <Text variant="meta" style={styles.readers} accessibilityLiveRegion="polite" testID="document-return:readers">
                {reach(selected, readiness)}
            </Text> : null}
            {submission.copied ? <VersionCopyNote stage={submission.copied} copyId={submission.copyId} scope={scope} onRequestClose={props.onRequestClose} /> : null}
        </>}
    </View>;
    return <ReviewedDocumentShareSheet testID="document-return" artifactId={submission.copyId} kind={props.kind}
        scope={scope} presentation="full" onRequestClose={props.onRequestClose}
        reviewedSelection={{ onSubmit, version: { shown, toTask: { suggested: readers ?? NO_READERS, given: submission.given, open: submission.copied === 'shared', again: submission.copied !== undefined && !submission.uncertainReceipt,
            ready } } }} />;
}

const styles = StyleSheet.create((theme) => ({
    form: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12, gap: theme.space.s12 },
    readers: { color: theme.colors.text.secondary },
    done: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    doneWords: { flex: 1, color: theme.colors.text.primary },
}));
