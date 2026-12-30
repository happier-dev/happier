import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ActionDefinitionV1Schema, createActionExecutor, PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol';
import { renderSkillIndexV1 } from '@happier-dev/protocol/prompts/library/skills/skillIndexV1';
import { SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1 } from '@happier-dev/protocol/sessions/board/actionIds';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { resolveSessionNativeToolDescriptors } from '@/agent/tools/happierTools/resolveSessionNativeToolBridge';
import {
  HAPPIER_VISUAL_ACTION_GUIDANCE,
  HAPPIER_VISUAL_AUTHORING_GUIDANCE,
  HAPPIER_VISUAL_SUGGESTION_GUIDANCE,
} from '@/agent/tools/happierTools/runtime/visualActionPromptGuidance';
import { resolveEffectiveCodingPromptPlan } from './resolveEffectiveCodingPrompt';

const SAMPLE_SKILLS = [
  { skillId: 'happier', name: 'happier', digest: '', description: 'Use Happier from this session', disableModelInvocation: false, userInvocable: true },
  { skillId: 'deploy', name: 'deploy', digest: '', description: 'Prepare and publish deployments', disableModelInvocation: false, userInvocable: true },
  { skillId: 'workflows', name: 'workflows', digest: '', description: 'Create or edit user Workflows', disableModelInvocation: false, userInvocable: true },
] as const;

describe('shared system-prompt prefix stability & visual_actions lazy-loading', () => {
  it('places per-session skills.index sessionId strictly after shared static blocks so sibling sessions share a byte-identical prefix', async () => {
    const buildWorker = (sessionId: string) => resolveEffectiveCodingPromptPlan({
      toolDelivery: 'native_mcp',
      settings: {},
      profileId: null,
      agentId: 'claude',
      memoryRecallGuidanceEnabled: false,
      promptAssetBlocks: [{
        id: 'skills.index',
        scope: 'user_prompt',
        text: renderSkillIndexV1(SAMPLE_SKILLS, sessionId),
      }],
    });

    const workerA = await buildWorker('cmwerdtg9010imcn6cxch0001');
    const workerB = await buildWorker('cmwerdtg9010imcn6cxch0002');

    const scmIndexA = workerA.text.indexOf('scm.remote.push');
    const visualIndexA = workerA.text.indexOf('## Showing visuals');
    const sessionIdIndexA = workerA.text.indexOf('sessionId "cmwerdtg9010imcn6cxch0001"');
    const sessionIdIndexB = workerB.text.indexOf('sessionId "cmwerdtg9010imcn6cxch0002"');

    expect(scmIndexA).toBeGreaterThan(-1);
    expect(visualIndexA).toBeGreaterThan(-1);
    expect(sessionIdIndexA).toBeGreaterThan(scmIndexA);
    expect(sessionIdIndexA).toBeGreaterThan(visualIndexA);
    expect(sessionIdIndexA).toBe(sessionIdIndexB);

    const prefixA = workerA.text.slice(0, sessionIdIndexA);
    const prefixB = workerB.text.slice(0, sessionIdIndexB);
    const hashA = createHash('sha256').update(prefixA).digest('hex');
    const hashB = createHash('sha256').update(prefixB).digest('hex');

    expect(hashA).toBe(hashB);
    expect(prefixA.length).toBeGreaterThan(1500);
    expect(prefixA).toContain('scm.remote.push');
    expect(prefixA).toContain('## Showing visuals');
  });

  it('keeps the ordinary first-turn prompt and tool schemas stable and defers visual authoring to discovery', async () => {
    const plan = await resolveEffectiveCodingPromptPlan({
      toolDelivery: 'native_mcp', settings: {}, profileId: null, agentId: 'claude', memoryRecallGuidanceEnabled: false,
    });
    const tools = resolveSessionNativeToolDescriptors({
      accountSettings: {}, sessionId: 'ordinary-session', sessionMachineId: 'machine-1',
      memoryRecallGuidanceEnabled: false, sessionMemoryEnabled: false, isServerFeatureEnabled: () => true,
    });
    expect(tools.map((tool) => tool.name)).not.toContain(SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1['session.board.item.upsert']);
    const advertisedTools = JSON.stringify(tools);
    expect(advertisedTools).not.toContain('countedGroups');
    expect(advertisedTools).not.toContain('happier-toggle');
    expect(advertisedTools).not.toContain('agent_html_network_off');

    // Action descriptions evolve with their Actions. Snapshot the names and complete input schemas.
    const toolSchemas = tools.map(({ description: _description, ...tool }) => tool);
    const bytes = (value: string) => ({ length: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') });
    expect({ firstTurn: bytes(plan.text), toolSchemas: bytes(JSON.stringify(toolSchemas)) }).toMatchInlineSnapshot(`
      {
        "firstTurn": {
          "length": 4523,
          "sha256": "730071921b6ad0774544f0a82ef354b6c9a11b18bc54b579d9e2f4085ffa07ad",
        },
        "toolSchemas": {
          "length": 2368,
          "sha256": "cd94d67b1aec24e0d96f047c0c65731836aeb14b6476a81c7c803c4c0a30e3e0",
        },
      }
    `);
  });

  it('lazy-loads visual_actions so simple Turn-1 prompts carry only a compact pointer while action_spec_get delivers the full visual guidance on demand', async () => {
    const defaultPlan = await resolveEffectiveCodingPromptPlan({
      toolDelivery: 'native_mcp',
      settings: {},
      profileId: null,
      agentId: 'claude',
      memoryRecallGuidanceEnabled: false,
    });
    const visualSection = defaultPlan.text.match(/(?:^|\n)(## Showing visuals\n[\s\S]*?)(?=\n## |$)/)?.[1] ?? '';
    expect(visualSection).toContain('session.board.item.upsert');
    expect(visualSection).toContain('action_spec_get');
    expect(visualSection).toContain(HAPPIER_VISUAL_SUGGESTION_GUIDANCE);
    // An Agent that sorted 40 questions only looks the form up when the first turn names it.
    expect(visualSection).toContain('counted groups');
    expect(visualSection).not.toContain('happier-toggle');
    expect(visualSection).not.toContain('agent_html_network_off');
    expect(visualSection).not.toContain('--happier-series-1');
    expect(visualSection.length).toBeLessThanOrEqual(600);

    const suggestionsOffPlan = await resolveEffectiveCodingPromptPlan({
      toolDelivery: 'native_mcp',
      settings: { codingPromptBehaviorV1: { visualSuggestions: false } },
      profileId: null,
      agentId: 'claude',
      memoryRecallGuidanceEnabled: false,
    });
    const offSection = suggestionsOffPlan.text.match(/(?:^|\n)(## Showing visuals\n[\s\S]*?)(?=\n## |$)/)?.[1] ?? '';
    expect(offSection).toContain('session.board.item.upsert');
    expect(offSection).toContain('action_spec_get');
    expect(offSection).not.toContain(HAPPIER_VISUAL_SUGGESTION_GUIDANCE);
    expect(offSection.length).toBeLessThanOrEqual(400);

    // On-demand delivery through action_spec_get preserves 100% of authoring & network-policy rules
    // while keeping the response strictly valid under the Action discovery schema.
    const executor = createActionExecutor(createUnavailableActionTransportDeps());
    const bridge = createActionToolExecutorBridge({ surface: 'agent', executor });
    const fetched = await dispatchBuiltInHappierTool({
      toolName: 'action_spec_get',
      args: { id: 'session.board.item.upsert' },
      sessionId: 'visual-demand-session',
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName: bridge.executeActionByToolName,
      },
    });

    expect(fetched.ok).toBe(true);
    if (!fetched.ok) throw new Error(JSON.stringify(fetched));
    const parsedOutput = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(fetched.result);
    const definition = ActionDefinitionV1Schema.parse(parsedOutput.actionSpec);
    expect(definition.description).toContain(HAPPIER_VISUAL_AUTHORING_GUIDANCE);
    expect(definition.description).toContain('`countedGroups`');
    expect(definition.examples?.sdk?.codeExample).toContain('"kind": "countedGroups"');
    expect(definition.description).toContain(HAPPIER_VISUAL_ACTION_GUIDANCE);
    expect(definition.description).toContain('happier-toggle');
    expect(definition.description).toContain('agent_html_network_off');
    expect(definition.description).toContain('expectedLayoutRevision');
  });
});
