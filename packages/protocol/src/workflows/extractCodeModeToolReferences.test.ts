import { expect, it } from 'vitest';
import { extractCodeModeToolReferences } from './extractCodeModeToolReferences.js';

it('reads tool calls in code and ignores quoted examples', () => {
  const references = extractCodeModeToolReferences(`
    const examples = ["happier.example.skip()", 'mcp.example.skip()', \`mcp.example.skipAgain()\`];
    const raw = "tools.call({ source: 'quoted-source', tool: 'skip' })";
    await happier['session'].list({});
    await mcp['work-tracker'].list_issues({});
    await tools.call({ source: 'work-tracker', tool: 'search_issues', args: {} });
  `);

  expect(references.all).toEqual([
    'happier.session.list',
    'mcp.work-tracker.list_issues',
    'mcp.work-tracker.search_issues',
  ]);
});

it('reads executable substitutions in a template while ignoring the surrounding text', () => {
  const references = extractCodeModeToolReferences(
    'const label = `ignored happier.example.skip() ${String(await happier.session.list({}))}`;',
  );
  expect(references.all).toEqual(['happier.session.list']);
});
