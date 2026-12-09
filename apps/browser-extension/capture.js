(() => {
  const MAX_TEXT_LENGTH = 24_000;
  const SENSITIVE_AUTOCOMPLETE = new Set([
    'current-password',
    'new-password',
    'one-time-code',
    'cc-number',
    'cc-csc',
    'cc-exp',
  ]);
  const SENSITIVE_FIELD_NAME_RE = /(pass(word|wd)?|otp|totp|one[-_]?time|pin|cvv|cvc|secret|token)/i;

  function collectSensitiveFieldValues() {
    const values = new Set();
    try {
      const inputs = document.querySelectorAll('input, textarea, [data-sensitive], [data-happier-sensitive]');
      for (const el of inputs) {
        const tag = el.tagName?.toLowerCase();
        const type = (el.getAttribute?.('type') || '').toLowerCase();
        const autocomplete = (el.getAttribute?.('autocomplete') || '').toLowerCase().trim();
        const nameOrId = `${el.getAttribute?.('name') || ''} ${el.getAttribute?.('id') || ''}`;
        let cssMasked = false;
        if (typeof window.getComputedStyle === 'function') {
          try {
            const style = window.getComputedStyle(el);
            const textSecurity = style?.getPropertyValue?.('-webkit-text-security') || '';
            if (textSecurity && textSecurity !== 'none') cssMasked = true;
          } catch {
            // Ignore style read failures on detached nodes.
          }
        }
        const isSensitive =
          type === 'password' ||
          SENSITIVE_AUTOCOMPLETE.has(autocomplete) ||
          SENSITIVE_FIELD_NAME_RE.test(nameOrId) ||
          el.hasAttribute?.('data-sensitive') ||
          el.hasAttribute?.('data-happier-sensitive') ||
          cssMasked;
        if (!isSensitive) continue;
        const raw = tag === 'input' || tag === 'textarea' ? el.value : el.textContent;
        if (typeof raw === 'string' && raw.trim().length > 0) {
          values.add(raw);
        }
      }
    } catch {
      // Non-fatal census fallback.
    }
    return [...values];
  }

  function sanitizeOuterHtml(target) {
    try {
      const clone = target.cloneNode(true);
      if (clone instanceof Element) {
        const sensitiveInputs = clone.querySelectorAll('input[type="password"], input[autocomplete="one-time-code"], input[autocomplete="current-password"], input[autocomplete="new-password"], [data-sensitive], [data-happier-sensitive]');
        for (const el of sensitiveInputs) {
          if (el.hasAttribute('value')) el.setAttribute('value', '[REDACTED]');
          if (el.tagName.toLowerCase() !== 'input') el.textContent = '[REDACTED]';
        }
        if (clone.matches?.('input[type="password"], input[autocomplete="one-time-code"]') && clone.hasAttribute('value')) {
          clone.setAttribute('value', '[REDACTED]');
        }
        return clone.outerHTML.slice(0, 8000);
      }
    } catch {
      // Fall back to direct outerHTML slice; daemon sanitizer also masks values.
    }
    return (target.outerHTML || '').slice(0, 8000);
  }

  function captureCurrentTab() {
    const selection = typeof window.getSelection === 'function' ? String(window.getSelection() || '').trim() : '';
    const rawText = (document.body?.innerText || '').trim().slice(0, MAX_TEXT_LENGTH);
    const sensitiveValues = collectSensitiveFieldValues();
    return {
      kind: 'tab',
      url: location.href,
      title: document.title,
      selection: selection || undefined,
      textExcerpt: rawText,
      sensitiveValues,
      capturedAt: Date.now(),
    };
  }

  function collectResourceFailures() {
    if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
      return [];
    }
    const entries = performance.getEntriesByType('resource') || [];
    const failures = [];
    for (const entry of entries) {
      if (entry && typeof entry.responseStatus === 'number' && entry.responseStatus >= 400) {
        failures.push({
          source: 'resource',
          level: 'error',
          text: `HTTP ${entry.responseStatus} loading ${entry.initiatorType || 'resource'}: ${entry.name}`,
          url: entry.name,
          status: entry.responseStatus,
        });
      }
    }
    return failures;
  }

  function captureConsoleErrors() {
    const pageErrors = Array.isArray(window.__happierCapturedConsoleErrors)
      ? window.__happierCapturedConsoleErrors
      : [];
    const resourceFailures = collectResourceFailures();
    const entries = [...pageErrors, ...resourceFailures].slice(-50);
    return {
      kind: 'console',
      url: location.href,
      title: document.title,
      errors: entries,
      sensitiveValues: collectSensitiveFieldValues(),
      capturedAt: Date.now(),
    };
  }

  function startElementPicker() {
    return new Promise((resolve) => {
      const host = document.createElement('div');
      host.setAttribute('data-happier-element-picker', '1');
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'closed' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`
        .box {
          position: fixed;
          border: 2px solid #d97706;
          background: rgba(217, 119, 6, 0.12);
          border-radius: 4px;
          pointer-events: none;
          transition: all 60ms ease-out;
        }
        .hint {
          position: fixed;
          top: 12px;
          left: 50%;
          transform: translateX(-50%);
          background: rgba(24, 24, 27, 0.94);
          color: #fff;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          font-size: 12px;
          font-weight: 500;
          padding: 6px 12px;
          border-radius: 999px;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
        }
      `);
      shadow.adoptedStyleSheets = [sheet];
      const box = document.createElement('div');
      box.className = 'box';
      const hint = document.createElement('div');
      hint.className = 'hint';
      hint.textContent = 'Click an element to send to Happier · Press Esc to cancel';
      shadow.appendChild(box);
      shadow.appendChild(hint);
      (document.documentElement || document.body).appendChild(host);

      function cleanup() {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKeyDown, true);
        host.remove();
      }

      function onMove(event) {
        const target = event.target;
        if (!(target instanceof Element) || target === host) return;
        const rect = target.getBoundingClientRect();
        box.style.left = `${rect.left}px`;
        box.style.top = `${rect.top}px`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;
      }

      function onClick(event) {
        event.preventDefault();
        event.stopPropagation();
        const target = event.target instanceof Element ? event.target : null;
        cleanup();
        if (!target) {
          resolve({ kind: 'element', cancelled: true });
          return;
        }
        resolve({
          kind: 'element',
          url: location.href,
          title: document.title,
          tagName: target.tagName.toLowerCase(),
          id: target.id || undefined,
          className: typeof target.className === 'string' ? target.className : undefined,
          text: (target.textContent || '').trim().slice(0, 4000),
          outerHTML: sanitizeOuterHtml(target),
          sensitiveValues: collectSensitiveFieldValues(),
          capturedAt: Date.now(),
        });
      }

      function onKeyDown(event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          cleanup();
          resolve({ kind: 'element', cancelled: true });
        }
      }

      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKeyDown, true);
    });
  }

  if (!window.__happierErrorListenersInstalled && typeof window.addEventListener === 'function') {
    window.__happierErrorListenersInstalled = true;
    if (!Array.isArray(window.__happierCapturedConsoleErrors)) {
      window.__happierCapturedConsoleErrors = [];
    }
    const pushPageError = (entry) => {
      window.__happierCapturedConsoleErrors.push(entry);
      if (window.__happierCapturedConsoleErrors.length > 50) {
        window.__happierCapturedConsoleErrors.splice(0, window.__happierCapturedConsoleErrors.length - 50);
      }
    };
    window.addEventListener('error', (event) => {
      pushPageError({
        source: 'page_error',
        level: 'error',
        text: event?.message || 'Uncaught error',
        ...(event?.filename ? { url: event.filename } : {}),
        ...(typeof event?.lineno === 'number' ? { lineNumber: event.lineno } : {}),
        timestamp: Date.now(),
      });
    });
    window.addEventListener('unhandledrejection', (event) => {
      const reason = event?.reason;
      pushPageError({
        source: 'unhandledrejection',
        level: 'error',
        text: reason instanceof Error ? reason.message : String(reason ?? 'Unhandled promise rejection'),
        timestamp: Date.now(),
      });
    });
  }

  window.__happierRunActiveTabCapture = (mode) => {
    if (mode === 'element') return startElementPicker();
    if (mode === 'console' || mode === 'console_errors') return captureConsoleErrors();
    return captureCurrentTab();
  };
})();
