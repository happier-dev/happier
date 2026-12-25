import type { ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { addProjectSetupConsentsV1, openProjectRequestSetupsV1, prepareStartProjectV1, saveProjectRequestRowsV1, selectProjectRequestRowsV1, type PreparedStartProjectV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import type { SavedSecretComputerV1 } from '@happier-dev/protocol/account/settings/savedSecretComputerV1';
import { createProjectTrustClientForAccount } from '@/sync/api/account/apiProjectTrust';
import { readSavedSecretValuesInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type Account = Parameters<typeof createUiProjectAccountRowsClient>[0];
type ReadingAccount = Account & Pick<LazyActionAccountContext, 'workflowArtifacts'>;

const readArtifactOf = (account: ReadingAccount, signal?: AbortSignal) => (artifactId: string) =>
    account.workflowArtifacts.read(artifactId, { signal, prepareRecipientKeys: false });

/** This device holds the person's keys, so it opens their rows for work on another person's computer. */
export async function readProjectRequestRowsOnDevice(account: ReadingAccount, machineId: string, actionId: string, signal?: AbortSignal) {
    const rows = await addProjectSetupConsentsV1(actionId, selectProjectRequestRowsV1(await createUiProjectAccountRowsClient(account).read(signal), machineId),
        () => createProjectTrustClientForAccount(account).list(undefined, signal));
    return await openProjectRequestSetupsV1(actionId, rows, readArtifactOf(account, signal), signal);
}

/** The person's own Project in the folder where their Session on another person's computer, or on their own Restricted one, starts. */
export async function readStartProjectOnDevice(account: ReadingAccount & Parameters<typeof readSavedSecretValuesInContext>[0],
    { machineId, computer }: Readonly<{ machineId: string; computer: SavedSecretComputerV1 }>, directory: string,
    signal?: AbortSignal): Promise<PreparedStartProjectV1> {
    return await prepareStartProjectV1({ rows: await addProjectSetupConsentsV1('session.spawn_new',
        selectProjectRequestRowsV1(await createUiProjectAccountRowsClient(account).read(signal), machineId),
        () => createProjectTrustClientForAccount(account).list(undefined, signal)), directory, machineId, readArtifact: readArtifactOf(account, signal), signal,
        readSavedSecrets: refs => readSavedSecretValuesInContext(account, refs, computer, signal) });
}

/** A started save finishes even when the screen stops waiting: the folder already exists on that computer. */
export async function saveProjectRequestRowsOnDevice(account: Account, machineId: string, actionId: string, result: ActionExecuteResult) {
    const rows = createUiProjectAccountRowsClient(account);
    return await saveProjectRequestRowsV1(result, { actionId, machineId,
        write: change => rows.mutateSnapshot(change),
        list: async project => { await rows.mutateOrganization({ ...project, mutate: value => ({ ...value, hidden: false }) }); } });
}
