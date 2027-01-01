import type { ProjectPackageManagerVersionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { readProjectPackageManagerVersion } from './projectPackageManagerCopy';
import * as React from 'react';
import { t } from '@/text';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ProjectSetupReadinessV1 } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import {
  ProjectWorkerNoAcceptanceFailureDetailsV1Schema,
  type ProjectWorkerNoAcceptanceFailureDetailsV1,
  type ProjectSetupConsentFailureDetailsV1,
  type ProjectSetupConsentRequiredV1,
} from '@happier-dev/protocol/actions/projectActionFamily';

import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { publishActionOperationObservation } from '@/sync/domains/actionOperations/actionOperationRuntime';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import {
  createProjectManifestActionClient,
  type ProjectScriptSelection,
} from './projectManifestActionClient';
import {
  editProjectManifestDocument,
  ProjectManifestFileSnapshotSchema,
  readProjectManifestDocument,
} from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
import type { ProjectExecutionChoiceV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import type { ProjectNativeRefV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { decideProjectSetupConsent, decideProjectSharedSetupUpdate, type ProjectSetupDecision,
  type ProjectSharedSetupUpdateDecision, type ProjectSharedSetupUpdateRequest } from './projectSetupConsentDecision';
import { useProjectHeldSetupReview, useProjectSetupRun } from './projectScriptRuns';
import { useActionOperationStopControl } from '@/components/inbox/actionOperations/useActionOperationStopControl';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import type { ActionOperationAddress, QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readRememberedProjectSetupDigest } from '@/sync/ops/actions/projectSetupTrustConsent';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { randomUUID } from '@/platform/randomUUID';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { managedMachineCreationIntent, readManagedMachineSelectionName, type ManagedMachineSelectionDraft, type ManagedMachineAcquisitionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { runManagedMachineCreation, type ManagedMachineCreationProgress } from '@/components/settings/machines/managed/managedMachineCreation';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useProjectEnvironmentBindings } from './useProjectEnvironmentBindings';
import { PROJECT_MANIFEST_CREATION_BYTES } from './projectManifestEditorModel';

/** The setup review a preparation or run asked for: its digest, the safe resolved effect and any requested scope. */
export type ProjectSetupConsent = Pick<ProjectSetupConsentRequiredV1, 'code' | 'reviewedEffectDigest'>
  & Readonly<{ reviewedEffect?: unknown; consentScope?: ProjectSetupConsentFailureDetailsV1['consentScope']; operation?: QualifiedActionOperation }>;

function readConsentDetails(error: unknown): ProjectSetupConsentFailureDetailsV1 | null {
  return error && typeof error === 'object' && 'consent' in error ? (error.consent as ProjectSetupConsentFailureDetailsV1) : null;
}
type PendingKeys = Readonly<Record<string, true>>;
type ManagedCreation = Readonly<{ scopeKey: string; key: string;
  acquisition: ManagedMachineAcquisitionDraft; progress: ManagedMachineCreationProgress;
  /** The reviewed recipe's machine name, for the Script row's creation notice. */
  machineName: string }>;
const EMPTY_PENDING: PendingKeys = {};
const EMPTY_CREATIONS: Readonly<Record<string, ManagedCreation>> = {};
type Failure = Readonly<{ key: string; code: string; workerRefusal?: ProjectWorkerNoAcceptanceFailureDetailsV1; packageManagerVersion?: ProjectPackageManagerVersionV1 }> | null;
type RunChoiceRequest = Readonly<{ scopeKey: string; key: string; selection: ProjectScriptSelection }>;
export type ProjectScriptRunChoice = Readonly<{ kind: 'existing'; choice: ProjectExecutionChoiceV1 }>
  | Readonly<{ kind: 'managed'; draft: ManagedMachineSelectionDraft }>;
type RunChoices = Readonly<Record<string, ProjectScriptRunChoice>>;
const EMPTY_RUN_CHOICES: RunChoices = {};

/** The accepted snapshot the Action returned joins the operation store at once (daemon state stays canonical). */
function publishAcceptedOperation(binding: ServerCredentialAccountScopeBinding | null, operation: ActionOperationSnapshotV1): void {
  if (!binding?.isCurrent()) return;
  publishActionOperationObservation({ serverId: binding.serverId, machineId: operation.scope.machineId, observation: 'available', snapshots: [operation] });
}

function readErrorCode(error: unknown): string {
  return error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : 'request_failed';
}

/**
 * The Scripts surface's one dispatch owner: Run (`projects.script.run`), setup preparation
 * (`projects.prepare`) and the shared Ask-first approval continuation, for one exact checkout and
 * the Account the Workbench captured. Status is never decided here; rows read the operation store.
 */
export function useProjectScriptsController(
  workspace: WorkspaceAddressV1,
  onChanged: () => void,
  binding: ServerCredentialAccountScopeBinding | null,
  options?: Readonly<{
    execute?: ReturnType<typeof createFrontDoorActionExecute>;
    /** Current portable Script rows; absent while their inspection is unavailable. */
    runChoiceKeys?: readonly string[];
    environmentBindingsEnabled?: boolean;
    /** The Session beside which these Scripts show. */
    sessionId?: string;
    setupReadiness?: ProjectSetupReadinessV1;
  }>,
) {
  const accountId = binding?.isCurrent() ? binding.accountId : null;
  const observedSetup = useProjectSetupRun(workspace, accountId, binding, options?.sessionId);
  const setup = observedSetup?.snapshot;
  const readiness = options?.setupReadiness;
  // The Machine has already matched this completion to the checkout's current inputs.
  // An older completion cannot settle a newer failed attempt.
  const setupOperation = setup?.state === 'failed' && setup.settledAt !== undefined
    && readiness?.kind === 'current' && readiness.completedAtMs > setup.settledAt
    ? null : observedSetup;
  const setupStop = useActionOperationStopControl(setupOperation);
  const scopeKey = JSON.stringify([
    workspace.serverId,
    accountId,
    workspace.machineId,
    workspace.workspaceId,
    workspace.rootPath,
  ]);
  // Keep the returned invocation address, not a second run history or a local status owner.
  const [retained, setRetained] = React.useState<Readonly<{ scopeKey: string; address: ActionOperationAddress }> | null>(null);
  const retainedOperation = useActionOperation(retained?.scopeKey === scopeKey
    ? retained.address : { serverId: workspace.serverId, operationId: '' });
  // A review survives a reload and another client's Run: the store's held review is the checkout's own.
  const storeHeldOperation = useProjectHeldSetupReview(workspace, accountId, options?.sessionId);
  const heldOperation = retainedOperation?.snapshot.setupReview ? retainedOperation
    : setupOperation?.snapshot.setupReview ? setupOperation : storeHeldOperation;
  const heldReview = heldOperation?.snapshot.setupReview;
  const approval = useActionApprovalContinuation({
    scopeKey,
    serverId: workspace.serverId,
    onExecuted: onChanged,
  });
  const requestApprovalRef = React.useRef<
    (registration: ActionApprovalRegistration) => void
  >(() => {});
  requestApprovalRef.current = approval.requestApproval;
  const [pending, setPending] = React.useState<Readonly<{ scopeKey: string; keys: PendingKeys }> | null>(null);
  const [failure, setFailure] = React.useState<Failure>(null);
  const [choiceRequest, setChoiceRequest] = React.useState<RunChoiceRequest | null>(null);
  // A credential recheck can temporarily unmount the inspected rows. Retain inert picker intent
  // here, outside that subtree; a fresh binding still owns every admission and managed acquisition.
  const [choices, setChoices] = React.useState<Readonly<{ scopeKey: string; values: RunChoices }> | null>(null);
  const runChoices = choices?.scopeKey === scopeKey ? choices.values : EMPTY_RUN_CHOICES;
  const runChoiceKeys = options?.runChoiceKeys;
  React.useEffect(() => {
    if (!accountId) return; // A resolving credential is not a different Account.
    setChoices(previous => {
      if (!previous) return previous;
      if (previous.scopeKey !== scopeKey) return null;
      if (!runChoiceKeys) return previous;
      const entries = Object.entries(previous.values).filter(([key]) => runChoiceKeys.includes(key));
      return entries.length === Object.keys(previous.values).length ? previous
        : { scopeKey, values: Object.fromEntries(entries) };
    });
  }, [accountId, runChoiceKeys, scopeKey]);
  const chooseRunDestination = React.useCallback((key: string, choice: ProjectScriptRunChoice) => {
    if (!binding?.isCurrent()) return;
    setChoices(previous => ({ scopeKey, values: { ...(previous?.scopeKey === scopeKey ? previous.values : {}), [key]: choice } }));
  }, [binding, scopeKey]);
  const [consent, setConsent] = React.useState<
    (ProjectSetupConsent & Readonly<{ scopeKey: string }>) | null
  >(null);
  // The person's remember choice follows only the preparation it just admitted.
  const [rememberChoice, setRememberChoice] = React.useState<Readonly<{
    key: 'setup' | 'sharedSetupUpdate'; scopeKey: string; operationId: string; reviewedEffectDigest: string;
  }> | null>(null);
  const [reviewOpenScope, setReviewOpenScope] = React.useState<string | null>(null);
  // A held review opens the card; its decision, made here, on another device or on an approval, closes it
  // again (the card must not stay open on a review that no longer exists).
  const heldReviewPresent = Boolean(heldReview);
  const heldReviewWasPresent = React.useRef(heldReviewPresent);
  React.useEffect(() => {
    if (heldReview) setReviewOpenScope(scopeKey);
    else if (heldReviewWasPresent.current) setReviewOpenScope(null);
    heldReviewWasPresent.current = heldReviewPresent;
  }, [heldOperation?.snapshot.operationId, heldReview?.reviewedEffectDigest, heldReviewPresent, scopeKey]);
  // The scope picked on the held review: one value for the card and the phone page, so widening keeps it.
  const [reviewScope, setReviewScope] = React.useState<ProjectSetupDecision | null>(null);
  const openSetupReview = React.useCallback(() => setReviewOpenScope(scopeKey), [scopeKey]);
  const dismissConsent = React.useCallback(() => { setConsent(null); setReviewOpenScope(null); setReviewScope(null); }, []);
  const lifetime = React.useMemo(() => new AbortController(), [binding, scopeKey]);
  const execute = React.useMemo(() => options?.execute ?? createFrontDoorActionExecute(), [options?.execute]);
  // Local continuation identity, never a worker preference or a second resource store.
  const managedRuns = React.useMemo(() => new Map<string, { draft: ManagedMachineSelectionDraft;
    selection: ProjectScriptSelection; acquisition: ManagedMachineAcquisitionDraft }>(), [lifetime]);
  const runAborts = React.useMemo(() => new Map<string, AbortController>(), [lifetime]);
  const [creations, setCreations] = React.useState<Readonly<{
    scopeKey: string; values: Readonly<Record<string, ManagedCreation>>;
  }> | null>(null);
  const managedCreations = creations?.scopeKey === scopeKey ? creations.values : EMPTY_CREATIONS;
  const pendingKeys = pending?.scopeKey === scopeKey ? pending.keys : EMPTY_PENDING;
  const hasAcquisition = Object.values(managedCreations).some(creation => creation.acquisition.managedId);
  const inventoryIds = React.useMemo(() => hasAcquisition ? [workspace.serverId] : [], [hasAcquisition, workspace.serverId]);
  // The existing Home inventory supplies every row's enrollment; rows do not create observers.
  const inventory = useManagedMachineInventory(inventoryIds, undefined, execute);
  const cancelRun = React.useCallback((key: string) => {
    runAborts.get(key)?.abort(); runAborts.delete(key);
    setPending(previous => {
      if (previous?.scopeKey !== scopeKey || !previous.keys[key]) return previous;
      const { [key]: _canceled, ...keys } = previous.keys;
      return { scopeKey, keys };
    });
    setCreations(previous => {
      const creation = previous?.scopeKey === scopeKey ? previous.values[key] : null;
      if (!creation || !previous) return previous;
      return { scopeKey, values: { ...previous.values, [key]: { ...creation,
        progress: { kind: 'failed', code: 'continuation_retired',
          ...(creation.acquisition.managedId ? { managedId: creation.acquisition.managedId } : {}) } } } };
    });
  }, [runAborts, scopeKey]);

  React.useEffect(() => {
    const retirement = binding?.onRetire(() => {
      lifetime.abort(); runAborts.forEach(cancellation => cancellation.abort()); runAborts.clear();
      // Reviewed creation drafts share the retiring acquisition custody. Only an existing
      // destination is inert picker intent that can be reused after a same-Account recheck.
      setChoices(previous => {
        if (previous?.scopeKey !== scopeKey) return previous;
        const entries = Object.entries(previous.values).filter(([, choice]) => choice.kind === 'existing');
        return entries.length === Object.keys(previous.values).length ? previous
          : { scopeKey, values: Object.fromEntries(entries) };
      });
      setCreations(null); setPending(null); setFailure(null); setConsent(null); setRememberChoice(null); setReviewOpenScope(null); setChoiceRequest(null); setRetained(null);
    });
    return () => { retirement?.dispose(); lifetime.abort(); runAborts.forEach(cancellation => cancellation.abort()); runAborts.clear(); };
  }, [binding, lifetime, runAborts, scopeKey]);

  const client = React.useMemo(
    () =>
      accountId
        ? createProjectManifestActionClient({
            workspace,
            expectedAccountId: accountId,
            execute: options?.execute,
            signal: lifetime.signal,
            onApprovalPending: (registration) =>
              requestApprovalRef.current(registration),
          })
        : null,
    [accountId, lifetime, options?.execute, workspace],
  );

  const environmentBindings = useProjectEnvironmentBindings(workspace, binding, client, lifetime.signal, options?.environmentBindingsEnabled);

  const dispatch = React.useCallback(
    async <T>(key: string, call: () => Promise<T>, runSelection?: ProjectScriptSelection, signal = lifetime.signal): Promise<T | null> => {
      if (!client || !binding?.isCurrent() || lifetime.signal.aborted) return null;
      setPending(previous => ({ scopeKey, keys: { ...(previous?.scopeKey === scopeKey ? previous.keys : {}), [key]: true } }));
      setFailure((current) => (current?.key === key ? null : current));
      try {
        const value = await call();
        return signal?.aborted ? null : value;
      } catch (error) {
        if (signal?.aborted) return null;
        // The typed D18 review is not a failure: it opens the setup review with its facts.
        const details = readConsentDetails(error);
        if (details) setConsent({ scopeKey, code: details.code, reviewedEffectDigest: details.reviewedEffectDigest,
          reviewedEffect: details.reviewedEffect, ...(details.consentScope ? { consentScope: details.consentScope } : {}) });
        else {
          const worker = ProjectWorkerNoAcceptanceFailureDetailsV1Schema.safeParse(
            error && typeof error === 'object' && 'workerRefusal' in error ? error.workerRefusal : undefined,
          );
          const code = readErrorCode(error);
          const version = readProjectPackageManagerVersion(error);
          if (code === 'choice_required' && runSelection && !worker.success)
            setChoiceRequest({ scopeKey, key, selection: runSelection });
          else setFailure({ key, code, ...(worker.success ? { workerRefusal: worker.data } : {}),
            ...(version ? { packageManagerVersion: version } : {}) });
        }
        return null;
      } finally {
        if (!signal.aborted) setPending(previous => {
          if (previous?.scopeKey !== scopeKey || !previous.keys[key]) return previous;
          const { [key]: _completed, ...keys } = previous.keys;
          return { scopeKey, keys };
        });
      }
    },
    [binding, client, lifetime, scopeKey],
  );

  const run = React.useCallback(
    async (key: string, selection: ProjectScriptSelection, choice?: ProjectExecutionChoiceV1, managed?: ManagedMachineSelectionDraft) => {
      if (!client || !binding?.isCurrent() || lifetime.signal.aborted || runAborts.has(key)) return;
      const cancellation = new AbortController();
      runAborts.set(key, cancellation);
      const retirement = binding.onRetire(() => cancellation.abort());
      const current = () => binding.isCurrent() && !lifetime.signal.aborted && !cancellation.signal.aborted;
      setChoiceRequest(previous => previous?.key === key ? null : previous);
      const result = await dispatch(key, async () => {
        let destination = choice;
        if (managed) {
          if (managed.selection.homeId !== getServerProfileById(workspace.serverId)?.serverIdentityId)
            throw Object.assign(new Error('scope_mismatch'), { code: 'scope_mismatch' });
          const previous = managedRuns.get(key);
          const continuation = previous && sameStrictJsonValue(managedMachineCreationIntent(previous.draft), managedMachineCreationIntent(managed))
            ? previous : { draft: managed, selection, acquisition: { requestId: randomUUID(), selection: managed.selection } };
          continuation.selection = selection;
          managedRuns.set(key, continuation);
          const acquired = await runManagedMachineCreation({ draft: managedMachineCreationIntent(managed)!,
            acquisition: continuation.acquisition, scope: binding.scope, signal: cancellation.signal, isCurrent: current,
            executeAction: execute, onApprovalPending: registration => requestApprovalRef.current(registration),
            onAcquisitionChange: value => { continuation.acquisition = value; },
            onProgress: progress => { if (current()) setCreations(previous => ({ scopeKey,
              values: { ...(previous?.scopeKey === scopeKey ? previous.values : {}),
                [key]: { scopeKey, key, acquisition: continuation.acquisition, progress,
                  machineName: readManagedMachineSelectionName(continuation.draft) ?? t('managedMachines.picker.newMachine') } } })); },
          });
          if (!current() || acquired.kind === 'pending' || acquired.kind === 'delete_requested') return null;
          if (acquired.kind === 'failed') throw Object.assign(new Error(acquired.code), { code: acquired.code });
          destination = { kind: 'workers', destination: { kind: 'machine', machineId: acquired.machine.enrolledMachineId } };
        }
        if (!current()) return null;
        return createProjectManifestActionClient({ workspace, expectedAccountId: binding.accountId, execute,
          signal: cancellation.signal, onApprovalPending: registration => requestApprovalRef.current(registration) }).runScript(selection, destination);
      }, selection, cancellation.signal);
      retirement.dispose();
      if (runAborts.get(key) === cancellation) runAborts.delete(key);
      if (!current()) return;
      if (!result) return;
      if ('operation' in result) {
        publishAcceptedOperation(binding, result.operation);
        setRetained({ scopeKey, address: { serverId: workspace.serverId, operationId: result.operation.operationId } });
      } else
        setConsent({
          scopeKey,
          code: result.code,
          reviewedEffectDigest: result.reviewedEffectDigest,
          ...(result.consentScope ? { consentScope: result.consentScope } : {}),
        });
    },
    [binding, client, dispatch, execute, lifetime, managedRuns, runAborts, scopeKey, workspace],
  );

  const resumeManagedRun = React.useCallback(async (key: string) => {
    const continuation = managedRuns.get(key);
    if (continuation) await run(key, continuation.selection, undefined, continuation.draft);
  }, [managedRuns, run]);
  // The existing push-refreshed inventory owns enrollment observation. No timer or polling owner.
  const enrollment = inventory.entries[workspace.serverId];
  React.useEffect(() => {
    if (lifetime.signal.aborted || !binding?.isCurrent() || enrollment?.status !== 'ready') return;
    for (const creation of Object.values(managedCreations)) {
      if (creation.progress.kind !== 'acquiring' && creation.progress.kind !== 'enrollment_pending'
        && creation.progress.kind !== 'setup_pending') continue;
      if (enrollment.machines.some(machine => machine.id === creation.acquisition.managedId
        && machine.enrolledMachineId && machine.creationState === 'active'
        && machine.machineSetup?.state !== 'pending' && machine.machineSetup?.state !== 'running')) void resumeManagedRun(creation.key);
    }
  }, [binding, managedCreations, enrollment, lifetime, pendingKeys, resumeManagedRun]);

  const choiceRequired = choiceRequest?.scopeKey === scopeKey ? choiceRequest : null;
  const dismissChoice = React.useCallback(() => setChoiceRequest(null), []);
  const chooseForRun = React.useCallback(async (choice: ProjectExecutionChoiceV1) => {
    if (!choiceRequired || lifetime.signal.aborted || !binding?.isCurrent()) return;
    if (choice.kind === 'workers' && choice.destination.kind !== 'machine') return;
    await run(choiceRequired.key, choiceRequired.selection, choice);
  }, [binding, choiceRequired, lifetime, run]);

  const prepare = React.useCallback(
    async (expectedEffectDigest?: string, consentScope?: ProjectSetupDecision) => {
      if (!client) return null;
      const skipForInvocation = consentScope === 'skip';
      let approvalDeclined = false;
      const result = await dispatch('setup', async () => {
        // Remember remeasures and resumes the exact held invocation through its existing owner.
        // It must not launch a separate preparation after deciding the Script's setup review.
        if (expectedEffectDigest && heldOperation && (consentScope || skipForInvocation) && binding?.isCurrent()) {
          const remembered = await decideProjectSetupConsent({
            scope: { serverId: binding.serverId, accountId: binding.accountId },
            workspace, reviewedEffectDigest: expectedEffectDigest, operation: heldOperation ?? undefined,
            signal: lifetime.signal,
            decision: skipForInvocation ? 'skip' : consentScope!, execute,
            onApprovalPending: registration => requestApprovalRef.current(registration),
          });
          if (remembered.kind !== 'remembered' && remembered.kind !== 'continued') throw Object.assign(new Error(remembered.kind === 'changed'
            ? 'project_setup_effect_changed' : remembered.code), { code: remembered.kind === 'changed'
            ? 'project_setup_effect_changed' : remembered.code });
          return remembered;
        }
        // Saved Trust supplies the basis for the Machine's exact setup admission.
        const rememberedDigest = !expectedEffectDigest && !consentScope && binding
          ? await readRememberedProjectSetupDigest(
              { serverId: binding.serverId, accountId: binding.accountId }, workspace, lifetime.signal,
            ).catch(() => undefined)
          : undefined;
        lifetime.signal.throwIfAborted();
        const confirmed = Boolean(rememberedDigest || expectedEffectDigest && consentScope);
        return client.prepare({
          ...(rememberedDigest ? { expectedEffectDigest: rememberedDigest } : {}),
          phase: 'setup',
          ...(skipForInvocation ? { skipForInvocation: true } : {}),
          ...(expectedEffectDigest ? { expectedEffectDigest } : {}),
          // Without This time, the native owner holds this exact review until it has Trust.
          ...(expectedEffectDigest && consentScope === 'thisTime' ? { consentScope } : {}),
        // Run in the review of exactly these commands is the person's one decision.
        }, confirmed ? { confirmed: true } : undefined).catch((error: unknown) => {
          approvalDeclined = isActionApprovalDeclinedErrorCode(readErrorCode(error));
          throw error;
        });
      });
      if (!result) return approvalDeclined ? { kind: 'cancelled' } as const : null;
      if ('kind' in result && result.kind === 'pendingApproval') {
        setConsent({
          scopeKey,
          code: result.code,
          reviewedEffectDigest: result.reviewedEffectDigest,
          ...(result.consentScope ? { consentScope: result.consentScope } : {}),
        });
        return result;
      }
      setConsent(null);
      setReviewOpenScope(null);
      if ('operation' in result) {
        publishAcceptedOperation(binding, result.operation);
        setRetained({ scopeKey, address: { serverId: workspace.serverId, operationId: result.operation.operationId } });
        if (expectedEffectDigest && consentScope === 'untilChanged' && !heldOperation) {
          setRememberChoice({ key: 'setup', scopeKey, operationId: result.operation.operationId, reviewedEffectDigest: expectedEffectDigest });
        }
      }
      onChanged();
      return result;
    },
    [binding, client, dispatch, execute, heldOperation, lifetime, onChanged, scopeKey, workspace],
  );

  const decideSharedSetupUpdate = React.useCallback(async (request: ProjectSharedSetupUpdateRequest,
    decision: ProjectSharedSetupUpdateDecision) => {
    if (!binding?.isCurrent()) return null;
    const result = await dispatch('sharedSetupUpdate', () => decideProjectSharedSetupUpdate({ ...request,
      scope: { serverId: binding.serverId, accountId: binding.accountId }, workspace, decision,
      signal: lifetime.signal, execute, onApprovalPending: registration => requestApprovalRef.current(registration),
    }));
    if (!result || result.kind === 'kept') return result;
    if (result.kind === 'unavailable' || result.kind === 'acceptedConsentUnavailable') {
      setFailure({ key: 'sharedSetupUpdate', code: result.code });
      if (result.kind === 'acceptedConsentUnavailable') onChanged();
      return result;
    }
    onChanged(); // The copy is accepted even if subsequent consent or native preparation refuses.
    if ('operation' in result.preparation) {
      const operation = result.preparation.operation;
      publishAcceptedOperation(binding, operation);
      setRetained({ scopeKey, address: { serverId: workspace.serverId, operationId: operation.operationId } });
      if (decision === 'untilChanged' && request.review.setupReview) setRememberChoice({ key: 'sharedSetupUpdate', scopeKey,
        operationId: operation.operationId, reviewedEffectDigest: request.review.setupReview.reviewedEffectDigest });
    } else if (result.preparation.kind === 'pendingApproval') {
      // Released standalone review shapes cannot establish retained invocation custody.
      setFailure({ key: 'sharedSetupUpdate', code: 'project_setup_requester_review_unavailable' });
    }
    return result;
  }, [binding, dispatch, execute, lifetime, onChanged, scopeKey, workspace]);

  React.useEffect(() => {
    const choice = rememberChoice?.scopeKey === scopeKey ? rememberChoice : null;
    if (!choice || !binding?.isCurrent() || lifetime.signal.aborted
      || retainedOperation?.snapshot.operationId !== choice.operationId) return;
    const operation = retainedOperation.snapshot;
    if (!operation.setupReview) {
      if (operation.state === 'succeeded') setRememberChoice(null);
      else if (operation.state === 'failed' || operation.state === 'cancelled') {
        setRememberChoice(null);
        setFailure({ key: choice.key, code: operation.error?.errorCode ?? 'cancelled' });
      }
      return;
    }
    setRememberChoice(null);
    void dispatch(choice.key, async () => {
      const result = await decideProjectSetupConsent({ scope: { serverId: binding.serverId, accountId: binding.accountId },
        workspace, reviewedEffectDigest: choice.reviewedEffectDigest, decision: 'untilChanged',
        operation: retainedOperation, signal: lifetime.signal, execute,
        onApprovalPending: registration => requestApprovalRef.current(registration) });
      if (result.kind === 'unavailable' || result.kind === 'changed') {
        const code = result.kind === 'changed' ? 'project_setup_effect_changed' : result.code;
        throw Object.assign(new Error(code), { code });
      }
      if (result.kind === 'remembered') publishAcceptedOperation(binding, result.operation);
      onChanged();
      return result;
    });
  }, [binding, dispatch, execute, lifetime, onChanged, rememberChoice, retainedOperation, scopeKey, workspace]);

  // Add to project file: one structured edit of the canonical document, one guarded write.
  const add = React.useCallback(
    async (key: string, source: ProjectNativeRefV1) => {
      if (!client) return;
      const result = await dispatch(key, async () => {
        const inspection = await client.inspect({ kind: 'editor' });
        if (!binding?.isCurrent() || lifetime.signal.aborted) return null;
        const definition = ProjectManifestFileSnapshotSchema.parse(inspection.definition);
        const document = definition.basis.kind === 'absent'
          ? readProjectManifestDocument(PROJECT_MANIFEST_CREATION_BYTES)
          : definition.document;
        if (document?.status !== 'valid' || Object.hasOwn(document.manifest.scripts ?? {}, source.target)) return null;
        const next = editProjectManifestDocument(document, [{ kind: 'set', path: ['scripts', source.target], value: { source } }]);
        return client.update({ expectedBasis: definition.basis, bytes: next.bytes });
      });
      if (!result) return;
      if (result.status === 'refused') setFailure({ key, code: result.code });
      onChanged();
    },
    [binding, client, dispatch, lifetime, onChanged],
  );

  return {
    accountId,
    operationLifetime: binding,
    setupOperation,
    retainedOperation,
    setupStop,
    setupReviewOpen: reviewOpenScope === scopeKey || consent?.scopeKey === scopeKey,
    openSetupReview,
    reviewScope,
    setReviewScope,
    ready: client !== null,
    client,
    environmentBindings,
    add,
    run,
    managedCreations,
    resumeManagedRun,
    cancelRun,
    runChoices,
    chooseRunDestination,
    choiceRequired,
    dismissChoice,
    chooseForRun,
    prepare,
    decideSharedSetupUpdate,
    sharedSetupUpdatePending: rememberChoice?.key === 'sharedSetupUpdate' && rememberChoice.scopeKey === scopeKey
      || Boolean(pendingKeys.sharedSetupUpdate),
    pendingKeys,
    failure,
    consent: heldReview && heldOperation ? { ...heldReview, operation: heldOperation }
      : consent?.scopeKey === scopeKey ? consent : null,
    dismissConsent,
    approvalId: approval.approvalId,
    approvalPending: approval.approvalPending,
    approvalSummary: approval.approvalSummary,
  };
}

export type ProjectScriptsController = ReturnType<typeof useProjectScriptsController>;
