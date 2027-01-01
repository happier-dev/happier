import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1, type ProjectContextIntentV1 } from '@happier-dev/protocol/projects/projectContextV1';
import { readPromptDocInLibrary, type PromptLibraryArtifactStore } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import * as React from 'react';

import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createPromptDoc, updatePromptDoc } from '@/sync/ops/promptLibrary/promptDocs';
import type { MountedAuthoringActionExecute } from '@/sync/ops/actions/sessionAuthoringActions';
import { withUiPromptLibraryArtifactStore } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';

type Layer = 'shared' | 'personal';
type Refusal = Readonly<{ kind: 'refused'; errorCode: string }>;
export type ProjectReviewInstructionSaveResult = Readonly<{ kind: 'saved' }> | Refusal;
export type ProjectReviewInstructions = Readonly<{ layer: Layer; scopeKey: string }> & (
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'refused'; refusal: Refusal }>
    | Readonly<{ status: 'ready'; append: (line: string) => Promise<ProjectReviewInstructionSaveResult> }>
);

type Existing = Readonly<{ kind: 'existing'; artifactId: string }>;

export function findProjectReviewInstruction(entries: readonly PromptStackEntryV1[], scope: ServerAccountScope): Existing | Refusal | null {
    const entry = entries.find(item => item.id === REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1);
    if (!entry) return null;
    if (entry.enabled === false) return projectReviewInstructionRefusal('review_instructions_off');
    const { ref } = entry;
    if (ref.kind !== 'doc' || (ref.serverId && !areServerProfileIdentifiersEquivalent(ref.serverId, scope.serverId))) {
        return projectReviewInstructionRefusal('review_instructions_artifact_reference_unavailable');
    }
    return { kind: 'existing', artifactId: ref.artifactId };
}

export type ProjectReviewInstructionTarget = Readonly<{ layer: Layer; scope: ServerAccountScope }> & (
    | Existing
    | Readonly<{ kind: 'create'; owner?: ArtifactOwnerV1;
        attach: (entry: Extract<ProjectContextIntentV1, { kind: 'attach' }>['entry'],
            account: LazyActionAccountContext) => Promise<ProjectReviewInstructionSaveResult> }>
    | Refusal
);

type PendingAttachment = Readonly<{ artifactId: string; firstLine?: string }>;
type AttachmentAttempt = { key: string; pending: PendingAttachment | null };

const saved = { kind: 'saved' } as const;

export function projectReviewInstructionRefusal(errorCode: string): Refusal {
    return { kind: 'refused', errorCode };
}

function readRefusal(error: unknown): Refusal {
    return projectReviewInstructionRefusal(readActionErrorCodeV1(error) ?? 'review_instructions_unavailable');
}

async function readEditableDoc(store: PromptLibraryArtifactStore, artifactId: string, signal?: AbortSignal) {
    const artifact = await store.read(artifactId, signal ? { signal } : undefined);
    // The opened Artifact supplies both the actual edit access and the text and revision it protects.
    if (artifact && !readArtifactAccessCapabilities(artifact).canEdit) {
        return projectReviewInstructionRefusal('artifact_access_forbidden');
    }
    const doc = await readPromptDocInLibrary({ artifactId, signal, store: { read: async () => artifact } });
    return doc.ok ? doc : projectReviewInstructionRefusal(doc.errorCode);
}

function mergeInstruction(markdown: string, line: string, previousFirstLine?: string): { markdown: string; firstLine?: string } {
    const first = previousFirstLine === undefined ? null : /^([^\r\n]*)(\r\n?|\n|$)/.exec(markdown);
    if (first && first[1] === previousFirstLine) {
        const rest = markdown.slice(first[0].length);
        if (rest.split(/\r\n?|\n/).some(existing => existing.trim() === line)) return { markdown: rest };
        return { markdown: line + first[2] + rest, firstLine: line };
    }
    if (markdown.split(/\r\n?|\n/).some(existing => existing.trim() === line)) return { markdown };
    const separator = !markdown || /[\r\n]$/.test(markdown) ? '' : markdown.includes('\r\n') ? '\r\n' : '\n';
    return { markdown: markdown + separator + line };
}

async function appendInstruction(
    target: Exclude<ProjectReviewInstructionTarget, Refusal>,
    draft: string,
    attempt: AttachmentAttempt | null,
): Promise<ProjectReviewInstructionSaveResult> {
    const line = draft.trim();
    if (!line || /[\r\n]/.test(line)) return projectReviewInstructionRefusal('review_instructions_invalid_sentence');

    const options = { serverId: target.scope.serverId, expectedAccountId: target.scope.accountId };
    try {
        return await withUiPromptLibraryArtifactStore(async (store, account) => {
            const executeAction: MountedAuthoringActionExecute = async (actionId, request) => {
                const { executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
                return executeDefaultActionInCapturedAccount(account, actionId, request, {
                    ...options, surface: 'ui', authority: 'present_user',
                });
            };
            const writeInstruction = async (artifactId: string, previousFirstLine?: string) => {
                const write = async () => {
                    const doc = await readEditableDoc(store, artifactId);
                    if ('kind' in doc) return doc;
                    const next = mergeInstruction(doc.markdown, line, previousFirstLine);
                    if (next.markdown !== doc.markdown) {
                        await updatePromptDoc({
                            ...options, executeAction, artifactId, title: doc.title, markdown: next.markdown, expectedRevision: doc.revision,
                        });
                    }
                    return next;
                };
                try {
                    return await write();
                } catch (error) {
                    if (readActionErrorCodeV1(error) !== 'version_mismatch') throw error;
                    return await write();
                }
            };
            if (target.kind === 'existing') {
                const result = await writeInstruction(target.artifactId);
                return 'kind' in result ? result : saved;
            }

            const pending = attempt?.pending;
            let document: PendingAttachment;
            if (pending) {
                const result = await writeInstruction(pending.artifactId, pending.firstLine);
                if ('kind' in result) return result;
                document = { artifactId: pending.artifactId, firstLine: result.firstLine };
            } else {
                const artifactId = await createPromptDoc({
                    ...options, executeAction, ...(target.owner ? { owner: target.owner } : {}), title: 'Review instructions', markdown: line,
                });
                document = { artifactId, firstLine: line };
            }

            if (attempt) attempt.pending = document;
            account.assertCurrent();
            const result = await target.attach({
                id: REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1, ref: { artifactId: document.artifactId, kind: 'doc' },
                enabled: true, placement: 'system_append',
            }, account);
            if (attempt && result.kind === 'saved') attempt.pending = null;
            return result;
        }, options);
    } catch (error) {
        return readRefusal(error);
    }
}

export function useProjectReviewInstructions(
    target: ProjectReviewInstructionTarget | null,
    retryKey: string | null,
): ProjectReviewInstructions | null {
    const attempt = React.useRef<AttachmentAttempt | null>(null);
    React.useEffect(() => {
        attempt.current = retryKey ? { key: retryKey, pending: null } : null;
        return () => { attempt.current = null; };
    }, [retryKey]);
    const [opened, setOpened] = React.useState<{ target: ProjectReviewInstructionTarget; refusal: Refusal | null } | null>(null);
    React.useEffect(() => {
        // A winning or disabled entry supersedes the first unattached document.
        if (target && target.kind !== 'create' && attempt.current) attempt.current.pending = null;
        if (target?.kind !== 'existing') return;
        const abort = new AbortController();
        const options = { serverId: target.scope.serverId, expectedAccountId: target.scope.accountId, signal: abort.signal };
        void withUiPromptLibraryArtifactStore(store => readEditableDoc(store, target.artifactId, abort.signal), options)
            .then(doc => 'kind' in doc ? doc : null, readRefusal)
            .then(refusal => {
                if (!abort.signal.aborted) setOpened({ target, refusal });
            });
        return () => abort.abort();
    }, [target]);
    return React.useMemo((): ProjectReviewInstructions | null => {
        if (!target) return null;
        const identity = { layer: target.layer, scopeKey: serverAccountScopeKeySuffix(target.scope) };
        if (target.kind === 'refused') {
            return { ...identity, status: 'refused', refusal: projectReviewInstructionRefusal(target.errorCode) };
        }
        if (target.kind === 'existing') {
            if (opened?.target !== target) return { ...identity, status: 'loading' };
            if (opened.refusal) return { ...identity, status: 'refused', refusal: opened.refusal };
        }
        return { ...identity, status: 'ready', append: (line: string) =>
            appendInstruction(target, line, attempt.current?.key === retryKey ? attempt.current : null) };
    }, [opened, retryKey, target]);
}
