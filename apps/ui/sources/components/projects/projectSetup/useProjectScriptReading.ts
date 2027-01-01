import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { FiniteCommandFailureDetailsV1Schema } from '@happier-dev/protocol/actions/operations/finiteCommandFailureV1';
import { WorkflowRunnerReadingV1Schema } from '@happier-dev/protocol/workflows/commandOutputV1';
import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { ProjectManifestV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';

import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { projectScriptRowKey, useProjectScriptRun } from './projectScriptRuns';
import { useProjectScriptsController } from './useProjectScriptsController';

const noop = () => {};

/** The scripts of a project that report a number, by name. */
export function readReportingScripts(manifest: ProjectManifestV1 | null): readonly string[] {
    return Object.entries(manifest?.scripts ?? {}).flatMap(([name, script]) => script.report?.kind === 'reading' ? [name] : []);
}

/** What the run reported, or why it reported nothing. Any run of the script counts, wherever it was started. */
export function readScriptRunReading(run: ActionOperationProjection | null): WorkflowReadingV1 | null {
    const { result, error } = run?.snapshot ?? {};
    const report = result && typeof result === 'object' && 'report' in result
        ? WorkflowRunnerReadingV1Schema.safeParse(result.report) : null;
    if (report?.success) return report.data.reading;
    const failure = FiniteCommandFailureDetailsV1Schema.safeParse(error && 'details' in error ? error.details : undefined);
    return failure.success ? failure.data.report?.reading ?? null : null;
}

/** One script read on demand: its last number, whether it is being read, and what stands in the way. Reading runs the script. */
export function useProjectScriptReading({ workspace, name, binding, sessionId }: Readonly<{
    workspace: WorkspaceAddressV1;
    name: string;
    binding: ServerCredentialAccountScopeBinding | null;
    /** The Session beside which it is read. */
    sessionId?: string;
}>) {
    const controller = useProjectScriptsController(workspace, noop, binding, { environmentBindingsEnabled: false, sessionId });
    const run = useProjectScriptRun(workspace, { kind: 'named', name }, controller.accountId, binding);
    const key = projectScriptRowKey(workspace, name);
    const state = run?.snapshot.state;
    const needsPerson = controller.consent !== null || controller.choiceRequired?.key === key || controller.approvalPending;
    return {
        found: readScriptRunReading(run),
        ready: controller.ready,
        needsPerson,
        reads: !needsPerson && (controller.pendingKeys[key] === true || state === 'accepted' || state === 'running'),
        refused: controller.failure?.key === key,
        failed: state === 'failed' || state === 'cancelled',
        runId: run?.snapshot.operationId ?? null,
        settledAt: run?.snapshot.settledAt ?? null,
        read: () => { void controller.run(key, { kind: 'named', name }); },
    };
}
