import type { DeploymentVersionAudienceView, DeploymentVersionDraftView, DeploymentVersionValueView } from '@happier-dev/deployments';
import type { ActionApprovalRequestCreatedResult, ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

export type {
    DeploymentChangeView,
    DeploymentClosedEnvironmentView,
    DeploymentVersionAudienceView,
    DeploymentVersionChoiceView,
    DeploymentVersionDraftView,
    DeploymentVersionTestView,
    DeploymentVersionValueView,
    DeploymentVersionView,
} from '@happier-dev/deployments';

export type DeploymentVersionHistoryView = Readonly<{
    id: string;
    atMs: number;
    byName: string | null;
    kind: 'created' | 'started' | 'stopped' | 'audience' | 'turnedOff' | 'kept' | 'value' | 'other';
    audience: DeploymentVersionAudienceView | null;
}>;

/** What came of a press. The page words each one. */
export type DeploymentVersionEffectResult =
    | Readonly<{ status: 'done' }>
    | Readonly<{ status: 'approval'; approvalId: string; approval: ActionApprovalRequestCreatedResult }>
    | Readonly<{ status: 'refused'; reason: 'noRight' | 'testRunning' | 'unavailable'; code: string; failure: ActionExecuteFailure }>
    /** The Changes page has settled its refresh. Its snapshot owns any read failure. */
    | Readonly<{ status: 'changedMeanwhile'; code: string; failure: ActionExecuteFailure }>
    /** The Home may have done it, but its answer never arrived. The refresh has settled. */
    | Readonly<{ status: 'answerLost'; code: string; failure: ActionExecuteFailure }>
    | Readonly<{ status: 'failed'; code: string; retryable: boolean; failure: ActionExecuteFailure }>;

export type DeploymentVersionDraft = Readonly<{
    key: string;
    title: string;
    sentence: string | null;
    choices: readonly Readonly<{ id: string; name: string | null; sentence: string | null; value: DeploymentVersionValueView }>[];
}>;

export type DeploymentVersionActions = Readonly<{
    save(input: Readonly<{ environmentId: string; expectedRevision: number | null; draft: DeploymentVersionDraft;
        allowedOrigins?: readonly string[]; originDomains?: readonly Readonly<{ origin: string; domainId: string }>[] }>): Promise<DeploymentVersionEffectResult>;
    /** Private words only; nothing visitors get changes. */
    saveDraft(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; draft: Pick<DeploymentVersionDraftView, 'title' | 'sentence' | 'choices' | 'links'> }>): Promise<DeploymentVersionEffectResult>;
    start(input: Readonly<{ environmentId: string; key: string; expectedRevision: number;
        shares: readonly Readonly<{ versionId: string; percent: number }>[]; newVisitorsUntilMs: number | null; resultOnMs: number | null; ruleId?: string }>): Promise<DeploymentVersionEffectResult>;
    stop(input: Readonly<{ environmentId: string; key: string; expectedRevision: number }>): Promise<DeploymentVersionEffectResult>;
    keep(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; versionId: string }>): Promise<DeploymentVersionEffectResult>;
    turnOff(input: Readonly<{ environmentId: string; key: string; expectedRevision: number }>): Promise<DeploymentVersionEffectResult>;
    keepOnPurpose(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; keep: boolean }>): Promise<DeploymentVersionEffectResult>;
    setAudience(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; audience: DeploymentVersionAudienceView }>): Promise<DeploymentVersionEffectResult>;
}>;
