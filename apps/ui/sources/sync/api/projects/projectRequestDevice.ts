import type { ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { openProjectRequestSetupsV1, prepareStartProjectV1, saveProjectRequestRowsV1, selectProjectRequestRowsV1, type PreparedStartProjectV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { readSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type Account = Parameters<typeof createUiProjectAccountRowsClient>[0];
type ReadingAccount = Account & Pick<LazyActionAccountContext, 'workflowArtifacts'>;

const readArtifactOf = (account: ReadingAccount, signal?: AbortSignal) => (artifactId: string) =>
    account.workflowArtifacts.read(artifactId, { signal, prepareRecipientKeys: false });

/** This device holds the person's keys, so it opens their rows for work on another person's computer. */
export async function readProjectRequestRowsOnDevice(account: ReadingAccount, machineId: string, actionId: string, signal?: AbortSignal) {
    const rows = selectProjectRequestRowsV1(await createUiProjectAccountRowsClient(account).read(signal), machineId);
    return await openProjectRequestSetupsV1(actionId, rows, readArtifactOf(account, signal), signal);
}

/** The person's own Project in the folder where their Session on another person's computer starts. */
export async function readStartProjectOnDevice(account: ReadingAccount & Parameters<typeof readSavedSecretContentsInContext>[0], machineId: string, directory: string,
    signal?: AbortSignal): Promise<PreparedStartProjectV1> {
    return await prepareStartProjectV1({ rows: selectProjectRequestRowsV1(await createUiProjectAccountRowsClient(account).read(signal), machineId),
        directory, machineId, readArtifact: readArtifactOf(account, signal), signal,
        readSavedSecrets: async refs => new Map((await Promise.all(refs.map(async ref => {
            const read = await readSavedSecretContentsInContext(account, [ref], signal);
            const secret = read.ok ? read.contents.get(ref) : undefined;
            return secret?.content.v === 1 ? [[ref, { value: secret.content.value, own: secret.entry.relationship === 'owner' }] as const] : [];
        }))).flat()) });
}

/** A started save finishes even when the screen stops waiting: the folder already exists on that computer. */
export async function saveProjectRequestRowsOnDevice(account: Account, machineId: string, actionId: string, result: ActionExecuteResult) {
    const rows = createUiProjectAccountRowsClient(account);
    return await saveProjectRequestRowsV1(result, { actionId, machineId,
        write: change => rows.mutateSnapshot(change),
        list: async project => { await rows.mutateOrganization({ ...project, mutate: value => ({ ...value, hidden: false }) }); } });
}
