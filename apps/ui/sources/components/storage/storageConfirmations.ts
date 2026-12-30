import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

import { Modal } from '@/modal';
import { t } from '@/text';

const formatBytes = (bytes: number) => formatAppDataBytes(bytes, { kind: 'storage' });

/**
 * Storage view lab scene 3: the single-item confirmations use the same dialog as Artifact delete.
 * The caller supplies the figures shown in the confirmation.
 */
export async function confirmTrimOldVersions(input: Readonly<{
    title: string;
    freesBytes?: number;
    /** Estimated remaining Artifact allowance when the freed bytes are known to count toward it. */
    limitAfter: Readonly<{ leftBytes: number; limitBytes: number }> | null;
}>): Promise<boolean> {
    return Modal.confirm(t('artifacts.browser.storageView.confirm.trimTitle', { title: input.title }), undefined, {
        destructive: true,
        confirmText: t('artifacts.browser.storageView.confirm.trimConfirm'),
        messageParagraphs: [{ text: t('artifacts.browser.storageView.confirm.trimBody') }],
        facts: [
            ...(input.freesBytes === undefined ? [] : [
                { label: t('artifacts.browser.storageView.confirm.freesLabel'), value: formatBytes(input.freesBytes) },
            ]),
            ...(input.limitAfter ? [{ label: t('artifacts.browser.storageView.confirm.limitAfterLabel'),
                value: t('artifacts.browser.storageView.confirm.limitAfterValue', {
                    left: formatBytes(input.limitAfter.leftBytes), limit: formatBytes(input.limitAfter.limitBytes) }) }] : []),
        ],
    });
}

/**
 * Remove a committed Discussion file: the message stays and says the file was removed (owner Q2: author or owner). The
 * body reads in secondary ink like the shipped Artifact delete (lab scene 3); only the Remove action is destructive.
 */
export async function confirmRemoveDiscussionFile(input: Readonly<{
    name: string;
    /** The Discussion's name when the caller has it; without it the body says "the message". */
    discussionTitle: string | null;
    /** The viewer wrote the message ("Your message"); otherwise they own the Discussion. */
    own: boolean;
    freesBytes: number;
}>): Promise<boolean> {
    return Modal.confirm(t('artifacts.browser.storageView.confirm.removeTitle', { name: input.name }), undefined, {
        destructive: true,
        confirmText: t('artifacts.browser.storageView.confirm.removeConfirm'),
        messageParagraphs: [
            { text: input.discussionTitle === null ? t('artifacts.browser.storageView.confirm.removeBody')
                : input.own ? t('artifacts.browser.storageView.confirm.removeOwnBody', { discussion: input.discussionTitle })
                    : t('artifacts.browser.storageView.confirm.removeOtherBody', { discussion: input.discussionTitle }) },
        ],
        facts: [{ label: t('artifacts.browser.storageView.confirm.freesLabel'), value: formatBytes(input.freesBytes) }],
    });
}
