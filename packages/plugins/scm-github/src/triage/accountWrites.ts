import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ScmFileViewedSetResultV1 } from '@happier-dev/plugin-sdk/scm';
import type { GithubTriageInvocationContext } from './invocation.js';
import { triageEntryActionInputHintsV1, triageReviewedHeadInputDescriptionV1, triageReviewPublicationPlanInputDescriptionV1, triageReviewPublicationVerdictConfirmationFieldV1,
  TriageSourceCredentialInputsV1, TriageSourcesContributionProtocolV1, TriageTaskWriteResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { defineGithubAccountHttpActions } from '../actions/accountHttpActions.js';
import { GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1, GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1, GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from './contribution.js';
import { GITHUB_UPLOADS_HOST_ACCESS } from '../observations/githubProviderContracts.js';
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
  GithubCommentDeleteInputV1Schema,
  GithubCommentDeleteResultV1Schema,
  GithubCommentEditInputV1Schema,
  GithubCommentEditResultV1Schema,
  GithubCommentCreateInputV1Schema,
  GithubCommentCreateResultV1Schema,
  GithubCheckStatusInputV1Schema,
  GithubCheckStatusResultV1Schema,
  GithubCheckCommentInputV1Schema,
  GithubCheckCommentResultV1Schema,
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
  { path: 'routingToken', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' } },
  { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.connectedAccount', fallback: 'Connected Account' } },
  { path: 'localRef.entryId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
] as const;

const githubMergeConfirmationText = {
  title: { key: 'plugins.github.mutations.merge.confirmation.title', fallback: 'Merge this pull request?' },
  body: { key: 'plugins.github.mutations.merge.confirmation.body',
    fallback: 'This merges the commits you are looking at into the base branch on GitHub.'
      + ' If new commits were pushed since, the merge is refused instead.' },
  confirmLabel: { key: 'plugins.github.mutations.merge.confirmation.confirmLabel', fallback: 'Merge' },
} as const;

const githubMergeReviewFields = [
  { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.connectedAccount', fallback: 'Connected Account' } },
  { path: 'commitTitle', title: { key: 'plugins.scmGithub.text.commitTitle', fallback: 'Commit title' } },
  { path: 'preparedMessage.commitTitle', title: { key: 'plugins.scmGithub.text.commitTitle', fallback: 'Commit title' } },
  { path: 'stripAgentCoAuthorTrailers', title: { key: 'bundledPlugins.shared.removeAgentCoAuthorCredits', fallback: 'Remove agent co-author credits' } },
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
      title: { key: 'plugins.scmGithub.text.linkOrUnlinkAGithubPullRequest', fallback: 'Link or unlink a GitHub pull request Session' },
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
      title: { key: 'plugins.scmGithub.text.publishPreviewStatus', fallback: 'Publish preview status' },
      description: 'Publishes one admitted own-server preview receipt to its exact GitHub pull-request head.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      approvalScope: 'environment',
      dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.publishPreviewStatusQuestion', fallback: 'Publish preview status?' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'deploymentId', title: { key: 'bundledPlugins.shared.deployment', fallback: 'Deployment' } },
          { path: 'expectedHeadSha', title: { key: 'plugins.scmGithub.text.expectedHead', fallback: 'Expected head' } },
          { path: 'sourceConfig.repository', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' } },
          { path: 'status', title: { key: 'bundledPlugins.shared.status', fallback: 'Status' } },
          { path: 'targetUrl', title: { key: 'plugins.scmGithub.text.previewUrl', fallback: 'Preview URL' } },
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
      title: { key: 'plugins.scmGithub.text.dismissThisDependabotAlert', fallback: 'Dismiss this Dependabot alert' }, description: 'Dismisses the selected finding with the native reason and optional comment.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.dismissThisDependabotAlertQuestion', fallback: 'Dismiss this Dependabot alert?' },
        body: { key: 'plugins.scmGithub.text.theFindingIsHiddenOnGithubDismissal', fallback: 'The finding is hidden on GitHub. Dismissal does not fix the vulnerability.' },
        confirmLabel: { key: 'plugins.scmGithub.text.dismiss', fallback: 'Dismiss' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reason', title: { key: 'plugins.scmGithub.text.reason', fallback: 'Reason' } },
          { path: 'comment', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
        ],
      }, confirmationWhen: { presentUserUi: false },
      inputSchema: GithubDependabotDismissInputV1Schema.jsonSchema, resultSchema: GithubSecurityAlertMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./securityAlerts/mutations.js').then(module => module.dismissGithubDependabotAlert)),
    },
    [GITHUB_SECURITY_ALERT_ACTION_IDS_V1.reopenDependabot]: {
      title: { key: 'plugins.scmGithub.text.reopenThisDependabotAlert', fallback: 'Reopen this Dependabot alert' }, description: 'Reopens a dismissed Dependabot finding when its native state permits it.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.reopenThisDependabotAlertQuestion', fallback: 'Reopen this Dependabot alert?' },
        body: { key: 'plugins.scmGithub.text.theFindingBecomesOpenAgainOnGithub', fallback: 'The finding becomes open again on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.reopen', fallback: 'Reopen' },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      }, confirmationWhen: { presentUserUi: false },
      inputSchema: GithubDependabotReopenInputV1Schema.jsonSchema, resultSchema: GithubSecurityAlertMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./securityAlerts/mutations.js').then(module => module.reopenGithubDependabotAlert)),
    },
    [GITHUB_SECURITY_ALERT_ACTION_IDS_V1.dismissCodeScanning]: {
      title: { key: 'plugins.scmGithub.text.dismissThisCodeScanningAlert', fallback: 'Dismiss this code scanning alert' }, description: 'Dismisses the selected code scanning finding with its native reason and optional comment.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.dismissThisCodeScanningAlertQuestion', fallback: 'Dismiss this code scanning alert?' },
        body: { key: 'plugins.scmGithub.text.theFindingIsHiddenOnGithubDismissal2', fallback: 'The finding is hidden on GitHub. Dismissal does not fix the code.' },
        confirmLabel: { key: 'plugins.scmGithub.text.dismiss', fallback: 'Dismiss' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reason', title: { key: 'plugins.scmGithub.text.reason', fallback: 'Reason' } },
          { path: 'comment', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
        ],
      }, confirmationWhen: { presentUserUi: false },
      inputSchema: GithubCodeScanningDismissInputV1Schema.jsonSchema, resultSchema: GithubSecurityAlertMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./securityAlerts/mutations.js').then(module => module.dismissGithubCodeScanningAlert)),
    },
    [GITHUB_SECURITY_ALERT_ACTION_IDS_V1.reopenCodeScanning]: {
      title: { key: 'plugins.scmGithub.text.reopenThisCodeScanningAlert', fallback: 'Reopen this code scanning alert' }, description: 'Reopens a dismissed code scanning finding when its native state permits it.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.reopenThisCodeScanningAlertQuestion', fallback: 'Reopen this code scanning alert?' },
        body: { key: 'plugins.scmGithub.text.theFindingBecomesOpenAgainOnGithub', fallback: 'The finding becomes open again on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.reopen', fallback: 'Reopen' },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      }, confirmationWhen: { presentUserUi: false },
      inputSchema: GithubCodeScanningReopenInputV1Schema.jsonSchema, resultSchema: GithubSecurityAlertMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./securityAlerts/mutations.js').then(module => module.reopenGithubCodeScanningAlert)),
    },
    [GITHUB_FILE_VIEWED_ACTION_IDS_V1.set]: {
      title: { key: 'plugins.scmGithub.text.setGithubFileViewed', fallback: 'Set GitHub file viewed' }, description: 'Changes your private, reversible viewed state for one pull request file.',
      surfaces: ['ui', 'plugin', 'agent', 'mcp', 'cli'], placementBindings: [], dangerLevel: 'writesRemote',
      // Strict boolean input makes the default predicate always false; the
      // Action policy still honors a user's explicit Ask override.
      confirmationWhen: { default: { op: 'eq', path: 'viewed', value: null }, presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.changeYourViewedStateQuestion', fallback: 'Change your Viewed state?' },
        body: { key: 'plugins.scmGithub.text.thisChangesYourPrivateViewedStateFor', fallback: 'This changes your private viewed state for this file on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.changeViewed', fallback: 'Change Viewed' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'path', title: { key: 'bundledPlugins.shared.file', fallback: 'File' } },
          { path: 'viewed', title: { key: 'plugins.scmGithub.text.viewed', fallback: 'Viewed' } },
        ],
      },
      inputSchema: GithubFileViewedSetInputV1Schema, resultSchema: ScmFileViewedSetResultV1Schema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler<ScmFileViewedSetResultV1>(() => import('./fileViewed.js').then(module => module.setGithubFileViewed)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.closingReferenceAdd]: {
      title: { key: 'plugins.scmGithub.text.linkClosingPullRequest', fallback: 'Link closing pull request' }, description: 'Links one exact pull request as a manual closing reference on one issue; accepts either detail as the primary entry.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.linkClosingReferenceQuestion', fallback: 'Link closing reference?' },
        body: { key: 'plugins.scmGithub.text.theSelectedPullRequestWillBeLinked', fallback: 'The selected pull request will be linked to close this issue when merged.' },
        confirmLabel: { key: 'plugins.scmGithub.text.link', fallback: 'Link' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubClosingReferenceAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.closingReferenceRemove]: {
      title: { key: 'plugins.scmGithub.text.unlinkClosingPullRequest', fallback: 'Unlink closing pull request' }, description: 'Removes one manual closing reference. Body-keyword references require editing the pull request description.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.unlinkClosingReferenceQuestion', fallback: 'Unlink closing reference?' },
        body: { key: 'plugins.scmGithub.text.thisRemovesTheSelectedManualLinkReferences', fallback: 'This removes the selected manual link. References from description keywords remain.' },
        confirmLabel: { key: 'plugins.scmGithub.text.unlink', fallback: 'Unlink' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubClosingReferenceAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.subIssueAdd]: {
      title: { key: 'plugins.scmGithub.text.addSubIssue', fallback: 'Add sub-issue' }, description: 'Adds one exact issue under this parent. Moving it from an existing parent requires an explicit replaceParent choice.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.addSubIssueQuestion', fallback: 'Add sub-issue?' },
        body: { key: 'plugins.scmGithub.text.thisLinksTheSelectedIssueUnderThis', fallback: 'This links the selected issue under this parent. If replaceParent is selected, it moves from its current parent.' },
        confirmLabel: { key: 'plugins.scmGithub.text.addSubIssue', fallback: 'Add sub-issue' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
          { path: 'replaceParent', title: { key: 'plugins.scmGithub.text.replaceExistingParent', fallback: 'Replace existing parent' } },
        ],
      },
      inputSchema: GithubSubIssueAddInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubSubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.subIssueRemove]: {
      title: { key: 'plugins.scmGithub.text.removeSubIssue', fallback: 'Remove sub-issue' }, description: 'Removes this exact parent/sub-issue relationship without deleting either issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.removeSubIssueQuestion', fallback: 'Remove sub-issue?' },
        body: { key: 'plugins.scmGithub.text.thisRemovesTheSelectedIssueFromThis', fallback: 'This removes the selected issue from this parent.' },
        confirmLabel: { key: 'plugins.scmGithub.text.remove', fallback: 'Remove' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubSubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.subIssueReprioritize]: {
      title: { key: 'plugins.scmGithub.text.moveSubIssue', fallback: 'Move sub-issue' }, description: 'Moves one sub-issue before or after one exact sibling without replacing the parent list.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.moveSubIssueQuestion', fallback: 'Move sub-issue?' },
        body: { key: 'plugins.scmGithub.text.thisChangesTheSelectedSubIssuesPosition', fallback: 'This changes the selected sub-issue’s position in its parent list.' },
        confirmLabel: { key: 'plugins.scmGithub.text.move', fallback: 'Move' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
          { path: 'before.routingToken', title: { key: 'plugins.scmGithub.text.beforeRepository', fallback: 'Before repository' } },
          { path: 'before.localRef.entryId', title: { key: 'plugins.scmGithub.text.beforeNumber', fallback: 'Before number' } },
          { path: 'after.routingToken', title: { key: 'plugins.scmGithub.text.afterRepository', fallback: 'After repository' } },
          { path: 'after.localRef.entryId', title: { key: 'plugins.scmGithub.text.afterNumber', fallback: 'After number' } },
        ],
      },
      inputSchema: GithubSubIssueReprioritizeInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.reprioritizeGithubSubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.blockedByAdd]: {
      title: { key: 'plugins.scmGithub.text.addBlocker', fallback: 'Add blocker' }, description: 'Marks this issue as blocked by one exact related issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.addBlockerQuestion', fallback: 'Add blocker?' },
        body: { key: 'plugins.scmGithub.text.thisIssueWillBeMarkedAsBlocked', fallback: 'This issue will be marked as blocked by the selected issue.' },
        confirmLabel: { key: 'plugins.scmGithub.text.addBlocker', fallback: 'Add blocker' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubBlockedByAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.blockedByRemove]: {
      title: { key: 'plugins.scmGithub.text.removeBlocker', fallback: 'Remove blocker' }, description: 'Removes one exact blocked-by relationship.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.removeBlockerQuestion', fallback: 'Remove blocker?' },
        body: { key: 'plugins.scmGithub.text.thisIssueWillNoLongerBeMarked', fallback: 'This issue will no longer be marked as blocked by the selected issue.' },
        confirmLabel: { key: 'plugins.scmGithub.text.removeBlocker', fallback: 'Remove blocker' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubBlockedByAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.blockingAdd]: {
      title: { key: 'plugins.scmGithub.text.addBlockedIssue', fallback: 'Add blocked issue' }, description: 'Marks one exact related issue as blocked by this issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.addBlockedIssueQuestion', fallback: 'Add blocked issue?' },
        body: { key: 'plugins.scmGithub.text.theSelectedIssueWillBeMarkedAs', fallback: 'The selected issue will be marked as blocked by this issue.' },
        confirmLabel: { key: 'plugins.scmGithub.text.addBlockedIssue', fallback: 'Add blocked issue' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubBlockingAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.blockingRemove]: {
      title: { key: 'plugins.scmGithub.text.removeBlockedIssue', fallback: 'Remove blocked issue' }, description: 'Removes the exact relationship where this issue blocks the related issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.removeBlockedIssueQuestion', fallback: 'Remove blocked issue?' },
        body: { key: 'plugins.scmGithub.text.theSelectedIssueWillNoLongerBe', fallback: 'The selected issue will no longer be marked as blocked by this issue.' },
        confirmLabel: { key: 'plugins.scmGithub.text.remove', fallback: 'Remove' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'related.routingToken', title: { key: 'plugins.scmGithub.text.relatedItemRepository', fallback: 'Related item repository' } },
          { path: 'related.localRef.entryId', title: { key: 'plugins.scmGithub.text.relatedItemNumber', fallback: 'Related item number' } },
        ],
      },
      inputSchema: GithubRelatedEntryInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubBlockingAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.projectItemAdd]: {
      title: { key: 'plugins.scmGithub.text.addToGithubProject', fallback: 'Add to GitHub Project' }, description: 'Adds this exact issue or pull request to one selected GitHub Project.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.addToProjectQuestion', fallback: 'Add to Project?' },
        body: { key: 'plugins.scmGithub.text.thisAddsTheSelectedEntryToThe', fallback: 'This adds the selected entry to the selected GitHub Project.' },
        confirmLabel: { key: 'bundledPlugins.shared.add', fallback: 'Add' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'projectId', title: { key: 'bundledPlugins.shared.project', fallback: 'Project' } },
        ],
      },
      inputSchema: GithubProjectItemAddInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubProjectItemAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.projectItemRemove]: {
      title: { key: 'plugins.scmGithub.text.removeFromGithubProject', fallback: 'Remove from GitHub Project' }, description: 'Removes the exact Project item belonging to this issue or pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.removeFromProjectQuestion', fallback: 'Remove from Project?' },
        body: { key: 'plugins.scmGithub.text.thisRemovesTheSelectedEntryFromThe', fallback: 'This removes the selected entry from the selected GitHub Project.' },
        confirmLabel: { key: 'plugins.scmGithub.text.remove', fallback: 'Remove' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'projectId', title: { key: 'bundledPlugins.shared.project', fallback: 'Project' } },
          { path: 'itemId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
        ],
      },
      inputSchema: GithubProjectItemRemoveInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubProjectItemAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.projectFieldSet]: {
      title: { key: 'plugins.scmGithub.text.editGithubProjectField', fallback: 'Edit GitHub Project field' }, description: 'Sets one exact Project item field: text, number, date, single-select, multi-select or iteration.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.saveProjectFieldQuestion', fallback: 'Save Project field?' },
        body: { key: 'plugins.scmGithub.text.thisUpdatesOneFieldOnTheSelected', fallback: 'This updates one field on the selected GitHub Project item.' },
        confirmLabel: { key: 'bundledPlugins.shared.save', fallback: 'Save' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'projectId', title: { key: 'bundledPlugins.shared.project', fallback: 'Project' } },
          { path: 'itemId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
          { path: 'fieldId', title: { key: 'plugins.scmGithub.text.field', fallback: 'Field' } },
          { path: 'value', title: { key: 'plugins.scmGithub.text.value', fallback: 'Value' } },
        ],
      },
      inputSchema: GithubProjectFieldSetInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.setGithubProjectFieldAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.projectFieldClear]: {
      title: { key: 'plugins.scmGithub.text.clearGithubProjectField', fallback: 'Clear GitHub Project field' }, description: 'Clears one exact field on the selected Project item.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.clearProjectFieldQuestion', fallback: 'Clear Project field?' },
        body: { key: 'plugins.scmGithub.text.thisClearsTheSelectedFieldOnThe', fallback: 'This clears the selected field on the selected GitHub Project item.' },
        confirmLabel: { key: 'plugins.scmGithub.text.clear', fallback: 'Clear' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'projectId', title: { key: 'bundledPlugins.shared.project', fallback: 'Project' } },
          { path: 'itemId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
          { path: 'fieldId', title: { key: 'plugins.scmGithub.text.field', fallback: 'Field' } },
        ],
      },
      inputSchema: GithubProjectFieldClearInputV1Schema.jsonSchema, resultSchema: GithubRelationshipMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.clearGithubProjectFieldAction)),
    },
}, 'explicitSource');

const triageEntryAdministrationRoles = defineGithubAccountHttpActions({
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestEdit]: {
      title: { key: 'plugins.scmGithub.text.editPullRequestTitleOrDescription', fallback: 'Edit pull request title or description' },
      description: 'Updates only the title and description fields you supply on this GitHub pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.savePullRequestChangesQuestion', fallback: 'Save pull request changes?' },
        body: { key: 'plugins.scmGithub.text.thisUpdatesTheSelectedTitleOrDescription', fallback: 'This updates the selected title or description on GitHub.' },
        confirmLabel: { key: 'bundledPlugins.shared.saveChanges', fallback: 'Save changes' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'title', title: { key: 'bundledPlugins.shared.title', fallback: 'Title' } },
          { path: 'body', title: { key: 'bundledPlugins.shared.description', fallback: 'Description' } },
        ],
      },
      inputSchema: GithubPullRequestEditInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.editGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryMilestoneSet]: {
      title: { key: 'plugins.scmGithub.text.setOrClearMilestone', fallback: 'Set or clear milestone' }, description: 'Sets the chosen milestone on this GitHub issue or pull request, or clears it with null.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.changeMilestoneQuestion', fallback: 'Change milestone?' },
        body: { key: 'plugins.scmGithub.text.thisChangesTheMilestoneOnGithub', fallback: 'This changes the milestone on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.saveMilestone', fallback: 'Save milestone' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'milestone', title: { key: 'plugins.scmGithub.text.milestone', fallback: 'Milestone' } },
        ],
      },
      inputSchema: GithubEntryMilestoneSetInputV1Schema.jsonSchema, resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.setGithubEntryMilestoneAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueTypeSet]: {
      title: { key: 'plugins.scmGithub.text.setOrClearIssueType', fallback: 'Set or clear issue type' }, description: 'Changes the issue type using GitHub’s native type name, or clears it with null.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.changeIssueTypeQuestion', fallback: 'Change issue type?' },
        body: { key: 'plugins.scmGithub.text.thisChangesTheSelectedIssuesTypeOn', fallback: 'This changes the selected issue’s type on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.saveType', fallback: 'Save type' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'issueType', title: { key: 'plugins.scmGithub.text.issueType', fallback: 'Issue type' } },
        ],
      },
      inputSchema: GithubIssueTypeSetInputV1Schema.jsonSchema, resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.setGithubIssueTypeAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryLock]: {
      title: { key: 'plugins.scmGithub.text.lockConversation', fallback: 'Lock conversation' }, description: 'Locks this issue or pull request’s conversation with an optional native lock reason.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.lockConversationQuestion', fallback: 'Lock conversation?' },
        body: { key: 'plugins.scmGithub.text.thisRestrictsNewCommentsAccordingToGithubs', fallback: 'This restricts new comments according to GitHub’s repository permissions.' },
        confirmLabel: { key: 'plugins.scmGithub.text.lock', fallback: 'Lock' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reason', title: { key: 'plugins.scmGithub.text.reason', fallback: 'Reason' } },
        ],
      },
      inputSchema: GithubEntryLockInputV1Schema.jsonSchema, resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.lockGithubEntryAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryUnlock]: {
      title: { key: 'plugins.scmGithub.text.unlockConversation', fallback: 'Unlock conversation' }, description: 'Unlocks this GitHub issue or pull request’s conversation.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.unlockConversationQuestion', fallback: 'Unlock conversation?' },
        body: { key: 'plugins.scmGithub.text.thisAllowsCommentsAgainUnderTheRepositorys', fallback: 'This allows comments again under the repository’s ordinary permissions.' },
        confirmLabel: { key: 'plugins.scmGithub.text.unlock', fallback: 'Unlock' },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryUnlockInputV1Schema.jsonSchema, resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.unlockGithubEntryAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestChangeBase]: {
      title: { key: 'plugins.scmGithub.text.changePullRequestBase', fallback: 'Change pull request base' },
      description: 'Changes the base branch of this pull request within its current GitHub repository.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.changeBaseBranchQuestion', fallback: 'Change base branch?' },
        body: { key: 'plugins.scmGithub.text.thisChangesTheTargetBranchAndThe', fallback: 'This changes the target branch and the comparison shown on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.changeBase', fallback: 'Change base' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'baseBranch', title: { key: 'plugins.scmGithub.text.baseBranch', fallback: 'Base branch' } },
        ],
      },
      inputSchema: GithubPullRequestChangeBaseInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.changeGithubPullRequestBaseAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestHeadBranchDelete]: {
      title: { key: 'plugins.scmGithub.text.deletePullRequestHeadBranch', fallback: 'Delete pull request head branch' }, description: 'Deletes the source branch only when its current tip still matches the head you selected.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote', changesAccount: true,
      confirmation: {
        title: { key: 'plugins.scmGithub.text.deleteSourceBranchQuestion', fallback: 'Delete source branch?' },
        body: { key: 'plugins.scmGithub.text.thisDeletesThePullRequestsSourceBranch', fallback: 'This deletes the pull request’s source branch on GitHub, not its base branch.' },
        confirmLabel: { key: 'plugins.scmGithub.text.deleteBranch', fallback: 'Delete branch' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'headRevision', title: { key: 'bundledPlugins.shared.headRevision', fallback: 'Head revision' } },
        ],
      },
      inputSchema: GithubPullRequestHeadBranchDeleteInputV1Schema.jsonSchema, resultSchema: GithubPullRequestHeadBranchDeleteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.deleteGithubPullRequestHeadBranchAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestHeadBranchRestore]: {
      title: { key: 'plugins.scmGithub.text.restorePullRequestHeadBranch', fallback: 'Restore pull request head branch' }, description: 'Recreates the source branch at the head you selected, without overwriting an existing branch.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.restoreSourceBranchQuestion', fallback: 'Restore source branch?' },
        body: { key: 'plugins.scmGithub.text.thisRecreatesTheDeletedSourceBranchAt', fallback: 'This recreates the deleted source branch at the selected commit.' },
        confirmLabel: { key: 'plugins.scmGithub.text.restoreBranch', fallback: 'Restore branch' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'headRevision', title: { key: 'bundledPlugins.shared.headRevision', fallback: 'Head revision' } },
        ],
      },
      inputSchema: GithubPullRequestHeadBranchRestoreInputV1Schema.jsonSchema, resultSchema: GithubPullRequestHeadBranchRestoreResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.restoreGithubPullRequestHeadBranchAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestRevert]: {
      title: { key: 'plugins.scmGithub.text.revertPullRequest', fallback: 'Revert pull request' }, description: 'Creates a new GitHub pull request reverting this merged pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'externalSideEffect',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.createRevertPullRequestQuestion', fallback: 'Create revert pull request?' },
        body: { key: 'plugins.scmGithub.text.thisCreatesANewPullRequestOn', fallback: 'This creates a new pull request on GitHub; the merged original stays unchanged.' },
        confirmLabel: { key: 'plugins.scmGithub.text.createRevert', fallback: 'Create revert' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'title', title: { key: 'bundledPlugins.shared.title', fallback: 'Title' } },
          { path: 'body', title: { key: 'bundledPlugins.shared.description', fallback: 'Description' } },
          { path: 'draft', title: { key: 'plugins.scmGithub.text.draft', fallback: 'Draft' } },
        ],
      },
      inputSchema: GithubPullRequestRevertInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.revertGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueTransfer]: {
      title: { key: 'plugins.scmGithub.text.transferIssue', fallback: 'Transfer issue' }, description: 'Moves this issue to the chosen owner/repository through the existing repository reader.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.transferIssueQuestion', fallback: 'Transfer issue?' },
        body: { key: 'plugins.scmGithub.text.thisMovesTheIssueAndItsConversation', fallback: 'This moves the issue and its conversation to the chosen GitHub repository.' },
        confirmLabel: { key: 'plugins.scmGithub.text.transferIssue', fallback: 'Transfer issue' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'destinationRepository', title: { key: 'plugins.scmGithub.text.destinationRepository', fallback: 'Destination repository' } },
          { path: 'createLabelsIfMissing', title: { key: 'plugins.scmGithub.text.createMissingLabels', fallback: 'Create missing labels' } },
        ],
      },
      inputSchema: GithubIssueTransferInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.transferGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueDelete]: {
      title: { key: 'plugins.scmGithub.text.deleteIssue', fallback: 'Delete issue' }, description: 'Deletes this issue and its conversation on GitHub.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'destructive', changesAccount: true,
      confirmation: {
        title: { key: 'plugins.scmGithub.text.deleteIssueQuestion', fallback: 'Delete issue?' },
        body: { key: 'plugins.scmGithub.text.thisPermanentlyDeletesTheIssueAndIts', fallback: 'This permanently deletes the issue and its comments on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.deleteIssue', fallback: 'Delete issue' },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.deleteGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issuePin]: {
      title: { key: 'plugins.scmGithub.text.pinIssue', fallback: 'Pin issue' }, description: 'Pins this issue to the repository issue list.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.pinIssueQuestion', fallback: 'Pin issue?' },
        body: { key: 'plugins.scmGithub.text.thisPinsTheSelectedIssueOnGithub', fallback: 'This pins the selected issue on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.pinIssue', fallback: 'Pin issue' },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.pinGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueUnpin]: {
      title: { key: 'plugins.scmGithub.text.unpinIssue', fallback: 'Unpin issue' }, description: 'Unpins this issue from the repository issue list.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.unpinIssueQuestion', fallback: 'Unpin issue?' },
        body: { key: 'plugins.scmGithub.text.thisUnpinsTheSelectedIssueOnGithub', fallback: 'This unpins the selected issue on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.unpinIssue', fallback: 'Unpin issue' },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.unpinGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entrySubscribe]: {
      title: { key: 'plugins.scmGithub.text.subscribeToConversation', fallback: 'Subscribe to conversation' }, description: 'Subscribes the acting GitHub user to this issue or pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.subscribeQuestion', fallback: 'Subscribe?' },
        body: { key: 'plugins.scmGithub.text.githubWillNotifyYouAboutThisConversation', fallback: 'GitHub will notify you about this conversation.' },
        confirmLabel: { key: 'plugins.scmGithub.text.subscribe', fallback: 'Subscribe' },
        inputFields: [
          ...githubEntryReviewFields,
        ],
      },
      inputSchema: GithubEntryAdministrationInputV1Schema.jsonSchema, resultSchema: GithubEntryAdministrationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.subscribeGithubEntryAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryUnsubscribe]: {
      title: { key: 'plugins.scmGithub.text.unsubscribeFromConversation', fallback: 'Unsubscribe from conversation' }, description: 'Restores ordinary participation and mention notifications for this issue or pull request.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.unsubscribeQuestion', fallback: 'Unsubscribe?' },
        body: { key: 'plugins.scmGithub.text.githubWillNotifyYouOnlyWhenParticipating', fallback: 'GitHub will notify you only when participating or mentioned.' },
        confirmLabel: { key: 'plugins.scmGithub.text.unsubscribe', fallback: 'Unsubscribe' },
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
      title: { key: 'plugins.scmGithub.text.startAPendingReview', fallback: 'Start a pending review' }, description: 'Creates a GitHub-hosted pending review at the chosen commit.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.savePendingReviewQuestion', fallback: 'Save pending review?' },
        body: { key: 'plugins.scmGithub.text.thisSavesAReviewDraftOnGithub', fallback: 'This saves a review draft on GitHub without submitting it.' },
        confirmLabel: { key: 'plugins.scmGithub.text.saveDraft', fallback: 'Save draft' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'headRevision', title: { key: 'bundledPlugins.shared.headRevision', fallback: 'Head revision' } },
          { path: 'body', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
        ],
      },
      inputSchema: GithubPullRequestPendingReviewCreateInputV1Schema.jsonSchema, resultSchema: GithubPullRequestReviewMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubPendingReviewAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewSubmit]: {
      title: { key: 'plugins.scmGithub.text.submitAPendingReview', fallback: 'Submit a pending review' }, description: 'Submits the selected native GitHub review as Approve, Request changes or Comment.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'externalSideEffect',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.submitPendingReviewQuestion', fallback: 'Submit pending review?' },
        body: { key: 'plugins.scmGithub.text.thisPublishesTheSavedReviewAndIts', fallback: 'This publishes the saved review and its verdict on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.submitReview', fallback: 'Submit review' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reviewId', title: { key: 'bundledPlugins.shared.review', fallback: 'Review' } },
          { path: 'headRevision', title: { key: 'bundledPlugins.shared.headRevision', fallback: 'Head revision' } },
          { path: 'verdict', title: { key: 'bundledPlugins.shared.verdict', fallback: 'Verdict' } },
          { path: 'body', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
        ],
      },
      inputSchema: GithubPullRequestPendingReviewSubmitInputV1Schema.jsonSchema, resultSchema: GithubPullRequestReviewMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.submitGithubPendingReviewAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewDelete]: {
      title: { key: 'plugins.scmGithub.text.deleteAPendingReview', fallback: 'Delete a pending review' }, description: 'Deletes the selected unsubmitted review on GitHub.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'destructive', changesAccount: true,
      confirmation: {
        title: { key: 'plugins.scmGithub.text.deletePendingReviewQuestion', fallback: 'Delete pending review?' },
        body: { key: 'plugins.scmGithub.text.thisDeletesTheReviewDraftAndIts', fallback: 'This deletes the review draft and its pending comments on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.deleteReview', fallback: 'Delete review' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reviewId', title: { key: 'bundledPlugins.shared.review', fallback: 'Review' } },
        ],
      },
      inputSchema: GithubPullRequestPendingReviewDeleteInputV1Schema.jsonSchema, resultSchema: GithubPullRequestReviewMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.deleteGithubPendingReviewAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.reviewDismiss]: {
      title: { key: 'plugins.scmGithub.text.dismissAReview', fallback: 'Dismiss a review' }, description: 'Dismisses the selected submitted GitHub review with the supplied reason.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.dismissReviewQuestion', fallback: 'Dismiss review?' },
        body: { key: 'plugins.scmGithub.text.thisWithdrawsTheReviewsApprovalOrRequest', fallback: 'This withdraws the review’s approval or request for changes on GitHub.' },
        confirmLabel: { key: 'plugins.scmGithub.text.dismissReview', fallback: 'Dismiss review' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'reviewId', title: { key: 'bundledPlugins.shared.review', fallback: 'Review' } },
          { path: 'message', title: { key: 'bundledPlugins.shared.message', fallback: 'Message' } },
        ],
      },
      inputSchema: GithubPullRequestReviewDismissInputV1Schema.jsonSchema, resultSchema: GithubPullRequestReviewMutationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS, connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.dismissGithubReviewAction)),
    },
}, 'explicitSource');

const triagePullRequestLifecycleRoles = defineGithubAccountHttpActions({
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestConvertToDraft]: {
      title: { key: 'plugins.scmGithub.text.convertPullRequestToDraft', fallback: 'Convert pull request to draft' },
      description: 'Returns one open GitHub pull request to draft status.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: ['detailsPanel'], dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.scmGithub.text.convertToDraftQuestion', fallback: 'Convert to draft?' },
        body: { key: 'plugins.scmGithub.text.thisPullRequestWillNoLongerBe', fallback: 'This pull request will no longer be marked ready for review.' },
        confirmLabel: { key: 'plugins.scmGithub.text.convertToDraft', fallback: 'Convert to draft' },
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
      title: { key: 'plugins.scmGithub.text.mergeThisPullRequest', fallback: 'Merge this pull request' },
      description: 'Merges one GitHub pull request at the exact head revision you are looking at,'
        + ' using a merge method this repository allows. Direct merge and squash can remove agent co-author trailers.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'destructive',
      confirmation: {
        ...githubMergeConfirmationText,
        inputFields: [...githubMergeReviewFields, { path: 'commitMessage', title: { key: 'plugins.scmGithub.text.commitMessage', fallback: 'Commit message' } }],
        variant: {
          ...githubMergeConfirmationText,
          when: { op: 'and', all: [
            { op: 'eq', path: 'stripAgentCoAuthorTrailers', value: true },
            { op: 'or', any: [
              { op: 'truthy', path: 'commitMessagePreview' },
              { op: 'eq', path: 'commitMessagePreview', value: '' },
            ] },
          ] },
          inputFields: [...githubMergeReviewFields, { path: 'commitMessagePreview', title: { key: 'plugins.scmGithub.text.commitMessage', fallback: 'Commit message' } }],
        },
      },
      inputHints: triageEntryActionInputHintsV1('routingToken', {
        path: 'headRevision', title: { key: 'bundledPlugins.shared.reviewedHead', fallback: 'Reviewed head' }, widget: 'text', required: true,
        description: triageReviewedHeadInputDescriptionV1,
      }),
      inputSchema: GithubPullRequestMergeInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestMergeActionResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.mergeGithubPullRequestAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestEnqueue]: {
      title: { key: 'plugins.scmGithub.text.addThisPullRequestToTheMerge', fallback: 'Add this pull request to the merge queue' },
      description: 'Asks GitHub to queue this pull request at the exact observed head.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.addToMergeQueueQuestion', fallback: 'Add to merge queue?' },
        body: { key: 'plugins.scmGithub.text.githubWillMergeThisPullRequestWhen', fallback: 'GitHub will merge this pull request when its queue requirements are satisfied.' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'expectedHeadSha', title: { key: 'plugins.scmGithub.text.expectedHead', fallback: 'Expected head' } },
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
      title: { key: 'plugins.scmGithub.text.removeThisPullRequestFromTheMerge', fallback: 'Remove this pull request from the merge queue' },
      description: 'Asks GitHub to remove this exact pull request from its merge queue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.removeFromMergeQueueQuestion', fallback: 'Remove from merge queue?' },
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
      title: { key: 'plugins.scmGithub.text.setNativePullRequestAutoMerge', fallback: 'Set native pull request auto-merge' },
      description: 'Enables GitHub auto-merge, which may merge immediately, or cancels it.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'destructive',
      confirmation: {
        title: { key: 'plugins.scmGithub.text.mergeWhenReadyQuestion', fallback: 'Merge when ready?' },
        body: { key: 'plugins.scmGithub.text.githubMayMergeThisPullRequestImmediately', fallback: 'GitHub may merge this pull request immediately. This cannot be undone.' },
        confirmLabel: { key: 'plugins.scmGithub.text.enableAutoMerge', fallback: 'Enable auto-merge' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'expectedHeadSha', title: { key: 'plugins.scmGithub.text.expectedHead', fallback: 'Expected head' } },
          { path: 'enabled', title: { key: 'plugins.scmGithub.text.enabled', fallback: 'Enabled' } },
          { path: 'mergeMethod', title: { key: 'plugins.scmGithub.text.mergeMethod', fallback: 'Merge method' } },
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
      title: { key: 'plugins.scmGithub.text.closeThisPullRequest', fallback: 'Close this pull request' },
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
      title: { key: 'plugins.scmGithub.text.reopenThisPullRequest', fallback: 'Reopen this pull request' },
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
      title: { key: 'plugins.scmGithub.text.markThisPullRequestReadyForReview', fallback: 'Mark this pull request ready for review' },
      description: 'Takes one GitHub pull request out of draft at the exact head revision you are'
        + ' looking at, which notifies every requested reviewer and starts its checks.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'externalSideEffect',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'headRevision', title: { key: 'bundledPlugins.shared.headRevision', fallback: 'Head revision' } },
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
      title: { key: 'plugins.scmGithub.text.submitThisPullRequestReview', fallback: 'Submit this pull request review' },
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
          { path: 'publicationPlan.headRevision', title: { key: 'bundledPlugins.shared.reviewedHead', fallback: 'Reviewed head' } },
          { path: 'publicationPlan.entries.[].body', title: { key: 'bundledPlugins.shared.comments', fallback: 'Comments' } },
          triageReviewPublicationVerdictConfirmationFieldV1,
          { path: 'publicationPlan.verdict.body', title: { key: 'bundledPlugins.shared.reviewSummary', fallback: 'Review summary' } },
        ],
      },
      inputHints: triageEntryActionInputHintsV1('routingToken', {
        path: 'publicationPlan', title: { key: 'bundledPlugins.shared.reviewPublicationPlan', fallback: 'Review publication plan' }, widget: 'json', required: true,
        description: triageReviewPublicationPlanInputDescriptionV1,
      }),
      inputSchema: GithubPullRequestReviewPublicationInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestReviewPublicationResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.publishGithubPullRequestReviewAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestReviewCommentCreate]: {
      title: { key: 'plugins.scmGithub.text.publishThisPullRequestReviewComment', fallback: 'Publish this pull request review comment' },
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
          { path: 'publicationPlan.headRevision', title: { key: 'bundledPlugins.shared.reviewedHead', fallback: 'Reviewed head' } },
          { path: 'publicationPlan.entries.[].body', title: { key: 'bundledPlugins.shared.comments', fallback: 'Comments' } },
        ],
      },
      inputSchema: GithubPullRequestReviewCommentCreateInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestReviewCommentCreateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubPullRequestReviewCommentAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestThreadReply]: {
      title: { key: 'plugins.scmGithub.text.replyToThisPullRequestReviewThread', fallback: 'Reply to this pull request review thread' },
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
          { path: 'publicationPlan.headRevision', title: { key: 'bundledPlugins.shared.reviewedHead', fallback: 'Reviewed head' } },
          { path: 'publicationPlan.entries.[].body', title: { key: 'bundledPlugins.shared.comments', fallback: 'Comments' } },
          { path: 'threadId', title: { key: 'bundledPlugins.shared.thread', fallback: 'Thread' } },
        ],
      },
      inputSchema: GithubPullRequestThreadReplyInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestThreadReplyResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.replyToGithubPullRequestThreadAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueComment]: {
      title: { key: 'plugins.scmGithub.text.commentOnThisGithubIssue', fallback: 'Comment on this GitHub issue' },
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
          { path: 'publicationPlan.headRevision', title: { key: 'bundledPlugins.shared.reviewedHead', fallback: 'Reviewed head' } },
          { path: 'publicationPlan.entries.[].body', title: { key: 'bundledPlugins.shared.comments', fallback: 'Comments' } },
        ],
      },
      inputSchema: GithubIssueCommentInputV1Schema.jsonSchema,
      resultSchema: GithubIssueCommentResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubIssueCommentAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestUpdateBranch]: {
      title: { key: 'plugins.scmGithub.text.updateThisBranch', fallback: 'Update this branch' },
      description: 'Merges the base branch into one GitHub pull request’s branch, guarded by the'
        + ' exact head revision you are looking at.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'headRevision', title: { key: 'bundledPlugins.shared.headRevision', fallback: 'Head revision' } },
        ],
      },
      inputSchema: GithubPullRequestUpdateBranchInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestUpdateBranchResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.updateGithubPullRequestBranchAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestAddReviewers]: {
      title: { key: 'plugins.scmGithub.text.requestReviewFromPeople', fallback: 'Request review from people' },
      description: 'Asks exactly the named GitHub users and teams to review this pull request,'
        + ' leaving reviewers somebody else requested untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'externalSideEffect',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'users', title: { key: 'bundledPlugins.shared.reviewers', fallback: 'Reviewers' } },
          { path: 'teams', title: { key: 'plugins.scmGithub.text.reviewTeams', fallback: 'Review teams' } },
        ],
      },
      inputSchema: GithubPullRequestAddReviewersInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestReviewersResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubPullRequestReviewersAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestRemoveReviewers]: {
      title: { key: 'plugins.scmGithub.text.withdrawReviewRequests', fallback: 'Withdraw review requests' },
      description: 'Stops asking exactly the named GitHub users and teams to review this pull'
        + ' request, leaving every reviewer you did not name untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'users', title: { key: 'bundledPlugins.shared.reviewers', fallback: 'Reviewers' } },
          { path: 'teams', title: { key: 'plugins.scmGithub.text.reviewTeams', fallback: 'Review teams' } },
        ],
      },
      inputSchema: GithubPullRequestRemoveReviewersInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestReviewersResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubPullRequestReviewersAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestThreadResolution]: {
      title: { key: 'plugins.scmGithub.text.resolveOrReopenAReviewConversation', fallback: 'Resolve or reopen a review conversation' },
      description: 'Marks one line-anchored review thread on this GitHub pull request resolved,'
        + ' or reopens one that was resolved.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'threadId', title: { key: 'bundledPlugins.shared.thread', fallback: 'Thread' } },
          { path: 'resolved', title: { key: 'bundledPlugins.shared.resolved', fallback: 'Resolved' } },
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
      title: { key: 'plugins.scmGithub.text.editAGithubComment', fallback: 'Edit a GitHub comment' },
      description: 'Replaces the text of one comment, line review comment or review summary on'
        + ' this GitHub issue or pull request, where GitHub lets you edit it.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'target.kind', title: { key: 'plugins.scmGithub.text.commentType', fallback: 'Comment type' } },
          { path: 'target.id', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
          { path: 'body', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
        ],
      },
      inputSchema: GithubCommentEditInputV1Schema.jsonSchema,
      resultSchema: GithubCommentEditResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.editGithubCommentAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentDelete]: {
      title: { key: 'plugins.github.mutations.commentDelete.label', fallback: 'Delete comment' },
      description: 'Permanently deletes one comment written by the connected GitHub user.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'destructive',
      changesAccount: true,
      confirmation: {
        title: { key: 'plugins.github.mutations.commentDelete.confirmation.title', fallback: 'Delete this comment?' },
        body: { key: 'plugins.github.mutations.commentDelete.confirmation.body', fallback: 'This permanently deletes your comment on GitHub.' },
        confirmLabel: { key: 'plugins.github.mutations.commentDelete.label', fallback: 'Delete comment' },
        inputFields: [...githubEntryReviewFields, { path: 'target.id', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } }],
      },
      inputSchema: GithubCommentDeleteInputV1Schema.jsonSchema,
      resultSchema: GithubCommentDeleteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.deleteGithubCommentAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentCreate]: {
      title: { key: 'plugins.scmGithub.text.commentOnThisGithubIssueOrPull', fallback: 'Comment on this GitHub issue or pull request' },
      description: 'Posts one new comment at the end of this GitHub issue or pull request conversation.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.github.mutations.commentCreate.confirmation.title', fallback: 'Post this comment?' },
        body: {
          key: 'plugins.github.mutations.commentCreate.confirmation.body',
          fallback: 'Your comment is added to this conversation on GitHub for everyone who can see it.',
        },
        confirmLabel: { key: 'plugins.github.mutations.commentCreate.confirmation.confirmLabel', fallback: 'Post comment' },
        inputFields: [
          ...githubEntryReviewFields,
          { path: 'body', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
        ],
      },
      inputSchema: GithubCommentCreateInputV1Schema.jsonSchema,
      resultSchema: GithubCommentCreateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubCommentAction)),
    },
    [GITHUB_TRIAGE_ACTION_IDS_V1.create]: {
      title: { key: 'plugins.scmGithub.text.createAGithubIssue', fallback: 'Create a GitHub issue' },
      description: 'Creates one issue in the selected GitHub repository.',
      surfaces: sources.operations.create.declaration.surfaces,
      placementBindings: [],
      dangerLevel: sources.operations.create.declaration.dangerLevel,
      inputHints: { fields: [{ path: 'fields.scopeId', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' }, widget: 'text' }] },
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.github.mutations.issueCreate.confirmation.title', fallback: 'Create this issue?' },
        body: { key: 'plugins.github.mutations.issueCreate.confirmation.body', fallback: 'This creates a new issue on GitHub in the repository you selected.' },
        confirmLabel: { key: 'plugins.github.mutations.issueCreate.confirmation.confirmLabel', fallback: 'Create' },
        inputFields: [
          { path: 'fields.scopeId', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' } },
          { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.connectedAccount', fallback: 'Connected Account' } },
          { path: 'fields.title', title: { key: 'bundledPlugins.shared.title', fallback: 'Title' } },
          { path: 'fields.body', title: { key: 'bundledPlugins.shared.description', fallback: 'Description' } },
          { path: 'fields.assigneeIds', title: { key: 'bundledPlugins.shared.assignees', fallback: 'Assignees' } },
          { path: 'fields.labelIds', title: { key: 'bundledPlugins.shared.labels', fallback: 'Labels' } },
        ],
      },
      inputSchema: TriageSourceCredentialInputsV1.create.jsonSchema,
      resultSchema: TriageTaskWriteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.createGithubIssueAction)),
    },
    [GITHUB_TRIAGE_ACTION_IDS_V1.edit]: {
      title: { key: 'plugins.scmGithub.text.editAGithubIssue', fallback: 'Edit a GitHub issue' },
      description: 'Edits issue content and applies exact assignee and label changes on GitHub.',
      surfaces: sources.operations.edit.declaration.surfaces,
      placementBindings: [],
      dangerLevel: sources.operations.edit.declaration.dangerLevel,
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.github.mutations.issueEdit.confirmation.title', fallback: 'Save these issue changes?' },
        body: { key: 'plugins.github.mutations.issueEdit.confirmation.body', fallback: 'This updates the selected issue on GitHub with the fields you chose.' },
        confirmLabel: { key: 'plugins.github.mutations.issueEdit.confirmation.confirmLabel', fallback: 'Save changes' },
        inputFields: [
          { path: 'lastKnownLocator.routingToken', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' } },
          { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.connectedAccount', fallback: 'Connected Account' } },
          { path: 'localRef.entryId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
          { path: 'fields.title', title: { key: 'bundledPlugins.shared.title', fallback: 'Title' } },
          { path: 'fields.body', title: { key: 'bundledPlugins.shared.description', fallback: 'Description' } },
          { path: 'fields.assigneeIds', title: { key: 'bundledPlugins.shared.assignees', fallback: 'Assignees' } },
          { path: 'fields.labelIds', title: { key: 'bundledPlugins.shared.labels', fallback: 'Labels' } },
        ],
      },
      inputSchema: TriageSourceCredentialInputsV1.edit.jsonSchema,
      resultSchema: TriageTaskWriteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.editGithubIssueAction)),
    },
    [GITHUB_TRIAGE_ACTION_IDS_V1.transition]: {
      title: { key: 'plugins.scmGithub.text.changeGithubIssueStatus', fallback: 'Change GitHub issue status' },
      description: 'Opens an issue or closes it with the selected native GitHub reason.',
      surfaces: sources.operations.transition.declaration.surfaces,
      placementBindings: [],
      dangerLevel: sources.operations.transition.declaration.dangerLevel,
      confirmationWhen: { presentUserUi: false },
      confirmation: {
        title: { key: 'plugins.github.mutations.issueTransition.confirmation.title', fallback: 'Change this issue status?' },
        body: { key: 'plugins.github.mutations.issueTransition.confirmation.body', fallback: 'This changes the issue status on GitHub using the transition you selected.' },
        confirmLabel: { key: 'plugins.github.mutations.issueTransition.confirmation.confirmLabel', fallback: 'Change status' },
        inputFields: [
          { path: 'lastKnownLocator.routingToken', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' } },
          { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.connectedAccount', fallback: 'Connected Account' } },
          { path: 'localRef.entryId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
          {
            path: 'transitionId',
            title: { key: 'bundledPlugins.shared.newStatus', fallback: 'New status' },
            valueLabels: Object.fromEntries(
              (GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.kinds.find(kind => kind.id === 'issue')?.taskCapabilities?.transitions ?? [])
                .map(({ id, label }) => [id, label]),
            ),
          },
        ],
      },
      inputSchema: TriageSourceCredentialInputsV1.transition.jsonSchema,
      resultSchema: TriageTaskWriteResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.transitionGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueClose]: {
      title: { key: 'plugins.scmGithub.text.closeThisIssue', fallback: 'Close this issue' },
      description: 'Closes one open GitHub issue with the reason you choose, which everyone watching it sees.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'stateReason', title: { key: 'plugins.scmGithub.text.closeReason', fallback: 'Close reason' } },
        ],
      },
      inputSchema: GithubIssueCloseInputV1Schema.jsonSchema,
      resultSchema: GithubPullRequestStateResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.closeGithubIssueAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueReopen]: {
      title: { key: 'plugins.scmGithub.text.reopenThisIssue', fallback: 'Reopen this issue' },
      description: 'Reopens one closed GitHub issue.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
      title: { key: 'plugins.scmGithub.text.assignPeople', fallback: 'Assign people' },
      description: 'Assigns exactly the named GitHub users to this issue or pull request, leaving other assignees untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'usernames', title: { key: 'bundledPlugins.shared.assignees', fallback: 'Assignees' } },
        ],
      },
      inputSchema: GithubIssueAssigneeAddInputV1Schema.jsonSchema,
      resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubIssueAssigneesAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueAssigneeRemove]: {
      title: { key: 'plugins.scmGithub.text.unassignPeople', fallback: 'Unassign people' },
      description: 'Unassigns exactly the named GitHub users from this issue or pull request, leaving other assignees untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'usernames', title: { key: 'bundledPlugins.shared.assignees', fallback: 'Assignees' } },
        ],
      },
      inputSchema: GithubIssueAssigneeRemoveInputV1Schema.jsonSchema,
      resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubIssueAssigneesAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueLabelAdd]: {
      title: { key: 'plugins.scmGithub.text.addLabels', fallback: 'Add labels' },
      description: 'Adds exactly the named labels to this issue or pull request, leaving other labels untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'labels', title: { key: 'bundledPlugins.shared.labels', fallback: 'Labels' } },
        ],
      },
      inputSchema: GithubIssueLabelAddInputV1Schema.jsonSchema,
      resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.addGithubIssueLabelsAction)),
    },
    [GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.issueLabelRemove]: {
      title: { key: 'plugins.scmGithub.text.removeALabel', fallback: 'Remove a label' },
      description: 'Removes exactly one named label from this issue or pull request, leaving every other label untouched.',
      surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: ['detailsPanel'],
      dangerLevel: 'writesRemote',
      confirmationWhen: { presentUserUi: false },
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
          { path: 'label', title: { key: 'plugins.scmGithub.text.label', fallback: 'Label' } },
        ],
      },
      inputSchema: GithubIssueLabelRemoveInputV1Schema.jsonSchema,
      resultSchema: GithubIssueDeltaResultV1Schema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: githubTriageHttpHandler(() => import('./mutationOperations.js').then(module => module.removeGithubIssueLabelAction)),
    },
}, 'explicitSource');

const checkPublicationAccountBindings = TRIAGE_INSTANCE_ACCOUNT_BINDINGS.map(({ path, purpose }) => ({ path, purpose }));
const checkPublicationReviewFields = [
  ...githubEntryReviewFields,
  { path: 'expectedHeadSha', title: { key: 'plugins.scmGithub.text.expectedHead', fallback: 'Expected head' } },
] as const;

const checkPublicationActions = defineGithubAccountHttpActions({
  [GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1.status]: {
    title: { key: 'plugins.github.mutations.checkStatus.title', fallback: 'Publish check status' },
    description: 'Publishes a commit status and optionally a comment for the expected GitHub pull request head.',
    surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
    placementBindings: [],
    dangerLevel: 'writesRemote',
    changesAccount: true,
    confirmationWhen: { presentUserUi: false },
    confirmation: {
      title: { key: 'plugins.github.mutations.checkStatus.confirmation.title', fallback: 'Publish this check status and any included comment?' },
      inputFields: [
        ...checkPublicationReviewFields,
        { path: 'context', title: { key: 'plugins.github.mutations.checkStatus.context', fallback: 'Check context' } },
        { path: 'state', title: { key: 'bundledPlugins.shared.status', fallback: 'Status' } },
        { path: 'description', title: { key: 'plugins.github.mutations.checkStatus.description', fallback: 'Description' } },
        { path: 'targetUrl', title: { key: 'plugins.github.mutations.checkStatus.targetUrl', fallback: 'Result link' } },
        { path: 'comment.body', title: { key: 'plugins.github.mutations.checkComment.body', fallback: 'Comment' } },
      ],
    },
    inputSchema: GithubCheckStatusInputV1Schema.jsonSchema,
    resultSchema: GithubCheckStatusResultV1Schema.jsonSchema,
    hostAccess: [...TRIAGE_READ_HOST_ACCESS, GITHUB_UPLOADS_HOST_ACCESS],
    connectedAccountPurposeBindings: checkPublicationAccountBindings,
    run: githubTriageHttpHandler(() => import('./mutations/checkPublicationActions.js').then(module => module.publishGithubCheckStatusAction)),
  },
  [GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1.comment]: {
    title: { key: 'plugins.github.mutations.checkComment.title', fallback: 'Publish check comment' },
    description: 'Posts or updates a marked check result comment for the expected GitHub pull request head.',
    surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
    placementBindings: [],
    dangerLevel: 'writesRemote',
    changesAccount: true,
    confirmationWhen: { presentUserUi: false },
    confirmation: {
      title: { key: 'plugins.github.mutations.checkComment.confirmation.title', fallback: 'Publish this check comment?' },
      inputFields: [
        ...checkPublicationReviewFields,
        { path: 'commentId', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
        { path: 'body', title: { key: 'bundledPlugins.shared.comment', fallback: 'Comment' } },
      ],
    },
    inputSchema: GithubCheckCommentInputV1Schema.jsonSchema,
    resultSchema: GithubCheckCommentResultV1Schema.jsonSchema,
    hostAccess: [...TRIAGE_READ_HOST_ACCESS, GITHUB_UPLOADS_HOST_ACCESS],
    connectedAccountPurposeBindings: checkPublicationAccountBindings,
    run: githubTriageHttpHandler(() => import('./mutations/checkPublicationActions.js').then(module => module.publishGithubCheckCommentAction)),
  },
}, 'explicitSource').account;

// Name each group so declarations keep exact ids and schemas without inlining two full catalogs.
export const GITHUB_ACCOUNT_TRIAGE_WRITE_ACTIONS_V1: typeof triageLinkAndRelationshipRoles.account
  & typeof triageEntryAdministrationRoles.account & typeof triageReviewRoles.account & typeof triagePullRequestLifecycleRoles.account & typeof triageReviewConversationRoles.account & typeof triageTaskAndCommentRoles.account
  & typeof checkPublicationActions = {
  ...triageLinkAndRelationshipRoles.account,
  ...triageEntryAdministrationRoles.account,
  ...triageReviewRoles.account,
  ...triagePullRequestLifecycleRoles.account,
  ...triageReviewConversationRoles.account,
  ...triageTaskAndCommentRoles.account,
  ...checkPublicationActions,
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
