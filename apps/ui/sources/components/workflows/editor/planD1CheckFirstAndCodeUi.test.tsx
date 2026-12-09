import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { buildCheckFirstSugarBlocks } from './checkFirstSugar';
import {
    extractUiCodeStepToolReferences,
    formatCodeStepPlacementDisclosure,
} from './stepIo/WorkflowStepIoCodeTab';
import { formatQuietSkippedRunRowSubtitle } from '../run/workflowRunDetailPresentation';

describe('PLAN-D1 U3 UI (Check first sugar, Code step overlay helpers, Quiet run history)', () => {
    it('compiles Check first sugar into ordinary Code -> If -> Finish(no_work) / Agent blocks that validate cleanly', () => {
        const blocks = buildCheckFirstSugarBlocks(new Set());
        expect(blocks.map((b) => b.kind)).toEqual(['code', 'if']);
        const validation = validateWorkflowDefinition({
            version: 1,
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            inputs: [],
            blocks,
        });
        expect(validation.valid).toBe(true);
        expect(validation.issues).toEqual([]);
    });

    it('extracts visibility-only happier.* and mcp.* tool references while ignoring comments', () => {
        const code = `
            // happier.ignored.action()
            /* mcp.ignored.tool() */
            const runs = await happier.workflows.run.list({ limit: 5 });
            const issue = await mcp.sentry.get_issue({ id: "123" });
            return { outcome: "continue", runs, issue };
        `;
        const detected = extractUiCodeStepToolReferences(code);
        expect(detected.happierActions).toEqual(['workflows.run.list']);
        expect(detected.mcpTools).toEqual(['mcp.sentry.get_issue']);
        expect(detected.all).toEqual(['workflows.run.list', 'mcp.sentry.get_issue']);
    });

    it('discloses Code step placement and compute honestly without claiming free', () => {
        const machineText = formatCodeStepPlacementDisclosure({ placement: 'machine', machineLabel: 'dev-box' });
        expect(machineText).toContain('Runs on dev-box');
        expect(machineText.toLowerCase()).not.toContain('free');

        const sandboxText = formatCodeStepPlacementDisclosure({ placement: 'sandbox' });
        expect(sandboxText).toContain('Uses sandbox compute');
        expect(sandboxText.toLowerCase()).not.toContain('free');
    });

    it('formats calm quiet skipped run history rows with honest placement and 0 agent turns', () => {
        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'no_work',
            machineLabel: 'mac-studio',
        })).toBe('Nothing to do · 0 agent turns · runs on mac-studio');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'no_work',
            usesSandbox: true,
        })).toBe('Nothing to do · 0 agent turns · uses sandbox compute');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'unchanged',
            machineLabel: 'dev-box',
        })).toBe('Unchanged since last run · 0 agent turns · runs on dev-box');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'overlap_coalesced',
        })).toBe('Coalesced while previous run was active · 0 agent turns');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'stale',
        })).toBe('Stale request · 0 agent turns');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'abstain',
        })).toBe('Abstained · left open for you · 0 agent turns');

        expect(formatQuietSkippedRunRowSubtitle({
            skippedReason: 'source_unavailable',
        })).toBe('Source unavailable · check connection');
    });
});
