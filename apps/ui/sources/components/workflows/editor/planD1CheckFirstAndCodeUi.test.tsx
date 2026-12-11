import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { buildCheckFirstSugarBlocks } from './checkFirstSugar';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import {
    extractUiCodeStepToolReferences,
    formatCodeStepPlacementDisclosure,
} from './stepIo/WorkflowStepIoCodeTab';
import { formatQuietSkippedRunRowSubtitle } from '../run/workflowRunDetailPresentation';
import { isWorkflowSandboxSessionPlacement } from '@/sync/domains/workflows/workflowProjectTarget';
import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { projectWorkflowStepRowPresentation } from './workflowActionRowPresentation';

describe('PLAN-D1 U3 UI (Check first sugar, Code step overlay helpers, Quiet run history)', () => {
    it('renders the Check first condition on the draft canvas before Save', () => {
        const blocks = buildCheckFirstSugarBlocks(new Set());
        expect(blocks.map((b) => b.kind)).toEqual(['code', 'if']);
        const definition: WorkflowDefinitionV1 = {
            version: 1,
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            inputs: [],
            blocks,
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
            blocks: buildCheckFirstSugarBlocks(new Set()),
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

    it('discloses Code step placement and compute honestly without claiming free', () => {
        const machineText = formatCodeStepPlacementDisclosure({ placement: 'machine', machineLabel: 'dev-box' });
        expect(machineText).toContain('Runs on dev-box');
        expect(machineText.toLowerCase()).not.toContain('free');

        const sandboxText = formatCodeStepPlacementDisclosure({ placement: 'sandbox' });
        expect(sandboxText).toContain('Uses sandbox compute');
        expect(sandboxText.toLowerCase()).not.toContain('free');
    });

    it('formats quiet outcomes from the settled reason and the recorded summary', () => {
        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'no_work',
            skippedSummary: 'All checks are healthy',
        })).toBe('All checks are healthy');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'unchanged',
        })).toBe('Unchanged since last run');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'overlap_coalesced',
        })).toBe('Coalesced while previous run was active');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'stale',
        })).toBe('Already answered');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'abstain',
        })).toBe('Abstained · left open for you');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'source_unavailable',
        })).toBe('Source unavailable · check connection');
    });

    it('derives honest sandbox vs machine placement from canonical workflow sessionPlacement (D1-C06)', () => {
        expect(isWorkflowSandboxSessionPlacement(undefined)).toBe(false);
        expect(isWorkflowSandboxSessionPlacement({ kind: 'in_place' })).toBe(false);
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
