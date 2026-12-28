import * as React from 'react';
import { View } from 'react-native';
import type {
    ScmBranchCreateResponse} from '@happier-dev/protocol/scm/branches';
import {
    ScmFollowupActionSchema,
    type ScmFollowupAction,
    type ScmPullRequestOpenComposeResponse,
    type ScmPullRequestOpenOrReuseResponse,
} from '@happier-dev/protocol/scm/pullRequests';

import { Modal } from '@/modal';
import { selectScmCreatePrResult } from '@/scm/pullRequests/selectScmCreatePrResult';
import { useOpenResource } from '@/utils/url/openResource';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

import { SourceControlUpdateButton, SourceControlUpdateSection, type SourceControlUpdateTheme } from './SourceControlUpdateControls';
import { resolveSourceControlPullRequestViewModel } from './resolveSourceControlPullRequestViewModel';
import { validateScmFollowupOpenUrl } from './validateScmFollowupOpenUrl';
import { isScmActionNotRun } from '@/sync/ops/scm/scmActionInvocation';

function readOpenOrReuseFollowup(response: ScmPullRequestOpenOrReuseResponse) {
    const followup = response.success ? response.nextAction : ScmFollowupActionSchema.safeParse(response.nextAction).data;
    if (followup?.kind !== 'openUrl') return undefined;
    if (response.success) return followup;
    if (followup.purpose === 'compose' && selectScmCreatePrResult(response, true).kind === 'provider-page') {
        return followup;
    }
    return undefined;
}

export function SourceControlPullRequestSection(props: Readonly<{
    theme: SourceControlUpdateTheme;
    snapshot: ScmWorkingSnapshot | null;
    disabled?: boolean;
    onOpenOrReuse: (request: Readonly<{ base: string; head: string }>) => Promise<ScmPullRequestOpenOrReuseResponse>;
    onOpenCompose?: (request: Readonly<{ base: string; head: string }>) => Promise<ScmPullRequestOpenComposeResponse>;
    onCreateFeatureBranch?: (request: Readonly<{ name: string; checkout: true; startPoint?: string }>) => Promise<ScmBranchCreateResponse>;
    onRefresh: () => Promise<void>;
    openUrl?: (url: string) => Promise<void>;
}>) {
    const { openResourceUrl } = useOpenResource();
    const model = resolveSourceControlPullRequestViewModel({
        snapshot: props.snapshot,
        disabled: props.disabled,
    });
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    const openFollowup = React.useCallback(async (followup: Extract<ScmFollowupAction, { kind: 'openUrl' }>) => {
        const safe = validateScmFollowupOpenUrl(followup);
        if (!safe.ok) {
            setError(t('files.sourceControlOperations.update.pullRequest.unsafeUrl'));
            return;
        }
        if (props.openUrl) await props.openUrl(safe.url);
        else await openResourceUrl(safe.url);
    }, [openResourceUrl, props.openUrl]);

    const handleDefaultBranchRemediation = React.useCallback(async (
        action: Extract<NonNullable<typeof model.primaryAction>, { kind: 'open-or-reuse' }>,
        response: ScmPullRequestOpenOrReuseResponse,
    ): Promise<boolean> => {
        const remediation = readDefaultBranchRemediation(response);
        if (!remediation) return false;
        const confirmed = await Modal.confirm(
            t('files.sourceControlOperations.update.pullRequest.defaultBranch.confirmTitle'),
            t('files.sourceControlOperations.update.pullRequest.defaultBranch.confirmBody'),
            {
                confirmText: t('files.sourceControlOperations.update.pullRequest.defaultBranch.confirm'),
                cancelText: t('common.cancel'),
            },
        );
        if (!confirmed) return true;
        const featureBranchName = remediation.suggestedBranchName
            ?? deriveDefaultBranchFeatureBranchName({
                baseBranch: remediation.baseBranch ?? action.baseBranch,
                currentBranch: remediation.currentBranch ?? action.headBranch,
                ahead: remediation.ahead,
            });
        if (!props.onCreateFeatureBranch || !featureBranchName) {
            setError(readErrorMessage(response));
            return true;
        }
        const branchResponse = await props.onCreateFeatureBranch({
            name: featureBranchName,
            checkout: true,
            startPoint: remediation.currentBranch ?? action.headBranch,
        });
        if (isScmActionNotRun(branchResponse)) return true;
        if (!branchResponse.success) {
            setError(readErrorMessage(branchResponse) ?? readErrorMessage(response));
            return true;
        }
        if (remediation.kind === 'create_feature_branch_and_open_pr') {
            const retry = await props.onOpenOrReuse({
                base: remediation.baseBranch ?? action.baseBranch,
                head: featureBranchName,
            });
            if (isScmActionNotRun(retry)) return true;
            const followup = readOpenOrReuseFollowup(retry);
            if (!retry.success && !followup) {
                setError(readErrorMessage(retry));
                return true;
            }
            if (followup) await openFollowup(followup);
        }
        await props.onRefresh();
        return true;
    }, [openFollowup, props]);

    const runPrimary = React.useCallback(() => {
        void (async () => {
            const action = model.primaryAction;
            if (!action || action.disabled || busy) return;
            setBusy(true);
            setError(null);
            try {
                if (action.kind === 'open-url') {
                    await openFollowup(action.followup);
                    return;
                }
                if (action.kind === 'open-or-reuse') {
                    const response = await props.onOpenOrReuse({
                        base: action.baseBranch,
                        head: action.headBranch,
                    });
                    if (isScmActionNotRun(response)) return;
                    const followup = readOpenOrReuseFollowup(response);
                    if (!response.success && !followup) {
                        if (await handleDefaultBranchRemediation(action, response)) {
                            return;
                        }
                        setError(readErrorMessage(response));
                        return;
                    }
                    if (followup) await openFollowup(followup);
                    await props.onRefresh();
                    return;
                }
                if (action.kind === 'open-compose') {
                    if (!props.onOpenCompose) {
                        setError(t('common.error'));
                        return;
                    }
                    const response = await props.onOpenCompose({
                        base: action.baseBranch,
                        head: action.headBranch,
                    });
                    if (!response.success) {
                        setError(readErrorMessage(response));
                        return;
                    }
                    if (response.nextAction.kind === 'openUrl') {
                        await openFollowup(response.nextAction);
                    }
                    await props.onRefresh();
                }
            } finally {
                setBusy(false);
            }
        })();
    }, [busy, handleDefaultBranchRemediation, model.primaryAction, openFollowup, props]);

    // This workspace section has no base picker; Session's PR form owns that recovery.
    if (model.kind === 'unavailable' || !model.primaryAction) return null;

    return (
        <SourceControlUpdateSection
            theme={props.theme}
            title={t('files.sourceControlOperations.update.pullRequest.title')}
            testID="scm-pull-request-section"
        >
            <View style={{ gap: 8 }}>
                <Text style={{ ...Typography.variant('meta', 'semiBold'), color: props.theme.colors.text.primary,  }}>
                    {model.kind === 'existing'
                        ? model.title ?? t('files.sourceControlOperations.update.pullRequest.existing')
                        : t('files.sourceControlOperations.update.pullRequest.ready')}
                </Text>
                {model.baseBranch && model.headBranch ? (
                    <Text style={{ ...Typography.variant('meta'), color: props.theme.colors.text.secondary,  }}>
                        {t('files.sourceControlOperations.update.pullRequest.branchPair', {
                            head: model.headBranch,
                            base: model.baseBranch,
                        })}
                    </Text>
                ) : null}
                {error ? (
                    <Text style={{ ...Typography.variant('meta'), color: props.theme.colors.text.secondary,  }}>
                        {error}
                    </Text>
                ) : null}
                <SourceControlUpdateButton
                    theme={props.theme}
                    testID="scm-pull-request-primary"
                    label={model.kind === 'existing'
                        ? t('files.sourceControlOperations.update.pullRequest.open')
                        : model.primaryAction?.kind === 'open-compose'
                            ? t('files.sourceControlOperations.update.pullRequest.openCompose')
                            : t('files.sourceControlOperations.update.pullRequest.create')}
                    kind="primary"
                    disabled={busy || model.primaryAction?.disabled === true || (model.primaryAction?.kind === 'open-compose' && !props.onOpenCompose)}
                    onPress={runPrimary}
                />
            </View>
        </SourceControlUpdateSection>
    );
}

type DefaultBranchRemediation = Readonly<{
    kind: 'create_feature_branch' | 'create_feature_branch_and_open_pr';
    baseBranch?: string;
    currentBranch?: string;
    ahead?: number;
    suggestedBranchName?: string;
}>;

function readDefaultBranchRemediation(response: ScmPullRequestOpenOrReuseResponse): DefaultBranchRemediation | null {
    if (response.success) return null;
    const candidate = readObjectField(response, 'remediation') ?? readObjectField(response, 'defaultBranchAction');
    if (!candidate) return null;
    const kind = candidate?.kind;
    if (kind !== 'create_feature_branch' && kind !== 'create_feature_branch_and_open_pr') return null;
    const suggestedBranchName = readStringField(candidate, 'suggestedBranchName');
    const baseBranch = readStringField(candidate, 'baseBranch');
    const currentBranch = readStringField(candidate, 'currentBranch');
    const ahead = readNonNegativeIntegerField(candidate, 'ahead');
    return {
        kind,
        ...(suggestedBranchName ? { suggestedBranchName } : {}),
        ...(baseBranch ? { baseBranch } : {}),
        ...(currentBranch ? { currentBranch } : {}),
        ...(ahead === null ? {} : { ahead }),
    };
}

function readObjectField(value: object, field: string): Record<string, unknown> | null {
    if (!(field in value)) return null;
    const candidate = (value as Record<string, unknown>)[field];
    return candidate && typeof candidate === 'object' ? candidate as Record<string, unknown> : null;
}

function readStringField(value: Record<string, unknown>, field: string): string | null {
    const candidate = value[field];
    return typeof candidate === 'string' && candidate.trim()
        ? candidate.trim()
        : null;
}

function readNonNegativeIntegerField(value: Record<string, unknown>, field: string): number | null {
    const candidate = value[field];
    if (typeof candidate !== 'number' || !Number.isFinite(candidate)) return null;
    return Math.max(0, Math.trunc(candidate));
}

function deriveDefaultBranchFeatureBranchName(input: Readonly<{
    baseBranch: string;
    currentBranch: string;
    ahead?: number;
}>): string | null {
    const source = input.currentBranch || input.baseBranch;
    const segment = normalizeGeneratedBranchSegment(source);
    if (!segment) return null;
    const suffix = input.ahead && input.ahead > 0
        ? `ahead-${input.ahead}`
        : 'changes';
    return `feature/${segment}-${suffix}`;
}

function normalizeGeneratedBranchSegment(value: string): string | null {
    const normalized = value
        .trim()
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/\.{2,}/g, '.')
        .replace(/-+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '');
    return normalized || null;
}

function readErrorMessage(value: object): string {
    return 'error' in value && typeof value.error === 'string'
        ? value.error
        : t('common.error');
}
