import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets';

import { Modal } from '@/modal';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';

/** What was built of a repository Design is kept with a copy at Home, and goes with that copy. */
async function describeKeptBuilds(artifact: DecryptedArtifact): Promise<string | null> {
    const header = artifact.rawHeader ?? artifact.header ?? {};
    if (!('repoBuildSource' in header)) return null;
    const { readDesignRepoBuildSource } = await import('@happier-dev/plugins-design/repo-build-source');
    const source = readDesignRepoBuildSource({ ...header });
    return source ? t('artifacts.browser.designBuild.historyGoesToo', { file: source.ref.path }) : null;
}

/** What the question before a document is deleted says under its name. */
export async function describeArtifactRemoval(artifact: DecryptedArtifact): Promise<string> {
    return [await describeKeptBuilds(artifact), t('approvals.irreversibleNote')].filter(Boolean).join('\n\n');
}

/** A selected document by its name; a dashboard also says what goes with it, as its own question does. */
export async function describeSelectedArtifactRemoval(label: string, artifact: DecryptedArtifact): Promise<string> {
    if (artifact.isDecrypted === false) return `${label}: ${t('artifacts.browser.locked.deleteBody')}`;
    return (artifact.rawHeader ?? artifact.header ?? {}).kind === WIDGET_SURFACE_ARTIFACT_KIND_V1
        ? `${label}: ${t('projects.dashboard.deleteConfirmBody')}` : [label, await describeKeptBuilds(artifact)].filter(Boolean).join(': ');
}

export function artifactRemovalWithdrawsPublicLink(artifact: Pick<DecryptedArtifact, 'publicAudience' | 'hasOpenDesignPreviewLink' | 'hasOpenLinkedPublication'>): boolean {
    return artifact.publicAudience === 'retained' || artifact.hasOpenDesignPreviewLink === true || artifact.hasOpenLinkedPublication === true;
}

export function describePublicLinkRemoval(message: string, hasOpenPublicLink: boolean): string {
    return hasOpenPublicLink ? `${message}\n\n${t('approvals.deletePublicLinkConsequence')}` : message;
}

/** The one question before a selection is removed: how many, each by name, and that it is final. */
export function confirmSelectedRemoval(lines: readonly string[], confirmText: string, hasOpenPublicLink = false): Promise<boolean> {
    return Modal.confirm(t('sessionsList.selectionSelectedCount', { count: lines.length }), t('approvals.irreversibleNote'), {
        destructive: true,
        messageParagraphs: [
            { text: lines.join('\n') },
            ...(hasOpenPublicLink ? [{ text: t('approvals.deletePublicLinkConsequence') }] : []),
            { text: t('approvals.irreversibleNote'), irreversible: true },
        ],
        confirmText,
    });
}
