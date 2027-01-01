import * as React from 'react';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { getDiffStats } from '@/components/ui/code/model/diff/calculateDiff';
import { readBotTemplateRole } from './botTemplateDraftActions';
import { readBotTemplateOpenRefusal } from './botTemplateOpenRefusal';
import { BOT_TEMPLATE_ACTION_IDS_V1, BotTemplateActionOutputSchemasV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readUiBotTemplateAuthorDraft } from '@/sync/ops/actions/botTemplateActionDeps';
import { createBotTemplateEditorBuffer, type BotTemplateEditorBuffer, type BotTemplateEditorSnapshot, type BotTemplateSave } from './botTemplateEditorBuffer';
import { subscribeBotTemplateArtifactChanges } from './botTemplateArtifactChanges';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const buffers = new Map<string, Promise<BotTemplateEditorBuffer>>();

export function useBotTemplateEditor(artifactId: string, serverId: string) {
    const execution = useMountedActionExecution(serverId);
    const { binding, resolution } = execution;
    const [attempt, retry] = React.useReducer(value => value + 1, 0);
    const key = binding ? JSON.stringify([binding.scope.serverId, binding.scope.accountId, artifactId]) : null;
    const [read, setRead] = React.useState<Readonly<{
        key: string;
        accountLifetime: ServerAccountScopeLifetime;
        buffer: BotTemplateEditorBuffer | null;
        failed: boolean;
        errorCode?: string;
        needsEncryption?: boolean;
    }> | null>(null);
    React.useEffect(() => binding && execution.ready
        ? subscribeBotTemplateArtifactChanges(binding, retry, artifactId) : undefined, [binding, execution.ready, artifactId]);
    React.useEffect(() => {
        if (!key || !binding || !execution.ready) return;
        let mounted = true;
        const accountLifetime = readServerAccountScopeOwnerLifetime(binding);
        let pending = buffers.get(key);
        const retained = Boolean(pending);
        if (!pending) {
            pending = (async () => {
                const opening = await readUiBotTemplateAuthorDraft({ serverId, artifactId, expectedAccountId: binding.scope.accountId, allowTeamView: true });
                return createBotTemplateEditorBuffer(opening);
            })();
            buffers.set(key, pending);
            accountLifetime.onRetire(() => { if (buffers.get(key) === pending) buffers.delete(key); });
            void pending.catch(() => { if (buffers.get(key) === pending) buffers.delete(key); });
        }
        void pending.then(async buffer => {
            if (retained && (buffer.getSnapshot().status === 'saved' || buffer.getSnapshot().team)) {
                const opening = await readUiBotTemplateAuthorDraft({ serverId, artifactId, expectedAccountId: binding.scope.accountId, allowTeamView: true });
                if (mounted && binding.isCurrent()) buffer.reconcile(opening);
            }
            if (mounted && binding.isCurrent()) setRead({ key, accountLifetime, buffer, failed: false });
        }).catch(error => {
            const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
            // A template created again at this address starts over at version 1: the deleted one's content is no baseline.
            if (code === 'artifact_not_found' && buffers.get(key) === pending) buffers.delete(key);
            if (mounted && binding.isCurrent()) setRead({ key, accountLifetime, buffer: null, failed: true, ...(typeof code === 'string' ? { errorCode: code,
                needsEncryption: readBotTemplateOpenRefusal({ ok: false, errorCode: code, error: code, details: Reflect.get(error, 'details') }) === 'plain_account' } : {}) });
        });
        return () => { mounted = false; };
    }, [key, binding, execution.ready, artifactId, serverId, attempt]);
    const currentRead = read?.key === key && read.accountLifetime.isCurrent() ? read : null;
    const accountLifetime = currentRead?.accountLifetime;
    const { execute: executeCurrent, executeCaptured } = execution;
    // The open Share sheet keeps the draft callback across sign-in renewal. Bind it
    // to the same Account lifetime that owns the draft buffer.
    const execute = React.useCallback<typeof executeCurrent>((...args) => accountLifetime
        ? executeCaptured(accountLifetime, ...args)
        : executeCurrent(...args), [accountLifetime, executeCaptured, executeCurrent]);
    const save = React.useCallback<BotTemplateSave>(async ({ draft, revision }, invocation) => {
        const actionId = BOT_TEMPLATE_ACTION_IDS_V1[0];
        const input = { sourceSessionRef: draft.sourceSessionRef, draftArtifactId: artifactId,
            expectedRevision: revision, content: draft.content, candidates: draft.candidates };
        const result = await (invocation ? invocation.execute(execution, actionId, input) : execute(actionId, input));
        if (!result.ok) return { ok: false, code: result.errorCode ?? result.error };
        const saved = BotTemplateActionOutputSchemasV1['template.draft'].safeParse(result.result);
        return saved.success ? { ok: true, revision: saved.data.revision } : { ok: false, code: 'invalid_action_output' };
    }, [artifactId, execute, execution]);
    return { buffer: currentRead?.buffer ?? null,
        // No read starts for a Home this App can't open.
        failed: currentRead?.failed ?? (resolution.kind !== 'bound' && resolution.kind !== 'resolving'),
        errorCode: currentRead?.errorCode, needsEncryption: currentRead?.needsEncryption === true, retry, save, execute, scope: binding?.scope ?? null };
}

/** Compare the portable draft with the original Role in the editor's addressed Account. */
export function useBotTemplateInstructionDifferences(buffer: BotTemplateEditorBuffer,
    execute: ReturnType<typeof useBotTemplateEditor>['execute'] | undefined, instructions: string): number {
    const roleId = useBotTemplateEditorValue(buffer, state => execute ? state.draft.candidates.roleSourceId : undefined);
    const [original, setOriginal] = React.useState<Readonly<{
        buffer: BotTemplateEditorBuffer; execute: typeof execute; roleId: string; instructions: string;
    }> | null>(null);
    React.useEffect(() => {
        if (!roleId || !execute) return;
        let current = true;
        void readBotTemplateRole(execute, roleId).then(result => {
            if (current && result.ok) {
                setOriginal({ buffer, execute, roleId, instructions: readRoleInlineInstructionsV1(result.role.instructions) });
            }
        }, () => {
            // The comparison is unavailable; the copied instructions are still editable.
        });
        return () => { current = false; };
    }, [buffer, execute, roleId]);
    const reference = original?.buffer === buffer && original.execute === execute && original.roleId === roleId
        ? original.instructions : undefined;
    return React.useMemo(() => {
        if (reference === undefined) return 0;
        const { additions, deletions } = getDiffStats(reference, instructions);
        return additions + deletions;
    }, [reference, instructions]);
}

/** Each field subscribes only to its own stable value; typing does not rerender the editor page. */
export function useBotTemplateEditorValue<T>(buffer: BotTemplateEditorBuffer, select: (state: BotTemplateEditorSnapshot) => T): T {
    const read = React.useCallback(() => select(buffer.getSnapshot()), [buffer, select]);
    return React.useSyncExternalStore(buffer.subscribe, read, read);
}
