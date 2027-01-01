import * as React from 'react';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Modal } from '@/modal';
import type { TrashEmptyResultV1 } from '@happier-dev/protocol/storage/storageV1';
import type { MachineStorageResult } from '@/sync/domains/machines/storage/machineRpc';
import { t } from '@/text';
import { describeStorageTrashEmptyResult } from './storagePileModel';
import { describeStorageFailure } from './storageViewModel';

/** Put back, Undo and Empty now leave no receipt when the request itself fails: the person who pressed is told. */
export async function confirmStorageTrashEffect<T>(title: string, effect: Promise<MachineStorageResult<T>>): Promise<MachineStorageResult<T>> {
    const result = await effect;
    if (!result.ok && result.reason !== 'declined' && result.reason !== 'approval_requested') {
        Modal.alert(title, describeStorageFailure(result, { closedCopyOnly: true }).reason ?? t('machineStorage.review.applyFailed'));
    }
    return result;
}

/** A busy machine can take minutes to put an item back, so the link rests until its answer. */
export function StorageTrashPutBackButton(props: Readonly<{ testID: string; onPutBack: () => Promise<MachineStorageResult<unknown>> }>) {
    const [running, setRunning] = React.useState(false);
    const label = t('machineStorage.page.putBack');
    return <TextLinkButton testID={props.testID} label={label} tone="strong" disabled={running} onPress={async () => {
        setRunning(true);
        try { await confirmStorageTrashEffect(label, props.onPutBack()); } finally { setRunning(false); }
    }} />;
}

export function StorageTrashEmptyButton(props: Readonly<{
    testID: string;
    onEmpty: () => Promise<MachineStorageResult<TrashEmptyResultV1>>;
}>) {
    return (
        <TextLinkButton testID={props.testID} label={t('machineStorage.pile.emptyNow')} tone="strong"
            onPress={async () => {
                const result = await confirmStorageTrashEffect(t('machineStorage.pile.emptyNow'), props.onEmpty());
                const note = result.ok ? describeStorageTrashEmptyResult(result.value) : null;
                if (note) Modal.alert(t('machineStorage.pile.emptyNow'), note);
            }} />
    );
}
