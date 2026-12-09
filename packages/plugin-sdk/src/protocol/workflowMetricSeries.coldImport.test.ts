import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 as canonicalActionId } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowMetricSeriesResultV1ProtocolSchema as canonicalSchema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';

import {
  WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1,
  WorkflowMetricSeriesResultV1ProtocolSchema,
} from './workflowMetricSeries.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const ENTRY_URL = new URL('./workflowMetricSeries.ts', import.meta.url).href;

describe('workflowMetricSeries cold-import cost contract', () => {
  it('re-exports from the narrow workflowMetricSeriesV1 leaf without loading the workflows barrel or actionSpecs', () => {
    const code = [
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ resolve(specifier, context, nextResolve) { const res = nextResolve(specifier, context); if (res.url?.startsWith("file://")) loaded.push(res.url); return res; } });',
      `const mod = await import(${JSON.stringify(ENTRY_URL)});`,
      'console.log(JSON.stringify({',
      '  exports: Object.keys(mod).sort(),',
      '  loadedWorkflowsBarrel: loaded.some(u => u.endsWith("/workflows/index.ts") || u.endsWith("/workflows/index.js")),',
      '  loadedActionSpecs: loaded.some(u => u.endsWith("/actionSpecs.ts") || u.endsWith("/actionSpecs.js")),',
      '  loadedVoiceActions: loaded.some(u => u.endsWith("/voice/actions.ts") || u.endsWith("/voice/actions.js")),',
      '  loadedWorkflowMetricSeriesLeaf: loaded.some(u => u.endsWith("/workflows/workflowMetricSeriesV1.ts") || u.endsWith("/workflows/workflowMetricSeriesV1.js")),',
      '}));',
    ].join('\n');

    const output = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', 'tsx', '--input-type=module', '-e', code],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 << 20 },
    );
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(report).toEqual({
      exports: [
        'WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1',
        'WorkflowMetricSeriesResultV1ProtocolSchema',
      ],
      loadedWorkflowsBarrel: false,
      loadedActionSpecs: false,
      loadedVoiceActions: false,
      loadedWorkflowMetricSeriesLeaf: true,
    });
  }, 60_000);

  it('preserves exact runtime identity with canonical protocol exports', () => {
    expect(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1).toBe(canonicalActionId);
    expect(WorkflowMetricSeriesResultV1ProtocolSchema).toBe(canonicalSchema);
  });
});
