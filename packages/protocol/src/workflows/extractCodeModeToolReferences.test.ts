import { expect, it } from 'vitest';
import { extractCodeModeToolReferences } from './extractCodeModeToolReferences.js';

it('reads literal selectors on the call object instead of selectors inside its arguments', () => {
  const references = extractCodeModeToolReferences(`
    await tools.call({ args: { source: 'example', tool: 'wrong' } });
    await tools.call({ args: { source: 'example', tool: 'wrong' }, source: 'weather', tool: 'forecast' });
    await tools.call({ source: 'dynamic', tool: 'prefix' + suffix });
  `);
  expect(references.all).toEqual(['mcp.weather.forecast']);
});

it('reads optional tool property access in executable code', () => {
  const references = extractCodeModeToolReferences(`
    await mcp?.weather.forecast({});
    await happier?.['session']?.list({});
  `);
  expect(references.all).toEqual(['happier.session.list', 'mcp.weather.forecast']);
});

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

it('reads dot, optional and bracket calls on the tools root and ignores member receivers', () => {
  const references = extractCodeModeToolReferences(`
    await tools.call({ source: 'x', tool: 'ordinary' });
    await tools?.call({ source: 'x', tool: 'optional' });
    await tools["call"]({ source: 'x', tool: 'bracket' });
    await local.tools.call({ source: 'x', tool: 'member' });
  `);
  expect(references.all).toEqual(['mcp.x.ordinary', 'mcp.x.optional', 'mcp.x.bracket']);
});

it('reads optional invocations on the tools root', () => {
  const references = extractCodeModeToolReferences(`
    await tools.call?.({ source: 'happier', tool: 'session.status.get', args: {} });
    await tools?.['call']?. ({ source: 'weather', tool: 'forecast' });
    await local.tools.call?.({ source: 'weather', tool: 'member' });
  `);

  expect(references.all).toEqual(['happier.session.status.get', 'mcp.weather.forecast']);
});

it('reads plain template selectors and ignores interpolation', () => {
  const references = extractCodeModeToolReferences(`
    await tools.call({ source: \`weather\`, tool: \`forecast\` });
    await tools.call({ source: \`weather\`, tool: \`prefix-\${suffix}\` });
    await tools.call({ source: \`prefix-\${suffix}\`, tool: 'forecast' });
  `);

  expect(references.all).toEqual(['mcp.weather.forecast']);
});
