/**
 * In-page closed-ShadowRoot "Happier" agent pointer and click ripple (CSP-safe via adoptedStyleSheets).
 * Executed on demand, only on tabs Happier controls. Returns what a click landed on, so the popup and the
 * app can name the step. Chrome’s own Cancel can withdraw debugger access before cleanup. In that case
 * the pointer remains until the page navigates or reloads.
 */
function renderHappierAgentPointerInPage(x, y, click) {
  try {
    const HOST_ATTR = 'data-happier-agent-pointer';
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let state = window.__happierAgentPointerState;
    if (!state || !document.querySelector(`[${HOST_ATTR}]`)) {
      const host = document.createElement('div');
      host.setAttribute(HOST_ATTR, '1');
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'closed' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`
        .pointer {
          position: fixed;
          top: 0;
          left: 0;
          transition: transform 140ms cubic-bezier(0.2, 0, 0, 1);
        }
        .arrow { position: absolute; left: -5px; top: -3px; width: 24px; height: 24px; filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.3)); }
        .arrow path { fill: #1c1c1e; stroke: #fff; stroke-width: 1.5; stroke-linejoin: round; }
        .tag {
          position: absolute;
          left: 15px;
          top: 17px;
          height: 20px;
          padding: 0 8px;
          border-radius: 10px;
          background: #1c1c1e;
          color: #fff;
          font: 600 11px/20px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          white-space: nowrap;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
        }
        .ripple {
          position: fixed;
          width: 28px;
          height: 28px;
          margin: -14px 0 0 -14px;
          border-radius: 50%;
          background: rgba(28, 28, 30, 0.16);
          box-shadow: 0 0 0 1.5px rgba(28, 28, 30, 0.35);
          animation: ripple 420ms cubic-bezier(0.2, 0, 0, 1) forwards;
        }
        @keyframes ripple { from { transform: scale(0.3); } to { transform: scale(1.6); opacity: 0; } }
        @media (prefers-reduced-motion: reduce) {
          .pointer { transition: none; }
        }
      `);
      shadow.adoptedStyleSheets = [sheet];
      const pointer = document.createElement('div');
      pointer.className = 'pointer';
      const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      arrow.setAttribute('class', 'arrow');
      arrow.setAttribute('viewBox', '0 0 24 24');
      const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      shape.setAttribute('d', 'M5 3 19 11.2l-6.4 1.6L9.4 19.6 5 3Z');
      arrow.appendChild(shape);
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'Happier';
      pointer.append(arrow, tag);
      shadow.appendChild(pointer);
      (document.documentElement || document.body).appendChild(host);
      state = { host, shadow, pointer };
      window.__happierAgentPointerState = state;
    }

    state.pointer.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;

    if (!click) return { ok: true };
    if (!reducedMotion) {
      const ripple = document.createElement('div');
      ripple.className = 'ripple';
      ripple.style.left = `${Math.round(x)}px`;
      ripple.style.top = `${Math.round(y)}px`;
      ripple.addEventListener('animationend', () => ripple.remove());
      state.shadow.appendChild(ripple);
    }
    const control = document.elementFromPoint(x, y)
      ?.closest('a, button, label, summary, input, select, textarea, [role], [aria-label]');
    // A field is named by its label, never by what it holds.
    const isField = /^(INPUT|SELECT|TEXTAREA)$/.test(control?.tagName ?? '');
    const name = control?.getAttribute('aria-label') || control?.getAttribute('placeholder')
      || (isField ? control.labels?.[0]?.innerText : control?.innerText) || '';
    const target = name.replace(/\s+/g, ' ').trim().slice(0, 80);
    return { ok: true, ...(target ? { target } : {}) };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'overlay_skipped',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function removeHappierAgentPointerInPage() {
  try {
    const state = window.__happierAgentPointerState;
    if (state && state.host) {
      state.host.remove();
    }
    delete window.__happierAgentPointerState;
    const leftover = document.querySelector('[data-happier-agent-pointer]');
    if (leftover) leftover.remove();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'overlay_skipped',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}


/** Pointer state belongs to an isolated document world, never the site's JavaScript world. */
export function createAgentPointerRenderer(chromeApi) {
  const contexts = new Map();

  function contextFor(tabId) {
    let record = contexts.get(tabId);
    if (!record) {
      record = {};
      contexts.set(tabId, record);
      record.ready = (async () => {
        const { frameTree } = await chromeApi.debugger.sendCommand({ tabId }, 'Page.getFrameTree', {});
        const { executionContextId } = await chromeApi.debugger.sendCommand({ tabId }, 'Page.createIsolatedWorld', {
          frameId: frameTree.frame.id,
          worldName: 'happier-agent-pointer',
        });
        // Numeric context ids can be reused after process-changing navigation. Never evaluate with one.
        if (record.world?.id !== executionContextId || typeof record.world?.uniqueId !== 'string') {
          throw new Error('Browser did not provide an isolated pointer world.');
        }
        return record.world.uniqueId;
      })();
      void record.ready.catch(() => { if (contexts.get(tabId) === record) contexts.delete(tabId); });
    }
    return record.ready;
  }

  async function evaluatePointerInAttachedTab(tabId, expression, context) {
    if (!chromeApi.debugger?.sendCommand) {
      return { ok: false, errorCode: 'overlay_skipped', error: 'Debugger API unavailable.' };
    }
    try {
      const response = await chromeApi.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression,
        uniqueContextId: await context,
        returnByValue: true,
      });
      if (response?.exceptionDetails) {
        const message =
          (typeof response.exceptionDetails.exception?.description === 'string' &&
            response.exceptionDetails.exception.description) ||
          (typeof response.exceptionDetails.text === 'string' && response.exceptionDetails.text) ||
          'Pointer overlay evaluation failed.';
        return { ok: false, errorCode: 'overlay_skipped', error: message };
      }
      const value = response?.result?.value;
      if (value && typeof value === 'object' && value.ok === false) {
        return {
          ok: false,
          errorCode: typeof value.errorCode === 'string' ? value.errorCode : 'overlay_skipped',
          error: typeof value.error === 'string' ? value.error : 'Pointer overlay skipped.',
        };
      }
      return { ok: true, ...(typeof value?.target === 'string' ? { target: value.target } : {}) };
    } catch (error) {
      return {
        ok: false,
        errorCode: 'overlay_skipped',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }


  return {
    forget(tabId) { contexts.delete(tabId); },
    created(tabId, context) {
      const record = contexts.get(tabId);
      if (record && context?.name === 'happier-agent-pointer') record.world = context;
    },
    async clear(tabId) {
      const context = contexts.get(tabId)?.ready;
      if (context) return evaluatePointerInAttachedTab(tabId, `(${removeHappierAgentPointerInPage.toString()})()`, context);
      // A restarted worker can still clear the renderer's host over the attached debugger.
      const target = { tabId };
      try {
        const { root } = await chromeApi.debugger.sendCommand(target, 'DOM.getDocument', { depth: 0 });
        const { nodeId } = await chromeApi.debugger.sendCommand(target, 'DOM.querySelector', {
          nodeId: root.nodeId, selector: '[data-happier-agent-pointer]',
        });
        if (nodeId) await chromeApi.debugger.sendCommand(target, 'DOM.removeNode', { nodeId });
        return { ok: true };
      } catch (error) {
        return { ok: false, errorCode: 'overlay_skipped', error: error instanceof Error ? error.message : String(error) };
      }
    },
    show(tabId, x, y, click) {
      return evaluatePointerInAttachedTab(tabId,
        `(${renderHappierAgentPointerInPage.toString()})(${JSON.stringify(x)}, ${JSON.stringify(y)}, ${JSON.stringify(Boolean(click))})`,
        contextFor(tabId));
    },
  };
}
