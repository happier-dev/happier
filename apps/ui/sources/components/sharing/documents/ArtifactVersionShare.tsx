import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

import { ArtifactVersionBody } from '@/components/artifacts/ArtifactVersionBody';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { randomUUID } from '@/platform/randomUUID';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { sync } from '@/sync/sync';
import { t } from '@/text';

import { createArtifactEditionShare } from './artifactEditionShare';
import type { DocumentShareKind } from './documentShareAdapter';
import { ReturnVersionToTask, useReturnableTasks } from './ReturnVersionToTask';
import { ReviewedDocumentShareSheet, type DocumentShareSelection } from './ReviewedDocumentShareSheet';

/** The version on screen, which can be shared on its own instead of the whole document. */
export type ShareableVersion = Readonly<{
    artifact: Pick<DecryptedArtifact, 'id' | 'title' | 'headerVersion' | 'header' | 'rawHeader' | 'provenance'>;
    bodyVersion: number;
    body: NonNullable<DecryptedArtifact['body']>;
    /** Whether it is the newest one: then the whole document is what people usually mean. */
    latest: boolean;
}>;

type Subject = 'document' | 'version' | 'task';

/** Whole document, only the version on screen, or that version back to a Task the person is Responsible for: the choice stands above the sheet it changes. */
export function ArtifactVersionShareChoice(props: Readonly<{
    version: ShareableVersion; kind: DocumentShareKind; scope: ServerAccountScope;
    onRequestClose: () => void; onSubjectChange: (subject: 'document' | 'version') => void; children: React.ReactNode;
}>): React.ReactElement {
    const { version, onSubjectChange } = props;
    const [subject, setSubject] = React.useState<Subject>(version.latest ? 'document' : 'version');
    const [versionOpened, setVersionOpened] = React.useState(subject === 'version');
    if (subject === 'version' && !versionOpened) setVersionOpened(true);
    const [taskOpened, setTaskOpened] = React.useState(false);
    if (subject === 'task' && !taskOpened) setTaskOpened(true);
    const { tasks, failed: tasksFailed, retry: retryTasks } = useReturnableTasks(props.scope);
    React.useLayoutEffect(() => onSubjectChange(subject === 'document' ? 'document' : 'version'), [onSubjectChange, subject]);
    return <View style={styles.root}>
        <View style={styles.choice}>
            <SegmentedTabBar testIDPrefix="document-share:subject" accessibilityLabel={t('shareSheet.documents.version.choice')}
                tabs={[{ id: 'document', label: t('shareSheet.documents.version.whole') },
                    { id: 'version', label: t('shareSheet.documents.version.only', { n: version.bodyVersion }) },
                    ...(tasks.length > 0 || taskOpened ? [{ id: 'task' as const, label: t('sessionWork.cameBack.toTask.choice') }] : [])]}
                activeTabId={subject} onSelectTab={setSubject} />
            {tasksFailed ? <View style={styles.noteRow}>
                <Text style={styles.note} accessibilityLiveRegion="polite" testID="document-share:tasks-failed">
                    {t('session.collaboration.discussion.work.tasksUnavailable')}
                </Text>
                <RoundButton testID="document-share:tasks-retry" size="small" display="secondary" title={t('common.retry')} onPress={retryTasks} />
            </View> : null}
        </View>
        {subject === 'document' ? props.children : null}
        {/* Kept once opened: its people, a running Share and the copy it made are still there after a look at the other choice. */}
        {versionOpened ? <View style={subject === 'version' ? styles.root : styles.hidden}>
            <ArtifactVersionShareSheet version={version} kind={props.kind} scope={props.scope} onRequestClose={props.onRequestClose} />
        </View> : null}
        {taskOpened ? <View style={subject === 'task' ? styles.root : styles.hidden}>
            <ReturnVersionToTask version={version} kind={props.kind} scope={props.scope} tasks={tasks} onRequestClose={props.onRequestClose} />
        </View> : null}
    </View>;
}

/** What became of the version's own copy, and the way to it once there is one. */
export function VersionCopyNote(props: Readonly<{ copyId: string; scope: ServerAccountScope; onRequestClose: () => void }>
    & (Readonly<{ stage: 'open' | 'saved' | 'shared'; bodyVersion: number }> | Readonly<{ stage: 'saved' | 'shared'; bodyVersion?: undefined }>)) {
    const router = useRouter();
    return <View style={styles.noteRow}>
        <Text style={styles.note} accessibilityLiveRegion="polite" testID="document-share:version-note">
            {props.stage === 'open' ? t('shareSheet.documents.version.note', { n: props.bodyVersion }) : t(`shareSheet.documents.version.${props.stage}`)}
        </Text>
        {props.stage === 'open' ? null : <RoundButton testID="document-share:version-open" size="small" display="secondary"
            title={t('shareSheet.documents.version.open')} onPress={() => {
                props.onRequestClose();
                router.push(artifactViewRoute(props.copyId, { serverId: props.scope.serverId }) as never);
            }} />}
    </View>;
}

/** One version as a new private document: nothing is written before Share, and the original stays closed to the people it goes to. */
function ArtifactVersionShareSheet(props: Readonly<{
    version: ShareableVersion; kind: DocumentShareKind; scope: ServerAccountScope; onRequestClose: () => void;
}>) {
    const { version, scope } = props;
    const [copyId] = React.useState(randomUUID);
    const [edition] = React.useState(() => createArtifactEditionShare({ artifactId: version.artifact.id, bodyVersion: version.bodyVersion,
        shown: version.artifact, copyId, scope }));
    // `saved`: the copy exists, but not everybody chosen can open it yet.
    const [stage, setStage] = React.useState<'open' | 'saved' | 'shared'>('open');
    const readBytes = React.useCallback<typeof sync.fetchArtifactBinary>(async (artifactId, reference, signal) => {
        // This byte reader serves the Home the app is on: another Home's file is never looked for there.
        if (!areServerAccountScopesEqual(getActiveServerAccountScope(), scope))
            throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
        return sync.fetchArtifactBinary(artifactId, reference, signal);
    }, [scope]);
    const onSubmit = async (selection: DocumentShareSelection) => {
        const result = await edition.share(selection);
        if (result.kind !== 'shared') {
            if (result.copied) setStage('saved');
            throw createActionExecuteFailureError(result.failure);
        }
        setStage('shared');
        return result.shareUrl ? { shareUrl: result.shareUrl } : undefined;
    };
    const shown = <View style={styles.version}>
        {/* Everything that goes out, to scroll through; its links and controls stay with its own page. */}
        <ScrollView style={styles.preview} contentContainerStyle={styles.previewContent} testID="document-share:version-preview">
            <View pointerEvents="none">
                <ArtifactVersionBody artifact={version.artifact} bodyVersion={version.bodyVersion} body={version.body}
                    readBytes={readBytes} scope={scope} previousPictureMayRemain={version.artifact.provenance?.previousPictureMayRemain} />
            </View>
        </ScrollView>
        <VersionCopyNote stage={stage} bodyVersion={version.bodyVersion} copyId={copyId} scope={scope} onRequestClose={props.onRequestClose} />
    </View>;
    return <ReviewedDocumentShareSheet testID="document-share-version" artifactId={copyId} kind={props.kind} scope={scope} presentation="full" onRequestClose={props.onRequestClose}
        previousPictureMayRemain={version.artifact.provenance?.previousPictureMayRemain} reviewedSelection={{ onSubmit, version: { shown } }} />;
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0 },
    hidden: { display: 'none' },
    choice: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12, gap: theme.space.s8 },
    version: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12, gap: theme.space.s8 },
    preview: {
        height: 148, flexGrow: 0,
        borderRadius: theme.borderRadius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.base,
    },
    previewContent: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8 },
    noteRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    note: { flex: 1, color: theme.colors.text.secondary, fontSize: 13, lineHeight: 18 },
}));
