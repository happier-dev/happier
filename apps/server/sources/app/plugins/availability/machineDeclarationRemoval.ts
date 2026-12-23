import { markPluginAvailabilityChanges } from '@/app/changes/markAccountChanged';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { planMachineDeclarationRemoval } from './currentDeclaration';
import { readIntentRows } from './intentReadRows';
import { updateIntentDeclarationReferences } from './intentWriteRows';

/**
 * Drop what a permanently gone Machine declared. Only its own next claim would
 * otherwise replace the reference, so each abandoned Machine kept a full set of
 * plugin bodies and stopped the remaining Machines from agreeing on a current
 * declaration. Call inside the transaction that retires the Machine, under its
 * Account fence.
 */
export async function removeMachinePluginDeclarationsInTx(
    tx: Tx, params: Readonly<{ accountId: string; machineId: string }>,
): Promise<void> {
    const { accountId, machineId } = params;
    const rows = await readIntentRows(tx, { accountId, list: true, includeDisabled: true });
    const removals = rows.flatMap(({ pluginId, revision, releaseLessDeclarationSummaryText: text }) => {
        const plan = pluginId && text ? planMachineDeclarationRemoval(JSON.parse(text), pluginId, machineId) : null;
        return pluginId && plan ? [{ pluginId, revision: BigInt(revision), ...plan }] : [];
    });
    if (removals.length === 0) return;
    if (await updateIntentDeclarationReferences(tx, accountId, removals) !== removals.length) {
        throw new TransactionReplayRequiredError('plugin-intent-changed');
    }
    const retired = removals.flatMap(({ pluginId, retired: digests }) => digests.map(declarationDigest => ({ pluginId, declarationDigest })));
    for (const bodies of portableQueryChunks({ values: retired, bindingsPerValue: 2, fixedBindings: 1 })) {
        await tx.accountPluginDeclarationBody.deleteMany({ where: { accountId, OR: [...bodies] } });
    }
    await markPluginAvailabilityChanges(tx, accountId, removals.map(({ pluginId }) => ({ pluginDomain: 'availability', pluginId })));
}
