import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveHref } from 'expo-router/build/link/href';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { useArtifactOpener } from '@/components/artifacts/useArtifactOpener';
import { executeWorkspaceUiAction } from '@/components/appShell/workspace/workspaceActionRuntime';
import { FileIcon } from '@/components/ui/media/FileIcon';
import { FILE_PREVIEW_MAX_BYTES } from '@/components/ui/media/imagePreviewCache';
import { useFilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { Text } from '@/components/ui/text/Text';
import { OfficeFilePicture } from '@/components/workspaces/files/file/OfficeFilePicture';
import { decodeBase64 } from '@/encryption/base64';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useArtifact } from '@/sync/domains/state/storage';
import { workspaceReadFile } from '@/sync/ops/workspaceFileSystem/fileReadWrite';
import { t } from '@/text';
import { formatRelativeTime, readRelativeTimeShortRefreshAtMs } from '@/utils/time/formatShortRelativeTime';
import { resolveWorkspaceFileResource } from '@/utils/url/openResource';

import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { readTranscriptOfficeEditReference } from './transcriptToolResultCardModel';

type OfficeEditReference = NonNullable<ReturnType<typeof readTranscriptOfficeEditReference>>;
type WorkspaceOfficeEditReference = Extract<OfficeEditReference, { name: string }>;
const pictureSize = { width: 84, height: 60 } as const;

export default function OfficeEditActionResultReference({ tool, serverId, contentDemand }: Readonly<{
    tool: ToolCall;
    serverId?: string;
    contentDemand: boolean;
}>) {
    const saved = React.useMemo(() => readTranscriptOfficeEditReference(tool), [tool]);
    const source = useOptionalSessionTranscriptSource();
    const navigate = source?.kind === 'app' ? source.navigate : null;
    const { binding } = useServerCredentialAccountScopeBinding(navigate ? serverId ?? source?.serverId ?? null : null);
    const kept = saved?.resource.kind === 'artifact' ? saved.resource : null;
    const keptTitle = useArtifact(kept?.artifactId ?? null)?.title?.trim();
    const openKept = useArtifactOpener({ sessionId: source?.sessionId ?? '', serverId: serverId ?? source?.serverId ?? null, navigate });
    const completedAt = tool.completedAt;
    const readNextRefresh = React.useCallback((now: number) => completedAt === null
        ? null : readRelativeTimeShortRefreshAtMs(completedAt, now), [completedAt]);
    const now = useSessionListRuntimeDeadlineNowMs(readNextRefresh, contentDemand && completedAt !== null);
    if (!saved) return null;

    const age = completedAt === null ? null : formatRelativeTime(completedAt, now);
    const changedAt = age === null ? t('files.officeResultChanged')
        : age === t('time.justNow') ? t('files.officeResultChangedJustNow')
            : t('files.officeResultChangedAt', { time: age });
    // A kept file is known by its own title, and by its kind where that isn't here.
    const name = saved.name ?? (keptTitle || t('files.kind.office'));
    const open = binding && navigate ? () => {
        if (saved.name === null) {
            openKept(saved.resource, name);
            return;
        }
        void executeWorkspaceUiAction({ actionId: 'workspace.tabs.open', input: { resource: saved.resource } },
            href => navigate(resolveHref(href)), saved.name, binding);
    } : undefined;
    const details = (
        <>
            <View style={[styles.picture, pictureSize]}>
                {binding && contentDemand && saved.name !== null
                    ? <OfficeEditPicture saved={saved} binding={binding} />
                    : <FileIcon fileName={saved.name ?? `${name}.${saved.format}`} size={24} appearance="line" />}
            </View>
            <View style={styles.words}>
                <Text variant="label" numberOfLines={1}>{name}</Text>
                <Text variant="meta" numberOfLines={1}>{changedAt}</Text>
            </View>
        </>
    );
    return open
        ? <HappierPressable accessibilityRole="button" onPress={open}
            style={styles.card} testID="transcript-office-edit">{details}</HappierPressable>
        : <View style={styles.card} testID="transcript-office-edit">{details}</View>;
}

function OfficeEditPicture({ saved, binding }: Readonly<{ saved: WorkspaceOfficeEditReference; binding: ServerCredentialAccountScopeBinding }>) {
    const { resource, name, format, sha256 } = saved;
    const preview = useFilePreviewSource({
        enabled: true,
        cacheKey: sha256,
        maxBytes: FILE_PREVIEW_MAX_BYTES,
        source: {
            kind: 'resource',
            id: JSON.stringify(['office-edit', binding.scope.serverId, binding.scope.accountId,
                resource.workspaceId, resource.machineId, resource.path]),
            name,
            lifetime: binding,
            async readBytes(signal) {
                const file = resolveWorkspaceFileResource(resource, binding.scope);
                if (!file || file.target.kind !== 'project' || !file.target.machineId || !file.target.rootPath) {
                    throw new Error(t('files.fileReadFailed'));
                }
                const { machineId, rootPath, serverId } = file.target;
                const read = await workspaceReadFile({ machineId, rootPath, serverId }, file.path, { maxBytes: FILE_PREVIEW_MAX_BYTES, signal });
                if (!read.success || typeof read.content !== 'string') throw new Error(t('files.fileReadFailed'));
                const rawBytes = decodeBase64(read.content);
                if (hashArtifactBinaryContent(rawBytes) !== sha256) throw new Error(t('files.fileReadFailed'));
                return { rawBytes };
            },
        },
    });
    return preview.status === 'loaded' && preview.bytes
        ? <OfficeFilePicture file={{ name, format, bytes: preview.bytes }} size={pictureSize} />
        : <FileIcon fileName={name} size={24} appearance="line" />;
}

/** The file as it is now, a card as wide as the answer it stands under. */
const styles = StyleSheet.create((theme) => ({
    card: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        padding: 6,
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    picture: { alignItems: 'center', justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, gap: 1 },
}));
