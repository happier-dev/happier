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

it('detects an omitted source as Happier without guessing sources supplied by expressions', () => {
  const references = extractCodeModeToolReferences(`
    await tools.call({ tool: 'session.status.get', args: { source: 'nested' } });
    await tools.call({ source: 'happier', tool: 'session.status.get' });
    await tools.call({ source: selected, tool: 'session.list' });
    await tools.call({ source, tool: 'session.list' });
    await tools.call({ ...selectors, tool: 'session.list' });
    await tools.call({ [selector]: selected, tool: 'session.list' });
  `);

  expect(references.all).toEqual(['happier.session.status.get']);
  expect(extractCodeModeToolReferences("await tools.call({ tool: 'session.status.get' })").all)
    .toEqual(references.all);
});

it('discloses constant calls from the Workflow Code tool surfaces', () => {
  const references = extractCodeModeToolReferences(`
    await tools.call({ tool: "action.spec.search", args: { limit: 1 } });
    await happier.action[\`spec\`].get({});
    await happier[\`action.spec.list\`]({});
    await mcp.happier["session.status.get"]({});
    await mcp[\`weather\`][\`forecast\`]({});
  `);
  expect(references.all).toEqual([
    'happier.action.spec.search', 'happier.action.spec.get', 'happier.action.spec.list',
    'happier.session.status.get', 'mcp.weather.forecast',
  ]);
});

it('ignores data and reports calls with unresolved selectors as dynamic', () => {
  const references = extractCodeModeToolReferences(`
    const count = steps.metadata.mcp.records.count;
    steps.metadata?.happier?.title();
    const matcher = /happier.session.list/;
    const borrowed = happier.session.list;
    await $happier.session.list({});
    await happier.session[method]({});
    await mcp[server].forecast({});
    await tools.call({ source: "weather", tool: "static", ...overrides });
    await tools.call({ ...overrides, source: "weather", tool: "forecast" });
    await tools.call(request);
  `);
  expect(references.all).toEqual(['mcp.weather.forecast']);
  expect(references).toMatchObject({ hasDynamicCalls: true });
});
