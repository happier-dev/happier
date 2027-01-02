import { useEffect, useMemo, useRef, useState } from 'react';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
    OpenableContentSaveRequestV1Schema,
    readArtifactOpenableContentBodyVersion,
    type OpenableContentBodyV1,
    type OpenableContentSaveResultV1,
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
import { decodeBase64 } from '@/encryption/base64';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { classifyTransferFailure } from '@/sync/domains/transfers/runtime/transferRuntime';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { announceSavedCopy } from './announceSavedCopy';
import type { ConnectedEditorChoiceFailure } from './connectedEditorView';

type Source = OfficeEditorOpenInput['source'];
type Binding = PluginSurfaceOpenableContentBinding;
type Step = 'stat' | 'inspect' | 'read' | 'save' | 'copy' | 'discard' | 'refresh';
type RecoveryError = Readonly<{ step: Step; code: string; choiceFailure?: ConnectedEditorChoiceFailure; refusal?: string }>;

type Recovery = Readonly<{
    draft: ConnectedOfficeRecovery;
    /** Something else was saved meanwhile; otherwise the file is still the one that was opened. */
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

/** The code of a save that was certainly refused; an answer that leaves the outcome open names none. */
function readRefusal(answer: OpenableContentSaveResultV1): string | undefined {
    if (answer.status !== 'refused' || !answer.errorCode) return undefined;
    const reason = classifyTransferFailure({ errorCode: answer.errorCode });
    return reason === 'unconfirmed' || reason === 'carrierInterrupted' || reason === 'unreachable' ? undefined : answer.errorCode;
}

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

/** Where the file stands against the held version, by its bytes alone: a lost answer says nothing about the save. */
function readStanding(draft: ConnectedOfficeRecovery, observedSha256: string): 'saved' | 'original' | 'changed' {
    if (observedSha256 === hashArtifactBinaryContent(decodeBase64(draft.bytesBase64))) return 'saved';
    return observedSha256 === draft.opened.sha256 ? 'original' : 'changed';
}

/** The same file in the edition just looked at; a Project file's place names none. */
const sourceAt = (source: Source, revision: string): Source => source.kind === 'artifact' ? { ...source, revision } : source;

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
        input: { source: sourceAt(mount.source, observedRevision), observedRevision, observedSha256, recovery: id ? { id } : {} },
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
        input: { source: sourceAt(mount.source, observedRevision), observedRevision, observedSha256, discardRecovery: { id } },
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
    const edition = input.source?.kind === 'artifact' ? input.source.revision : null;
    const sourceKey = input.source && JSON.stringify(sourceAt(input.source, ''));
    // The same file in a new object, or in the edition this page just saved, is no other file.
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

    /** The held version is in the file: it is put away, and a later opening asks again only if that failed. */
    const settle = useEventCallback(async (run: Run, observed: Awaited<ReturnType<typeof observeLatest>>, id: string, showsFile: boolean) => {
        run.dropped = true;
        await discard(run.mount, observed, id, run.controller.signal).catch(() => {});
        if (!isCurrent(run)) return;
        if (showsFile) await input.onRefresh();
        publish(run, { ...empty, resolvedRecoveryId: id });
    });

    useEffect(() => {
        const run = current.current;
        // An answer under way looks for itself; a version already put away isn't looked for again.
        if (!run || run.mount !== mount || run.busy || run.dropped) return;
        let superseded = false;
        const isAsked = () => isCurrent(run) && !superseded && !run.busy && !run.dropped;
        const { binding, recoveryId } = run.mount;
        const { signal } = run.controller;
        void (async () => {
            let step: Step = 'stat';
            let recovery: Recovery | null = null;
            try {
                const observed = await observeLatest(binding, signal);
                step = 'inspect';
                const draft = await inspect(run.mount, observed, signal, recoveryId);
                if (!isAsked()) return;
                if (!draft) {
                    if (recoveryId) throw failed('office_recovery_not_found');
                    setView(previous => previous?.run === run ? null : previous);
                    return;
                }
                const standing = readStanding(draft, observed.observedSha256);
                if (standing === 'saved') {
                    // Only the page whose own save it was has to follow it; any other one opened the saved file.
                    await settle(run, observed, draft.id, recoveryId !== undefined);
                    return;
                }
                recovery = { draft, changed: standing === 'changed', latest: null };

                step = 'read';
                const latest = await readLatest(binding, observed, signal);
                if (isAsked()) publish(run, { ...empty, recovery: { ...recovery, latest } });
            } catch (reason) {
                if (isAsked() && (recoveryId || recovery)) {
                    publish(run, { ...empty, recovery, error: { step, code: readActionErrorCodeV1(reason) ?? 'action_failed' } });
                }
            }
        })();
        return () => { superseded = true; };
    }, [mount, edition, settle]);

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
        let refusal: string | undefined;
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
                    refusal = readRefusal(saved);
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
                choiceFailure: choice === 'copy' && !run.copySaved ? 'copyNotWritten' : 'choiceIncomplete', refusal,
            } });
        } finally {
            run.busy = false;
        }
    });
    /** Saves the held version once, as it was meant to be; what then stands in the file decides, not the answer. */
    const applyAgain = useEventCallback(async () => {
        const run = current.current;
        if (!run || !isCurrent(run) || run.busy || run.dropped || view?.run !== run) return;
        const { recovery } = view.presentation;
        if (!recovery || recovery.changed) return;
        const { binding } = run.mount;
        const { signal } = run.controller;
        const { draft } = recovery;
        run.busy = true;
        if (view.presentation.error?.choiceFailure) publish(run, { ...view.presentation, error: null });
        let step: Step = 'stat';
        let found = recovery;
        let refusal: string | undefined;
        try {
            let observed = await observeLatest(binding, signal);
            let standing = readStanding(draft, observed.observedSha256);
            if (standing === 'original') {
                step = 'inspect';
                const held = await inspect(run.mount, observed, signal, draft.id);
                signal.throwIfAborted();
                if (held?.id !== draft.id) throw failed('office_recovery_not_found');

                step = 'save';
                if (!binding.save) throw failed('unsupported');
                const request = OpenableContentSaveRequestV1Schema.safeParse({
                    ref: binding.ref, expectedRevision: observed.stat.revision, base64: held.bytesBase64, as: 'replace',
                });
                if (!request.success) throw failed('invalid_openable_content_save');
                const answer = await binding.save(request.data, { signal });
                signal.throwIfAborted();
                refusal = readRefusal(answer);
                observed = await observeLatest(binding, signal);
                standing = answer.status === 'saved' ? 'saved' : readStanding(draft, observed.observedSha256);
            }
            if (standing === 'saved') {
                await settle(run, observed, draft.id, true);
                return;
            }
            if (standing === 'original') throw failed(refusal ?? 'action_failed');
            step = 'read';
            found = { draft, changed: true, latest: null };
            found = { ...found, latest: await readLatest(binding, observed, signal) };
            await input.onRefresh();
            publish(run, { ...empty, recovery: found });
        } catch (reason) {
            publish(run, { ...empty, recovery: found, error: {
                step, code: readActionErrorCodeV1(reason) ?? 'action_failed', choiceFailure: 'choiceIncomplete', refusal,
            } });
        } finally {
            run.busy = false;
        }
    });
    const saveCopy = useEventCallback(() => runChoice('copy'));
    const useNewest = useEventCallback(() => runChoice('newest'));
    const presentation = view && view.run.mount === mount && isCurrent(view.run) ? view.presentation : empty;
    return { ...presentation, applyAgain, saveCopy, useNewest };
}
