import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ArtifactBlobReferenceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { artifactOpenableContentRevision } from '@happier-dev/protocol/plugins/openableContent';
import { OFFICE_EDITOR_WORKSPACE_SERVICE, type OFFICE_EDITOR_FORMATS } from '@happier-dev/plugins-office-editor';

import { createArtifactOpenableContentBinding, deriveWorkspaceFileOpenableContentKind, type PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import type { FilePageConnectedEditorReview } from '@/components/workspaces/files/file/FilePageHeader';
import { ConnectedEditorPresenter } from '@/components/workspaces/files/file/connectedEditor/ConnectedEditorPresenter';
import { ConnectedEditorTwoVersions } from '@/components/workspaces/files/file/connectedEditor/ConnectedEditorTwoVersions';
import { useConnectedEditorFile } from '@/components/workspaces/files/file/connectedEditor/useConnectedEditorFile';
import { useOfficeComputerChoice } from '@/components/workspaces/files/file/useOfficeComputerChoice';
import { decodeBase64 } from '@/encryption/base64';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ArtifactViewRead } from '@/sync/engine/artifacts/syncArtifacts';
import { useMachineListForServer } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { t } from '@/text';

import { ArtifactBinaryBody } from './ArtifactBinaryBody';
import { ArtifactBody, useArtifactBytesReader } from './ArtifactBody';
import { ArtifactBodyActionsProvider } from './artifactBodyActions';
import { readArtifactProvenance } from './artifactBrowserModel';
import { ArtifactWorkHeightProvider } from './useArtifactWorkHeight';

const NO_REVIEWS: readonly FilePageConnectedEditorReview[] = [];

/** What the kept file's page shows of the person's own editor, each in its own place on that page. */
type KeptFileEditor = Readonly<{
    reviews: readonly FilePageConnectedEditorReview[];
    notice: React.ReactNode;
    /** The person's own computer to turn on: an editor is connected, and none of their computers is on. */
    offMachineId: string | null;
}>;
const KeptFileEditorContext = React.createContext<KeptFileEditor>({ reviews: NO_REVIEWS, notice: null, offMachineId: null });
export const useArtifactConnectedEditor = (): KeptFileEditor => React.useContext(KeptFileEditorContext);

/** One kept version, or a draft of it, from the bytes the computer returned. */
function KeptBytes({ artifact, base64, id, lifetime }: Readonly<{
    artifact: DecryptedArtifact; base64: string; id: string; lifetime: ServerAccountScopeLifetime;
}>) {
    const bytes = React.useMemo(() => decodeBase64(base64), [base64]);
    const mime = artifact.body !== null && typeof artifact.body === 'object' ? artifact.body.mime : '';
    const reference = React.useMemo<ArtifactBlobReferenceV1>(() => ({
        kind: 'blob', blobId: id, sha256: hashArtifactBinaryContent(bytes), sizeBytes: bytes.byteLength, mime,
    }), [bytes, id, mime]);
    const readBytes = React.useCallback(async () => bytes, [bytes]);
    return <ArtifactBinaryBody artifactId={artifact.id} bodyVersion={artifact.bodyVersion} name={artifact.title || t('artifacts.untitled')}
        reference={reference} readBytes={readBytes} initialBytes={bytes} scope={lifetime.scope} readOnlySnapshot />;
}

/** Each half scrolls inside itself, so its viewer takes exactly the room the half has. */
function Half({ children }: Readonly<{ children: React.ReactNode }>) {
    const [height, setHeight] = React.useState<number | null>(null);
    return <View style={styles.half} onLayout={event => setHeight(Math.round(event.nativeEvent.layout.height))}>
        {height === null ? null : <ArtifactWorkHeightProvider value={height}>{children}</ArtifactWorkHeightProvider>}
    </View>;
}

/** A kept Word, Excel or PowerPoint file and the person's own editor: the same control, question and recovery as a Project file's. */
export function ArtifactConnectedEditor(props: Readonly<{
    artifact: DecryptedArtifact;
    format: (typeof OFFICE_EDITOR_FORMATS)[number];
    /** The Home's Account the page reads with, while the App is on it. */
    requester: ServerAccountScopeLifetime | null;
    lifetime?: ServerAccountScopeLifetime;
    prepared: ArtifactViewRead | null;
    canEdit: boolean;
    /** Something newer exists than what the page shows: an editor's save would be refused, so none is offered. */
    superseded: boolean;
    /** Words are typed or wait unsaved in the page's own viewer: the editor would open the saved file without them. */
    editing: boolean;
    onViewLatest?: () => void;
    onRetry: () => void;
    onDownload?: () => void;
    /** What stands over two versions: the page's own head. */
    head: React.ReactNode;
    children: React.ReactNode;
}>) {
    const { artifact, format, superseded } = props;
    const reference = artifact.body !== null && typeof artifact.body === 'object' ? artifact.body : null;
    const { bodyVersion, headerVersion } = artifact;
    // A page that stood on the newest version keeps its editing when that very editing saves the next one.
    const stoodOnNewest = React.useRef(false);
    if (!superseded) stoodOnNewest.current = true;
    const requester = props.canEdit && stoodOnNewest.current ? props.requester : null;
    const scope = requester?.scope ?? null;

    const maker = readArtifactProvenance(artifact)?.machineId;
    const own = useOfficeComputerChoice({ scope, ownOnly: true, preferredMachineId: maker, pluginId: OFFICE_EDITOR_WORKSPACE_SERVICE.pluginId });
    const used = React.useRef<Readonly<{ machineId: string; underWay: boolean }> | null>(null);
    // An edit, and a draft it left behind, stays with the computer it started on.
    const kept = used.current && (used.current.underWay || own.some(computer => computer.machineId === used.current?.machineId)) ? used.current.machineId : null;
    const machineId = kept ?? own[0]?.machineId ?? null;

    const name = artifact.title || t('artifacts.untitled');
    const readBytes = useArtifactBytesReader(props.lifetime);
    const initialBytes = props.prepared?.binaryBytes;
    const file = React.useMemo(() => reference && !superseded ? {
        name, format, bytes: initialBytes ?? (() => readBytes(artifact.id, reference)),
    } : null, [artifact.id, format, initialBytes, name, readBytes, reference, superseded]);
    const edition = React.useMemo(() => reference && bodyVersion !== undefined
        ? { revision: String(bodyVersion), sha256: reference.sha256 } : null, [bodyVersion, reference]);
    const source = requester && edition ? { kind: 'artifact' as const, artifactId: artifact.id, revision: edition.revision } : null;

    // One binding for as long as the file is open: what it read last says which edition a copy or a choice is about.
    const latest = React.useRef({ artifact, readBytes });
    latest.current = { artifact, readBytes };
    const artifactId = artifact.id;
    const binding = React.useMemo((): PluginSurfaceOpenableContentBinding | null => {
        const first = latest.current.artifact;
        if (!scope || first.bodyVersion === undefined || first.body === null || typeof first.body !== 'object') return null;
        const read = (shown: DecryptedArtifact, reference: ArtifactBlobReferenceV1, bodyVersion: number) => ({
            revision: { headerVersion: shown.headerVersion, bodyVersion }, reference, name: shown.title || t('artifacts.untitled'),
            officeWordReview: shown.rawHeader?.officeWordReview,
            ...(shown.provenance?.previousPictureMayRemain ? { previousPictureMayRemain: true as const } : {}),
        });
        const { revision, ...opened } = read(first, first.body, first.bodyVersion);
        const content = createArtifactOpenableContentBinding({
            ...opened, artifactId, bodyVersion: first.bodyVersion, readBytes: (id, blob, signal) => latest.current.readBytes(id, blob, signal),
            save: { revision, account: scope },
        });
        return {
            ...content,
            // The Home is asked which version is newest; its bytes come only when they are needed.
            stat: async options => {
                const signal = options?.signal ?? new AbortController().signal;
                const newest = (await sync.fetchArtifactForView(artifactId, { signal }))?.artifact;
                if (!newest?.isDecrypted || newest.bodyVersion === undefined || newest.body === null || typeof newest.body !== 'object') {
                    return { status: 'unavailable' };
                }
                const edition = read(newest, newest.body, newest.bodyVersion);
                content.follow(edition);
                return { status: 'ready', ...deriveWorkspaceFileOpenableContentKind(edition.name, undefined, true, newest.body.mime), sizeBytes: newest.body.sizeBytes,
                    revision: artifactOpenableContentRevision(newest.bodyVersion, newest.body.sha256) };
            },
        };
    }, [artifactId, scope]);

    const onRefresh = useEventCallback(async () => { if (superseded && props.onViewLatest) props.onViewLatest(); else props.onRetry(); });
    const onDownload = useEventCallback(() => { props.onDownload?.(); });
    const editor = useConnectedEditorFile({ requester, machineId, source, edition, file, binding, onRefresh, onDownload });
    const { presenter, recover, recoveryNotice } = editor;
    const { recovery } = recover;
    const { kind } = presenter.state;
    used.current = machineId && (kind !== 'idle' || recovery) ? { machineId, underWay: kind !== 'ended' || recovery !== null } : null;

    // A page that names one version comes back to the saved one.
    const showsOlderThanSaved = editor.writesSaved && superseded && recovery === null;
    const viewLatest = useEventCallback(() => { props.onViewLatest?.(); });
    React.useEffect(() => { if (showsOlderThanSaved) viewLatest(); }, [showsOlderThanSaved, viewLatest]);

    const inventory = useMachineListForServer(scope?.serverId ?? '', editor.connected && own.length === 0, true, 'launch');
    const offMachineId = React.useMemo(() => own.length > 0 || !editor.connected ? null : inventory?.filter(machine => !machine.isShared)
        .reduce<(typeof inventory)[number] | null>((last, machine) => last && last.activeAt >= machine.activeAt ? last : machine, null)?.id ?? null,
    [editor.connected, inventory, own.length]);
    const reviews = props.editing ? NO_REVIEWS : editor.reviews;
    const page = (notice: React.ReactNode) => <KeptFileEditorContext.Provider value={{ reviews, notice, offMachineId }}>
        {props.children}
    </KeptFileEditorContext.Provider>;
    return <ConnectedEditorPresenter {...presenter} fileName={name} onLeave={presenter.onClose}
        viewer={notice => page(notice ?? recoveryNotice)}
        twoVersions={({ changed, stopped }) => recovery && requester ? <View style={styles.root}>
            {props.head}
            {editor.choiceFailed ? recoveryNotice : null}
            <ArtifactBodyActionsProvider value={noActions}>
                <ConnectedEditorTwoVersions changed={changed} stopped={stopped}
                    yours={<Half><KeptBytes artifact={artifact} base64={recovery.draft.bytesBase64} id={recovery.draft.id} lifetime={requester} /></Half>}
                    newest={<Half>{superseded && recovery.latest?.content.kind === 'base64'
                        ? <KeptBytes artifact={artifact} base64={recovery.latest.content.base64} id={recovery.latest.stat.revision} lifetime={requester} />
                        : <ArtifactBody artifact={artifact} prepared={props.prepared} onRetry={props.onRetry} lifetime={props.lifetime} />}</Half>}
                    onApplyAgain={recovery.changed ? undefined : recover.applyAgain}
                    onSaveCopy={recover.saveCopy} onUseNewest={recover.useNewest} />
            </ArtifactBodyActionsProvider>
        </View> : page(recoveryNotice)} />;
}

/** Two versions stand beside each other with their own answers; neither offers what the whole page does. */
const noActions = () => {};

const styles = StyleSheet.create({
    root: { flex: 1, minHeight: 0, minWidth: 0 },
    half: { flex: 1, minHeight: 0, minWidth: 0 },
});
