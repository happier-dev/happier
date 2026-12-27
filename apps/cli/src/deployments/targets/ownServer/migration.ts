import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { OWN_SERVER_MIGRATION_BACKUP_STEP_ID_V1, type OwnServerEnvironmentConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import { executeAdmittedServiceCommand, type NativeComposeEnvironmentProject, type NativeComposeProjectRender } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import type { MachineNativeEffectContext } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import type { OwnServerDeploymentReceipt } from './ownServerDeploymentTarget';
import { runOwnServerNativePreMigrationBackup, type OwnServerNativeRestoreInput } from './nativeRestore';

type Step = OwnServerDeploymentReceipt['content']['steps'][number];
export const MIGRATION_STEP = 'own-server-migration';
export const MIGRATION_PENDING_CHECK_STEP = 'own-server-migration-pending-check';
const migrationStepLabels = {
    [MIGRATION_PENDING_CHECK_STEP]: 'Check for pending migrations',
    [OWN_SERVER_MIGRATION_BACKUP_STEP_ID_V1]: 'Back up data',
    [MIGRATION_STEP]: 'Run migration',
} as const;
// The reviewed project command normalizes its tool's verified pending result.
const MIGRATION_PENDING_EXIT_CODE = 7;
const quoteShell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };

/** The admitted receipt owns whether this operation may dispatch a command.
 * Unsettled native work is reconciled at the next admission, never replayed.
 */
export function admitOwnServerMigration(steps: readonly Step[]): boolean {
    const previous = steps.find(step => step.id === MIGRATION_STEP);
    if (previous) {
        if (previous.state === 'succeeded' || previous.state === 'skipped') return false;
        return refuse('outcome_unknown');
    }
    const check = steps.find(step => step.id === MIGRATION_PENDING_CHECK_STEP);
    if (check) return refuse(check.state === 'failed' ? 'deployment_migration_failed' : 'outcome_unknown');
    return true;
}

/** The migration runs before anything is created, so it stands there in the planned steps too. */
export function recordOwnServerMigrationStep(steps: readonly Step[], step: Step): Step[] {
    const others = steps.filter(value => value.id !== step.id);
    const create = others.findIndex(value => value.id === 'create');
    return create < 0 ? [...others, step] : [...others.slice(0, create), step, ...others.slice(create)];
}

/** One first-runtime-Machine command sequence, recorded in the existing receipt.
 * A lost command result is not permission to replay a migration.
 */
export async function executeOwnServerMigration(input: Readonly<{
    configuration: OwnServerEnvironmentConfigurationV1;
    project: NativeComposeEnvironmentProject;
    render: NativeComposeProjectRender;
    context: MachineNativeEffectContext;
    signal: AbortSignal;
    directUrlBound: boolean;
    /** A Railpack image starts through `bash -c`, which takes one string and drops every further argument. */
    shellEntrypoint?: boolean;
    writeStep(step: Step): Promise<void>;
    /** Lazily acquire the existing backup phase only after pending work is known. Absent when no backup is possible, as the review says. */
    prepareBackup?(): Promise<Readonly<{
        input: OwnServerNativeRestoreInput;
        capture: Parameters<typeof runOwnServerNativePreMigrationBackup>[1];
        dispose(): Promise<void>;
    }>>;
}>) {
    const migration = input.configuration.migration;
    if (!migration) return;
    const record = (id: keyof typeof migrationStepLabels, state: Step['state']) =>
        input.writeStep({ id, label: migrationStepLabels[id], state });
    await input.project.prepareRuntimeImages({ render: input.render, context: input.context, signal: input.signal });
    const run = async (argv: readonly string[]) => {
        const command = await input.project.admitServiceCommand({ render: input.render, context: input.context,
            service: migration.service, command: { mode: 'run', argv: input.shellEntrypoint ? [argv.map(quoteShell).join(' ')] : argv }, signal: input.signal,
            // Native Compose interpolates the ordinary P42 runtime attachment;
            // no connection value leaves its protected carrier/redaction custody.
            ...(input.directUrlBound ? { environmentOverrides: { DATABASE_URL: '${DIRECT_URL}' } } : {}) });
        return executeAdmittedServiceCommand(command);
    };
    if (migration.pendingCheck) {
        await record(MIGRATION_PENDING_CHECK_STEP, 'running');
        const result = await run(migration.pendingCheck.argv);
        if (result.kind === 'outcome_unknown') {
            await record(MIGRATION_PENDING_CHECK_STEP, 'outcome_unknown');
            return refuse('outcome_unknown');
        }
        if (result.exitCode !== 0 && result.exitCode !== MIGRATION_PENDING_EXIT_CODE) {
            await record(MIGRATION_PENDING_CHECK_STEP, 'failed');
            return refuse('deployment_migration_failed');
        }
        await record(MIGRATION_PENDING_CHECK_STEP, 'succeeded');
        if (result.exitCode === 0) {
            await record(MIGRATION_STEP, 'skipped');
            return;
        }
    }
    if (input.configuration.backupBeforeMigration !== false && input.prepareBackup) {
        await record(OWN_SERVER_MIGRATION_BACKUP_STEP_ID_V1, 'running');
        const backup = await input.prepareBackup();
        try {
            await runOwnServerNativePreMigrationBackup(backup.input, backup.capture);
        } finally {
            try {
                await backup.dispose();
            } catch (disposeError) {
                logger.warnLocalFile(
                    '[Deployment] Pre-migration backup cleanup failed; temporary backup credentials or staging files may remain on disk for manual removal',
                    { failureCause: projectActionFailureCauseV1(disposeError, 'deployment.migration.backup_cleanup') },
                );
            }
        }
        await record(OWN_SERVER_MIGRATION_BACKUP_STEP_ID_V1, 'succeeded');
    }
    await record(MIGRATION_STEP, 'running');
    const result = await run(migration.argv);
    await record(MIGRATION_STEP, result.kind === 'outcome_unknown' ? 'outcome_unknown'
        : result.exitCode === 0 ? 'succeeded' : 'failed');
    if (result.kind === 'outcome_unknown') return refuse('outcome_unknown');
    if (result.exitCode !== 0) return refuse('deployment_migration_failed');
}
