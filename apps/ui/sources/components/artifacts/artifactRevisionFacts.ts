import type { readArtifactHistoryAuthorV1 } from '@happier-dev/protocol/artifacts/artifactSavedByV1';
import { t } from '@/text';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

/** When a version was saved, by whom, and what it was made of: one line, the same wherever versions are listed. */
export function artifactRevisionFacts(createdAt: number, author: ReturnType<typeof readArtifactHistoryAuthorV1>,
    restoredFromBodyVersion: number | undefined, acceptedSuggestion: boolean, nowMs: number): string {
    const labels = [formatRelativeTimeShort(createdAt, nowMs)];
    if (acceptedSuggestion) labels.push(t('artifacts.browser.history.acceptedSuggestion'));
    switch (author.kind) {
        case 'agent': labels.push(author.name ? t('artifacts.browser.history.savedByAgentSessionFor', { name: author.name })
            : t('artifacts.browser.history.savedByAgentSession')); break;
        case 'you': labels.push(t('artifacts.browser.provenance.savedByYou')); break;
        case 'member': labels.push(t('artifacts.browser.history.savedByMember', { name: author.name })); break;
        case 'user': labels.push(t('artifacts.browser.history.savedByUser')); break;
    }
    if (restoredFromBodyVersion !== undefined)
        labels.push(t('artifacts.browser.history.restoredVersion', { n: restoredFromBodyVersion }));
    return labels.join(' · ');
}
