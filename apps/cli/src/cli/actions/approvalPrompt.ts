import { canCredentialDecideV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { MachineAccessHttpActionIdSchema } from '@happier-dev/protocol/actions/specs/machine/access';
import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import { ACCOUNT_DELETE_ACTION_ID_V1, HOME_ACCOUNTS_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { AccountErasureReviewV1Schema } from '@happier-dev/protocol/auth/accountErasureReview';
import { hasTeamArtifactCustodyReviewV1, TeamArtifactCustodyReviewV1Schema } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { describeRemainingDeployments, OTHER_PERSON_DEPLOYMENTS_NOTICE } from './accountErasureText';
import { describeTeamItemsLockedAfter } from './teamArtifactCustodyText';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentApprovalReviewV1Schema, deploymentRevisionShortLabelV1, type DeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { PROJECT_SETUP_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import type { CliApprovalRequestedHandler } from '@/session/actions/approvals/deferredResult';
import type { SessionControlJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';

import { terminalText, type CliActionApprovalPresenterOptions } from './createCliActionApprovalPresenter';

function versionLabel(revision: DeploymentReviewRevisionV1): string {
  if (revision.kind === 'repository') return revision.sha.slice(0, 7);
  if (revision.kind === 'folder') return `folder ${deploymentRevisionShortLabelV1(revision)}`;
  return `stored revision ${revision.contentRevision}`;
}

function describeRollbackReview(preview: unknown): string | undefined {
  const parsed = DeploymentApprovalReviewV1Schema.safeParse(readRecord(preview).deploymentReview);
  if (!parsed.success || 'platformCreate' in parsed.data || 'platformPromotion' in parsed.data) return;
  const review = 'platformRollback' in parsed.data ? parsed.data.platformRollback
    : 'deployment' in parsed.data ? parsed.data.deployment : parsed.data;
  const data = 'platformName' in review ? review.data : review.rollbackData;
  if (!review.environment || !review.revision || review.replaces === undefined || !data) return;
  const target = 'platformName' in review
    ? [review.platformName, review.providerResourceId, review.providerEnvironment].join(' · ')
    : review.runtimeMachines?.map(machine => machine.machineId).join(', ') || review.machineId;
  if (!target) return;
  return [
    `Roll back ${terminalText(review.environment.name)} to ${versionLabel(review.revision)}`,
    review.replaces ? `Replaces ${versionLabel(review.replaces.revision)}` : 'No serving version to replace',
    `Target ${terminalText(target)}`,
    data === 'restoreBackup' ? 'Replace current data with the selected backup' : 'Keep current data',
    '',
    'Approve this Action?',
  ].join('\n');
}

export async function describeActionSummaryPrompt(actionId: string, getInput: (() => unknown) | undefined, prompt: string): Promise<string> {
  if (!getInput) return prompt;
  try {
    const { loadActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
    const spec = await loadActionSpecAsync(actionId);
    const summary = spec?.approvalPresentation?.summary?.(getInput());
    if (typeof summary === 'string' && summary.trim().length > 0) {
      return [...summary.trim().split('\n').map(line => terminalText(line)), '', prompt].join('\n');
    }
  } catch {
    // Fall back to the generic prompt when local summary formatting fails.
  }
  return prompt;
}

async function describeApprovalPrompt(
  actionId: string,
  signal: AbortSignal,
  readPreview?: () => Promise<unknown>,
  getInput?: () => unknown,
  readTargetName?: CliActionApprovalPresenterOptions['readTargetName'],
): Promise<string | undefined> {
  if (actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1) return describeRollbackReview(await readPreview?.());
  const prompt = 'Approve this Action?';
  if (actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1) {
    // The host's review adds what the restore removes; the typed command doesn't know it.
    const { actionArgs } = readRecord(await readPreview?.());
    return await describeActionSummaryPrompt(actionId, actionArgs ? () => actionArgs : getInput, prompt);
  }
  const { canRequestApprovalPage, describeApprovalActionFields, isApprovalPageAccessRow } = await import('@happier-dev/protocol/actions/actionApprovalPresentation');
  if (canRequestApprovalPage(actionId, getInput?.())) {
    // The host fills in a copied page and the Account's network choice; the typed command knows neither.
    const preview = await readPreview?.();
    const { actionArgs } = readRecord(preview);
    if (!actionArgs) return;
    const access = describeApprovalActionFields({ actionId, actionArgs, preview }).rows.filter(isApprovalPageAccessRow)
      .map(row => terminalText(`${row.title}: ${row.value}`));
    return await describeActionSummaryPrompt(actionId, () => actionArgs, [...access, ...(access.length ? [''] : []), prompt].join('\n'));
  }
  if (readPreview && (actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID || actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID)) {
    const { workflowTriggerReview } = readRecord(await readPreview());
    return typeof workflowTriggerReview === 'string'
      ? [...workflowTriggerReview.split('\n').map(line => terminalText(line)), '', prompt].join('\n') : undefined;
  }
  if (readPreview) {
    const { resolvePartialMachineReferenceReviewReaderV1 } = await import('@happier-dev/protocol/machines/machineReferenceCensusV1');
    const readReview = resolvePartialMachineReferenceReviewReaderV1(actionId);
    if (readReview) {
      let preview: unknown;
      try {
        preview = await readPreview();
      } catch (error) {
        if (signal.aborted) throw error;
        return await describeActionSummaryPrompt(actionId, getInput, prompt);
      }
      const review = readReview(preview);
      if (review) {
        const cause = review.failureCause;
        const detail = [cause?.errorCode, cause && 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined]
          .filter(Boolean).join(' · ');
        return ['Machine references could not be fully checked.', ...(detail ? [detail] : []), '', prompt].join('\n');
      }
    }
  }
  return await describeIrreversiblePrompt(actionId, getInput, prompt, readTargetName)
    ?? await describeActionSummaryPrompt(actionId, getInput, prompt);
}

/** Names what will be gone: the Action, its own summary and the things it is aimed at. */
async function describeIrreversiblePrompt(actionId: string, getInput: (() => unknown) | undefined, prompt: string,
  readTargetName: CliActionApprovalPresenterOptions['readTargetName']): Promise<string | undefined> {
  const { loadActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
  const spec = await loadActionSpecAsync(actionId).catch(() => undefined);
  if (!spec?.irreversible || !getInput) return;
  const actionArgs = getInput();
  const { describeApprovalActionFields } = await import('@happier-dev/protocol/actions/actionApprovalPresentation');
  const targets = await Promise.all(describeApprovalActionFields({ actionId, actionArgs }).rows.map(async row => {
    if (row.kind !== 'value' || row.technical || row.valueFormat !== undefined && row.valueFormat !== 'code') return [];
    const name = row.reference && await readTargetName?.(row.reference).catch(() => undefined);
    return [`${row.title}: ${name ?? row.value}`];
  }));
  const summary = await describeActionSummaryPrompt(actionId, getInput, '');
  return [spec.title, ...summary.trim().split('\n'), ...targets.flat()].filter(Boolean).map(line => terminalText(line))
    .concat("This can't be undone.", '', prompt).join('\n');
}

/** Machine removal and access permission writes use Home's non-Machine present-user guard. */
async function needsMachineOwnerApproval({ actionId, credentialToken }: CliActionApprovalPresenterOptions): Promise<boolean> {
  const removesMachine = actionId === MACHINE_REMOVE_ACTION_ID_V1;
  if (!credentialToken || (!removesMachine && !MachineAccessHttpActionIdSchema.safeParse(actionId).success)) return false;
  const authority = readAuthTokenProvenance(decodeJwtPayload(credentialToken), { allowLegacyHome: true })?.provenance.authority;
  if (!authority || (authority !== 'session_runtime' && canCredentialDecideV1({ authority, grant: null }))) return false;
  if (removesMachine) return true;
  const { loadActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
  const method = (await loadActionSpecAsync(actionId))?.serverTransport?.method;
  return method === 'PUT' || method === 'DELETE';
}

export async function presentCliActionApproval(
  options: CliActionApprovalPresenterOptions,
  ...[artifactId, signal, decide, readPreview]: Parameters<CliApprovalRequestedHandler>
): Promise<Awaited<ReturnType<CliApprovalRequestedHandler>>> {
  const preview = options.actionId === ACCOUNT_DELETE_ACTION_ID_V1 || options.actionId === HOME_ACCOUNTS_DELETE_ACTION_ID_V1
    || hasTeamArtifactCustodyReviewV1(options.actionId)
    ? await readPreview?.() : null;
  const erasure = AccountErasureReviewV1Schema.safeParse(readRecord(preview).accountErasure);
  const custody = TeamArtifactCustodyReviewV1Schema.safeParse(readRecord(preview).teamArtifactCustody);
  const decidedInApp = options.appOnly || await needsMachineOwnerApproval(options);
  const projectSetupInput = options.actionId === PROJECT_SETUP_SET_ACTION_ID_V1 ? options.getInput?.() : undefined;
  const projectSetupReview = options.actionId === PROJECT_SETUP_SET_ACTION_ID_V1
    && !decidedInApp && (projectSetupInput === undefined || readRecord(readRecord(projectSetupInput).intent).kind === 'addVariableNames')
    ? readRecord(await readPreview?.()) : null;
  const projectSetupIntent = readRecord(readRecord(projectSetupReview?.actionArgs ?? projectSetupInput).intent).kind;
  const asksToAddVariableNames = options.actionId === PROJECT_SETUP_SET_ACTION_ID_V1 && projectSetupIntent === 'addVariableNames';
  const approveWithoutPrompt = options.approve === true && !asksToAddVariableNames;
  const asksHere = !decidedInApp && !approveWithoutPrompt && isInteractiveTerminal('stderr');
  const pointToApp = () => {
    if (!options.json) console.error(`Awaiting approval ${artifactId} — approve in the app${options.pendingMessage ? `. ${options.pendingMessage}` : ''}`);
  };
  if (options.json) console.error(JSON.stringify({ v: 1, ok: true, kind: options.envelopeKind,
    data: { kind: 'approval_request_created', artifactId, actionId: options.actionId,
      ...(options.pendingMessage ? { message: options.pendingMessage } : {}),
      ...(erasure.success ? { accountErasure: erasure.data } : {}),
      ...(custody.success ? { teamArtifactCustody: custody.data } : {}) },
  } satisfies SessionControlJsonEnvelope));
  else {
    if (!asksHere && (decidedInApp || !approveWithoutPrompt)) pointToApp();
    if (erasure.success) for (const { name, memberCount } of erasure.data.sharedEnvironments) {
      console.error(`${terminalText(name)} will be deleted. ${memberCount} other ${memberCount === 1 ? 'member will' : 'members will'} lose access.`);
    }
    if (erasure.success) for (const line of describeRemainingDeployments(erasure.data.remainingDeployments ?? [])) console.error(terminalText(line));
    else if (options.actionId === HOME_ACCOUNTS_DELETE_ACTION_ID_V1) console.error(OTHER_PERSON_DEPLOYMENTS_NOTICE);
    if (erasure.success && erasure.data.teamItemsEnding?.length) {
      for (const { name } of erasure.data.teamItemsEnding) {
        console.error(`After this, nobody can open ${terminalText(name)}. It stays in the Team, locked.`);
      }
      console.error('To keep an item, go back and share it with someone in the Team. Suspended Team members do not count.');
      if (options.actionId === ACCOUNT_DELETE_ACTION_ID_V1) console.error('Deleting your Account in the Happier app first passes the keys on to Team members who can take them.');
    }
    for (const line of describeTeamItemsLockedAfter(preview)) console.error(terminalText(line));
  }
  if (decidedInApp) return;
  let approve = approveWithoutPrompt;
  if (!approve) {
    // Only a person at this terminal decides here. Without one, or when the
    // prompt fails, the request stays open for another surface to decide.
    if (!asksHere) return;
    try {
      const prompt = asksToAddVariableNames
        ? typeof projectSetupReview?.summary === 'string'
          ? [...projectSetupReview.summary.split('\n').map(line => terminalText(line)), '', 'Approve this Action?'].join('\n')
          : undefined
        : await describeApprovalPrompt(options.actionId, signal, readPreview, options.getInput, options.readTargetName);
      if (!prompt) { pointToApp(); return; }
      // Settled elsewhere meanwhile: no question is left to ask.
      signal.throwIfAborted();
      approve = await promptConfirmYesNo(prompt, { default: 'no', signal, output: 'stderr' });
    } catch (error) {
      if (signal.aborted) throw error;
      // Terminal Ctrl+C retires this wait without deciding the durable Ask.
      if (error instanceof Error && error.name === 'AbortError') {
        pointToApp();
        return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      }
      pointToApp();
      return;
    }
  }
  const decision = await decide(approve ? 'approve' : 'reject');
  return !approve && decision.ok
    ? { ok: false, errorCode: 'approval_rejected', error: 'You said no. Nothing was changed.' } : decision;
}
