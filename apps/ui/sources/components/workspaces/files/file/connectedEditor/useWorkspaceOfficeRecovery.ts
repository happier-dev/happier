import { useEffect, useMemo, useRef, useState } from 'react';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
    OpenableContentSaveRequestV1Schema,
    readArtifactOpenableContentBodyVersion,
    type OpenableContentBodyV1,
    type OpenableContentStatReadyV1,
} from '@happier-dev/protocol/plugins/openableContent';
import {
    ConnectedOfficeRecoveryDiscardResultSchema,
    ConnectedOfficeRecoveryReadResultSchema,
    type ConnectedOfficeRecovery,
    OFFICE_EDITOR_RECOVERY_ACTIONS,
    type OfficeEditorOpenInput,
} from '@happier-dev/plugins-office-editor';

import {
    readWorkspaceOpenableContentRevisionSha256,
    type PluginSurfaceOpenableContentBinding,
} from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { announceSavedCopy } from './announceSavedCopy';
import type { ConnectedEditorChoiceFailure } from './connectedEditorView';

type Source = OfficeEditorOpenInput['source'];
type Binding = PluginSurfaceOpenableContentBinding;
type Step = 'stat' | 'inspect' | 'read' | 'copy' | 'discard' | 'refresh';
type RecoveryError = Readonly<{ step: Step; code: string; choiceFailure?: ConnectedEditorChoiceFailure }>;

type Recovery = Readonly<{
    draft: ConnectedOfficeRecovery;
    changed: boolean;
    latest: Readonly<{ stat: OpenableContentStatReadyV1; content: OpenableContentBodyV1 }> | null;
}>;

type Presentation = Readonly<{
    recovery: Recovery | null;
    error: RecoveryError | null;
    resolvedRecoveryId: string | null;
}>;

type Mount = Readonly<{
    binding: Binding;
    requester: ServerAccountScopeLifetime;
    machineId: string;
    source: Source;
    recoveryId: string | undefined;
}>;

type Run = {
    mount: Mount;
    controller: AbortController;
    busy: boolean;
    copySaved: boolean;
    dropped: boolean;
};

const empty: Presentation = { recovery: null, error: null, resolvedRecoveryId: null };
const execute = createFrontDoorActionExecute();
const failed = (code: string) => Object.assign(new Error(code), { code });

/** A kept file's computer knows an edition by its version; the App's own revision carries the bytes' hash beside it. */
function readObservedEdition(revision: string) {
    const version = readArtifactOpenableContentBodyVersion(revision);
    return version ? { observedRevision: version, observedSha256: revision.slice(revision.lastIndexOf(':') + 1) }
        : { observedRevision: revision, observedSha256: readWorkspaceOpenableContentRevisionSha256(revision) };
}

async function observeLatest(binding: Binding, signal: AbortSignal) {
    const stat = await binding.stat({ signal });
    signal.throwIfAborted();
    if (stat.status !== 'ready') throw failed(('errorCode' in stat && stat.errorCode) || stat.status);
    const { observedRevision, observedSha256 } = readObservedEdition(stat.revision);
    if (!observedSha256) throw failed('invalid_openable_content_revision');
    return { stat, observedRevision, observedSha256 };
}

async function readLatest(binding: Binding, observed: Awaited<ReturnType<typeof observeLatest>>, signal: AbortSignal) {
    const latest = await binding.read({
        ref: binding.ref, expectedRevision: observed.stat.revision, maxBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
    }, { signal });
    signal.throwIfAborted();
    if (latest.status !== 'ready') throw failed(('errorCode' in latest && latest.errorCode) || latest.status);
    return { stat: observed.stat, content: latest.content };
}

function actionContext(mount: Mount, signal: AbortSignal) {
    const { serverId, accountId } = mount.requester.scope;
    return {
        serverId, expectedAccountId: accountId, externalActionTarget: { kind: 'machine', machineId: mount.machineId },
        actionCaller: { kind: 'host' }, surface: 'ui', authority: 'present_user', signal,
    } as const;
}

async function inspect(mount: Mount, observed: Awaited<ReturnType<typeof observeLatest>>, signal: AbortSignal, id?: string) {
    const { observedRevision, observedSha256 } = observed;
    const result = await execute(ACTION_INVOKE_ACTION_ID_V1, {
        action: OFFICE_EDITOR_RECOVERY_ACTIONS.inspect,
        input: { source: mount.source, observedRevision, observedSha256, recovery: id ? { id } : {} },
    }, actionContext(mount, signal));
    requireActionSuccess(result);
    const parsed = ConnectedOfficeRecoveryReadResultSchema.safeParse(result.result);
    if (!parsed.success) throw failed('invalid_action_output');
    return parsed.data.kind === 'connected_recovery' ? parsed.data.recovery : null;
}

async function discard(mount: Mount, observed: Awaited<ReturnType<typeof observeLatest>>, id: string, signal: AbortSignal) {
    const { observedRevision, observedSha256 } = observed;
    const result = await execute.confirmed(ACTION_INVOKE_ACTION_ID_V1, {
        action: OFFICE_EDITOR_RECOVERY_ACTIONS.discard,
        input: { source: mount.source, observedRevision, observedSha256, discardRecovery: { id } },
    }, actionContext(mount, signal));
    requireActionSuccess(result);
    if (!ConnectedOfficeRecoveryDiscardResultSchema.safeParse(result.result).success) throw failed('invalid_action_output');
}

/** Whole-file recovery for the same selected Project or kept file and requester as Open. */
export function useWorkspaceOfficeRecovery(input: Readonly<{
    binding: Binding | null;
    source: Source | null;
    requester: ServerAccountScopeLifetime | null;
    machineId: string | null;
    hasEditorConnection: boolean;
    recoveryId?: string;
    onRefresh(): Promise<void>;
}>) {
    const { binding, machineId, requester, recoveryId, hasEditorConnection } = input;
    const sourceKey = input.source && JSON.stringify(input.source);
    // The same file in a new object is no other file.
    const source = useMemo(() => input.source, [sourceKey]);
    const mount = useMemo<Mount | null>(() => hasEditorConnection && binding && requester && machineId && source
        ? { binding, requester, machineId, recoveryId, source } : null,
    [hasEditorConnection, binding, requester, machineId, recoveryId, source]);

    const current = useRef<Run | null>(null);
    const [view, setView] = useState<{ run: Run; presentation: Presentation } | null>(null);
    const isCurrent = (run: Run) => current.current === run && !run.controller.signal.aborted && run.mount.requester.isCurrent();
    const publish = (run: Run, presentation: Presentation) => {
        if (isCurrent(run)) setView({ run, presentation });
    };

    // A suspended App tab runs layout cleanups but keeps passive effects: only a real end may let go.
    useEffect(() => {
        if (!mount?.requester.isCurrent()) return;
        const run: Run = { mount, controller: new AbortController(), busy: false, copySaved: false, dropped: false };
        current.current = run;
        const retire = () => {
            run.controller.abort();
            setView(previous => previous?.run === run ? null : previous);
        };
        const withdrawal = mount.requester.onRetire(retire);
        return () => {
            withdrawal.dispose();
            current.current = null;
            run.controller.abort();
        };
    }, [mount]);

    useEffect(() => {
        const run = current.current;
        if (!run || run.mount !== mount) return;
        const { binding, recoveryId } = run.mount;
        const { signal } = run.controller;
        void (async () => {
            let step: Step = 'stat';
            let recovery: Recovery | null = null;
            try {
                const observed = await observeLatest(binding, signal);
                step = 'inspect';
                const draft = await inspect(run.mount, observed, signal, recoveryId);
                if (!isCurrent(run)) return;
                if (!draft) {
                    if (recoveryId) throw failed('office_recovery_not_found');
                    return;
                }
                const changed = draft.opened.revision !== observed.observedRevision || draft.opened.sha256 !== observed.observedSha256;
                recovery = { draft, changed, latest: null };

                step = 'read';
                const latest = await readLatest(binding, observed, signal);
                publish(run, { ...empty, recovery: { ...recovery, latest } });
            } catch (reason) {
                if (recoveryId || recovery) {
                    publish(run, { ...empty, recovery, error: { step, code: readActionErrorCodeV1(reason) ?? 'action_failed' } });
                }
            }
        })();
    }, [mount]);

    const runChoice = useEventCallback(async (choice: 'copy' | 'newest') => {
        const run = current.current;
        if (!run || !isCurrent(run) || run.busy || view?.run !== run || !view.presentation.recovery) return;
        const { recovery } = view.presentation;
        const { binding } = run.mount;
        const { signal } = run.controller;
        const { draft } = recovery;
        run.busy = true;
        if (view.presentation.error?.choiceFailure) publish(run, { ...view.presentation, error: null });
        let step: Step = 'stat';
        try {
            const needsCopy = choice === 'copy' && !run.copySaved;
            if (needsCopy || !run.dropped) {
                const observed = await observeLatest(binding, signal);
                if (needsCopy) {
                    let held = draft;
                    if (!run.dropped) {
                        step = 'inspect';
                        const exact = await inspect(run.mount, observed, signal, draft.id);
                        signal.throwIfAborted();
                        if (exact?.id !== draft.id) throw failed('office_recovery_not_found');
                        held = exact;
                    }

                    step = 'copy';
                    if (!binding.save) throw failed('unsupported');
                    const request = OpenableContentSaveRequestV1Schema.safeParse({
                        ref: binding.ref, expectedRevision: observed.stat.revision, base64: held.bytesBase64, as: 'copy',
                    });
                    if (!request.success) throw failed('invalid_openable_content_copy');
                    let artifactId: string | undefined;
                    const saved = await binding.save(request.data, { signal, onArtifactCopy: id => { artifactId = id; } });
                    if (saved.status !== 'saved') throw failed(('errorCode' in saved && saved.errorCode) || saved.status);
                    run.copySaved = true;
                    if (saved.name && run.mount.requester.isCurrent()) {
                        announceSavedCopy(run.mount.source, { name: saved.name, topFolder: saved.topFolder, artifactId }, run.mount.requester);
                    }
                }

                if (!run.dropped) {
                    signal.throwIfAborted();
                    step = 'discard';
                    await discard(run.mount, observed, draft.id, signal);
                    run.dropped = true;
                }
            }

            if (choice === 'newest') {
                signal.throwIfAborted();
                step = 'refresh';
                await readLatest(binding, await observeLatest(binding, signal), signal);
                await input.onRefresh();
            }
            publish(run, { ...empty, resolvedRecoveryId: draft.id });
        } catch (reason) {
            publish(run, { ...empty, recovery, error: {
                step, code: readActionErrorCodeV1(reason) ?? 'action_failed',
                choiceFailure: choice === 'copy' && !run.copySaved ? 'copyNotWritten' : 'choiceIncomplete',
            } });
        } finally {
            run.busy = false;
        }
    });
    const saveCopy = useEventCallback(() => runChoice('copy'));
    const useNewest = useEventCallback(() => runChoice('newest'));
    const presentation = view && view.run.mount === mount && isCurrent(view.run) ? view.presentation : empty;
    return { ...presentation, saveCopy, useNewest };
}
