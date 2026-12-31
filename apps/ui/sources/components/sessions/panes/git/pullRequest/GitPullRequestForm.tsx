import * as React from 'react';
import { parseScmRemoteUrl } from '@happier-dev/plugin-sdk/scm';
import { readScmUpstreamTarget } from '@happier-dev/protocol/scm';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ScmBranchListEntry } from '@happier-dev/protocol/scm/branches';
import type { ScmPullRequestSummary } from '@happier-dev/protocol/scm/pullRequests';

import { ScmDiffSummaryFailureNotice } from '@/components/sessions/files/comparison/ScmDiffSummaryFailureNotice';
import { LlmTaskRunnerPicker } from '@/components/settings/llmTasks/LlmTaskRunnerPicker';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Switch } from '@/components/ui/forms/Switch';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionScmDraft } from '@/hooks/session/sourceControl/useSessionScmDraft';
import { resolveSourceControlPullRequestViewModel } from '@/components/workspaces/scm/update/resolveSourceControlPullRequestViewModel';
import { validateScmFollowupOpenUrl } from '@/components/workspaces/scm/update/validateScmFollowupOpenUrl';
import { storage } from '@/sync/domains/state/storage';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { sessionScmBranchList, sessionScmPullRequestOpenCompose } from '@/sync/ops/sessionScm';
import type { SessionScmPullRequestDraftV1 } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import { useOpenResource } from '@/utils/url/openResource';
import { t } from '@/text';
import { isScmActionNotRun } from '@/sync/ops/scm/scmActionInvocation';

import { createSessionGitPullRequest } from './createSessionGitPullRequest';
import { GitPullRequestBodyDraftAction } from './GitPullRequestBodyDraftAction';
import { useGitPullRequestBodyDraft } from './useGitPullRequestBodyDraft';
import { GitPullRequestProviderMark, resolveGitPullRequestProvider } from './GitPullRequestProviderMark';
import {
    resolveGitPullRequestFormAfterCreate,
    type GitPullRequestFormAfterCreate,
    type GitPullRequestFormPlacement,
} from './gitPullRequestFormState';

export type GitPullRequestCreated = ScmPullRequestSummary;

const EMPTY_DRAFT: SessionScmPullRequestDraftV1 = { title: '', body: '', draft: false, base: null };

/**
 * The new pull request form (Git lab PR / PRD): the same component in the Git sidebar and in its Details
 * destination; its text is the session draft, so moving it between them, closing it or reopening it on another
 * device keeps what was written. It shows only what the provider contract can do: Draft only when the daemon
 * creates drafts, and a hand-off to the provider page when in-app creation is not available.
 */
type GitPullRequestFormProps = Readonly<{
    sessionId: string;
    serverId?: string;
    snapshot: ScmWorkingSnapshot;
    machineReachable: boolean;
    placement: GitPullRequestFormPlacement;
    /** Sidebar: move into the Details destination. */
    onExpand?: () => void;
    /** Details: move back into the Git sidebar. */
    onMoveBack?: () => void;
    onClose: () => void;
    onCreated: (created: GitPullRequestCreated) => void;
}>;

export const GitPullRequestForm = React.memo(function GitPullRequestForm(props: GitPullRequestFormProps) {
    const scmDraft = useSessionScmDraft({ sessionId: props.sessionId, serverId: props.serverId, snapshot: props.snapshot });
    return <GitPullRequestCheckoutForm key={scmDraft.pullRequestKey} {...props} scmDraft={scmDraft} />;
});

function GitPullRequestCheckoutForm(props: GitPullRequestFormProps & Readonly<{ scmDraft: ReturnType<typeof useSessionScmDraft> }>) {
    const { scmDraft } = props;
    const { theme } = useUnistyles();
    const { openResource } = useOpenResource({ sessionId: props.sessionId, serverId: props.serverId });
    const draft = scmDraft.draft.pullRequest ?? EMPTY_DRAFT;
    const model = resolveSourceControlPullRequestViewModel({ snapshot: props.snapshot, baseBranch: draft.base });
    const provider = resolveGitPullRequestProvider(props.snapshot);
    const head = model.headBranch;
    const base = draft.base ?? model.baseBranch;
    const inAppCreate = model.kind === 'create' && (model.primaryAction === null || model.primaryAction.kind === 'open-or-reuse');
    const draftSupported = inAppCreate && props.snapshot.capabilities?.writePullRequestDraftCreate === true;
    const [busy, setBusy] = React.useState(false);
    const [result, setResult] = React.useState<GitPullRequestFormAfterCreate | null>(null);

    const latestDraftRef = React.useRef<SessionScmPullRequestDraftV1 | null>(draft);
    React.useLayoutEffect(() => {
        latestDraftRef.current = draft;
        return () => { latestDraftRef.current = null; };
    }, [draft]);
    const update = React.useCallback((patch: Partial<SessionScmPullRequestDraftV1>) => {
        setResult((previous) => previous?.reused ? previous : null);
        scmDraft.setPullRequest(current => ({ ...EMPTY_DRAFT, ...current, ...patch }));
    }, [scmDraft]);

    const baseRemote = resolveBaseBranchRemote(props.snapshot);
    const sourceRemote = readScmUpstreamTarget(props.snapshot.branch)?.remote;
    const sameRepository = props.snapshot.pullRequestStatus?.openPullRequest?.isCrossRepository !== true
        && (!sourceRemote || !baseRemote || sourceRemote === baseRemote
            || sameRemoteRepository(
                props.snapshot.repo.remotes?.find(({ name }) => name === baseRemote)?.fetchUrl,
                props.snapshot.repo.remotes?.find(({ name }) => name === sourceRemote)?.fetchUrl,
            ));
    const branches = useBaseBranchNames(props.sessionId, props.serverId, baseRemote);
    const baseItems = React.useMemo(() => {
        const names = new Set<string>();
        if (base) names.add(base);
        if (model.baseBranch) names.add(model.baseBranch);
        if (props.snapshot.repo.defaultBranch) names.add(props.snapshot.repo.defaultBranch);
        for (const name of branches) names.add(name);
        if (sameRepository && head) names.delete(head);
        return Array.from(names, (name) => ({ id: name, title: name }));
    }, [base, branches, head, model.baseBranch, props.snapshot.repo.defaultBranch, sameRepository]);

    const bodyDraft = useGitPullRequestBodyDraft({
        sessionId: props.sessionId, serverId: props.serverId, scmDraft, head, base, body: draft.body,
        setBody: (body) => update({ body }),
    });

    // The request may never have reached the Machine: the action shows that one notice, so no second message.
    const uncertainDraft = bodyDraft.drafting && bodyDraft.admission === 'outcomeUnknown';

    const create = React.useCallback(() => {
        const current = latestDraftRef.current;
        if (busy || !head || !base || !current) return;
        setBusy(true);
        setResult(null);
        void (async () => {
            try {
                if (!inAppCreate) {
                    const response = await sessionScmPullRequestOpenCompose(props.sessionId, { base, head }, props.serverId);
                    // Declined, or waiting on an approval: nothing ran and nothing failed.
                    if (isScmActionNotRun(response)) return;
                    if (response.success && response.nextAction.kind === 'openUrl') {
                        const safe = validateScmFollowupOpenUrl(response.nextAction);
                        if (safe.ok) {
                            setResult(await openProviderComposePage(safe.url, provider.displayName));
                            return;
                        }
                    }
                    setResult(resolveGitPullRequestFormAfterCreate({
                        kind: 'failed', errorCode: 'COMMAND_FAILED',
                        message: !response.success ? response.error : t('sessionGitPullRequest.failure.other'),
                    }));
                    return;
                }
                const outcome = await createSessionGitPullRequest({
                    state: storage.getState(),
                    sessionId: props.sessionId,
                    ...(props.serverId === undefined ? {} : { serverId: props.serverId }),
                    machineReachable: props.machineReachable,
                    draftSupported,
                    request: { base, head, title: current.title, body: current.body, draft: current.draft },
                });
                const next = outcome.kind === 'provider-page'
                    ? await openProviderComposePage(outcome.url, provider.displayName)
                    : resolveGitPullRequestFormAfterCreate(outcome);
                // The form can be open elsewhere meanwhile: only the draft that was sent is spent.
                if (next.clearDraft) scmDraft.setPullRequest(latest =>
                    latest?.title === current.title && latest.body === current.body
                        && latest.base === current.base && latest.draft === current.draft ? null : latest);
                if (next.closeForm && next.created && latestDraftRef.current) props.onCreated(next.created);
                setResult(next);
            } finally {
                setBusy(false);
            }
        })();
    }, [base, busy, draftSupported, head, inAppCreate, props, provider.displayName, scmDraft]);

    const existingUrl = result?.reused?.headBranch === head ? result?.reused?.url
        : model.primaryAction?.kind === 'open-url' && !model.primaryAction.disabled ? model.primaryAction.followup.url : undefined;
    const failureText = result?.failure ? describeFailure(result.failure, provider.displayName) : null;
    const canCreate = Boolean(head && base) && !busy && (inAppCreate ? true : model.primaryAction?.kind === 'open-compose');
    const createLabel = busy
        ? t('sessionGitPullRequest.form.creating')
        : inAppCreate
            ? t('sessionGitPullRequest.form.create')
            : t('sessionGitPullRequest.form.continueOn', { provider: provider.displayName });

    return (
        <View testID={`git-pull-request-form:${props.placement}`} style={props.placement === 'sidebar' ? styles.card : styles.page}>
            <View style={styles.headerRow}>
                <GitPullRequestProviderMark kind={provider.kind} size={18} />
                <Text numberOfLines={1} style={styles.title}>{t('sessionGitPullRequest.form.title')}</Text>
                {props.onExpand ? (
                    <IconButton
                        testID="git-pull-request-form-expand"
                        variant="plain"
                        size={28}
                        accessibilityLabel={t('sessionGitPullRequest.form.expand')}
                        tooltip={t('sessionGitPullRequest.form.expand')}
                        icon={<Icon name="arrows-out" size={15} color={theme.colors.text.secondary} />}
                        onPress={props.onExpand}
                    />
                ) : null}
                {props.onMoveBack ? (
                    <ToolbarButton
                        testID="git-pull-request-form-move-back"
                        label={t('sessionGitPullRequest.form.moveBack')}
                        size="sm"
                        onPress={props.onMoveBack}
                    />
                ) : null}
                <IconButton
                    testID="git-pull-request-form-close"
                    variant="plain"
                    size={28}
                    accessibilityLabel={t('sessionGitPullRequest.form.close')}
                    tooltip={t('sessionGitPullRequest.form.close')}
                    icon={<Icon name="x" size={15} color={theme.colors.text.secondary} />}
                    onPress={props.onClose}
                />
            </View>
            <View style={styles.branchRow}>
                <View style={styles.branchChip}>
                    <Icon name="git-branch" size={12} color={theme.colors.text.secondary} />
                    <Text numberOfLines={1} style={styles.branchText}>{head ?? ''}</Text>
                </View>
                <Icon name="arrow-right" size={13} color={theme.colors.text.tertiary} />
                <ValueFieldSelect
                    testID="git-pull-request-form-base"
                    label={t('sessionGitPullRequest.form.base')}
                    items={baseItems}
                    selectedId={base}
                    placeholder={t('sessionGitPullRequest.form.chooseBase')}
                    onSelect={(id) => update({ base: id })}
                    disabled={busy}
                />
            </View>
            <FieldTextInput
                testID="git-pull-request-form-title"
                value={draft.title}
                onChangeText={(title) => update({ title })}
                placeholder={t('sessionGitPullRequest.form.titlePlaceholder')}
                accessibilityLabel={t('sessionGitPullRequest.form.titlePlaceholder')}
                editable={!busy}
            />
            <FieldTextInput
                testID="git-pull-request-form-body"
                value={draft.body}
                onChangeText={(body) => update({ body })}
                placeholder={t('sessionGitPullRequest.form.bodyPlaceholder')}
                accessibilityLabel={t('sessionGitPullRequest.form.bodyPlaceholder')}
                editable={!busy}
                multiline
                minLines={props.placement === 'details' ? 10 : 4}
            />
            <GitPullRequestBodyDraftAction
                drafting={bodyDraft.drafting}
                canDraft={bodyDraft.canDraft}
                prerequisite={bodyDraft.prerequisite}
                uncertain={uncertainDraft}
                message={bodyDraft.message}
                onDraft={() => { setResult(null); void bodyDraft.draft(); }}
                onCheckAdmission={bodyDraft.checkAdmission}
                onCancel={bodyDraft.cancel}
            />
            {bodyDraft.candidate !== null ? (
                <AttentionBanner
                    presentation="strip"
                    tone="neutral"
                    testID="git-pull-request-form-draft-body-ready"
                    title={t('sessionGitPullRequest.form.bodyReady')}
                    action={{ testID: 'git-pull-request-form-draft-body-use', label: t('sessionGitPullRequest.form.useBody'), onPress: bodyDraft.useCandidate }}
                    secondaryAction={{ testID: 'git-pull-request-form-draft-body-keep', label: t('sessionGitPullRequest.form.keepMine'), onPress: bodyDraft.keepMine }}
                />
            ) : null}
            {bodyDraft.failure ? (
                <ScmDiffSummaryFailureNotice
                    failure={bodyDraft.failure}
                    testID="git-pull-request-form-draft-body"
                    onChooseModel={bodyDraft.modelChoice.choose}
                    onEnableExplain={bodyDraft.openExplainSetting}
                    onRetry={bodyDraft.canDraft ? () => { void bodyDraft.draft(); } : undefined}
                />
            ) : bodyDraft.restoreFailed && !bodyDraft.prerequisite ? (
                <AttentionBanner
                    presentation="strip"
                    tone="warning"
                    testID="git-pull-request-form-draft-body-restore"
                    title={t('common.requestFailed')}
                    action={{ testID: 'git-pull-request-form-draft-body-restore-retry', label: t('common.retry'), onPress: bodyDraft.retryRestore }}
                />
            ) : bodyDraft.message && !uncertainDraft ? (
                <AttentionBanner presentation="strip" tone="warning" testID="git-pull-request-form-draft-body-notice" title={bodyDraft.message} />
            ) : null}
            {bodyDraft.modelChoice.choosing ? (
                <LlmTaskRunnerPicker
                    task="scm_diff_summary"
                    presentation="chips"
                    engineFieldTitle={null}
                    value={bodyDraft.model}
                    onChange={bodyDraft.setModel}
                    machineId={bodyDraft.machineId}
                    serverId={bodyDraft.serverId ?? null}
                    sessionAgentTargetKey={bodyDraft.sessionAgentTargetKey}
                    testIDPrefix="git-pull-request-form-draft-body-model"
                />
            ) : null}
            {failureText ? (
                <View testID="git-pull-request-form-failure" accessibilityRole="alert" style={styles.failure}>
                    <Icon name="warning-circle" size={14} color={theme.colors.state.danger.foreground} />
                    <View style={styles.failureText}>
                        <Text style={styles.failureTitle}>{failureText}</Text>
                        {result?.failure?.message && !result.failure.blocked ? (
                            <Text numberOfLines={3} style={styles.failureDetail}>{result.failure.message}</Text>
                        ) : null}
                    </View>
                </View>
            ) : null}
            {result?.openedProviderPage ? (
                <Text testID="git-pull-request-form-provider-page" style={styles.note}>
                    {t('sessionGitPullRequest.form.openedProviderPage', { provider: provider.displayName })}
                </Text>
            ) : null}
            <View style={styles.footer}>
                {draftSupported ? (
                    <View style={styles.draftToggle}>
                        <Switch
                            testID="git-pull-request-form-draft"
                            value={draft.draft}
                            onValueChange={(value) => update({ draft: value })}
                            disabled={busy}
                            accessibilityLabel={t('sessionGitPullRequest.form.draft')}
                        />
                        <Text style={styles.draftLabel}>{t('sessionGitPullRequest.form.draft')}</Text>
                    </View>
                ) : <View />}
                {existingUrl ? <ToolbarButton
                    testID="git-pull-request-form-open-existing"
                    label={t('common.open')}
                    tone="primary"
                    onPress={() => { void openResource({ kind: 'pullRequest', url: existingUrl }); }}
                /> : <ToolbarButton
                    testID="git-pull-request-form-create"
                    label={createLabel}
                    tone="primary"
                    busy={busy}
                    disabled={!canCreate}
                    onPress={create}
                />}
            </View>
        </View>
    );
}

async function openProviderComposePage(url: string, provider: string): Promise<GitPullRequestFormAfterCreate> {
    if (await openExternalUrl(url)) {
        return resolveGitPullRequestFormAfterCreate({ kind: 'provider-page', url });
    }
    return resolveGitPullRequestFormAfterCreate({
        kind: 'failed',
        errorCode: 'COMMAND_FAILED',
        message: t('surfaceState.couldNotOpen', { name: provider }),
    });
}

function describeFailure(failure: NonNullable<GitPullRequestFormAfterCreate['failure']>, provider: string): string {
    if (failure.blocked) return t('sessionGitPullRequest.failure.blocked');
    switch (failure.errorCode) {
        case 'REMOTE_AUTH_REQUIRED': return t('sessionGitPullRequest.failure.authFailed', { provider });
        case 'REMOTE_NETWORK_FAILED': return t('sessionGitPullRequest.failure.network', { provider });
        default: return t('sessionGitPullRequest.failure.other');
    }
}

function resolveBaseBranchRemote(snapshot: ScmWorkingSnapshot): string | undefined {
    const provider = snapshot.pullRequestStatus?.provider ?? snapshot.hostingProvider;
    const configured = snapshot.repo.remotes?.find(({ name }) => name === provider?.remoteName);
    if (!configured?.fetchUrl || !configured.pushUrl || configured.fetchUrl === configured.pushUrl) return provider?.remoteName;
    return snapshot.repo.remotes?.find(({ fetchUrl }) => sameRemoteRepository(configured.pushUrl, fetchUrl))?.name;
}

function sameRemoteRepository(left: string | null | undefined, right: string | null | undefined): boolean {
    if (!left || !right) return false;
    if (left === right) return true;
    const a = parseScmRemoteUrl(left);
    const b = parseScmRemoteUrl(right);
    if (!a || !b) return false;
    const port = (remote: typeof a) => 'port' in remote ? remote.port : null;
    return a.host === b.host && port(a) === port(b) && a.path === b.path;
}

/** Local and target-repository tracking branches from the same branch-list request. */
function useBaseBranchNames(sessionId: string, serverId: string | undefined, targetRemote: string | undefined): readonly string[] {
    const [branches, setBranches] = React.useState<readonly ScmBranchListEntry[]>([]);
    React.useEffect(() => {
        let cancelled = false;
        void sessionScmBranchList(sessionId, { includeRemotes: true }, serverId).then((response) => {
            if (cancelled || !response.success) return;
            setBranches(response.branches ?? []);
        }).catch(() => {
            // The picker keeps the provider's default base; the form still works.
        });
        return () => {
            cancelled = true;
        };
    }, [serverId, sessionId]);
    return React.useMemo(() => {
        const prefix = targetRemote ? `${targetRemote}/` : null;
        return branches.flatMap(({ name, type }) => {
            if (type === 'local') return [name];
            return prefix && name.startsWith(prefix) ? [name.slice(prefix.length)] : [];
        });
    }, [branches, targetRemote]);
}

const styles = StyleSheet.create((theme) => ({
    card: {
        marginHorizontal: theme.space.s12,
        marginTop: theme.space.s8,
        marginBottom: theme.space.s4,
        padding: theme.space.s12,
        gap: theme.space.s10,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.elevated,
    },
    page: {
        padding: theme.space.s16,
        gap: theme.space.s12,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    title: { flex: 1, minWidth: 0, ...Typography.variant('heading'), color: theme.colors.text.primary,  },
    branchRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexWrap: 'wrap' },
    branchChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s4,
        borderRadius: 8,
        backgroundColor: theme.colors.surface.inset ?? theme.colors.surface.base,
        maxWidth: 180,
    },
    branchText: { fontSize: 12, color: theme.colors.text.primary, ...Typography.mono() },
    failure: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    failureText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    failureTitle: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary,  },
    failureDetail: { ...Typography.variant('meta'), color: theme.colors.text.secondary,  },
    note: { ...Typography.variant('meta'), color: theme.colors.text.secondary,  },
    footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
    draftToggle: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    draftLabel: { ...Typography.variant('body'), color: theme.colors.text.secondary,  },
}));
