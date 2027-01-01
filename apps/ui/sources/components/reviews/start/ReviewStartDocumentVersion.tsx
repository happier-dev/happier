import * as React from 'react';
import type { ReviewDocumentSubjectV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { useArtifactActionsClient, type ArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

type Version = Readonly<{ bodyVersion: number; createdAt: number }>;

/** The saved versions of a Document, newest first. `null` until they are read, and without them. */
function useDocumentVersions(scope: ServerAccountScope, artifactId: string): readonly Version[] | null {
    const client = useArtifactActionsClient(scope);
    const [read, setRead] = React.useState<Readonly<{ client: ArtifactActionsClient; artifactId: string; versions: readonly Version[] }> | null>(null);
    React.useEffect(() => {
        if (!client) return undefined;
        let shown = true;
        void client.listRevisions(artifactId).then(outcome => {
            if (shown && outcome.ok) setRead({ client, artifactId, versions: [...outcome.value.revisions].sort((left, right) => right.bodyVersion - left.bodyVersion) });
        });
        return () => { shown = false; };
    }, [artifactId, client]);
    return read?.client === client && read.artifactId === artifactId ? read.versions : null;
}

/** Which saved version is read: the one the person came from, until they choose another. */
export function ReviewStartDocumentVersion(props: Readonly<{
    scope: ServerAccountScope;
    subject: ReviewDocumentSubjectV1;
    disabled: boolean;
    onChange: (bodyVersion: number) => void;
}>) {
    const { artifactId, bodyVersion } = props.subject;
    // Without the others the chosen version still stands and can be read.
    const versions = useDocumentVersions(props.scope, artifactId);
    return <ReviewStartVersionField versions={versions ?? []} chosen={bodyVersion}
        disabled={props.disabled} onChange={props.onChange} />;
}

/** The saved versions, newest first, and the one that will be read. */
export function ReviewStartVersionField(props: Readonly<{
    versions: readonly Version[]; chosen: number; disabled: boolean; onChange: (bodyVersion: number) => void;
}>) {
    const { versions, chosen } = props;
    const newest = versions[0]?.bodyVersion;
    const named = (version: number) => version === newest ? t('documentReview.newestVersion', { version }) : t('artifacts.browser.history.version', { n: version });
    return <FlowSelectField testID="review-start-version" label={t('documentReview.versionField')} disabled={props.disabled}
        readOnly={versions.length < 2} selectedId={String(chosen)} value={named(chosen)}
        items={versions.map(version => ({ id: String(version.bodyVersion), title: named(version.bodyVersion),
            subtitle: formatRelativeTimeShort(version.createdAt, Date.now()) }))}
        onSelect={id => props.onChange(Number(id))} />;
}
