import { describe, expect, it } from 'vitest';
import { buildBrowserElementAtPointExpression, INJECTED_ELEMENTS_RUNTIME } from './elements.js';

describe('browser element description', () => {
  it('uses viewport hit-testing and retains the selected React component/source without page-scroll offsets', () => {
    const sourceLocation = { fileName: 'src/Checkout.tsx', lineNumber: 12, columnNumber: 4 };
    function CheckoutButton() {}
    const button = { nodeType: 1, tagName: 'BUTTON', previousElementSibling: null, parentElement: null,
      getAttribute: (name: string) => name === 'aria-label' ? 'Checkout' : null,
      getBoundingClientRect: () => ({ x: 10, y: 20, width: 80, height: 30 }),
      '__reactFiber$test': { type: CheckoutButton, _debugSource: sourceLocation } };
    const hitPoints: unknown[] = [];
    const document = { elementFromPoint: (x: number, y: number) => { hitPoints.push({ x, y }); return button; } };
    // The DOM is the platform boundary; evaluate the exact expression used by CDP.
    const result: unknown = new Function('document', `return ${buildBrowserElementAtPointExpression({ x: 15, y: 25 }, true)}`)(document);
    expect(hitPoints).toEqual([{ x: 15, y: 25 }]);
    expect(result).toEqual({ selectorPath: 'read-only=button:nth-of-type(1)', accessibleName: 'Checkout',
      rect: { x: 10, y: 20, width: 80, height: 30 }, componentName: 'CheckoutButton',
      sourceLocation: { file: 'src/Checkout.tsx', line: 12, column: 4 } });
  });
  it('settles a point outside the document as empty', () => {
    const result: unknown = new Function('document', `return ${buildBrowserElementAtPointExpression({ x: 0, y: 0 })}`)({ elementFromPoint: () => null });
    expect(result).toBeNull();
  });

  it.each(['function', 'wrapped render', 'owner stack'])('retains complete element metadata from a %s component', (kind) => {
    const tagName = `x-${'control'.repeat(320)}`;
    const accessibleName = 'Checkout details '.repeat(60).trim();
    const componentName = 'CheckoutComponent'.repeat(12);
    const file = `http://localhost/${'nested/'.repeat(160)}Checkout.tsx`;
    const component = Object.assign(function Component() {}, { displayName: componentName });
    const fiber = {
      type: kind === 'wrapped render' ? { render: component } : component,
      ...(kind === 'owner stack'
        ? { _debugStack: { stack: `Error\n    at jsxDEV (http://localhost/react.js:1:1)\n    at Checkout (${file}:12:4)` } }
        : { _debugSource: { fileName: file, lineNumber: 12, columnNumber: 4 } }),
    };
    const node = {
      nodeType: 1, tagName, previousElementSibling: null, parentElement: null,
      getAttribute: (name: string) => name === 'aria-label' ? accessibleName : null,
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 80, height: 30 }),
      '__reactFiber$test': fiber,
    };
    // DOM and React metadata are page-owned inputs to the exact shipped expression.
    const result: unknown = new Function('document', `return ${buildBrowserElementAtPointExpression({ x: 1, y: 1 }, true)}`)({
      elementFromPoint: () => node,
    });
    expect(result).toEqual({
      selectorPath: `read-only=${tagName}:nth-of-type(1)`, accessibleName, componentName,
      rect: { x: 0, y: 0, width: 80, height: 30 },
      sourceLocation: { file, line: 12, column: 4 },
    });
  });
});

describe('injected browser automation targets', () => {
  function pageNode(tagName: string, width: number, type?: string) {
    const rect = { left: 10, top: 900, width, height: width };
    return {
      tagName, type, files: [] as File[], scrollTop: 0,
      dispatchEvent: () => true,
      getAttribute: () => null,
      getBoundingClientRect: () => rect,
      getClientRects: () => width ? [rect] : [],
    };
  }

  function runCommand(commandName: string, payload: object, matches: ReturnType<typeof pageNode>[]) {
    const results: Array<{ ok: boolean; errorCode?: string }> = [];
    const config = { browserSessionId: 'session', viewId: 'view', navigationGeneration: 1, collector: { collectorId: 'collector', nonce: 'nonce', version: '1' } };
    const command = {
      ...config, ...config.collector, kind: 'browser.injectedRuntime.command', module: 'automation',
      runtimeId: 'runtime', commandId: 'command', commandName, payload,
    };
    const document = { querySelectorAll: () => matches };
    const window = { getComputedStyle: () => ({ visibility: 'visible', getPropertyValue: () => '' }) };
    class Transfer {
      files: File[] = [];
      items = { add: (file: File) => this.files.push(file) };
    }
    new Function('document', 'window', 'config', 'postEnvelope', 'command', 'DataTransfer', 'File', 'DragEvent', `
      const runtime = { runtimeId: 'runtime' };
      const now = () => 0;
      ${INJECTED_ELEMENTS_RUNTIME}
      handleAutomationCommand(command);
    `)(document, window, config, (result: typeof results[number]) => results.push(result), command, Transfer, class {}, Event);
    return results.at(-1);
  }

  it('refuses duplicate file fields and uploads to a single hidden file field among non-file matches', () => {
    const hidden = pageNode('INPUT', 0, 'file');
    const visible = pageNode('INPUT', 20, 'file');
    const payload = { selector: '.control', files: [{ name: 'example.txt', text: 'sample' }] };

    expect.soft(runCommand('upload', payload, [hidden, visible])).toMatchObject({ ok: false, errorCode: 'selector_ambiguous' });
    expect.soft(hidden.files).toHaveLength(0);
    expect.soft(visible.files).toHaveLength(0);
    expect(runCommand('upload', payload, [pageNode('BUTTON', 20), hidden])).toMatchObject({ ok: true, data: { fileCount: 1 } });
    expect(hidden.files).toHaveLength(1);
  });

  it.each(['hover', 'scroll', 'drag'])('refuses a hidden-only target for %s', commandName => {
    const hidden = pageNode('DIV', 0);
    const offscreen = pageNode('DIV', 20);
    const payload = commandName === 'drag' ? { from: '.control', to: '.control' } : { selector: '.control', deltaY: 28 };

    expect.soft(runCommand(commandName, payload, [hidden])).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
    expect(runCommand(commandName, payload, [hidden, offscreen])).toMatchObject({ ok: true });
    if (commandName === 'scroll') {
      expect(hidden.scrollTop).toBe(0);
      expect(offscreen.scrollTop).toBe(28);
    }
    expect(runCommand(commandName, payload, [offscreen, pageNode('DIV', 20)])).toMatchObject({ ok: false, errorCode: 'selector_ambiguous' });
  });
});
