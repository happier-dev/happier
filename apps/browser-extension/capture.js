// The browser serializes this function for activeTab. Keep its page dependencies inside it.
export function runActiveTabCapture(mode, requestId) {
  const MAX_TEXT_LENGTH = 24_000;
  // BEGIN GENERATED browser capture masking
  const browserSensitiveFieldMarkers                    = [
      'data-sensitive', 'data-happier-sensitive', 'data-secret', 'data-private',
  ];

  const SENSITIVE_FIELD_TOKEN = /^(?:(?:current|new|old|confirm|repeat|user|login)?pass(?:word|wd|code|phrase)?|(?:totp|otp)(?:code)?|onetime(?:code)?|(?:payment|security|transaction)?pin(?:code)?|(?:creditcard)?(?:cvv|cvc)|(?:client)?secret(?:key)?|(?:auth|access|refresh|session)?token|apikey)\d*$/;

  /** Use the same field policy for a projected CDP node and a real page element. */
  function isBrowserSensitiveField({ tag, type, autocomplete, name, id, label, editable, marked }              )          {
      if (marked || type?.toLowerCase() === 'password') return true;
      if (autocomplete && /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[a-z][a-z0-9-]*)(?=\s|$)/i.test(autocomplete)) return true;
      if (!(editable || tag === 'input' || tag === 'textarea' || tag === 'select') || !(name || id || label)) return false;
      // Split camelCase while keeping common compact field names such as otpcode.
      const identity = `${name ?? ''} ${id ?? ''} ${label ?? ''}`.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
      const tokens = identity.toLowerCase().replace(/one[ _-]?time/g, 'onetime')
          .replace(/api[ _-]?key/g, 'apikey').split(/[^a-z0-9]+/);
      return tokens.some(token => SENSITIVE_FIELD_TOKEN.test(token));
  }

  function isBrowserSensitiveTextStyle(style        )          {
      return style !== '' && style !== 'none';
  }

  /** Page adapter shared by serialized active-tab capture and the native presence probe. */
  function isSensitiveElement(element         )          {
      if (!(element instanceof Element)) return false;
      let marked = false;
      for (let ancestor                 = element; ancestor;
          ancestor = ancestor.parentElement ?? (ancestor.getRootNode?.()                                   )?.host ?? null) {
          const target = ancestor;
          if (browserSensitiveFieldMarkers.some(marker => target.hasAttribute(marker))) {
              marked = true;
              break;
          }
      }
      if (isBrowserSensitiveField({
          tag: element.tagName.toLowerCase(),
          type: element.getAttribute('type') ?? undefined,
          autocomplete: element.getAttribute('autocomplete') ?? undefined,
          name: element.getAttribute('name') ?? undefined,
          id: element.getAttribute('id') ?? undefined,
          label: element.getAttribute('aria-label') ?? undefined,
          editable: (element instanceof HTMLElement && element.isContentEditable) || element.getAttribute('role') === 'textbox',
          marked,
      })) return true;

      try {
          const style = window.getComputedStyle(element);
          return isBrowserSensitiveTextStyle(style.getPropertyValue('-webkit-text-security'))
              || isBrowserSensitiveTextStyle(style.getPropertyValue('text-security'));
      } catch {
          // A detached element may no longer have computed style.
          return false;
      }
  }

  /** Parents are visited before their descendants, including the children of open shadow roots. */
  function* browserCaptureElements(document          , documentElements                    )                                                {
      const roots                               = [document];
      while (roots.length > 0) {
          const root = roots.pop() ;
          for (const element of (root === document && documentElements ? documentElements : root.querySelectorAll('*'))) {
              if (element.shadowRoot) roots.push(element.shadowRoot);
              const parent = element.parentElement ?? ('host' in root ? root.host : null);
              yield [element, parent];
          }
      }
  }

  const REGEX_ESCAPE_RE = /[.*+?^${}()|[\]\\]/gu;
  // Keep each compiled RegExp alternation well under V8 Irregexp bytecode limits.
  const MAX_REGEX_BATCH_CHARS = 16_384;

  function addBrowserSensitiveTextForms(values             , text                           )       {
      if (typeof text !== 'string') return;
      const trimmed = text.trim();
      if (trimmed.length === 0) return;
      values.add(text);
      values.add(trimmed);
      // Browser text projections can strip soft characters and collapse whitespace.
      const normalized = trimmed.replace(/[\u200b\u00ad]/gu, '').replace(/\s+/gu, ' ').trim();
      if (normalized.length > 0) values.add(normalized);
  }

  function escapeRegExp(text        )         {
      return text.replace(REGEX_ESCAPE_RE, '\\$&');
  }

  /** Redact before whitespace normalization or any downstream truncation. */
  function createBrowserTextMasker(values                   , replacement = '[MASKED]')                           {
      if (values.length === 0) return text => text;
      const sorted = [...values]
          .filter(value => value.length > 0)
          .sort((a, b) => b.length - a.length);
      if (sorted.length === 0) return text => text;

      if (sorted.length === 1) {
          const single = sorted[0] ;
          return text => (text.length < single.length ? text : text.replaceAll(single, replacement));
      }

      const minLength = sorted[sorted.length - 1] .length;
      const regexBatches           = [];
      const literalPatterns           = [];
      let currentBatch           = [];
      let currentBatchChars = 0;

      const flushBatch = () => {
          if (currentBatch.length === 0) return;
          regexBatches.push(new RegExp(currentBatch.join('|'), 'gu'));
          currentBatch = [];
          currentBatchChars = 0;
      };

      for (let i = 0; i < sorted.length; i += 1) {
          const value = sorted[i] ;
          const escaped = escapeRegExp(value);
          if (escaped.length > MAX_REGEX_BATCH_CHARS) {
              literalPatterns.push(value);
              continue;
          }
          const added = currentBatch.length === 0 ? escaped.length : escaped.length + 1;
          if (currentBatchChars + added > MAX_REGEX_BATCH_CHARS) {
              flushBatch();
          }
          currentBatch.push(escaped);
          currentBatchChars += currentBatch.length === 1 ? escaped.length : escaped.length + 1;
      }
      flushBatch();

      if (regexBatches.length === 1 && literalPatterns.length === 0) {
          const singleRegex = regexBatches[0] ;
          return text => (text.length < minLength ? text : text.replace(singleRegex, replacement));
      }

      return text => {
          if (text.length < minLength) return text;
          const starts           = [];
          const ends           = [];

          for (let i = 0; i < literalPatterns.length; i += 1) {
              const literal = literalPatterns[i] ;
              if (text.length < literal.length) continue;
              let from = 0;
              while (from <= text.length - literal.length) {
                  const idx = text.indexOf(literal, from);
                  if (idx < 0) break;
                  starts.push(idx);
                  ends.push(idx + literal.length);
                  from = idx + literal.length;
              }
          }

          for (let i = 0; i < regexBatches.length; i += 1) {
              const regex = regexBatches[i] ;
              regex.lastIndex = 0;
              let match                        ;
              while ((match = regex.exec(text)) !== null) {
                  const matchLen = match[0].length;
                  if (matchLen === 0) {
                      regex.lastIndex += 1;
                      continue;
                  }
                  starts.push(match.index);
                  ends.push(match.index + matchLen);
              }
          }

          if (starts.length === 0) return text;
          if (starts.length === 1) {
              return text.slice(0, starts[0] ) + replacement + text.slice(ends[0] );
          }

          const order = new Array        (starts.length);
          for (let i = 0; i < starts.length; i += 1) order[i] = i;
          order.sort((a, b) => (starts[a]  - starts[b] ) || (ends[b]  - ends[a] ));

          let result = '';
          let cursor = 0;
          let activeStart = -1;
          let activeEnd = -1;
          for (let i = 0; i < order.length; i += 1) {
              const idx = order[i] ;
              const start = starts[idx] ;
              const end = ends[idx] ;
              if (activeStart === -1) {
                  activeStart = start;
                  activeEnd = end;
              } else if (start < activeEnd) {
                  // Merge overlapping spans so no tail of an overlapping secret leaks.
                  if (end > activeEnd) activeEnd = end;
              } else {
                  result += text.slice(cursor, activeStart) + replacement;
                  cursor = activeEnd;
                  activeStart = start;
                  activeEnd = end;
              }
          }
          if (activeStart !== -1) {
              result += text.slice(cursor, activeStart) + replacement;
              cursor = activeEnd;
          }
          return result + text.slice(cursor);
      };
  }

  /** Extract the live and markup values protected by the browser field rule. */
  function collectBrowserSensitiveFieldValues(
      elements                                              ,
      isSensitive                               ,
      addTextForms                                     ,
      values             ,
  )       {
      const sensitiveElements = new WeakSet         ();
      for (const [element, parent] of elements) {
          const parentSensitive = parent !== null && sensitiveElements.has(parent);
          if (!parentSensitive && !isSensitive(element)) continue;
          sensitiveElements.add(element);
          const tag = element.tagName.toLowerCase();
          if ('value' in element && (tag === 'input' || tag === 'textarea' || tag === 'select') && typeof element.value === 'string') {
              addTextForms(values, element.value);
          }
          if (!parentSensitive || tag === 'option') {
              addTextForms(values, element.textContent);
          } else {
              for (const child of element.childNodes) {
                  if (child.nodeType === 3) addTextForms(values, child.nodeValue);
              }
          }
          if (tag === 'option') addTextForms(values, element.getAttribute('label'));
          addTextForms(values, element.getAttribute('value'));
      }
  }
  // END GENERATED browser capture masking
  const URL_ATTR_NAMES = ['href', 'src', 'action', 'formaction', 'poster', 'data', 'cite'];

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

  function redactInlineUrls(text) {
    if (typeof text !== 'string' || (!text.includes('?') && !text.includes('#'))) return text;
    return text.replace(INLINE_HTTP_URL_RE, (match) => redactUrlAttrValue(match));
  }

  function redactTextBeforeTruncate(rawText, maskText, maxLength) {
    if (typeof rawText !== 'string') return '';
    const redacted = maskText(redactInlineUrls(rawText));
    return typeof maxLength === 'number' ? redacted.slice(0, maxLength) : redacted;
  }

  function collectSensitiveFieldValues() {
    const values = new Set();
    try {
      collectBrowserSensitiveFieldValues(browserCaptureElements(document), isSensitiveElement, addBrowserSensitiveTextForms, values);
    } catch {
      // A detached DOM subtree can interrupt the walk. Retain the values already collected.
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

  function sanitizeSubtreeInLockstep(liveEl, cloneEl, maskHtml) {
    if (!(liveEl instanceof Element) || !(cloneEl instanceof Element)) return;
    if (isSensitiveElement(liveEl)) {
      if (cloneEl.hasAttribute('value')) cloneEl.setAttribute('value', '[REDACTED]');
      if (maskHtml && cloneEl.attributes) {
        for (const attr of Array.from(cloneEl.attributes)) {
          if (attr.name === 'value') continue;
          const maskedAttr = maskHtml(attr.value);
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
    if (maskHtml && cloneEl.attributes) {
      for (const attr of Array.from(cloneEl.attributes)) {
        const maskedAttr = maskHtml(attr.value);
        if (maskedAttr !== attr.value) cloneEl.setAttribute(attr.name, maskedAttr);
      }
    }
    if (maskHtml && cloneEl.childNodes) {
      for (const child of Array.from(cloneEl.childNodes)) {
        if ((child.nodeType === 3 || child.nodeType === 8) && typeof child.nodeValue === 'string') {
          const maskedText = maskHtml(child.nodeValue);
          if (maskedText !== child.nodeValue) child.nodeValue = maskedText;
        }
      }
    }
    const liveChildren = liveEl.children;
    const cloneChildren = cloneEl.children;
    const len = Math.min(liveChildren.length, cloneChildren.length);
    for (let i = 0; i < len; i += 1) {
      sanitizeSubtreeInLockstep(liveChildren[i], cloneChildren[i], maskHtml);
    }
  }

  function createSanitizedClone(target, maskHtml) {
    try {
      const clone = target.cloneNode(true);
      if (clone instanceof Element) {
        sanitizeSubtreeInLockstep(target, clone, maskHtml);
        return clone;
      }
    } catch {
      // Fall back to direct masking below.
    }
    return null;
  }

  function captureCurrentTab() {
    const sensitiveValues = collectSensitiveFieldValues();
    const maskText = createBrowserTextMasker(sensitiveValues, '[REDACTED]');
    const rawSelection = typeof window.getSelection === 'function' ? String(window.getSelection() || '').trim() : '';
    const selection = rawSelection ? redactTextBeforeTruncate(rawSelection, maskText) : '';
    const rawText = (document.body?.innerText || '').trim();
    const textExcerpt = redactTextBeforeTruncate(rawText, maskText, MAX_TEXT_LENGTH);
    return {
      kind: 'tab',
      url: maskText(redactUrlAttrValue(location.href)),
      title: redactTextBeforeTruncate(document.title || '', maskText),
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
    const maskText = createBrowserTextMasker(sensitiveValues, '[REDACTED]');
    const failures = collectResourceFailures();
    const entries = failures.slice(-50).map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      return {
        ...entry,
        ...(typeof entry.text === 'string' ? { text: redactTextBeforeTruncate(entry.text, maskText) } : {}),
        ...(typeof entry.url === 'string'
          ? { url: maskText(redactUrlAttrValue(entry.url)) }
          : {}),
      };
    });
    return {
      kind: 'console',
      url: maskText(redactUrlAttrValue(location.href)),
      title: redactTextBeforeTruncate(document.title || '', maskText),
      errors: entries,
      errorsTruncated: entries.length < failures.length,
      sensitiveValues,
      capturedAt: Date.now(),
    };
  }

  function startElementPicker() {
    const sendingMessage = 'Sending to Happier…';
    if (globalThis.__happierCancelElementPick?.(true) === false) {
      return { kind: 'element', pending: true, error: sendingMessage };
    }
    return new Promise((resolve) => {
      let awaitingResult = false;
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
        .hint button, .result button {
          flex-shrink: 0; min-height: 32px; border: 0; border-radius: 6px; padding: 4px 8px;
          background: transparent; color: inherit; font: inherit; cursor: pointer;
        }
        .hint button { pointer-events: auto; text-decoration: underline; }
        button:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
        @media (prefers-reduced-motion: reduce) { .box { transition: none; } }
      `);
      shadow.adoptedStyleSheets = [sheet];
      const box = document.createElement('div');
      box.className = 'box';
      const hint = document.createElement('div');
      hint.className = 'hint';
      const cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.textContent = 'Cancel (Esc)';
      cancelButton.addEventListener('click', event => {
        event.stopPropagation();
        cancel();
      });
      hint.textContent = 'Click an element to send to Happier · ';
      hint.appendChild(cancelButton);
      shadow.appendChild(box);
      shadow.appendChild(hint);
      (document.documentElement || document.body).appendChild(host);

      function onResult(message) {
        if (message?.kind !== 'capture_result' || message.requestId !== requestId) return false;
        awaitingResult = false;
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
        dismiss.addEventListener('click', () => cleanup());
        result.append(status, dismiss);
        shadow.replaceChildren(result);
        return false;
      }

      function cancel(replacing = false) {
        if (replacing && awaitingResult) return false;
        cleanup();
        resolve({ kind: 'element', cancelled: true });
      }

      function cleanup(removeHost = true) {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseover', onMove, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKeyDown, true);
        if (removeHost) {
          if (globalThis.__happierCancelElementPick === cancel) delete globalThis.__happierCancelElementPick;
          host.remove();
          if (requestId) globalThis.chrome.runtime.onMessage.removeListener(onResult);
        }
      }

      let outlined = null;
      function pickTarget(event) {
        if (event.target === host) return null;
        return event.composedPath().find(node => node instanceof Element) ?? null;
      }

      function onMove(event) {
        const target = pickTarget(event);
        if (!target) return;
        outlined = target;
        const rect = target.getBoundingClientRect();
        box.style.left = `${rect.left}px`;
        box.style.top = `${rect.top}px`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;
      }

      function onClick(event) {
        if (event.target === host) return;
        event.preventDefault();
        event.stopPropagation();
        const target = pickTarget(event);
        // Outline any new target before sending, including the first one.
        if (target && target !== outlined) {
          onMove(event);
          return;
        }
        cleanup(!target || !requestId);
        if (!target) {
          resolve({ kind: 'element', cancelled: true });
          return;
        }
        if (requestId) {
          box.remove();
          awaitingResult = true;
          hint.textContent = sendingMessage;
          hint.setAttribute('role', 'status');
        }
        const sensitiveValues = collectSensitiveFieldValues();
        const maskText = createBrowserTextMasker(sensitiveValues, '[REDACTED]');
        const maskHtml = sensitiveValues.length > 0
          ? createBrowserTextMasker(expandHtmlEscapedSensitiveValues(sensitiveValues), '[REDACTED]')
          : null;
        const sanitizedClone = createSanitizedClone(target, maskHtml);
        const html = redactTextBeforeTruncate((sanitizedClone ?? target).outerHTML, maskHtml ?? maskText);
        const maxDomLength = 8000;
        const rawElementText = ((sanitizedClone ? sanitizedClone.textContent : target.textContent) || '').trim();
        resolve({
          kind: 'element',
          url: maskText(redactUrlAttrValue(location.href)),
          title: redactTextBeforeTruncate(document.title || '', maskText),
          tagName: target.tagName.toLowerCase(),
          id: target.id || undefined,
          className: typeof target.className === 'string' ? target.className : undefined,
          text: redactTextBeforeTruncate(rawElementText, maskText, 4000),
          outerHTML: html.slice(0, maxDomLength),
          outerHtmlTruncated: html.length > maxDomLength,
          sensitiveValues,
          capturedAt: Date.now(),
        });
      }

      function onKeyDown(event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          cancel();
        }
      }

      globalThis.__happierCancelElementPick = cancel;
      document.addEventListener('mousemove', onMove, true);
      // Moves the outline when the page changes under a pointer that stays still.
      document.addEventListener('mouseover', onMove, true);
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
