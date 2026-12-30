import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { maySendSavedSecretToComputerV1 } from '@happier-dev/protocol/account/settings/savedSecretComputerV1';
import { readMachineSetupScriptSavedSecretReferencesV1, type MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { ManagedMachineForegroundCreationSetupV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { listSecretReferenceOverlayV1BindingNames, readSecretReferenceOverlayV1Reference } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { refuseSavedSecret } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { createSavedSecretComputerInContext, readSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';

/** Only the exact scalar Secret revisions the admitted scripts name may leave this Account. */
export async function readManagedCreationSetupSecrets(
    account: Parameters<typeof readSavedSecretContentsInContext>[0],
    setup: MachineSetupV1,
    signal?: AbortSignal,
): Promise<Readonly<{ ok: true; savedSecrets?: ManagedMachineForegroundCreationSetupV1['savedSecrets'] }> | ActionExecuteFailure> {
    const references = readMachineSetupScriptSavedSecretReferencesV1([setup]);
    if (!references.length) return { ok: true };
    const computer = createSavedSecretComputerInContext(account, account.accountId, signal);
    const selected = new Map(references.map(reference => [JSON.stringify([reference.ref, reference.revision]), reference]));
    const values: NonNullable<ManagedMachineForegroundCreationSetupV1['savedSecrets']> = [];
    // The person knows the secret by the name their script reads it under.
    const refuse = (ref: string) => refuseSavedSecret(listSecretReferenceOverlayV1BindingNames(setup.secretRefs!)
        .find(name => readSecretReferenceOverlayV1Reference(setup.secretRefs!, name)?.ref === ref)!, 'unavailable');
    for (const { ref, revision } of selected.values()) {
        if (revision === undefined) return refuse(ref);
        const read = await readSavedSecretContentsInContext(account, [ref], signal, { expectedRevision: revision });
        const material = read.ok ? read.contents.get(ref) : undefined;
        if (material?.content.v !== 1 || !await maySendSavedSecretToComputerV1(material.entry, computer)) return refuse(ref);
        values.push({ ref, revision, value: material.content.value });
    }
    return { ok: true, savedSecrets: values };
}
