import { describe, expect, it, onTestFinished } from 'vitest';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { buildCheckFirstSugar } from './checkFirstSugar';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { extractUiCodeStepToolReferences } from './stepIo/WorkflowStepIoCodeTab';
import { formatQuietSkippedRunRowSubtitle } from '../run/workflowRunDetailPresentation';
import { isWorkflowSandboxSessionPlacement } from '@/sync/domains/workflows/workflowProjectTarget';
import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { projectWorkflowStepRowPresentation } from './workflowActionRowPresentation';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';

describe('PLAN-D1 U3 UI (Check first sugar, Code step overlay helpers, Quiet run history)', () => {
    it('requires a fingerprint and summary from the generated Check output', () => {
        const check = buildCheckFirstSugar(new Set()).blocks[0];
        if (check?.kind !== 'code' || check.output?.kind !== 'json') throw new Error('Expected the generated Code output');
        expect(check.output.schema.required).toEqual(expect.arrayContaining(['outcome', 'fingerprint', 'summary']));
    });

    it('derives the generated Check sample outcome and fingerprint from the observed findings', () => {
        const check = buildCheckFirstSugar(new Set()).blocks[0];
        if (check?.kind !== 'code') throw new Error('Expected the generated Code');
        // Execute the authored JavaScript, the same external input boundary as a configured Code step.
        const unconfigured = new Function('input', check.code);
        expect(() => unconfigured([])).toThrow();
        const configured = check.code.replace('const findings = null;', 'const findings = input;');
        const run = new Function('input', configured);
        const first = run([{ id: 'issue-1', revision: 'a' }]);
        const repeated = run([{ id: 'issue-1', revision: 'a' }]);
        const changed = run([{ id: 'issue-1', revision: 'b' }]);
        // A source that lists the same facts in another order has nothing new; another order of findings has.
        const reordered = run([{ revision: 'a', id: 'issue-1', owner: { team: 't', name: 'n' } }]);
        const nested = run([{ id: 'issue-1', owner: { name: 'n', team: 't' }, revision: 'a' }]);
        expect(reordered.fingerprint).toBe(nested.fingerprint);
        expect(run([1, 2]).fingerprint).not.toBe(run([2, 1]).fingerprint);
        const clear = run([]);
        expect(first.outcome).toBe('continue');
        expect(first.fingerprint).toBe(repeated.fingerprint);
        expect(first.fingerprint).not.toBe(changed.fingerprint);
        expect(clear.outcome).toBe('no_work');
        expect(clear.fingerprint).not.toBe(first.fingerprint);
    });

    it('renders the Check first condition on the draft canvas before Save', () => {
        const { blocks, observationFingerprint } = buildCheckFirstSugar(new Set());
        expect(blocks.map((b) => b.kind)).toEqual(['code', 'if']);
        const definition: WorkflowDefinitionV1 = {
            version: 1,
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            inputs: [],
            blocks,
            observationFingerprint,
        };
        const canvas = projectWorkflowFlow(definition);
        expect(canvas.nodesById.get('if-work-1')?.labelDetail).toMatch(/Check for work.*no work/);
        const validation = validateWorkflowDefinition(definition);
        expect(validation.valid).toBe(true);
        expect(validation.issues).toEqual([]);
    });

    it('reads the generated Agent input as the whole Check result in the draft List', () => {
        const draft = createWorkflowEditorDraft({
            draftId: 'check-first',
            blocks: buildCheckFirstSugar(new Set()).blocks,
        });
        const condition = draft.blocks[1];
        const agent = condition?.kind === 'if' ? condition.otherwise?.[0] : undefined;
        if (agent?.kind !== 'step') throw new Error('Check first must include an Agent branch');

        const row = projectWorkflowStepRowPresentation(draft, agent, validateWorkflowEditorDraft(draft));

        expect(row.trailingReferenceLabels.map(({ label }) => label)).toEqual([
            expect.stringMatching(/Check for work.*result|result.*Check for work/iu),
        ]);
    });

    it('extracts visibility-only happier.* and mcp.* tool references while ignoring comments', () => {
        const code = `
            // happier.ignored.action()
            /* mcp.ignored.tool() */
            const url = "https://example.com"; const runs = await happier["workflows.run.list"]({ limit: 5 });
            const issue = await mcp["sentry"].get_issue({ id: "123" });
            await tools.call({ source: "happier", tool: "session.status.get" });
            return { outcome: "continue", runs, issue };
        `;
        const detected = extractUiCodeStepToolReferences(code);
        expect(detected.happierActions).toEqual(['workflows.run.list', 'session.status.get']);
        expect(detected.mcpTools).toEqual(['mcp.sentry.get_issue']);
        expect(detected.all).toEqual(['workflows.run.list', 'session.status.get', 'mcp.sentry.get_issue']);
    });

    it('reports a dynamic use even when the tool name is unavailable in the draft', () => {
        expect(extractUiCodeStepToolReferences('return await tools.call(input);')).toMatchObject({
            all: [], hasDynamicCalls: true,
        });
    });

    it('formats quiet outcomes from the settled reason and the recorded summary', () => {
        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'no_work',
            skippedSummary: 'All checks are healthy',
        })).toBe('All checks are healthy');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'unchanged',
        })).toBe(t('workflows.triggers.row.skippedUnchanged'));

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'overlap_coalesced',
        })).toBe(t('workflows.triggers.row.skippedForOpenRun'));

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'stale',
        })).toBe(t('workflows.triggers.row.skippedStale'));

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'abstain',
        })).toBe(t('workflows.triggers.row.skippedAbstained'));

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'source_unavailable',
        })).toBe(t('workflows.triggers.row.skippedSourceUnavailable'));
    });

    it('names a quiet outcome in the language a person reads', async () => {
        const previous = getPreferredLanguage();
        await preloadTranslations('de');
        setPreferredLanguageFromSettings('de');
        onTestFinished(() => setPreferredLanguageFromSettings(previous ?? 'en'));
        expect(formatQuietSkippedRunRowSubtitle({ skippedReason: 'unchanged' })).toBe('Unverändert seit dem letzten Lauf');
        expect(formatQuietSkippedRunRowSubtitle({ skippedReason: 'no_work' })).toBe('Nichts zu tun');
    });

    it('derives honest sandbox vs machine placement from canonical workflow sessionPlacement (D1-C06)', () => {
        expect(isWorkflowSandboxSessionPlacement(undefined)).toBe(false);
        expect(isWorkflowSandboxSessionPlacement({
            kind: 'in_place',
            workspace: {
                v: 2, kind: 'managed', serverId: 'srv-1', workspaceId: 'workspace-1',
                managedId: 'managed-1', controller: { machineId: 'm-1', installationId: 'installation-1' },
                rootPath: '/project',
            },
        })).toBe(true);
        expect(isWorkflowSandboxSessionPlacement({
            kind: 'machine',
            target: { serverId: 'srv-1', machineId: 'm-1' },
        })).toBe(false);
        expect(isWorkflowSandboxSessionPlacement({
            kind: 'preset',
            homeId: 'srv-1',
            presetId: 'preset-dev',
        })).toBe(true);
        expect(isWorkflowSandboxSessionPlacement({
            kind: 'machine',
            target: { serverId: 'srv-1', machineId: 'm-1' },
            configuredSandbox: {
                kind: 'sandbox',
                configuredSandboxId: 'dev',
                lifecycle: 'shared-kept',
                provisioner: { pluginId: 'example.sandbox', localId: 'local' },
                presetId: 'dev',
            },
        })).toBe(true);
    });
});
