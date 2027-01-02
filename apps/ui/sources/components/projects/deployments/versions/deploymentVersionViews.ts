import type { DeploymentVersionDraftV1, DeploymentVersionHistoryKindV1, DeploymentVersionMoveStepInputV1Schema, DeploymentVersionOriginBindingV1, DeploymentVersionPageEventV1, DeploymentVersionRuleV1, DeploymentVersionStepGuardReadingV1, DeploymentVersionStepHistoryKindV1, DeploymentVersionStepsInputV1, DeploymentVersionStartPublicationV1, DeploymentVersionTestScopeV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { DeploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import type { PreparedTestStart } from './testStartComparison';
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
    kind: DeploymentVersionHistoryKindV1;
    stepKind?: DeploymentVersionStepHistoryKindV1;
    /** What made the step go back by itself. */
    guardReading?: DeploymentVersionStepGuardReadingV1;
    audience: DeploymentVersionAudienceView | null;
    testScope?: DeploymentVersionTestScopeV1;
}>;

export type CountedStartFilterRefusal = Readonly<{
    status: 'refused'; reason: 'countedFilterRequiresPlaintext'; code: 'counted_filter_requires_plaintext'; failure: ActionExecuteFailure;
}>;

export type DeploymentVersionRefusal = 'noRight' | 'testRunning' | 'stepCheckAway' | 'unavailable' | 'writesPending' | 'numbersAway';

/** What came of a press. The page words each one. */
export type DeploymentVersionEffectResult =
    | CountedStartFilterRefusal
    | Readonly<{ status: 'done' }>
    | Readonly<{ status: 'approval'; approvalId: string; approval: ActionApprovalRequestCreatedResult }>
    | Readonly<{ status: 'refused'; reason: DeploymentVersionRefusal; code: string; failure: ActionExecuteFailure }>
    /** The Changes page has settled its refresh. Its snapshot owns any read failure. */
    | Readonly<{ status: 'changedMeanwhile'; code: string; failure: ActionExecuteFailure }>
    /** The Home may have done it, but its answer never arrived. The refresh has settled. */
    | Readonly<{ status: 'answerLost'; code: string; failure: ActionExecuteFailure }>
    | Readonly<{ status: 'failed'; code: string; retryable: boolean; failure: ActionExecuteFailure }>;

export type DeploymentVersionDraft = Readonly<{
    key: string;
    title: string;
    sentence: string | null;
    pageEvents?: readonly DeploymentVersionPageEventV1[];
    choices: readonly Readonly<{ id: string; name: string | null; sentence: string | null; value: DeploymentVersionValueView }>[];
}>;

export type DeploymentVersionAudienceChange = Readonly<{ steps?: DeploymentVersionStepsInputV1 }> & (
    | Readonly<{ audience: DeploymentVersionAudienceView; rules?: never }>
    | Readonly<{ rules: readonly DeploymentVersionRuleV1[]; audience?: never }>
);

export type DeploymentVersionActions = Readonly<{
    save(input: Readonly<{ environmentId: string; expectedRevision: number | null; draft: DeploymentVersionDraft;
        allowedOrigins?: readonly string[]; originDomains?: readonly DeploymentVersionOriginBindingV1[] }>): Promise<DeploymentVersionEffectResult>;
    /** Private words only; nothing visitors get changes. */
    saveDraft(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; draft: Pick<DeploymentVersionDraftView, 'title' | 'sentence' | 'choices' | 'links'> }>): Promise<DeploymentVersionEffectResult>;
    start(input: Readonly<DeploymentVersionTestScopeV1 & { environmentId: string; key: string; expectedRevision: number;
        shares: readonly Readonly<{ versionId: string; percent: number }>[]; newVisitorsUntilMs: number | null; resultOnMs: number | null; startsAtMs?: number; ruleId?: string;
        publication?: DeploymentVersionStartPublicationV1;
        privateDraft?: DeploymentVersionDraftV1;
        counted?: Readonly<{ kind: 'hosted'; plan: Pick<PreparedTestStart, 'decision' | 'comparison'> & Partial<Pick<PreparedTestStart, 'measures' | 'participation' | 'groupIds' | 'visitors'>>;
            privateDraft: DeploymentVersionDraftV1 | DeploymentArtifactReadFailureV1 }> }>): Promise<DeploymentVersionEffectResult>;
    /** Lets nobody new into a running test, or lets them in again; its dates stay. */
    pause(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; enrollmentPaused: boolean }>): Promise<DeploymentVersionEffectResult>;
    stop(input: Readonly<{ environmentId: string; key: string; expectedRevision: number }>): Promise<DeploymentVersionEffectResult>;
    keep(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; versionId: string }>): Promise<DeploymentVersionEffectResult>;
    moveStep(input: Readonly<Omit<ReturnType<typeof DeploymentVersionMoveStepInputV1Schema.parse>, 'serverId'>>): Promise<DeploymentVersionEffectResult>;
    turnOff(input: Readonly<{ environmentId: string; key: string; expectedRevision: number }>): Promise<DeploymentVersionEffectResult>;
    /** Asks whoever can change it in an Environment that is closed to this person. */
    ask(input: Readonly<{ environmentId: string; key: string }>): Promise<DeploymentVersionEffectResult>;
    keepOnPurpose(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; keep: boolean }>): Promise<DeploymentVersionEffectResult>;
    setAudience(input: Readonly<{ environmentId: string; key: string; expectedRevision: number; copyFromEnvironmentId?: string }> & DeploymentVersionAudienceChange): Promise<DeploymentVersionEffectResult>;
}>;
