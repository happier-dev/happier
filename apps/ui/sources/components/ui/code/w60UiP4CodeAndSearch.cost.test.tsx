import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { bindMonacoLanguageIntelligence } from './editor/surfaces/monacoLanguageIntelligence';
import { foldWorkflowOriginRuns, type WorkflowOriginRunMembership } from '@/components/sessions/transcript/turnGrouping/workflowTranscriptTurns';
import { useSessionTalkTargets } from '@/components/sessions/agentInput/routing/sessionTalkTargets';
import type { ChatListItem } from '@/components/sessions/chatListItems';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBinding: () => ({ binding: null, resolution: { kind: 'idle' } }),
}));
vi.mock('@/components/sessions/follow/useSessionFollowRules', () => ({
    useSessionFollowRules: () => ({ snapshot: null, refresh: () => Promise.resolve() }),
}));
vi.mock('@/utils/sessions/sessionDisplayTitle', () => ({
    useSessionDisplayTitles: () => [],
}));

describe('W60-UI-P4 Code, Editor, Workflow Folding & Composer Talk cost contracts', () => {
    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
    });

    it('decodes Monaco semantic tokens in O(N) without per-token legend indexOf scans', async () => {
        let capturedProvider: { provideDocumentRangeSemanticTokens: Function } | null = null;
        const monacoMock = {
            languages: {
                registerDocumentRangeSemanticTokensProvider: (_sel: unknown, provider: { provideDocumentRangeSemanticTokens: Function }) => {
                    capturedProvider = provider;
                    return { dispose() {} };
                },
            },
            editor: { registerEditorOpener: () => ({ dispose() {} }) },
        } as never;
        const modelMock = {
            uri: { toString: () => 'file:///test.ts' },
            getLanguageId: () => 'typescript',
            getVersionId: () => 1,
            getLineCount: () => 500,
            getLineMaxColumn: () => 80,
        };
        const editorMock = {
            getModel: () => modelMock,
            onDidChangeModelContent: () => ({ dispose() {} }),
            updateOptions: () => {},
            getVisibleRanges: () => [{ startLineNumber: 1, startColumn: 1, endLineNumber: 2000, endColumn: 100 }],
        } as never;

        const tokenCount = 1000;
        const rawData: number[] = [];
        for (let i = 0; i < tokenCount; i += 1) {
            rawData.push(i === 0 ? 0 : 1, 0, 5, i % 6, i % 10 === 0 ? 1 : 0);
        }
        const sourceLegendModifiers = ['declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification', 'documentation', 'defaultLibrary'];
        const sourceLegendTypes = ['variable', 'function', 'type', 'property', 'keyword', 'string'];

        const binding = bindMonacoLanguageIntelligence(monacoMock, editorMock, {
            getSnapshot: () => ({
                status: 'ready',
                capabilities: { semanticTokensRange: true },
            }) as never,
            subscribe: () => () => {},
            request: async () => ({
                status: 'ok',
                kind: 'semanticTokens',
                tokens: [{
                    legend: { tokenTypes: sourceLegendTypes, tokenModifiers: sourceLegendModifiers },
                    data: rawData,
                }],
            }) as never,
        });

        expect(capturedProvider).not.toBeNull();
        const indexOfSpy = vi.spyOn(Array.prototype, 'indexOf');
        const res = await capturedProvider!.provideDocumentRangeSemanticTokens(
            modelMock,
            { startLineNumber: 1, startColumn: 1, endLineNumber: 500, endColumn: 80 },
            { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
        );
        expect(res?.data?.length).toBe(tokenCount * 5);
        // Must NOT call Array.prototype.indexOf per token (was 11,000+ calls for 1,000 tokens!).
        expect(indexOfSpy.mock.calls.length).toBeLessThanOrEqual(50);
        binding.dispose();
    });

    it('folds workflow origin runs in O(N) without calling output.indexOf per draft', () => {
        const items: ChatListItem[] = [];
        const byMessageId = new Map<string, { runId: string; role: 'turn' }>();
        const turnCountByRunId = new Map<string, number>();
        for (let i = 0; i < 600; i += 1) {
            const id = `msg-${i}`;
            items.push({ kind: 'message', id, messageId: id, createdAt: i, seq: i });
            if (i % 6 === 0) {
                const runId = `run-${i}`;
                byMessageId.set(id, { runId, role: 'turn' });
                turnCountByRunId.set(runId, 1);
            }
        }
        const membership: WorkflowOriginRunMembership = {
            byMessageId,
            turnCountByRunId,
            zeroTurnRunIdsAfterMessageId: new Map(),
        };
        const indexOfSpy = vi.spyOn(Array.prototype, 'indexOf');
        const folded = foldWorkflowOriginRuns(items, membership);
        const indexOfCalls = indexOfSpy.mock.calls.length;
        indexOfSpy.mockRestore();
        expect(folded.length).toBe(600);
        expect(indexOfCalls).toBe(0);
    });

    it('skips JSON.stringify and JSON.parse in useSessionTalkTargets when closed (enabled=false)', async () => {
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const parseSpy = vi.spyOn(JSON, 'parse');
        const hook = await renderHook(
            (props: { sessionId: string; enabled: boolean }) => useSessionTalkTargets(props.sessionId, 'home-1', { enabled: props.enabled }),
            { initialProps: { sessionId: 's-1', enabled: false } },
        );
        await hook.rerender({ sessionId: 's-1', enabled: false });
        expect(stringifySpy).toHaveBeenCalledTimes(0);
        expect(parseSpy).toHaveBeenCalledTimes(0);
        await hook.unmount();
    });

    it('renders CodeLineRow sorted semantic tokens in O(T) without per-segment Array.prototype.find scans', async () => {
        const { CodeLineRow } = await import('./view/CodeLineRow');
        const longText = Array.from({ length: 60 }, (_, i) => `tok${String(i).padStart(2, '0')} `).join('');
        const semanticTokens = Array.from({ length: 60 }, (_, i) => ({
            start: i * 6,
            end: i * 6 + 5,
            role: (i % 2 === 0 ? 'keyword' : 'variable') as never,
        }));
        const codeLine = {
            id: 'l1',
            sourceIndex: 0,
            hunkIndex: null,
            kind: 'context' as const,
            oldLine: 1,
            newLine: 1,
            renderPrefixText: ' ',
            renderCodeText: longText,
            renderIsHeaderLine: false,
            selectable: true,
        };
        const findSpy = vi.spyOn(Array.prototype, 'find');
        const screen = await renderScreen(React.createElement(CodeLineRow, {
            line: codeLine,
            selected: false,
            semanticTokens,
        }));
        expect(findSpy).toHaveBeenCalledTimes(0);
        await screen.unmount();
    });
});
