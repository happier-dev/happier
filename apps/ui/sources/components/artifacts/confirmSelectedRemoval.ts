import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets';

import { Modal } from '@/modal';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';

/** A selected document by its name; a dashboard also says what goes with it, as its own question does. */
export function describeSelectedArtifactRemoval(label: string, artifact: DecryptedArtifact): string {
    if (artifact.isDecrypted === false) return `${label}: ${t('artifacts.browser.locked.deleteBody')}`;
    return (artifact.rawHeader ?? artifact.header ?? {}).kind === WIDGET_SURFACE_ARTIFACT_KIND_V1
        ? `${label}: ${t('projects.dashboard.deleteConfirmBody')}` : label;
}

/** The one question before a selection is removed: how many, each by name, and that it is final. */
export function confirmSelectedRemoval(lines: readonly string[], confirmText: string): Promise<boolean> {
    return Modal.confirm(t('sessionsList.selectionSelectedCount', { count: lines.length }), t('approvals.irreversibleNote'), {
        destructive: true,
        messageParagraphs: [
            { text: lines.join('\n') },
            { text: t('approvals.irreversibleNote'), irreversible: true },
        ],
        confirmText,
    });
}
