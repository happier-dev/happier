import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ScmFileViewedSetResultV1 } from '@happier-dev/plugin-sdk/scm';
import type { GithubTriageInvocationContext } from './invocation.js';
import { triageEntryActionInputHintsV1, triageReviewedHeadInputDescriptionV1, triageReviewPublicationPlanInputDescriptionV1, triageReviewPublicationVerdictConfirmationFieldV1,
  TriageSourceCredentialInputsV1, TriageSourcesContributionProtocolV1, TriageTaskWriteResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { defineGithubAccountHttpActions } from '../actions/accountHttpActions.js';
import { GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } from './contribution.js';
import { TRIAGE_READ_HOST_ACCESS, TRIAGE_INSTANCE_ACCOUNT_BINDINGS } from './readActions.js';
import { GITHUB_FILE_VIEWED_ACTION_IDS_V1, GithubFileViewedSetInputV1Schema, ScmFileViewedSetResultV1Schema } from './fileViewedContracts.js';
import { GITHUB_SECURITY_ALERT_ACTION_IDS_V1, GithubDependabotDismissInputV1Schema, GithubDependabotReopenInputV1Schema,
  GithubCodeScanningDismissInputV1Schema, GithubCodeScanningReopenInputV1Schema, GithubSecurityAlertMutationResultV1Schema } from './securityAlerts/actionContracts.js';
import {
  GithubIssueAssigneeAddInputV1Schema,
  GithubIssueAssigneeRemoveInputV1Schema,
  GithubIssueCloseInputV1Schema,
  GithubIssueCommentInputV1Schema,
  GithubIssueCommentResultV1Schema,
  GithubCommentEditInputV1Schema,
  GithubCommentEditResultV1Schema,
  GithubCommentCreateInputV1Schema,
  GithubCommentCreateResultV1Schema,
  GithubIssueDeltaResultV1Schema,
  GithubIssueLabelAddInputV1Schema,
  GithubIssueLabelRemoveInputV1Schema,
  GithubIssueReopenInputV1Schema,
  GithubPullRequestAddReviewersInputV1Schema,
  GithubPullRequestEditInputV1Schema,
  GithubPullRequestChangeBaseInputV1Schema,
  GithubPullRequestConvertToDraftInputV1Schema,
  GithubEntryMilestoneSetInputV1Schema,
  GithubIssueTypeSetInputV1Schema,
  GithubEntryLockInputV1Schema,
  GithubEntryUnlockInputV1Schema,
  GithubPullRequestPendingReviewCreateInputV1Schema,
  GithubPullRequestPendingReviewSubmitInputV1Schema,
  GithubPullRequestPendingReviewDeleteInputV1Schema,
  GithubPullRequestReviewDismissInputV1Schema,
  GithubPullRequestReviewMutationResultV1Schema,
  GithubEntryAdministrationInputV1Schema,
  GithubIssueTransferInputV1Schema,
  GithubEntryAdministrationResultV1Schema,
  GithubPullRequestRevertInputV1Schema,
  GithubPullRequestHeadBranchRestoreInputV1Schema,
  GithubPullRequestHeadBranchRestoreResultV1Schema,
  GithubPullRequestHeadBranchDeleteInputV1Schema,
  GithubPullRequestHeadBranchDeleteResultV1Schema,
  GithubPullRequestCloseInputV1Schema,
  GithubPullRequestPreviewStatusActionInputV1Schema,
  GithubPullRequestPreviewStatusResultV1Schema,
  GithubPullRequestMarkReadyInputV1Schema,
  GithubPullRequestMarkReadyActionResultV1Schema,
  GithubPullRequestMergeInputV1Schema,
  GithubPullRequestEnqueueInputV1Schema,
  GithubPullRequestDequeueInputV1Schema,
  GithubPullRequestAutoMergeSetInputV1Schema,
  GithubPullRequestNativeMergeActionResultV1Schema,
  GithubPullRequestMergeActionResultV1Schema,
  GithubPullRequestReviewPublicationInputV1Schema,
  GithubPullRequestReviewPublicationResultV1Schema,
  GithubPullRequestReviewCommentCreateInputV1Schema,
  GithubPullRequestReviewCommentCreateResultV1Schema,
  GithubPullRequestRemoveReviewersInputV1Schema,
  GithubPullRequestReopenInputV1Schema,
  GithubPullRequestReviewersResultV1Schema,
  GithubPullRequestStateResultV1Schema,
  GithubPullRequestThreadResolutionInputV1Schema,
  GithubPullRequestThreadResolutionResultV1Schema,
  GithubPullRequestThreadReplyInputV1Schema,
  GithubPullRequestThreadReplyResultV1Schema,
  GithubPullRequestUpdateBranchInputV1Schema,
  GithubPullRequestUpdateBranchResultV1Schema,
} from './mutations/contracts.js';
import {
  GithubRelatedEntryInputV1Schema, GithubSubIssueAddInputV1Schema, GithubSubIssueReprioritizeInputV1Schema,
  GithubProjectItemAddInputV1Schema, GithubProjectItemRemoveInputV1Schema,
  GithubProjectFieldSetInputV1Schema, GithubProjectFieldClearInputV1Schema, GithubRelationshipMutationResultV1Schema,
} from './mutations/relationshipContracts.js';

const sources = TriageSourcesContributionProtocolV1;

type GithubTriageHttpHandler<Result extends JsonValue | void = JsonValue | void> =
  (input: JsonValue, context: GithubTriageInvocationContext) => Promise<Result>;

function githubTriageHttpHandler<Result extends JsonValue | void = JsonValue | void>(
  load: () => Promise<GithubTriageHttpHandler<Result>>,
): GithubTriageHttpHandler<Result> {
  return async (input, context) => (await load())(input, context);
}


const githubEntryReviewFields = [
  { path: 'routingToken', title: 'Repository' },
  { path: 'instance.locator.displayLabel', title: 'Connected Account' },
  { path: 'localRef.entryId', title: 'Item' },
] as const;

const githubMergeConfirmationText = {
  title: { key: 'plugins.github.mutations.merge.confirmation.title', fallback: 'Merge this pull request?' },
  body: { key: 'plugins.github.mutations.merge.confirmation.body',
    fallback: 'This merges the commits you are looking at into the base branch on GitHub.'
      + ' If new commits were pushed since, the merge is refused instead.' },
  confirmLabel: { key: 'plugins.github.mutations.merge.confirmation.confirmLabel', fallback: 'Merge' },
} as const;

const githubMergeReviewFields = [
  { path: 'instance.locator.displayLabel', title: 'Connected Account' },
  { path: 'commitTitle', title: 'Commit title' },
  { path: 'preparedMessage.commitTitle', title: 'Commit title' },
  { path: 'stripAgentCoAuthorTrailers', title: 'Remove agent co-author credits' },
  { path: 'routingToken', title: { key: 'plugins.github.ui.field.repository', fallback: 'Repository' } },
  { path: 'localRef.entryId', title: { key: 'plugins.github.ui.field.number', fallback: 'Number' } },
  { path: 'headRevision', title: { key: 'plugins.github.ui.atHead', fallback: 'At this head' } },
  { path: 'mergeMethod', title: { key: 'plugins.github.ui.mutations.mergeMethod', fallback: 'Merge method' } },
  { path: 'skippedRequirements.[].label', title: {
    key: 'plugins.github.ui.primaryWrite.withoutWaiting', fallback: 'Merge without waiting for requirements',
  } },
] as const;

const triageLinkAndRelationshipRoles = defineGithubAccountHttpActions({
    [GITHUB_TRIAGE_ACTION_IDS_V1.linkSession]: {
      title: 'Link or unlink a GitHub pull request Session',
      description: 'Changes one exact Session relationship through the canonical Channels binding owner.',
      surfaces: sources.operations.linkSession.declaration.surfaces,
      placementBindings: [],
      dangerLevel: sources.operations.linkSession.declaration.dangerLevel,
      sessionTarget: { field: 'sessionId', cardinality: 'one' },
      inputSchema: TriageSourceCredentialInputsV1.linkSession.jsonSchema,
      resultSchema: sources.operations.linkSession.declaration.resultSchema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./sessionRelations.js').then(module => module.linkAccountGithubTriageSession)),
      nativeRun: async (input: JsonValue, context: PluginInvocationContext): Promise<JsonValue | void> => (await import('./sessionRelations.js')).linkGithubTriageSession(input, context),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestPreviewStatus]: {
      title: 'Publish preview status',
      description: 'Publishes one admitted own-server preview receipt to its exact GitHub pull-request head.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      approvalScope: 'environment',
      dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Publish preview status?',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'deploymentId', title: 'Deployment' },
          { path: 'expectedHeadSha', title: 'Expected head' },
          { path: 'sourceConfig.repository', title: 'Repository' },
          { path: 'status', title: 'Status' },
          { path: 'targetUrl', title: 'Preview URL' },
        ],
      },
      confirmationWhen: { presentUserUi: false },
      inputSchema: GithubPullRequestPreviewStatusActionInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestPreviewStatusResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: [{ ...TRIAGE_INSTANCE_ACCOUNT_BINDINGS[0], alternativePaths: ['sourceConfig.credentialRef'] }],
      run: githubTriageHttpHandler(() => import('./mutations/previewStatusAdmission.js').then(module => module.publishGithubPullRequestPreviewStatusAction)),
    },
    [GITHUB_SECURITY_ALERT_ACTION_IDS_V1.dismissDependabot]: {
      title: 'Dismiss this Dependabot alert', description: 'Dismisses the selected finding with the native reason and optional comment.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Dismiss this Dependabot alert?',
        body: 'The finding is hidden on GitHub. Dismissal does not fix the vulnerability.',
        confirmLabel: 'Dismiss',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reason', title: 'Reason' },
          { path: 'comment', title: 'Comment' },
        ],
      }, confirmationWhen: { presentUserUi: false },
      inputSchema: GithubDependabotDismissInputV1Schema.jsonSchema, resultSchema: GithubSecurityAlertMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./securityAlerts/mutations.js').then(module => module.dismissGithubDependabotAlert)),
    },
    [GITHUB_SECURITY_ALERT_ACTION_IDS_V1.reopenDependabot]: {
      title: 'Reopen this Dependabot alert', description: 'Reopens a dismissed Dependabot finding when its native state permits it.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Reopen this Dependabot alert?',
        body: 'The finding becomes open again on GitHub.',
        confirmLabel: 'Reopen',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      }, confirmationWhen: { presentUserUi: false },
      inputSchema: GithubDependabotReopenInputV1Schema.jsonSchema, resultSchema: GithubSecurityAlertMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./securityAlerts/mutations.js').then(module => module.reopenGithubDependabotAlert)),
    },
    [GITHUB_SECURITY_ALERT_ACTION_IDS_V1.dismissCodeScanning]: {
      title: 'Dismiss this code scanning alert', description: 'Dismisses the selected code scanning finding with its native reason and optional comment.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Dismiss this code scanning alert?',
        body: 'The finding is hidden on GitHub. Dismissal does not fix the code.',
        confirmLabel: 'Dismiss',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reason', title: 'Reason' },
          { path: 'comment', title: 'Comment' },
        ],
      }, confirmationWhen: { presentUserUi: false },
      inputSchema: GithubCodeScanningDismissInputV1Schema.jsonSchema, resultSchema: GithubSecurityAlertMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./securityAlerts/mutations.js').then(module => module.dismissGithubCodeScanningAlert)),
    },
    [GITHUB_SECURITY_ALERT_ACTION_IDS_V1.reopenCodeScanning]: {
      title: 'Reopen this code scanning alert', description: 'Reopens a dismissed code scanning finding when its native state permits it.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Reopen this code scanning alert?',
        body: 'The finding becomes open again on GitHub.',
        confirmLabel: 'Reopen',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      }, confirmationWhen: { presentUserUi: false },
      inputSchema: GithubCodeScanningReopenInputV1Schema.jsonSchema, resultSchema: GithubSecurityAlertMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./securityAlerts/mutations.js').then(module => module.reopenGithubCodeScanningAlert)),
    },
    [GITHUB_FILE_VIEWED_ACTION_IDS_V1.set]: {
      title: 'Set GitHub file viewed', description: 'Changes your private, reversible viewed state for one pull request file.',
      surfaces: ['ui', 'plugin', 'agent', 'mcp', 'cli'], placementBindings: [], dangerLevel: 'writesRemote',
      // Strict boolean input makes the default predicate always false; the
      // Action policy still honors a user's explicit Ask override.
      confirmationWhen: { default: { op: 'eq', path: 'viewed', value: null }, presentUserUi: false },
      confirmation: {
        title: 'Change your Viewed state?',
        body: 'This changes your private viewed state for this file on GitHub.',
        confirmLabel: 'Change Viewed',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'path', title: 'File' },
          { path: 'viewed', title: 'Viewed' },
        ],
      },
      inputSchema: GithubFileViewedSetInputV1Schema, resultSchema: ScmFileViewedSetResultV1Schema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler<ScmFileViewedSetResultV1>(() => import('./fileViewed.js').then(module => module.setGithubFileViewed)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.closingReferenceAdd]: {
      title: 'Link closing pull request', description: 'Links one exact pull request as a manual closing reference on one issue; accepts either detail as the primary entry.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Link closing reference?',
        body: 'The selected pull request will be linked to close this issue when merged.',
        confirmLabel: 'Link',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubClosingReferenceAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.closingReferenceRemove]: {
      title: 'Unlink closing pull request', description: 'Removes one manual closing reference. Body-keyword references require editing the pull request description.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Unlink closing reference?',
        body: 'This removes the selected manual link. References from description keywords remain.',
        confirmLabel: 'Unlink',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubClosingReferenceAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.subIssueAdd]: {
      title: 'Add sub-issue', description: 'Adds one exact issue under this parent. Moving it from an existing parent requires an explicit replaceParent choice.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Add sub-issue?',
        body: 'This links the selected issue under this parent. If replaceParent is selected, it moves from its current parent.',
        confirmLabel: 'Add sub-issue',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
          { path: 'replaceParent', title: 'Replace existing parent' },
        ],
      },
      inputSchema: GithubSubIssueAddInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubSubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.subIssueRemove]: {
      title: 'Remove sub-issue', description: 'Removes this exact parent/sub-issue relationship without deleting either issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Remove sub-issue?',
        body: 'This removes the selected issue from this parent.',
        confirmLabel: 'Remove',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubSubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.subIssueReprioritize]: {
      title: 'Move sub-issue', description: 'Moves one sub-issue before or after one exact sibling without replacing the parent list.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Move sub-issue?',
        body: 'This changes the selected sub-issue’s position in its parent list.',
        confirmLabel: 'Move',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
          { path: 'before.routingToken', title: 'Before repository' },
          { path: 'before.localRef.entryId', title: 'Before number' },
          { path: 'after.routingToken', title: 'After repository' },
          { path: 'after.localRef.entryId', title: 'After number' },
        ],
      },
      inputSchema: GithubSubIssueReprioritizeInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.reprioritizeGithubSubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.blockedByAdd]: {
      title: 'Add blocker', description: 'Marks this issue as blocked by one exact related issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Add blocker?',
        body: 'This issue will be marked as blocked by the selected issue.',
        confirmLabel: 'Add blocker',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubBlockedByAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.blockedByRemove]: {
      title: 'Remove blocker', description: 'Removes one exact blocked-by relationship.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Remove blocker?',
        body: 'This issue will no longer be marked as blocked by the selected issue.',
        confirmLabel: 'Remove blocker',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubBlockedByAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.blockingAdd]: {
      title: 'Add blocked issue', description: 'Marks one exact related issue as blocked by this issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Add blocked issue?',
        body: 'The selected issue will be marked as blocked by this issue.',
        confirmLabel: 'Add blocked issue',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubBlockingAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.blockingRemove]: {
      title: 'Remove blocked issue', description: 'Removes the exact relationship where this issue blocks the related issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Remove blocked issue?',
        body: 'The selected issue will no longer be marked as blocked by this issue.',
        confirmLabel: 'Remove',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: 'Related item repository' },
          { path: 'related.localRef.entryId', title: 'Related item number' },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubBlockingAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.projectItemAdd]: {
      title: 'Add to GitHub Project', description: 'Adds this exact issue or pull request to one selected GitHub Project.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Add to Project?',
        body: 'This adds the selected entry to the selected GitHub Project.',
        confirmLabel: 'Add',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'projectId', title: 'Project' },
        ],
      },
      inputSchema: GithubProjectItemAddInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubProjectItemAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.projectItemRemove]: {
      title: 'Remove from GitHub Project', description: 'Removes the exact Project item belonging to this issue or pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Remove from Project?',
        body: 'This removes the selected entry from the selected GitHub Project.',
        confirmLabel: 'Remove',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'projectId', title: 'Project' },
          { path: 'itemId', title: 'Item' },
        ],
      },
      inputSchema: GithubProjectItemRemoveInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubProjectItemAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.projectFieldSet]: {
      title: 'Edit GitHub Project field', description: 'Sets one exact Project item field: text, number, date, single-select, multi-select or iteration.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Save Project field?',
        body: 'This updates one field on the selected GitHub Project item.',
        confirmLabel: 'Save',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'projectId', title: 'Project' },
          { path: 'itemId', title: 'Item' },
          { path: 'fieldId', title: 'Field' },
          { path: 'value', title: 'Value' },
        ],
      },
      inputSchema: GithubProjectFieldSetInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.setGithubProjectFieldAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.projectFieldClear]: {
      title: 'Clear GitHub Project field', description: 'Clears one exact field on the selected Project item.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Clear Project field?',
        body: 'This clears the selected field on the selected GitHub Project item.',
        confirmLabel: 'Clear',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'projectId', title: 'Project' },
          { path: 'itemId', title: 'Item' },
          { path: 'fieldId', title: 'Field' },
        ],
      },
      inputSchema: GithubProjectFieldClearInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.clearGithubProjectFieldAction)),
    },
}, 'explicitSource');

const triageEntryAdministrationRoles = defineGithubAccountHttpActions({
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestEdit]: {
      title: 'Edit pull request title or description',
      description: 'Updates only the title and description fields you supply on this GitHub pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Save pull request changes?',
        body: 'This updates the selected title or description on GitHub.',
        confirmLabel: 'Save changes',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'title', title: 'Title' },
          { path: 'body', title: 'Description' },
        ],
      },
      inputSchema: GithubPullRequestEditInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.editGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryMilestoneSet]: {
      title: 'Set or clear milestone', description: 'Sets the chosen milestone on this GitHub issue or pull request, or clears it with null.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Change milestone?',
        body: 'This changes the milestone on GitHub.',
        confirmLabel: 'Save milestone',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'milestone', title: 'Milestone' },
        ],
      },
      inputSchema: GithubEntryMilestoneSetInputV1Schema.jsonSchema, resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.setGithubEntryMilestoneAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueTypeSet]: {
      title: 'Set or clear issue type', description: 'Changes the issue type using GitHub’s native type name, or clears it with null.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Change issue type?',
        body: 'This changes the selected issue’s type on GitHub.',
        confirmLabel: 'Save type',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'issueType', title: 'Issue type' },
        ],
      },
      inputSchema: GithubIssueTypeSetInputV1Schema.jsonSchema, resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.setGithubIssueTypeAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryLock]: {
      title: 'Lock conversation', description: 'Locks this issue or pull request’s conversation with an optional native lock reason.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Lock conversation?',
        body: 'This restricts new comments according to GitHub’s repository permissions.',
        confirmLabel: 'Lock',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reason', title: 'Reason' },
        ],
      },
      inputSchema: GithubEntryLockInputV1Schema.jsonSchema, resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.lockGithubEntryAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryUnlock]: {
      title: 'Unlock conversation', description: 'Unlocks this GitHub issue or pull request’s conversation.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Unlock conversation?',
        body: 'This allows comments again under the repository’s ordinary permissions.',
        confirmLabel: 'Unlock',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryUnlockInputV1Schema.jsonSchema, resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.unlockGithubEntryAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestChangeBase]: {
      title: 'Change pull request base',
      description: 'Changes the base branch of this pull request within its current GitHub repository.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Change base branch?',
        body: 'This changes the target branch and the comparison shown on GitHub.',
        confirmLabel: 'Change base',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'baseBranch', title: 'Base branch' },
        ],
      },
      inputSchema: GithubPullRequestChangeBaseInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.changeGithubPullRequestBaseAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestHeadBranchDelete]: {
      title: 'Delete pull request head branch', description: 'Deletes the source branch only when its current tip still matches the head you selected.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote', changesAccount: true,
      confirmation: {
        title: 'Delete source branch?',
        body: 'This deletes the pull request’s source branch on GitHub, not its base branch.',
        confirmLabel: 'Delete branch',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'headRevision', title: 'Head revision' },
        ],
      },
      inputSchema: GithubPullRequestHeadBranchDeleteInputV1Schema.jsonSchema, resultSchema: GithubPullRequestHeadBranchDeleteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.deleteGithubPullRequestHeadBranchAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestHeadBranchRestore]: {
      title: 'Restore pull request head branch', description: 'Recreates the source branch at the head you selected, without overwriting an existing branch.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Restore source branch?',
        body: 'This recreates the deleted source branch at the selected commit.',
        confirmLabel: 'Restore branch',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'headRevision', title: 'Head revision' },
        ],
      },
      inputSchema: GithubPullRequestHeadBranchRestoreInputV1Schema.jsonSchema, resultSchema: GithubPullRequestHeadBranchRestoreResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.restoreGithubPullRequestHeadBranchAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestRevert]: {
      title: 'Revert pull request', description: 'Creates a new GitHub pull request reverting this merged pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'externalSideEffect',
      confirmation: {
        title: 'Create revert pull request?',
        body: 'This creates a new pull request on GitHub; the merged original stays unchanged.',
        confirmLabel: 'Create revert',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'title', title: 'Title' },
          { path: 'body', title: 'Description' },
          { path: 'draft', title: 'Draft' },
        ],
      },
      inputSchema: GithubPullRequestRevertInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.revertGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueTransfer]: {
      title: 'Transfer issue', description: 'Moves this issue to the chosen owner/repository through the existing repository reader.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Transfer issue?',
        body: 'This moves the issue and its conversation to the chosen GitHub repository.',
        confirmLabel: 'Transfer issue',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'destinationRepository', title: 'Destination repository' },
          { path: 'createLabelsIfMissing', title: 'Create missing labels' },
        ],
      },
      inputSchema: GithubIssueTransferInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.transferGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueDelete]: {
      title: 'Delete issue', description: 'Deletes this issue and its conversation on GitHub.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'destructive', changesAccount: true,
      confirmation: {
        title: 'Delete issue?',
        body: 'This permanently deletes the issue and its comments on GitHub.',
        confirmLabel: 'Delete issue',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.deleteGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issuePin]: {
      title: 'Pin issue', description: 'Pins this issue to the repository issue list.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Pin issue?',
        body: 'This pins the selected issue on GitHub.',
        confirmLabel: 'Pin issue',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.pinGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueUnpin]: {
      title: 'Unpin issue', description: 'Unpins this issue from the repository issue list.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Unpin issue?',
        body: 'This unpins the selected issue on GitHub.',
        confirmLabel: 'Unpin issue',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.unpinGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entrySubscribe]: {
      title: 'Subscribe to conversation', description: 'Subscribes the acting GitHub user to this issue or pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Subscribe?',
        body: 'GitHub will notify you about this conversation.',
        confirmLabel: 'Subscribe',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.subscribeGithubEntryAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryUnsubscribe]: {
      title: 'Unsubscribe from conversation', description: 'Restores ordinary participation and mention notifications for this issue or pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Unsubscribe?',
        body: 'GitHub will notify you only when participating or mentioned.',
        confirmLabel: 'Unsubscribe',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.unsubscribeGithubEntryAction)),
    },
}, 'explicitSource');

const triageReviewRoles = defineGithubAccountHttpActions({
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewCreate]: {
      title: 'Start a pending review', description: 'Creates a GitHub-hosted pending review at the chosen commit.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Save pending review?',
        body: 'This saves a review draft on GitHub without submitting it.',
        confirmLabel: 'Save draft',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'headRevision', title: 'Head revision' },
          { path: 'body', title: 'Comment' },
        ],
      },
      inputSchema: GithubPullRequestPendingReviewCreateInputV1Schema.jsonSchema, resultSchema: GithubPullRequestReviewMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubPendingReviewAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewSubmit]: {
      title: 'Submit a pending review', description: 'Submits the selected native GitHub review as Approve, Request changes or Comment.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'externalSideEffect',
      confirmation: {
        title: 'Submit pending review?',
        body: 'This publishes the saved review and its verdict on GitHub.',
        confirmLabel: 'Submit review',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reviewId', title: 'Review' },
          { path: 'headRevision', title: 'Head revision' },
          { path: 'verdict', title: 'Verdict' },
          { path: 'body', title: 'Comment' },
        ],
      },
      inputSchema: GithubPullRequestPendingReviewSubmitInputV1Schema.jsonSchema, resultSchema: GithubPullRequestReviewMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.submitGithubPendingReviewAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewDelete]: {
      title: 'Delete a pending review', description: 'Deletes the selected unsubmitted review on GitHub.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'destructive', changesAccount: true,
      confirmation: {
        title: 'Delete pending review?',
        body: 'This deletes the review draft and its pending comments on GitHub.',
        confirmLabel: 'Delete review',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reviewId', title: 'Review' },
        ],
      },
      inputSchema: GithubPullRequestPendingReviewDeleteInputV1Schema.jsonSchema, resultSchema: GithubPullRequestReviewMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.deleteGithubPendingReviewAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.reviewDismiss]: {
      title: 'Dismiss a review', description: 'Dismisses the selected submitted GitHub review with the supplied reason.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Dismiss review?',
        body: 'This withdraws the review’s approval or request for changes on GitHub.',
        confirmLabel: 'Dismiss review',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reviewId', title: 'Review' },
          { path: 'message', title: 'Message' },
        ],
      },
      inputSchema: GithubPullRequestReviewDismissInputV1Schema.jsonSchema, resultSchema: GithubPullRequestReviewMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.dismissGithubReviewAction)),
    },
}, 'explicitSource');

const triagePullRequestLifecycleRoles = defineGithubAccountHttpActions({
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestConvertToDraft]: {
      title: 'Convert pull request to draft',
      description: 'Returns one open GitHub pull request to draft status.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Convert to draft?',
        body: 'This pull request will no longer be marked ready for review.',
        confirmLabel: 'Convert to draft',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubPullRequestConvertToDraftInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.convertGithubPullRequestToDraftAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMerge]: {
      title: 'Merge this pull request',
      description: 'Merges one GitHub pull request at the exact head revision you are looking at,'
        + ' using a merge method this repository allows. Direct merge and squash can remove agent co-author trailers.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'destructive',
      confirmation: {
        ...githubMergeConfirmationText,
        inputFields: [...githubMergeReviewFields, { path: 'commitMessage', title: 'Commit message' }],
        variant: {
          ...githubMergeConfirmationText,
          when: { op: 'and', all: [
            { op: 'eq', path: 'stripAgentCoAuthorTrailers', value: true },
            { op: 'or', any: [
              { op: 'truthy', path: 'commitMessagePreview' },
              { op: 'eq', path: 'commitMessagePreview', value: '' },
            ] },
          ] },
          inputFields: [...githubMergeReviewFields, { path: 'commitMessagePreview', title: 'Commit message' }],
        },
      },
      inputHints: triageEntryActionInputHintsV1('routingToken', {
        path: 'headRevision', title: 'Reviewed head', widget: 'text', required: true,
        description: triageReviewedHeadInputDescriptionV1,
      }),
      inputSchema: GithubPullRequestMergeInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestMergeActionResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.mergeGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestEnqueue]: {
      title: 'Add this pull request to the merge queue',
      description: 'Asks GitHub to queue this pull request at the exact observed head.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Add to merge queue?',
        body: 'GitHub will merge this pull request when its queue requirements are satisfied.',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'expectedHeadSha', title: 'Expected head' },
        ],
      },
      confirmationWhen: { presentUserUi: false },
      inputSchema: GithubPullRequestEnqueueInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestNativeMergeActionResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.enqueueGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestDequeue]: {
      title: 'Remove this pull request from the merge queue',
      description: 'Asks GitHub to remove this exact pull request from its merge queue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Remove from merge queue?',
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      confirmationWhen: { presentUserUi: false },
      inputSchema: GithubPullRequestDequeueInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestNativeMergeActionResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.dequeueGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestAutoMergeSet]: {
      title: 'Set native pull request auto-merge',
      description: 'Enables GitHub auto-merge, which may merge immediately, or cancels it.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'destructive',
      confirmation: {
        title: 'Merge when ready?',
        body: 'GitHub may merge this pull request immediately. This cannot be undone.',
        confirmLabel: 'Enable auto-merge',
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'expectedHeadSha', title: 'Expected head' },
          { path: 'enabled', title: 'Enabled' },
          { path: 'mergeMethod', title: 'Merge method' },
        ],
      },
      confirmationWhen: { presentUserUi: { op: 'eq', path: 'enabled', value: true } },
      inputSchema: GithubPullRequestAutoMergeSetInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestNativeMergeActionResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.setGithubPullRequestAutoMergeAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestClose]: {
      title: 'Close this pull request',
      description: 'Closes one open GitHub pull request without merging it. Its branch and commits'
        + ' are left untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: {
          key: 'plugins.github.mutations.close.confirmation.title',
          fallback: 'Close this pull request?',
        },
        body: {
          key: 'plugins.github.mutations.close.confirmation.body',
          fallback: 'It is closed on GitHub without merging. You can reopen it afterwards.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.close.confirmation.confirmLabel',
          fallback: 'Close',
        },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputHints: triageEntryActionInputHintsV1('routingToken'),
      inputSchema: GithubPullRequestCloseInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.closeGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestReopen]: {
      title: 'Reopen this pull request',
      description: 'Reopens one closed, unmerged GitHub pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: {
          key: 'plugins.github.mutations.reopen.confirmation.title',
          fallback: 'Reopen this pull request?',
        },
        body: {
          key: 'plugins.github.mutations.reopen.confirmation.body',
          fallback: 'It becomes open again on GitHub, and its checks and reviewers are notified.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.reopen.confirmation.confirmLabel',
          fallback: 'Reopen',
        },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputHints: triageEntryActionInputHintsV1('routingToken'),
      inputSchema: GithubPullRequestReopenInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.reopenGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestMarkReady]: {
      title: 'Mark this pull request ready for review',
      description: 'Takes one GitHub pull request out of draft at the exact head revision you are'
        + ' looking at, which notifies every requested reviewer and starts its checks.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'externalSideEffect',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.markReady.confirmation.title',
          fallback: 'Mark this pull request ready for review?',
        },
        body: {
          key: 'plugins.github.mutations.markReady.confirmation.body',
          fallback: 'Every requested reviewer is notified and its checks run against the commits'
            + ' you are looking at. If new commits were pushed since, this is refused instead.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.markReady.confirmation.confirmLabel',
          fallback: 'Mark ready',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'headRevision', title: 'Head revision' },
        ],
      },
      inputSchema: GithubPullRequestMarkReadyInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestMarkReadyActionResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.markGithubPullRequestReadyAction)),
    },
}, 'explicitSource');

const triageReviewConversationRoles = defineGithubAccountHttpActions({
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestSubmitReview]: {
      title: 'Submit this pull request review',
      description: 'Publishes one canonical Happier review proposal and its verdict against the exact base and head revisions you are looking at.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'externalSideEffect',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.review.confirmation.title',
          fallback: 'Submit this review?',
        },
        body: {
          key: 'plugins.github.mutations.review.confirmation.body',
          fallback: 'This publishes the selected review proposal and verdict on GitHub. If the pull request comparison moved, nothing is written.',
        },
        confirmLabel: {
          key: 'plugins.github.ui.mutations.review.submit',
          fallback: 'Submit review',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'publicationPlan.headRevision', title: 'Reviewed head' },
          { path: 'publicationPlan.entries.[].body', title: 'Comments' },
          triageReviewPublicationVerdictConfirmationFieldV1,
          { path: 'publicationPlan.verdict.body', title: 'Review summary' },
        ],
      },
      inputHints: triageEntryActionInputHintsV1('routingToken', {
        path: 'publicationPlan', title: 'Review publication plan', widget: 'json', required: true,
        description: triageReviewPublicationPlanInputDescriptionV1,
      }),
      inputSchema: GithubPullRequestReviewPublicationInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestReviewPublicationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.publishGithubPullRequestReviewAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestReviewCommentCreate]: {
      title: 'Publish this pull request review comment',
      description: 'Publishes one canonical Happier review proposal at its exact pinned GitHub diff anchor.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'externalSideEffect',
      confirmation: {
        title: { key: 'plugins.github.mutations.reviewCommentCreate.confirmation.title', fallback: 'Publish this review comment?' },
        body: { key: 'plugins.github.mutations.reviewCommentCreate.confirmation.body', fallback: 'This posts the selected comment on GitHub at the exact pull request comparison you reviewed.' },
        confirmLabel: { key: 'plugins.github.mutations.reviewCommentCreate.confirmation.confirmLabel', fallback: 'Publish comment' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'publicationPlan.headRevision', title: 'Reviewed head' },
          { path: 'publicationPlan.entries.[].body', title: 'Comments' },
        ],
      },
      inputSchema: GithubPullRequestReviewCommentCreateInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestReviewCommentCreateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubPullRequestReviewCommentAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestThreadReply]: {
      title: 'Reply to this pull request review thread',
      description: 'Publishes one canonical Happier proposal as a reply to the exact GitHub review thread.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.github.mutations.threadReply.confirmation.title', fallback: 'Post this thread reply?' },
        body: { key: 'plugins.github.mutations.threadReply.confirmation.body', fallback: 'This reply becomes visible in the selected GitHub review conversation.' },
        confirmLabel: { key: 'plugins.github.mutations.threadReply.confirmation.confirmLabel', fallback: 'Post reply' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'publicationPlan.headRevision', title: 'Reviewed head' },
          { path: 'publicationPlan.entries.[].body', title: 'Comments' },
          { path: 'threadId', title: 'Thread' },
        ],
      },
      inputSchema: GithubPullRequestThreadReplyInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestThreadReplyResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.replyToGithubPullRequestThreadAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueComment]: {
      title: 'Comment on this GitHub issue',
      description: 'Publishes one canonical Happier proposal into the exact GitHub issue conversation.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.github.mutations.issueComment.confirmation.title', fallback: 'Post this issue comment?' },
        body: { key: 'plugins.github.mutations.issueComment.confirmation.body', fallback: 'This comment becomes visible in the selected GitHub issue conversation.' },
        confirmLabel: { key: 'plugins.github.mutations.issueComment.confirmation.confirmLabel', fallback: 'Post comment' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'publicationPlan.headRevision', title: 'Reviewed head' },
          { path: 'publicationPlan.entries.[].body', title: 'Comments' },
        ],
      },
      inputSchema: GithubIssueCommentInputV1Schema.jsonSchema,
      resultSchema: GithubIssueCommentResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubIssueCommentAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestUpdateBranch]: {
      title: 'Update this branch',
      description: 'Merges the base branch into one GitHub pull request’s branch, guarded by the'
        + ' exact head revision you are looking at.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.updateBranch.confirmation.title',
          fallback: 'Update this branch?',
        },
        body: {
          key: 'plugins.github.mutations.updateBranch.confirmation.body',
          fallback: 'GitHub merges the base branch into this pull request and adds a commit on top'
            + ' of the ones you are looking at. If new commits were pushed since, this is refused'
            + ' instead.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.updateBranch.confirmation.confirmLabel',
          fallback: 'Update branch',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'headRevision', title: 'Head revision' },
        ],
      },
      inputSchema: GithubPullRequestUpdateBranchInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestUpdateBranchResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.updateGithubPullRequestBranchAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestAddReviewers]: {
      title: 'Request review from people',
      description: 'Asks exactly the named GitHub users and teams to review this pull request,'
        + ' leaving reviewers somebody else requested untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'externalSideEffect',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.addReviewers.confirmation.title',
          fallback: 'Request review from these people?',
        },
        body: {
          key: 'plugins.github.mutations.addReviewers.confirmation.body',
          fallback: 'Everyone you named is asked to review this pull request on GitHub and is'
            + ' notified. Reviewers somebody else requested are left alone.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.addReviewers.confirmation.confirmLabel',
          fallback: 'Request review',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'users', title: 'Reviewers' },
          { path: 'teams', title: 'Review teams' },
        ],
      },
      inputSchema: GithubPullRequestAddReviewersInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestReviewersResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubPullRequestReviewersAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestRemoveReviewers]: {
      title: 'Withdraw review requests',
      description: 'Stops asking exactly the named GitHub users and teams to review this pull'
        + ' request, leaving every reviewer you did not name untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.removeReviewers.confirmation.title',
          fallback: 'Withdraw these review requests?',
        },
        body: {
          key: 'plugins.github.mutations.removeReviewers.confirmation.body',
          fallback: 'Everyone you named stops being asked to review this pull request on GitHub.'
            + ' Reviewers you did not name are left alone.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.removeReviewers.confirmation.confirmLabel',
          fallback: 'Withdraw',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'users', title: 'Reviewers' },
          { path: 'teams', title: 'Review teams' },
        ],
      },
      inputSchema: GithubPullRequestRemoveReviewersInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestReviewersResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubPullRequestReviewersAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestThreadResolution]: {
      title: 'Resolve or reopen a review conversation',
      description: 'Marks one line-anchored review thread on this GitHub pull request resolved,'
        + ' or reopens one that was resolved.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.threadResolution.confirmation.title',
          fallback: 'Change this review conversation?',
        },
        body: {
          key: 'plugins.github.mutations.threadResolution.confirmation.body',
          fallback: 'Resolving a thread collapses it for everyone who can see this pull request,'
            + ' and reopening one brings the conversation back. Whichever you chose is applied on'
            + ' GitHub, and you can change it back afterwards.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.threadResolution.confirmation.confirmLabel',
          fallback: 'Continue',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'threadId', title: 'Thread' },
          { path: 'resolved', title: 'Resolved' },
        ],
      },
      inputSchema: GithubPullRequestThreadResolutionInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestThreadResolutionResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.setGithubPullRequestThreadResolutionAction)),
    },
}, 'explicitSource');

const triageTaskAndCommentRoles = defineGithubAccountHttpActions({
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentEdit]: {
      title: 'Edit a GitHub comment',
      description: 'Replaces the text of one comment, line review comment or review summary on'
        + ' this GitHub issue or pull request, where GitHub lets you edit it.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.github.mutations.commentEdit.confirmation.title', fallback: 'Save this edit?' },
        body: {
          key: 'plugins.github.mutations.commentEdit.confirmation.body',
          fallback: 'The new text replaces this comment on GitHub for everyone who can see it.'
            + ' GitHub keeps the earlier text in the comment\'s edit history.',
        },
        confirmLabel: { key: 'plugins.github.mutations.commentEdit.confirmation.confirmLabel', fallback: 'Save edit' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'target.kind', title: 'Comment type' },
          { path: 'target.id', title: 'Comment' },
          { path: 'body', title: 'Comment' },
        ],
      },
      inputSchema: GithubCommentEditInputV1Schema.jsonSchema,
      resultSchema: GithubCommentEditResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.editGithubCommentAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentCreate]: {
      title: 'Comment on this GitHub issue or pull request',
      description: 'Posts one new comment at the end of this GitHub issue or pull request conversation.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.github.mutations.commentCreate.confirmation.title', fallback: 'Post this comment?' },
        body: {
          key: 'plugins.github.mutations.commentCreate.confirmation.body',
          fallback: 'Your comment is added to this conversation on GitHub for everyone who can see it.',
        },
        confirmLabel: { key: 'plugins.github.mutations.commentCreate.confirmation.confirmLabel', fallback: 'Post comment' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'body', title: 'Comment' },
        ],
      },
      inputSchema: GithubCommentCreateInputV1Schema.jsonSchema,
      resultSchema: GithubCommentCreateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubCommentAction)),
    },
    [GITHUB_TRIAGE_ACTION_IDS_V1.create]: {
      title: 'Create a GitHub issue',
      description: 'Creates one issue in the selected GitHub repository.',
      surfaces: sources.operations.create.declaration.surfaces,
      placementBindings: [],
      dangerLevel: sources.operations.create.declaration.dangerLevel,
      inputHints: { fields: [{ path: 'fields.scopeId', title: 'Repository', widget: 'text' }] },
      confirmation: {
        title: { key: 'plugins.github.mutations.issueCreate.confirmation.title', fallback: 'Create this issue?' },
        body: { key: 'plugins.github.mutations.issueCreate.confirmation.body', fallback: 'This creates a new issue on GitHub in the repository you selected.' },
        confirmLabel: { key: 'plugins.github.mutations.issueCreate.confirmation.confirmLabel', fallback: 'Create' },
        inputFields: [
          { path: 'fields.scopeId', title: 'Repository' },
          { path: 'instance.locator.displayLabel', title: 'Connected Account' },
          { path: 'fields.title', title: 'Title' },
          { path: 'fields.body', title: 'Description' },
          { path: 'fields.assigneeIds', title: 'Assignees' },
          { path: 'fields.labelIds', title: 'Labels' },
        ],
      },
      inputSchema: TriageSourceCredentialInputsV1.create.jsonSchema,
      resultSchema: TriageTaskWriteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubIssueAction)),
    },
    [GITHUB_TRIAGE_ACTION_IDS_V1.edit]: {
      title: 'Edit a GitHub issue',
      description: 'Edits issue content and applies exact assignee and label changes on GitHub.',
      surfaces: sources.operations.edit.declaration.surfaces,
      placementBindings: [],
      dangerLevel: sources.operations.edit.declaration.dangerLevel,
      confirmation: {
        title: { key: 'plugins.github.mutations.issueEdit.confirmation.title', fallback: 'Save these issue changes?' },
        body: { key: 'plugins.github.mutations.issueEdit.confirmation.body', fallback: 'This updates the selected issue on GitHub with the fields you chose.' },
        confirmLabel: { key: 'plugins.github.mutations.issueEdit.confirmation.confirmLabel', fallback: 'Save changes' },
        inputFields: [
          { path: 'lastKnownLocator.routingToken', title: 'Repository' },
          { path: 'instance.locator.displayLabel', title: 'Connected Account' },
          { path: 'localRef.entryId', title: 'Item' },
          { path: 'fields.title', title: 'Title' },
          { path: 'fields.body', title: 'Description' },
          { path: 'fields.assigneeIds', title: 'Assignees' },
          { path: 'fields.labelIds', title: 'Labels' },
        ],
      },
      inputSchema: TriageSourceCredentialInputsV1.edit.jsonSchema,
      resultSchema: TriageTaskWriteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.editGithubIssueAction)),
    },
    [GITHUB_TRIAGE_ACTION_IDS_V1.transition]: {
      title: 'Change GitHub issue status',
      description: 'Opens an issue or closes it with the selected native GitHub reason.',
      surfaces: sources.operations.transition.declaration.surfaces,
      placementBindings: [],
      dangerLevel: sources.operations.transition.declaration.dangerLevel,
      confirmation: {
        title: { key: 'plugins.github.mutations.issueTransition.confirmation.title', fallback: 'Change this issue status?' },
        body: { key: 'plugins.github.mutations.issueTransition.confirmation.body', fallback: 'This changes the issue status on GitHub using the transition you selected.' },
        confirmLabel: { key: 'plugins.github.mutations.issueTransition.confirmation.confirmLabel', fallback: 'Change status' },
        inputFields: [
          { path: 'lastKnownLocator.routingToken', title: 'Repository' },
          { path: 'instance.locator.displayLabel', title: 'Connected Account' },
          { path: 'localRef.entryId', title: 'Item' },
          { path: 'transitionId', title: 'New status' },
        ],
      },
      inputSchema: TriageSourceCredentialInputsV1.transition.jsonSchema,
      resultSchema: TriageTaskWriteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.transitionGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueClose]: {
      title: 'Close this issue',
      description: 'Closes one open GitHub issue with the reason you choose, which everyone watching it sees.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.issueClose.confirmation.title',
          fallback: 'Close this issue?',
        },
        body: {
          key: 'plugins.github.mutations.issueClose.confirmation.body',
          fallback: 'It is closed on GitHub with the reason you chose, and everyone watching it is notified. You can reopen it afterwards.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.issueClose.confirmation.confirmLabel',
          fallback: 'Close',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'stateReason', title: 'Close reason' },
        ],
      },
      inputSchema: GithubIssueCloseInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.closeGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueReopen]: {
      title: 'Reopen this issue',
      description: 'Reopens one closed GitHub issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.issueReopen.confirmation.title',
          fallback: 'Reopen this issue?',
        },
        body: {
          key: 'plugins.github.mutations.issueReopen.confirmation.body',
          fallback: 'It becomes open again on GitHub, and everyone watching it is notified.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.issueReopen.confirmation.confirmLabel',
          fallback: 'Reopen',
        },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubIssueReopenInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.reopenGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueAssigneeAdd]: {
      title: 'Assign people',
      description: 'Assigns exactly the named GitHub users to this issue or pull request, leaving other assignees untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.issueAssigneeAdd.confirmation.title',
          fallback: 'Assign these people?',
        },
        body: {
          key: 'plugins.github.mutations.issueAssigneeAdd.confirmation.body',
          fallback: 'Everyone you named is assigned to this issue or pull request on GitHub and is notified. Other assignees are left alone.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.issueAssigneeAdd.confirmation.confirmLabel',
          fallback: 'Assign',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'usernames', title: 'Assignees' },
        ],
      },
      inputSchema: GithubIssueAssigneeAddInputV1Schema.jsonSchema,
      resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubIssueAssigneesAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueAssigneeRemove]: {
      title: 'Unassign people',
      description: 'Unassigns exactly the named GitHub users from this issue or pull request, leaving other assignees untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.issueAssigneeRemove.confirmation.title',
          fallback: 'Unassign these people?',
        },
        body: {
          key: 'plugins.github.mutations.issueAssigneeRemove.confirmation.body',
          fallback: 'Everyone you named stops being assigned to this issue or pull request on GitHub. Other assignees are left alone.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.issueAssigneeRemove.confirmation.confirmLabel',
          fallback: 'Unassign',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'usernames', title: 'Assignees' },
        ],
      },
      inputSchema: GithubIssueAssigneeRemoveInputV1Schema.jsonSchema,
      resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubIssueAssigneesAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueLabelAdd]: {
      title: 'Add labels',
      description: 'Adds exactly the named labels to this issue or pull request, leaving other labels untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.issueLabelAdd.confirmation.title',
          fallback: 'Add these labels?',
        },
        body: {
          key: 'plugins.github.mutations.issueLabelAdd.confirmation.body',
          fallback: 'Exactly the labels you named are added to this issue or pull request on GitHub. Other labels are left alone.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.issueLabelAdd.confirmation.confirmLabel',
          fallback: 'Add labels',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'labels', title: 'Labels' },
        ],
      },
      inputSchema: GithubIssueLabelAddInputV1Schema.jsonSchema,
      resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubIssueLabelsAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueLabelRemove]: {
      title: 'Remove a label',
      description: 'Removes exactly one named label from this issue or pull request, leaving every other label untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: {
          key: 'plugins.github.mutations.issueLabelRemove.confirmation.title',
          fallback: 'Remove this label?',
        },
        body: {
          key: 'plugins.github.mutations.issueLabelRemove.confirmation.body',
          fallback: 'Exactly the label you named is removed from this issue or pull request on GitHub. Every other label is left alone.',
        },
        confirmLabel: {
          key: 'plugins.github.mutations.issueLabelRemove.confirmation.confirmLabel',
          fallback: 'Remove label',
        },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'label', title: 'Label' },
        ],
      },
      inputSchema: GithubIssueLabelRemoveInputV1Schema.jsonSchema,
      resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubIssueLabelAction)),
    },
}, 'explicitSource');

// Name each group so declarations keep exact ids and schemas without inlining two full catalogs.
export const GITHUB_ACCOUNT_TRIAGE_WRITE_ACTIONS_V1: typeof triageLinkAndRelationshipRoles.account
  & typeof triageEntryAdministrationRoles.account & typeof triageReviewRoles.account & typeof triagePullRequestLifecycleRoles.account & typeof triageReviewConversationRoles.account & typeof triageTaskAndCommentRoles.account = {
  ...triageLinkAndRelationshipRoles.account,
  ...triageEntryAdministrationRoles.account,
  ...triageReviewRoles.account,
  ...triagePullRequestLifecycleRoles.account,
  ...triageReviewConversationRoles.account,
  ...triageTaskAndCommentRoles.account,
};
export const GITHUB_NATIVE_TRIAGE_WRITE_ACTIONS_V1: typeof triageLinkAndRelationshipRoles.native
  & typeof triageEntryAdministrationRoles.native & typeof triageReviewRoles.native & typeof triagePullRequestLifecycleRoles.native & typeof triageReviewConversationRoles.native & typeof triageTaskAndCommentRoles.native = {
  ...triageLinkAndRelationshipRoles.native,
  ...triageEntryAdministrationRoles.native,
  ...triageReviewRoles.native,
  ...triagePullRequestLifecycleRoles.native,
  ...triageReviewConversationRoles.native,
  ...triageTaskAndCommentRoles.native,
};
