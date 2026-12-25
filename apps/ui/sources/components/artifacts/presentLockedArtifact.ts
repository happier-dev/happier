import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';

/** What a person reads where an Artifact they may see can't be opened yet. */
export function presentLockedArtifact(artifact: Extract<DecryptedArtifact, { isDecrypted: false }>): Readonly<{ title: string; body?: string }> {
    const { reason } = artifact.availability;
    if (reason === 'question_not_confirmed') {
        return { title: t('artifacts.browser.locked.questionTitle'), body: t('artifacts.browser.locked.questionBody') };
    }
    // Someone else's item: a person who manages it passes the key on. Your own item needs your own recovery.
    if (reason === 'key_not_held' && artifact.access !== 'owner') {
        return { title: t('artifacts.browser.locked.title'), body: t('artifacts.browser.locked.body') };
    }
    return { title: t('settingsAccount.restoreRequiredTitle'),
        ...(reason === 'key_not_held' || reason === 'encryption_material_unavailable' ? { body: t('settingsAccount.secretKeyMissing') } : {}) };
}
