import {
    computeSha256HexDigest,
    createCanonicalJsonSigningInput,
    ProtocolComposerAttachmentAuthorValueV1Schema,
} from '@happier-dev/plugin-sdk/protocol';
import type { ComposerRefV1, PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';

import { describeOfficeSelection, OFFICE_SELECTION_ATTACHMENT_LOCAL_ID, type OfficeSelectionAttachmentValue } from './officeSelectionAttachment.js';
import { OFFICE_SELECTION_DRAG_SOURCE_ID } from './officeSelectionDragSource.js';

/** The attachment a message takes for this place of this version. */
export function authorOfficeSelection(selection: Omit<OfficeSelectionAttachmentValue, 'omittedCellCount'>) {
    const { address, cells } = selection;
    const key = computeSha256HexDigest(createCanonicalJsonSigningInput([address.source, address.sha256, address.place]));
    let outline = selection.outline;
    const presentation = describeOfficeSelection(address);
    const candidate = (count: number) => ({
        key,
        presentation,
        value: { address, outline, cells: cells.slice(0, count),
            ...(count < cells.length ? { omittedCellCount: cells.length - count } : {}) },
    });
    const fits = (value: ReturnType<typeof candidate>) =>
        ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(value).success;

    if (!fits(candidate(0))) outline = [];
    let best = candidate(0);
    // Probe prefixes so that selecting a whole sheet never requires serializing the whole sheet.
    let upper = 0;
    while (upper < cells.length) {
        upper = Math.min(cells.length, Math.max(1, upper * 2));
        const next = candidate(upper);
        if (!fits(next)) break;
        best = next;
    }
    let lower = best.value.cells.length + 1;
    while (lower < upper) {
        const middle = Math.floor((lower + upper) / 2);
        const next = candidate(middle);
        if (fits(next)) {
            best = next;
            lower = middle + 1;
        } else {
            upper = middle;
        }
    }
    return best;
}

type HostAnswer<Method extends keyof PluginUiHostApi> = Awaited<ReturnType<Extract<PluginUiHostApi[Method], (...args: never) => unknown>>>;
type Applied = Extract<HostAnswer<'applyComposer'>, { status: 'applied' }>;
export type AddOfficeSelectionResult =
    | Exclude<HostAnswer<'readComposer'>, { status: 'ready' }>
    | Exclude<HostAnswer<'applyComposer'>, Applied>
    | (Applied & Readonly<{ focus: HostAnswer<'focusComposer'> | null; composer: ComposerRefV1; attachmentKey: string }>)
    | NonNullable<HostAnswer<'updateEntityDragDrop'>['outcome']>
    | Readonly<{ status: 'cancelled' | 'composerUnavailable' }>;

export async function addOfficeSelectionToMessage(
    host: Pick<PluginUiHostApi, 'activeComposer' | 'readComposer' | 'applyComposer' | 'focusComposer'>
        & Partial<Pick<PluginUiHostApi, 'updateEntityDragDrop'>>,
    selection: Omit<OfficeSelectionAttachmentValue, 'omittedCellCount'>,
    target?: SurfaceContext['target'] | Extract<ComposerRefV1, { kind: 'session' }>,
): Promise<AddOfficeSelectionResult> {
    const composer = target === undefined
        ? await host.activeComposer()
        : target.kind === 'session'
            ? { kind: 'session' as const, sessionId: target.sessionId }
            : null;
    const attachment = authorOfficeSelection(selection);
    const { key } = attachment;
    const read = composer && await host.readComposer(composer);
    // A file alone in its own tab, as one from a Project: it goes into the message that stands on the screen, and people choose between several.
    if (!composer || !read || (read.status === 'unavailable' && read.reason === 'scopeClosed')) {
        const update = host.updateEntityDragDrop;
        if (!update) return { status: 'composerUnavailable' } as const;
        const mountId = `office-selection:${key}`;
        const mounted = await update({ kind: 'mountSource', mountId, sourceId: OFFICE_SELECTION_DRAG_SOURCE_ID,
            reference: { key, value: { ...attachment.value, outline: [...attachment.value.outline] } } });
        if (!mounted.accepted) return { status: 'composerUnavailable' } as const;
        try {
            const result = await update({ kind: 'mentionInComposer', mountId });
            // No message stands there.
            if (result.outcome?.status === 'refused' && result.outcome.reason.code === 'composerUnavailable') return { status: 'composerUnavailable' } as const;
            return result.outcome ?? { status: result.accepted ? 'cancelled' : 'composerUnavailable' } as const;
        } finally {
            await update({ kind: 'unmount', mountId }).catch(() => undefined);
        }
    }
    if (read.status !== 'ready') return read;

    const result = await host.applyComposer(composer, {
        expectedRevision: read.snapshot.revision,
        operations: [{
            kind: 'attachment.add',
            attachmentLocalId: OFFICE_SELECTION_ATTACHMENT_LOCAL_ID,
            value: attachment,
        }],
    });
    if (result.status === 'applied') {
        const focus = await host.focusComposer(composer).catch(() => null);
        return { ...result, focus, composer, attachmentKey: key };
    }
    return result;
}
