import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';
import type { SavedSecretReferenceV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import type { QuestionProjectSecretV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { awaitActionApprovalResult } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { createProjectManifestActionClient } from '@/components/projects/projectSetup/projectManifestActionClient';
import { readProjectManifestInEffect } from '@/components/projects/projectSetup/projectEffectiveDefinition';
import { useProjectDefinitionInspection } from '@/components/projects/projectSetup/useProjectDefinitionInspection';
import { useProjectEnvironmentBindings } from '@/components/projects/projectSetup/useProjectEnvironmentBindings';
import { useSessionProjectCheckout } from '@/components/sessions/panes/scripts/SessionRightPanelScriptsView';
import { readMissingSentenceEnd } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useProjectAccountRows, useProjectAccountWorkspaceRef } from '@/sync/domains/workspaces/projectAccountRows';
import { readProjectTitle } from '@/sync/domains/workspaces/projectGroupDisplay';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { createSavedSecretResource, type SavedSecretCreationResult } from '@/sync/ops/settings/savedSecretResourceOperations';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { useSession } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { ToolFindText } from '../core/ToolFindText';
import type { QuestionOption } from './askUserQuestionContent';
import { ForSessionOwner } from './QuestionCard';

type KeyRowProps = Readonly<{
    sessionId: string | null;
    serverId: string | null;
    messageId?: string;
    secret: QuestionProjectSecretV1;
    choice: QuestionOption;
    choiceIndex: number;
    canInteract: boolean;
    /** Answers the question with this choice, once the Project has the key; false when the answer didn't go through. */
    onKept(): Promise<boolean>;
}>;

/** How far one press came: a second press goes on from there. */
type Progress = Readonly<{ step: 'saved'; reference: SavedSecretReferenceV1 } | { step: 'given' }>;

const NEVER_ABORTED = new AbortController().signal;
const ignoreExecuted = () => {};

/** The choice of a question where the person gives the asking Session's Project a key (lab agents-at-work-1227, "What is missing"). */
export function QuestionProjectKeyRow(props: KeyRowProps) {
    const { sessionId, serverId } = props;
    if (!sessionId) return <QuestionProjectKeyChoice {...props} note={t('tools.askUserQuestion.projectKey.noProject')} />;
    return (
        <ForSessionOwner sessionId={sessionId} serverId={serverId}
            otherwise={<QuestionProjectKeyChoice {...props} note={t('tools.askUserQuestion.projectKey.ownerAdds')} />}>
            <OwnerKeyRow {...props} sessionId={sessionId} />
        </ForSessionOwner>
    );
}

function OwnerKeyRow(props: KeyRowProps & Readonly<{ sessionId: string }>) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(props.serverId);
    const [accountId, setAccountId] = React.useState(binding?.accountId ?? null);
    // A renewed sign-in resolves the same Account again; the row stands meanwhile.
    const current = binding?.accountId ?? (resolution.kind === 'resolving' ? accountId : null);
    if (current !== accountId) setAccountId(current);
    // Another Account starts over: neither what was typed nor what was saved belongs to it.
    return <ProjectKeyField key={current ?? 'unbound'} {...props} accountId={current} binding={binding} />;
}

function ProjectKeyField(props: KeyRowProps & Readonly<{
    sessionId: string;
    /** Whose row this is, also while their sign-in is renewed. */
    accountId: string | null;
    binding: NonNullable<ReturnType<typeof useServerCredentialAccountScopeBinding>['binding']> | null;
}>) {
    const { accountId, binding, canInteract } = props;
    const { name } = props.secret;
    const [value, setValue] = React.useState('');
    const [progress, setProgress] = React.useState<Progress | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);

    // Always the asking Session's Project, whatever Project the screen around it belongs to.
    const workspace = useSessionProjectCheckout(useSession(props.sessionId, props.serverId), props.serverId);
    const [lifetime, setLifetime] = React.useState<AbortController | null>(null);
    React.useEffect(() => {
        const next = new AbortController();
        setLifetime(next);
        return () => next.abort();
    }, []);
    const signal = lifetime?.signal ?? null;
    const approval = useActionApprovalContinuation({
        scopeKey: JSON.stringify([props.serverId, accountId]), serverId: binding?.serverId ?? '', onExecuted: ignoreExecuted,
    });
    const { approvalPending, requestApproval } = approval;
    const client = React.useMemo(() => workspace && binding && signal ? createProjectManifestActionClient({
        workspace, expectedAccountId: binding.accountId, signal, onApprovalPending: requestApproval }) : null, [binding, requestApproval, signal, workspace]);
    const { available, bind, bindings, status } = useProjectEnvironmentBindings(workspace, binding, client, signal ?? NEVER_ABORTED);
    const { read } = useProjectDefinitionInspection(workspace, binding, { kind: 'setup' });
    const ref = useProjectAccountWorkspaceRef(workspace?.workspaceId ?? null, workspace?.serverId);
    const project = useProjectAccountRows(rows => ref ? readProjectTitle(rows, projectWorkspaceRefV1(ref)) : null);

    const save = async (scope: NonNullable<typeof binding>['scope'], until: AbortSignal): Promise<SavedSecretCreationResult> =>
        awaitActionApprovalResult<Extract<SavedSecretCreationResult, { ok: true }>, SavedSecretCreationResult>({
            signal: until,
            execute: async callbacks => {
                try {
                    return await createSavedSecretResource({ scope, name, kind: 'apiKey', value: value.trim(),
                        accountGrants: [], teamGrants: [], groupGrants: [], ...callbacks });
                } catch (error) {
                    if (!isTeamActionApprovalPendingError(error)) throw error;
                    requestApproval(error.registration);
                    return { approvalPending: true };
                }
            },
            succeeded: result => result,
            failed: (code, actionFailure) => ({ ok: false, reason: 'failed', failure: { code, ...(actionFailure ? { actionFailure } : {}) } }),
            aborted: () => ({ ok: false, reason: 'changed' }),
        });

    // Each step is taken with what the screen knows by then: saving the key takes a while.
    const give = useEventCallback(async (reference: SavedSecretReferenceV1) => bind(name, reference));
    const answer = useEventCallback(props.onKept);
    const ready = canInteract && !busy && (progress?.step === 'given' || (available && (progress !== null || value.trim() !== '')));
    const keep = async () => {
        const scope = binding?.scope;
        if (!project || !signal || signal.aborted || !scope || !ready) return;
        setBusy(true);
        setFailure(null);
        try {
            let reached = progress;
            if (!reached) {
                const saved = await save(scope, signal);
                if (signal.aborted) return;
                if (!saved.ok) {
                    setFailure(saved.reason === 'outcome_unknown' ? t('secrets.catalog.outcomeUnknown')
                        : resolveActionExecutionErrorMessage(saved.failure?.actionFailure ?? saved.failure, t('secrets.catalog.operationFailed')));
                    return;
                }
                setValue('');
                reached = { step: 'saved', reference: { ref: saved.resourceRef, revision: saved.revision } };
                setProgress(reached);
            }
            if (reached.step === 'saved') {
                const given = await give(reached.reference);
                if (signal.aborted) return;
                if (!given) {
                    setFailure(t('tools.askUserQuestion.projectKey.notGiven', { project }));
                    return;
                }
                setProgress({ step: 'given' });
            }
            if (!await answer() && !signal.aborted) setFailure(t('tools.askUserQuestion.projectKey.notAnswered'));
        } catch (error) {
            if (!signal.aborted) setFailure(resolveActionExecutionErrorMessage(error, t('secrets.catalog.operationFailed')));
        } finally {
            setBusy(false);
        }
    };

    if (!project) return <QuestionProjectKeyChoice {...props} note={status === 'loading' ? undefined : t('tools.askUserQuestion.projectKey.noProject')} />;
    const requirements = read && 'value' in read ? readProjectManifestInEffect(read.value)?.environmentVariables ?? [] : null;
    const unasked = requirements
        ? requirements.some(requirement => requirement.name === name && requirement.kind === 'secret') ? null
            : t('tools.askUserQuestion.projectKey.undeclared', { project, name })
        : read && 'error' in read && read.error ? t('tools.askUserQuestion.projectKey.unreadable', { project, name }) : null;
    // Before pasting only: afterwards the key under this name is the one just given.
    const replaces = !progress && bindings?.[name] ? t('tools.askUserQuestion.projectKey.replaces', { project, name }) : null;
    const caution = [replaces, unasked].filter(Boolean).join(' ') || null;
    const waiting = approvalPending ? (
        <ActionApprovalPendingNotice testID="ask-user-question.project-key.approval" presentation="line" message={t('approvals.waitingForYou')}
            summary={approval.approvalSummary} onOpenApproval={approval.openApproval} />
    ) : null;
    return (
        <QuestionProjectKeyChoice {...props} note={t('tools.askUserQuestion.projectKey.use', { project })} caution={caution} waiting={waiting} failure={failure}>
            <QuestionProjectKeyControls label={props.choice.label} value={value} onChangeText={setValue} again={progress !== null} busy={busy && !approvalPending}
                editable={canInteract && !busy} ready={ready} onKeep={() => { void keep(); }} />
        </QuestionProjectKeyChoice>
    );
}

/** The only place the value stands in, and the press that keeps it; `again` once it is saved and only the rest is left. */
export function QuestionProjectKeyControls(props: Readonly<{
    label: string;
    value: string;
    onChangeText(value: string): void;
    again: boolean;
    busy: boolean;
    editable: boolean;
    ready: boolean;
    onKeep(): void;
}>) {
    const phone = useDeviceType() === 'phone';
    return <>
        {props.again ? null : (
            <HappierFieldBoxHeightScope heightPx={phone ? 38 : 32}>
                <View style={styles.field} onTouchStart={event => event.stopPropagation()}>
                    <FieldTextInput testID="ask-user-question.project-key.value" value={props.value} onChangeText={props.onChangeText} secureTextEntry
                        placeholder={t('tools.askUserQuestion.projectKey.placeholder')} accessibilityLabel={props.label}
                        autoCapitalize="none" autoComplete="off" editable={props.editable} onSubmitEditing={props.onKeep} />
                </View>
            </HappierFieldBoxHeightScope>
        )}
        <RoundButton testID="ask-user-question.project-key.keep" size="normal" display="secondary"
            title={t(props.again ? 'common.retry' : 'tools.askUserQuestion.projectKey.keep')}
            loading={props.busy} disabled={!props.ready} onPress={props.onKeep} />
    </>;
}

/** What the key is for, and what the person does about it at its end. */
export function QuestionProjectKeyChoice(props: Pick<KeyRowProps, 'choiceIndex' | 'messageId'> & Readonly<{
    choice: Pick<QuestionOption, 'label' | 'description'>;
    note?: string;
    caution?: string | null;
    /** What still waits for the person's approval. */
    waiting?: React.ReactNode;
    failure?: string | null;
    children?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const block = `tool-question-0-option-${props.choiceIndex}`;
    return (
        <View testID="ask-user-question.project-key" role="group" accessibilityLabel={props.choice.label} style={styles.row}>
            <Icon name="key" size={18} color={theme.colors.state.attention.foreground} />
            <View style={styles.words}>
                <ToolFindText messageId={props.messageId} blockId={`${block}-label`} text={props.choice.label} variant="body" emphasis="semiBold" style={styles.title} />
                {props.choice.description || props.note ? (
                    <Text variant="body" style={styles.quiet}>
                        {props.choice.description ? (
                            <ToolFindText messageId={props.messageId} blockId={`${block}-description`} text={props.choice.description} variant="body" style={styles.quiet} />
                        ) : null}
                        {props.choice.description && props.note ? `${readMissingSentenceEnd(props.choice.description)} ` : null}
                        {props.note ? <Text testID="ask-user-question.project-key.note" variant="body" style={styles.quiet}>{props.note}</Text> : null}
                    </Text>
                ) : null}
                {props.caution ? <Text testID="ask-user-question.project-key.caution" variant="body" style={styles.caution}>{props.caution}</Text> : null}
                {props.waiting}
                {props.failure ? <Text testID="ask-user-question.project-key.failure" variant="body" accessibilityLiveRegion="polite" style={styles.failure}>{props.failure}</Text> : null}
            </View>
            {props.children ? <View style={styles.controls}>{props.children}</View> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        flexWrap: { xs: 'wrap', md: 'nowrap' },
        alignItems: 'center',
        columnGap: { xs: 12, md: 13 },
        rowGap: 6,
        paddingVertical: 10,
    },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    caution: { color: theme.colors.state.attention.textForeground },
    failure: { color: theme.colors.state.danger.foreground },
    // On a phone below the words, on their edge.
    controls: {
        flexDirection: 'row',
        flexWrap: { xs: 'wrap', md: 'nowrap' },
        alignItems: 'center',
        gap: 7,
        flexBasis: { xs: '100%', md: 'auto' },
        paddingLeft: { xs: 30, md: 0 },
    },
    field: { width: { xs: '100%', md: 170 } },
}));
