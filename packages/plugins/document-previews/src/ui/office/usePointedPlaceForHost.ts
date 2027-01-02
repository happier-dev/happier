import { useEffect, useRef } from 'react';
import type { HostedFileHead, RenderContext } from '@happier-dev/plugin-sdk/ui';

import { officePlaceKey, type OfficeSource } from '../../office/address.js';
import { authorOfficeSelection } from '../../office/composer/addOfficeSelectionToMessage.js';
import { OFFICE_SELECTION_ATTACHMENT_LOCAL_ID } from '../../office/composer/officeSelectionAttachment.js';
import type { OfficeSelection } from '../../office/viewer/adapter.js';

/**
 * A kept file has no head of its own in the App. There the App only wants to know what is pointed at,
 * so that the place goes along when somebody gives the file to another computer, and whether words still
 * wait here, which another editor would not get.
 */
export function usePointedPlaceForHost(host: RenderContext['hostApi'], head: HostedFileHead | null, wordsWait: boolean, place: Readonly<{
    source: OfficeSource; sha256: string; pointed: OfficeSelection; outline?: readonly string[]; label: string;
}> | null): void {
    const listens = host.setHead !== undefined && host.onHeadPress === undefined;
    // The viewer reports the same place anew whenever it moves on the screen.
    const shown = head?.mode ?? 'view';
    // Words typed here wait also while a change is answered first and nobody can type.
    const mode = wordsWait && shown === 'view' ? 'asks' : shown;
    const unsaved = wordsWait;
    const key = listens && (place || mode !== 'view') ? JSON.stringify([mode, unsaved,
        place && [place.source, place.sha256, officePlaceKey(place.pointed.place), place.label]]) : null;
    const told = useRef<string | null>(null);
    useEffect(() => {
        if (told.current === key) return;
        told.current = key;
        void host.setHead?.(key === null ? null : { mode, ...(unsaved ? { unsaved } : {}), ...(place ? { selection: {
            attachmentLocalId: OFFICE_SELECTION_ATTACHMENT_LOCAL_ID,
            value: authorOfficeSelection({
                address: { v: 1, source: place.source, sha256: place.sha256, place: place.pointed.place, label: place.label },
                cells: [...place.pointed.cells ?? []], outline: [...place.outline ?? []],
            }),
        } } : {}) }).catch(() => undefined);
    }, [host, key]);
}
