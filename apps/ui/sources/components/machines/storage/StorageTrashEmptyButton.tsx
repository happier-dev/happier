import * as React from 'react';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Modal } from '@/modal';
import type { TrashEmptyResultV1 } from '@happier-dev/protocol/storage/storageV1';
import type { MachineStorageResult } from '@/sync/domains/machines/storage/machineRpc';
import { t } from '@/text';
import { describeStorageTrashEmptyResult } from './storagePileModel';

export function StorageTrashEmptyButton(props: Readonly<{
    testID: string;
    onEmpty: () => Promise<MachineStorageResult<TrashEmptyResultV1>>;
}>) {
    return (
        <TextLinkButton testID={props.testID} label={t('machineStorage.pile.emptyNow')} tone="strong"
            onPress={async () => {
                const result = await props.onEmpty();
                const note = result.ok ? describeStorageTrashEmptyResult(result.value) : null;
                if (note) Modal.alert(t('machineStorage.pile.emptyNow'), note);
            }} />
    );
}
