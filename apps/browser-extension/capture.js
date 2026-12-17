// The browser serializes this function for activeTab. Keep its page dependencies inside it.
export function runActiveTabCapture(mode, requestId) {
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

  const URL_ATTR_NAMES = ['href', 'src', 'action', 'formaction', 'poster', 'data', 'cite'];

  function isSensitiveElement(el) {
    if (!(el instanceof Element)) return false;
    const tag = el.tagName?.toLowerCase();
    const type = (el.getAttribute?.('type') || '').toLowerCase();
    const autocompleteTokens = (el.getAttribute?.('autocomplete') || '')
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const hasSensitiveAutocomplete = autocompleteTokens.some((tok) => SENSITIVE_AUTOCOMPLETE.has(tok));
    const nameOrId = `${el.getAttribute?.('name') || ''} ${el.getAttribute?.('id') || ''}`;
    let cssMasked = false;
    if (typeof window.getComputedStyle === 'function') {
      try {
        const style = window.getComputedStyle(el);
        const webkitTextSecurity = style?.getPropertyValue?.('-webkit-text-security') || '';
        const textSecurity = style?.getPropertyValue?.('text-security') || '';
        if ((webkitTextSecurity && webkitTextSecurity !== 'none') || (textSecurity && textSecurity !== 'none')) {
          cssMasked = true;
        }
      } catch {
        // Ignore style read failures on detached nodes.
      }
    }
    return (
      type === 'password' ||
      hasSensitiveAutocomplete ||
      ((tag === 'input' || tag === 'textarea') && SENSITIVE_FIELD_NAME_RE.test(nameOrId)) ||
      el.hasAttribute?.('data-sensitive') ||
      el.hasAttribute?.('data-happier-sensitive') ||
      cssMasked
    );
  }

  const INLINE_HTTP_URL_RE = /https?:\/\/[^\s"'<>`]+/g;

  function redactUrlAttrValue(rawUrl) {
    if (typeof rawUrl !== 'string' || (!rawUrl.includes('?') && !rawUrl.includes('#'))) return rawUrl;
    const hashIndex = rawUrl.indexOf('#');
    const withoutFragment = hashIndex >= 0 ? rawUrl.slice(0, hashIndex) : rawUrl;
    const queryIndex = withoutFragment.indexOf('?');
    if (queryIndex < 0) return withoutFragment;
    const pathPart = withoutFragment.slice(0, queryIndex);
    try {
      const keys = [...new Set(Array.from(new URLSearchParams(withoutFragment.slice(queryIndex + 1)).keys()))];
      return keys.length === 0 ? pathPart : `${pathPart}?${keys.map((k) => encodeURIComponent(k)).join('&')}`;
    } catch {
      return pathPart;
    }
  }

  function maskSensitiveText(rawText, sensitiveValues) {
    if (typeof rawText !== 'string' || rawText.length === 0) return rawText;
    let masked = rawText;
    const ordered = [...sensitiveValues]
      .filter((value) => typeof value === 'string' && value.length > 0)
      .sort((a, b) => b.length - a.length);
    for (const secret of ordered) {
      masked = masked.split(secret).join('[REDACTED]');
    }
    return masked;
  }

  function redactInlineUrls(text) {
    if (typeof text !== 'string' || (!text.includes('?') && !text.includes('#'))) return text;
    return text.replace(INLINE_HTTP_URL_RE, (match) => redactUrlAttrValue(match));
  }

  function redactTextBeforeTruncate(rawText, sensitiveValues, maxLength) {
    if (typeof rawText !== 'string') return '';
    const redacted = maskSensitiveText(redactInlineUrls(rawText), sensitiveValues);
    return typeof maxLength === 'number' ? redacted.slice(0, maxLength) : redacted;
  }

  function collectSensitiveFieldValues() {
    const values = new Set();
    const addValue = (val) => {
      if (typeof val !== 'string') return;
      const trimmed = val.trim();
      if (trimmed.length === 0) return;
      values.add(val);
      if (trimmed !== val) values.add(trimmed);
    };
    try {
      const roots = [document];
      while (roots.length > 0) {
        const root = roots.pop();
        for (const el of root.querySelectorAll('*')) {
          const shadowRoot = el.shadowRoot;
          if (shadowRoot) roots.push(shadowRoot);
          if (!isSensitiveElement(el)) continue;
          const tag = el.tagName?.toLowerCase();
          if (tag === 'input' || tag === 'textarea') {
            addValue(el.value);
            addValue(el.getAttribute?.('value'));
          } else {
            addValue(el.textContent);
            addValue(el.getAttribute?.('value'));
          }
        }
      }
    } catch {
      // Non-fatal census fallback.
    }
    return [...values];
  }

  function expandHtmlEscapedSensitiveValues(sensitiveValues) {
    const expanded = new Set();
    for (const secret of sensitiveValues) {
      if (typeof secret !== 'string' || secret.length === 0) continue;
      expanded.add(secret);
      const baseEscaped = secret
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      expanded.add(baseEscaped);
      expanded.add(baseEscaped.replace(/"/g, '&quot;'));
      expanded.add(baseEscaped.replace(/'/g, '&#39;'));
      expanded.add(baseEscaped.replace(/'/g, '&#x27;'));
      expanded.add(baseEscaped.replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
      expanded.add(baseEscaped.replace(/"/g, '&quot;').replace(/'/g, '&#x27;'));
    }
    return [...expanded];
  }

  function sanitizeSubtreeInLockstep(liveEl, cloneEl, sensitiveValues) {
    if (!(liveEl instanceof Element) || !(cloneEl instanceof Element)) return;
    const hasSensitiveValues = Array.isArray(sensitiveValues) && sensitiveValues.length > 0;
    if (isSensitiveElement(liveEl)) {
      if (cloneEl.hasAttribute('value')) cloneEl.setAttribute('value', '[REDACTED]');
      if (hasSensitiveValues && cloneEl.attributes) {
        for (const attr of Array.from(cloneEl.attributes)) {
          if (attr.name === 'value') continue;
          const maskedAttr = maskSensitiveText(attr.value, sensitiveValues);
          if (maskedAttr !== attr.value) cloneEl.setAttribute(attr.name, maskedAttr);
        }
      }
      if (cloneEl.tagName.toLowerCase() !== 'input') {
        cloneEl.textContent = '[REDACTED]';
      }
      return;
    }
    for (const attr of URL_ATTR_NAMES) {
      if (cloneEl.hasAttribute(attr)) {
        const raw = cloneEl.getAttribute(attr);
        if (raw !== null && (raw.includes('?') || raw.includes('#'))) {
          cloneEl.setAttribute(attr, redactUrlAttrValue(raw));
        }
      }
    }
    if (hasSensitiveValues && cloneEl.attributes) {
      for (const attr of Array.from(cloneEl.attributes)) {
        const maskedAttr = maskSensitiveText(attr.value, sensitiveValues);
        if (maskedAttr !== attr.value) cloneEl.setAttribute(attr.name, maskedAttr);
      }
    }
    if (hasSensitiveValues && cloneEl.childNodes) {
      for (const child of Array.from(cloneEl.childNodes)) {
        if ((child.nodeType === 3 || child.nodeType === 8) && typeof child.nodeValue === 'string') {
          const maskedText = maskSensitiveText(child.nodeValue, sensitiveValues);
          if (maskedText !== child.nodeValue) child.nodeValue = maskedText;
        }
      }
    }
    const liveChildren = liveEl.children;
    const cloneChildren = cloneEl.children;
    const len = Math.min(liveChildren.length, cloneChildren.length);
    for (let i = 0; i < len; i += 1) {
      sanitizeSubtreeInLockstep(liveChildren[i], cloneChildren[i], sensitiveValues);
    }
  }

  function createSanitizedClone(target, sensitiveValues) {
    try {
      const clone = target.cloneNode(true);
      if (clone instanceof Element) {
        sanitizeSubtreeInLockstep(target, clone, expandHtmlEscapedSensitiveValues(sensitiveValues));
        return clone;
      }
    } catch {
      // Fall back to direct masking below.
    }
    return null;
  }

  function sanitizeOuterHtml(target, sensitiveValues, sanitizedClone) {
    const rawHtml = sanitizedClone ? sanitizedClone.outerHTML || '' : target.outerHTML || '';
    const htmlSensitiveValues = expandHtmlEscapedSensitiveValues(sensitiveValues);
    return redactTextBeforeTruncate(rawHtml, htmlSensitiveValues, 8000);
  }

  function captureCurrentTab() {
    const sensitiveValues = collectSensitiveFieldValues();
    const rawSelection = typeof window.getSelection === 'function' ? String(window.getSelection() || '').trim() : '';
    const selection = rawSelection ? redactTextBeforeTruncate(rawSelection, sensitiveValues) : '';
    const rawText = (document.body?.innerText || '').trim();
    const textExcerpt = redactTextBeforeTruncate(rawText, sensitiveValues, MAX_TEXT_LENGTH);
    return {
      kind: 'tab',
      url: maskSensitiveText(redactUrlAttrValue(location.href), sensitiveValues),
      title: redactTextBeforeTruncate(document.title || '', sensitiveValues),
      selection: selection || undefined,
      textExcerpt,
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
    const sensitiveValues = collectSensitiveFieldValues();
    const entries = collectResourceFailures().slice(-50).map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      return {
        ...entry,
        ...(typeof entry.text === 'string' ? { text: redactTextBeforeTruncate(entry.text, sensitiveValues) } : {}),
        ...(typeof entry.url === 'string'
          ? { url: maskSensitiveText(redactUrlAttrValue(entry.url), sensitiveValues) }
          : {}),
      };
    });
    return {
      kind: 'console',
      url: maskSensitiveText(redactUrlAttrValue(location.href), sensitiveValues),
      title: redactTextBeforeTruncate(document.title || '', sensitiveValues),
      errors: entries,
      sensitiveValues,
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
        :host { --base: #fff; --text: #1e1e1e; --focus: #007aff; --border: rgba(0,0,0,.1); }
        @media (prefers-color-scheme: dark) {
          :host { --base: #30302f; --text: #ececec; --focus: #9eb9ff; --border: rgba(255,255,255,.09); }
        }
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
        .result {
          position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
          box-sizing: border-box; max-width: calc(100vw - 24px); display: flex; align-items: center;
          gap: 12px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 12px;
          background: var(--base); color: var(--text); pointer-events: auto;
          font: 450 13px/20px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          box-shadow: 0 8px 24px rgba(0,0,0,.12); overflow-wrap: anywhere;
        }
        .result button {
          flex-shrink: 0; min-height: 32px; border: 0; border-radius: 6px; padding: 4px 8px;
          background: transparent; color: inherit; font: inherit; cursor: pointer;
        }
        .result button:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
        @media (prefers-reduced-motion: reduce) { .box { transition: none; } }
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

      function onResult(message) {
        if (message?.kind !== 'capture_result' || message.requestId !== requestId) return false;
        globalThis.chrome.runtime.onMessage.removeListener(onResult);
        const result = document.createElement('div');
        result.className = 'result';
        const status = document.createElement('span');
        status.setAttribute('role', message.result?.ok === true ? 'status' : 'alert');
        status.textContent = message.result?.ok === true ? 'Sent to Happier.'
          : message.result?.error || 'Could not send to Happier.';
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.textContent = 'Dismiss';
        dismiss.addEventListener('click', () => host.remove());
        result.append(status, dismiss);
        shadow.replaceChildren(result);
        return false;
      }

      function cleanup(removeHost = true) {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKeyDown, true);
        if (removeHost) {
          host.remove();
          if (requestId) globalThis.chrome.runtime.onMessage.removeListener(onResult);
        }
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
        cleanup(!target || !requestId);
        if (!target) {
          resolve({ kind: 'element', cancelled: true });
          return;
        }
        if (requestId) {
          box.remove();
          hint.textContent = 'Sending to Happier…';
          hint.setAttribute('role', 'status');
        }
        const sensitiveValues = collectSensitiveFieldValues();
        const sanitizedClone = createSanitizedClone(target, sensitiveValues);
        const rawElementText = ((sanitizedClone ? sanitizedClone.textContent : target.textContent) || '').trim();
        resolve({
          kind: 'element',
          url: maskSensitiveText(redactUrlAttrValue(location.href), sensitiveValues),
          title: redactTextBeforeTruncate(document.title || '', sensitiveValues),
          tagName: target.tagName.toLowerCase(),
          id: target.id || undefined,
          className: typeof target.className === 'string' ? target.className : undefined,
          text: redactTextBeforeTruncate(rawElementText, sensitiveValues, 4000),
          outerHTML: sanitizeOuterHtml(target, sensitiveValues, sanitizedClone),
          sensitiveValues,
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
      if (requestId) {
        globalThis.chrome.runtime.onMessage.addListener(onResult);
        void globalThis.chrome.runtime.sendMessage({ kind: 'capture_picker_ready', requestId }).catch(() => {});
      }
    });
  }

  if (mode === 'element') return startElementPicker();
  if (mode === 'console' || mode === 'console_errors') return captureConsoleErrors();
  return captureCurrentTab();
}
