import { localizeContributedApproval } from '@/components/approvals/contributedApprovalCopy';
import type { ActionExecuteFailure, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { createAccountRoleActionExecutorV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { InternalTaskDeleteInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { readTaskDeletionQuestion } from '@/components/approvals/taskDeletionReview';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { confirmRemoveSavedHomeCertificate } from '@/sync/ops/home/confirmRemoveSavedHomeCertificate';
import { presentActionApproval, readActionApprovalSubject, readActionApprovalRoleId, readGatewayApprovalMachine, readTeamSeatApprovalWithheld } from '@/components/approvals/actionApprovalPresentation';
import { isMachineAccessApproval, readMachineAccessApprovalPrincipal } from '@/components/approvals/machineAccessApproval';
import { readApprovalReferenceForConfirmation } from '@/components/approvals/approvalReferenceReading';
import { accountSecurityProjectionScopeKey, getCurrentAccountSecurityProjection } from '@/components/settings/account/accountSecurityProjectionStore';
import { accountErasureFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { buildRoleCatalog } from '@/sync/domains/roles/roleCatalog';
import { readMachineShareExecution } from '@/components/sharing/machines/machineShareTrust';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { readRemovedAccountKey } from '@/components/account/removedAccountKey';
import { listServerProfiles, resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';
import { resolvePluginConfirmationText } from '@/components/approvals/approvalFieldValues';
import { ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1, ACCOUNT_SIGN_OUT_ACTION_ID_V1, WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1, isSessionSpawnNewActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { projectAuthenticationMethodCapabilities } from '@/auth/capabilities/authMethodCapabilities';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { PROVIDER_CONNECTION_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { TEAM_MEMBER_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { TEAM_CREDENTIAL_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import { TeamCredentialResourceDeleteInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { getTeamMembersSnapshot, mayProviderHoldTeamCredential, readTeamCredentialResourceApprovalProjection, teamMembersQueryKey } from '@/sync/store/teams/teamsSnapshots';
import { readProviderCatalogSourceProjectionInput } from '@/sync/store/settings/providerCatalogSnapshot';
import { readAccountCertificateIdentityReview } from './accountCertificateIdentityPort';
import type { LazyActionAccountContext } from './actionAccountContext';
import type { UiActionExecutorContext } from './defaultActionExecutor';

type ConfirmationPresenter = NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>;

function presentReviewFailure(failure: ActionExecuteFailure) {
  return accountErasureFailureNotice(new HappyError(failure.error, false, {
    code: failure.errorCode, details: failure.details, failureCause: failure.failureCause,
  }));
}

/**
 * A sign-in with email and password brings a paired device's key back too, when this Account has a password on this Home
 * and the Home lets people sign in with one. Both are read from what the App already knows; unknown or outdated is never promised.
 */
function readKeyRemovedHere({ credentials, accountLifetime: { scope } }: LazyActionAccountContext) {
  const removed = readRemovedAccountKey([credentials]);
  if (removed !== 'device') return removed;
  const enrolled = getCurrentAccountSecurityProjection(accountSecurityProjectionScopeKey(scope.serverId, scope.accountId))
    ?.password.status === 'enrolled';
  const home = enrolled ? getCachedServerFeaturesSnapshot({ serverId: scope.serverId }) : null;
  return home?.status === 'ready' && projectAuthenticationMethodCapabilities(home.features).authenticationActions
    .some(({ execution }) => execution.kind === 'email_password' && execution.action === 'login') ? 'device_or_password' : removed;
}

/** One native presenter for finite Actions and their host Resource admissions. Policy stays with the receiving executor. */
export function createActionConfirmationPresenter(accountContext: LazyActionAccountContext, opts?: Readonly<{
  presentUserActionConfirmation?: ConfirmationPresenter;
  accountRoleAction?: ReturnType<typeof createAccountRoleActionExecutorV1> | null;
}>): ConfirmationPresenter {
  const accountRoleAction = opts?.accountRoleAction;
  return async ({ actionId, input, context, preview: carriedPreview, nativeConfirmationSubject, reviewRecovery }) => {
    accountContext.assertCurrent();
    throwIfAborted(context.signal);
    if (opts?.presentUserActionConfirmation) {
      const confirmed = await opts.presentUserActionConfirmation({ actionId, input, context, ...(carriedPreview === undefined ? {} : { preview: carriedPreview }),
        ...(nativeConfirmationSubject === undefined ? {} : { nativeConfirmationSubject }),
        ...(reviewRecovery ? { reviewRecovery } : {}) });
      if (context.signal?.aborted) return false;
      accountContext.assertCurrent();
      return confirmed;
    }
    if (actionId === 'homes.clientCertificate.remove') {
      const parsed = getActionSpec(actionId).inputSchema.safeParse(input);
      if (!parsed.success) return false;
      const confirmed = await confirmRemoveSavedHomeCertificate(parsed.data.address, context.signal);
      if (context.signal?.aborted) return false;
      accountContext.assertCurrent();
      return confirmed;
    }
    const { preview } = localizeContributedApproval({ actionId, actionArgs: input, preview: carriedPreview }, accountContext.accountLifetime?.scope);
    const { Modal } = await import('@/modal');
    // A Board item is named by its title and deleted with the words of its menu, never by its id.
    const boardItem = actionId === 'session.board.item.remove' ? getActionSpec(actionId).inputSchema.safeParse(input) : null;
    if (boardItem?.success) {
      const { readSessionBoardItemTabPresentation } = await import('@/components/sessions/board/useSessionBoardItemTitles');
      const name = readSessionBoardItemTabPresentation({ serverId: accountContext.serverId, sessionId: boardItem.data.sessionId ?? '',
        itemId: boardItem.data.itemId })?.title ?? t('sessionBoard.item.untitled');
      const confirmed = await Modal.confirm(t('artifacts.deleteConfirm', { name }),
        [context.contentFromAnotherPerson ? t('actionConfirmations.buttonFromAnotherPerson') : null, t('approvals.irreversibleNote')].filter(Boolean).join('\n\n'),
        { confirmText: t('sessionBoard.item.actions.remove'), destructive: true, signal: context.signal });
      if (context.signal?.aborted) return false;
      accountContext.assertCurrent();
      return confirmed;
    }
    if (actionId === ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1) {
      const review = readAccountCertificateIdentityReview(preview);
      if (!review) return false;
      const { confirmAccountCertificateConnection } = await import('@/components/account/AccountCertificateConnectReview');
      const confirmed = await confirmAccountCertificateConnection({
        review, serverId: accountContext.serverId, ...(context.signal ? { signal: context.signal } : {}),
      });
      if (context.signal?.aborted) return false;
      accountContext.assertCurrent();
      return confirmed;
    }
    if (actionId === ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1) {
      const confirmed = await Modal.confirm(
        t('modals.disconnectService', { service: t('settingsAccount.deviceSignIns.methods.certificate') }),
        t('settingsAccount.disconnectCertificateConfirm'),
        { confirmText: t('modals.disconnect'), destructive: true, signal: context.signal },
      );
      if (context.signal?.aborted) return false;
      accountContext.assertCurrent();
      return confirmed;
    }
    const presentationInput = { actionId, actionArgs: input, serverId: accountContext.serverId, ...(preview === undefined ? {} : { preview }) };
    const reference = readActionApprovalSubject(presentationInput)
      ?? (actionId === 'scm.diffSummary.result.clear' && context.externalActionTarget?.kind === 'machine'
        ? { kind: 'machine' as const, id: context.externalActionTarget.machineId } : undefined);
    const taskDeletion = actionId === INTERNAL_TASK_DELETE_ACTION_ID_V1 ? InternalTaskDeleteInputSchema.safeParse(input).data?.expected : undefined;
    if (taskDeletion) {
      const reading = await readApprovalReferenceForConfirmation(reference, accountContext, context.signal);
      throwIfAborted(context.signal);
      accountContext.assertCurrent();
      const question = readTaskDeletionQuestion(taskDeletion, reading);
      const message = context.contentFromAnotherPerson
        ? [t('actionConfirmations.buttonFromAnotherPerson'), question.message].join('\n\n') : question.message;
      const { askAppShellQuestion } = await import('@/components/appShell/plugins/appShellQuestionInteractions');
      const confirmed = await askAppShellQuestion({ ...question, message, ...(context.signal ? { signal: context.signal } : {}) });
      if (context.signal?.aborted) return false;
      accountContext.assertCurrent();
      return confirmed;
    }
    const destination = readGatewayApprovalMachine(presentationInput);
    const shareRecipient = readMachineAccessApprovalPrincipal(presentationInput);
    const workflowRemoval = actionId === WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1
      ? getActionSpec(actionId).inputSchema.safeParse(input) : null;
    const [reading, machine, recipient, removedWorkflow] = await Promise.all([
      readApprovalReferenceForConfirmation(reference, accountContext, context.signal),
      destination ? readApprovalReferenceForConfirmation(destination, accountContext, context.signal) : null,
      shareRecipient ? readApprovalReferenceForConfirmation(shareRecipient, accountContext, context.signal) : null,
      workflowRemoval?.success
        ? accountContext.readArtifactHeader(workflowRemoval.data.definitionId, { signal: context.signal, fresh: true }).catch(() => null) : null,
    ]);
    const withheld = reading.withholdsApproval ? reading.text : readTeamSeatApprovalWithheld(presentationInput);
    if (withheld) {
      await Modal.alertAsync(presentActionApproval({ ...presentationInput, kind: 'confirmation' }).title ?? t('approvals.untitled'), withheld);
      return false;
    }
    const roleId = readActionApprovalRoleId(presentationInput);
    const roleResult = roleId && accountRoleAction ? await accountRoleAction({ actionId: 'roles.get', input: { roleId }, context }) : null;
    const roleEntry = roleResult ? RoleActionOutputSchemasV1['roles.get'].safeParse(roleResult) : null;
    const role = roleEntry?.success ? buildRoleCatalog({ items: [roleEntry.data], overrides: {} })[0] : null;
    throwIfAborted(context.signal);
    accountContext.assertCurrent();
    // A Machine-targeted Action names its paths the way that Machine's home reads them (`~/work/app`).
    const targetMachineId = input && typeof input === 'object' && typeof (input as { machineId?: unknown }).machineId === 'string'
      ? (input as { machineId: string }).machineId : null;
    const targetMachine = targetMachineId ? resolveServerScopedMachine(storage.getState(), accountContext.serverId, targetMachineId) : null;
    const homeDir = targetMachine?.metadata?.homeDir?.trim() || null;
    const formatPath = homeDir ? (path: string) => formatPathRelativeToHome(path, homeDir) : null;
    const removedAccountKey = actionId === ACCOUNT_SIGN_OUT_ACTION_ID_V1 ? readKeyRemovedHere(accountContext)
      : actionId === 'account.credentials.forgetAll' ? readRemovedAccountKey(await Promise.all(listServerProfiles().map(profile =>
        TokenStorage.getCredentialsForServerUrl(profile.serverUrl, { serverId: resolveServerProfileScopeId(profile) }).catch(() => null)))) : null;
    const heldByProvider = actionId === TEAM_CREDENTIAL_DELETE_ACTION_ID_V1
      && mayProviderHoldTeamCredential(readTeamCredentialResourceApprovalProjection(accountContext.accountLifetime.scope,
        TeamCredentialResourceDeleteInputV1Schema.safeParse(input).data?.resourceId ?? ''));
    const removedProvider = actionId === PROVIDER_CONNECTION_DELETE_ACTION_ID_V1 ? getActionSpec(actionId).inputSchema.safeParse(input) : null;
    const providerKeys = removedProvider?.success
      ? readProviderCatalogSourceProjectionInput(accountContext.accountLifetime.scope, removedProvider.data.connectionId)?.secrets : undefined;
    const providerKeyStays = [providerKeys?.account, ...Object.values(providerKeys?.byMachineId ?? {})].some(slots => Object.keys(slots ?? {}).length > 0);
    const removedMember = actionId === TEAM_MEMBER_REMOVE_ACTION_ID_V1 ? getActionSpec(actionId).inputSchema.safeParse(input) : null;
    // The review's Details name a person without a name by the whole Account ID; the title does not say it again.
    const idInDetails = preview !== undefined && removedMember?.success === true
      && getTeamMembersSnapshot(accountContext.accountLifetime.scope, { serverId: accountContext.serverId, teamId: removedMember.data.teamId },
        teamMembersQueryKey('all'))?.data?.some(member => member.id === removedMember.data.membershipId && member.accountId === reading.text) === true;
    const present = (reviewPreview: unknown) => presentActionApproval({ ...presentationInput,
      gatewayDestination: machine?.text || null,
      ...(isMachineAccessApproval(actionId) ? { machineAccessNames: { machine: reading.named ? reading.text : null,
        principal: recipient?.named ? recipient.text : null, execution: readMachineShareExecution(targetMachine) } } : {}),
      preview: reviewPreview, kind: 'confirmation', accountScope: accountContext, removedAccountKey, heldByProvider, providerKeyStays, subject: reading.named && !idInDetails ? reading.text : null, role, formatPath });
    const presentation = present(preview);
    const removalNotices: (string | null)[] = [removedWorkflow?.hasOpenLinkedPublication ? t('approvals.deletePublicLinkConsequence') : null];
    if (removedMember?.success) {
      const [{ readTeamSeatRemovalNotice }, { readTeamMemberRejoinNotice }] = await Promise.all([
        import('@/components/settings/teams/plan/teamSeatRemovalNotice'), import('@/components/settings/teams/members/teamMemberRejoin')]);
      const removed = { teamId: removedMember.data.teamId, membershipIds: [removedMember.data.membershipId] };
      removalNotices.push(await readTeamSeatRemovalNotice(accountContext.accountLifetime.scope, removed),
        readTeamMemberRejoinNotice(accountContext.accountLifetime.scope, removed));
      throwIfAborted(context.signal);
      accountContext.assertCurrent();
    }
    const creationReview = isSessionSpawnNewActionIdV1(actionId)
      ? (context as UiActionExecutorContext).sessionCreationReview : undefined;
    const title = creationReview ? resolvePluginConfirmationText(creationReview.title) : presentation.title;
    const confirmLabel = creationReview ? title : presentation.confirmLabel;
    const authoredBody = creationReview ? resolvePluginConfirmationText(creationReview.body) : null;
    const confirmationSummary = [context.contentFromAnotherPerson ? t('actionConfirmations.buttonFromAnotherPerson') : null, authoredBody, reading.explained ? reading.text : null, presentation.summary, ...removalNotices].filter(Boolean).join('\n\n');
    // A receiving executor's carried review with host-discovered facts (the command a Service starts, a deploy's
    // effect, its included steps) reads through the approval family presenters, not as a bare sentence.
    const reviewFacts = preview !== undefined || reviewRecovery
      ? await import('@/components/approvals/ActionConfirmationReview') : null;
    const confirmationOptions = {
      ...(confirmLabel ? { confirmText: confirmLabel } : {}),
      ...(presentation.destructive ? { destructive: true } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    };
    const confirmed = reviewFacts
      ? await reviewFacts.confirmActionReview({ actionId, actionArgs: input, preview,
        summaryPlacement: 'host',
        presetSubject: nativeConfirmationSubject,
        title: actionId === 'account.delete' ? t('settingsAccount.deleteAccountConfirmTitle') : title ?? t('approvals.untitled'),
        // Deleting the Account says what goes (including any shared Environments from preview.accountErasure) above Technical details.
        summary: reviewRecovery ? null : confirmationSummary || null,
        ...(reviewRecovery ? { reviewRecovery: {
          notice: presentReviewFailure(reviewRecovery.failure),
          retry: async () => {
            try {
              const retried = await reviewRecovery.retry();
              if ('ok' in retried) return { ok: false as const, notice: presentReviewFailure(retried) };
              const { preview } = localizeContributedApproval({ actionId, actionArgs: input, preview: retried.preview }, accountContext.accountLifetime.scope);
              return { ok: true as const, preview, summary: present(preview).summary };
            } catch {
              return { ok: false as const, notice: presentReviewFailure(reviewRecovery.failure) };
            }
          },
        } } : {}),
        confirmLabel: actionId === 'account.delete' ? t('settingsAccount.deleteAccount') : confirmLabel ?? t('approvals.approve'),
        ...(actionId === 'account.delete' ? { typedConfirmation: { text: 'DELETE', placeholder: 'DELETE',
          instruction: t('settingsAccount.deleteAccountTypeToContinue') } } : {}),
        irreversible: getActionSpec(actionId).irreversible === true, destructive: presentation.destructive === true,
        serverId: accountContext.serverId, ...(context.signal ? { signal: context.signal } : {}) })
      : actionId === 'account.delete'
      ? await Modal.prompt(t('settingsAccount.deleteAccountConfirmTitle'),
        [t('homeGovernance.erasureTeamOwnershipConsequence'), t('settingsAccount.deleteAccountConfirmBody')].join('\n\n'), {
          placeholder: 'DELETE', confirmText: t('settingsAccount.deleteAccount'),
        }) === 'DELETE'
      : actionId === ACCOUNT_SIGN_OUT_ACTION_ID_V1
      ? await (await import('@/components/account/confirmAccountKeyDiscard')).confirmAccountKeyRemoval({
        credentials: accountContext.credentials, title: title ?? t('approvals.untitled'), message: confirmationSummary,
        options: confirmationOptions, isCurrent: accountContext.accountLifetime.isCurrent,
      })
      : await Modal.confirm(title ?? t('approvals.untitled'), confirmationSummary, confirmationOptions);
    // Let the Action owner project invocation cancellation before checking
    // Account currentness, which also throws for an aborted invocation.
    if (context.signal?.aborted) return false;
    accountContext.assertCurrent();
    return confirmed;
  };
}
