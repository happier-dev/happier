import { INJECTED_PAGE_AUTOMATION_ACTIONS } from './actions.js';
import { INJECTED_REACT_CONTEXT_RUNTIME } from './react.js';
import { INJECTED_AUTOMATION_DIALOG_RUNTIME } from './dialogs.js';
import { isBrowserAutomationMutatingActionKind } from '@happier-dev/protocol/browser/automation/v1';
import { normalizeBrowserActiveTargetRect, readBrowserActiveTargetLabel } from '@happier-dev/protocol/browser/events/activeTarget';
import { browserContextSensitiveElementPredicate } from '@happier-dev/protocol/browser/context/privacy';
import { browserCaptureElements } from '@happier-dev/protocol/browser/context/sensitiveFieldRule';
import { addBrowserSensitiveTextForms, collectBrowserSensitiveFieldValues } from '@happier-dev/protocol/browser/context/textMasking';
import { BROWSER_ELEMENT_POSITION_RUNTIME, BROWSER_ELEMENT_REFERENCE_RUNTIME, BROWSER_LOCATOR_READERS_RUNTIME, browserLocatorChangeError, safeBrowserElementReference, isBrowserElementDisabled, namesBrowserAutomationTarget, normalizeBrowserAutomationLocator, parseLocator, prepareBrowserFieldValue, readBrowserAutomationFieldValue, readBrowserFocusedElement, resolveBrowserLocatorElements, resolveBrowserPointerTarget, resolveBrowserTextEntryTarget, setBrowserCheckableField } from '@happier-dev/protocol/browser/automation/locators';
import { synthesizeBrowserCheckMatcher, synthesizeBrowserCheckPrivacyPredicate, synthesizeBrowserWaitMatcher } from '@happier-dev/protocol/browser/automation/waitFor';

const ELEMENT_DESCRIPTION_RUNTIME = `
  ${BROWSER_ELEMENT_POSITION_RUNTIME}

  function accessibleNameFor(node) {
    try {
      var raw = readName(node)
        || node.getAttribute('alt')
        || node.getAttribute('title')
        || '';
      return String(raw).replace(/\\s+/g, ' ').trim();
    } catch (_error) {
      return '';
    }
  }

  function rectFor(node) {
    try {
      var rect = node.getBoundingClientRect();
      return {
        x: Number(rect.x || rect.left || 0),
        y: Number(rect.y || rect.top || 0),
        width: Math.max(0, Number(rect.width || 0)),
        height: Math.max(0, Number(rect.height || 0))
      };
    } catch (_error) {
      return undefined;
    }
  }

  ${INJECTED_REACT_CONTEXT_RUNTIME}

  function describeElement(node) {
    var accessibleName = accessibleNameFor(node);
    return {
      rect: rectFor(node),
      ...(accessibleName ? { accessibleName: accessibleName } : {}),
      ...componentContextFor(node)
    };
  }

  function previewPickedElement(node) {
    const position = selectorPathFor(node, { maxDepth: 8 });
    return { ...describeElement(node), ...(position ? { selectorPath: 'read-only=' + position } : {}) };
  }

`;

const PICKED_ELEMENT_REFERENCE_RUNTIME = `
  ${BROWSER_ELEMENT_REFERENCE_RUNTIME}
  const safeBrowserElementReference = ${safeBrowserElementReference.toString()};
  const parseLocator = ${parseLocator.toString()};
  const isSensitiveElement = ${browserContextSensitiveElementPredicate};
  const browserCaptureElements = ${browserCaptureElements.toString()};
  const addBrowserSensitiveTextForms = ${addBrowserSensitiveTextForms.toString()};
  const collectBrowserSensitiveFieldValues = ${collectBrowserSensitiveFieldValues.toString()};

  function describePickedElement(node, includeSiblings = false) {
    const description = describeElement(node);
    const nodes = document.querySelectorAll('*');
    const [reference] = collectBrowserElementReferences(node, nodes, !includeSiblings);
    const values = new Set();
    collectBrowserSensitiveFieldValues(
      browserCaptureElements(document, nodes), isSensitiveElement, addBrowserSensitiveTextForms, values
    );
    const protectedValues = [...values];
    const isSafe = value => !protectedValues.some(protectedValue => value.includes(protectedValue));
    const selectorPath = safeBrowserElementReference(reference, isSafe);
    if (description.accessibleName && !isSafe(description.accessibleName)) delete description.accessibleName;
    const picked = { ...description, ...(selectorPath ? { selectorPath } : {}) };
    if (!includeSiblings) return picked;

    function readSibling(sibling) {
      if (!sibling) return null;
      const [reference] = collectBrowserElementReferences(sibling, nodes);
      const selectorPath = safeBrowserElementReference(reference, isSafe);
      if (!selectorPath || parseLocator(selectorPath).strategy === 'read-only') return null;
      return {
        selectorPath,
        tag: sibling.tagName.toLowerCase(),
        role: reference.role,
        ...(reference.name ? { accessibleName: reference.name } : {}),
      };
    }

    return {
      ...picked,
      tag: node.tagName.toLowerCase(),
      ...(reference.role && isSafe(reference.role) ? { role: reference.role } : {}),
      previous: readSibling(node.previousElementSibling),
      next: readSibling(node.nextElementSibling),
    };
  }
`;

/** Describes the exact DOM node supplied as `this` by CDP Runtime.callFunctionOn. */
export function buildBrowserElementDescriptionFunction(): string {
  return `function () { ${ELEMENT_DESCRIPTION_RUNTIME}
    ${PICKED_ELEMENT_REFERENCE_RUNTIME}
    return describePickedElement(this);
  }`;
}

/** Same element description as the interactive picker, without installing an overlay or listeners. */
export function buildBrowserElementAtPointExpression(
  point: Readonly<{ x: number; y: number }>, preview = false, includeSiblings = false,
): string {
  return `(function () { ${ELEMENT_DESCRIPTION_RUNTIME}
    ${preview ? BROWSER_LOCATOR_READERS_RUNTIME : PICKED_ELEMENT_REFERENCE_RUNTIME}
    var node = document.elementFromPoint(${JSON.stringify(point.x)}, ${JSON.stringify(point.y)});
    return node ? ${preview ? 'previewPickedElement(node)' : `describePickedElement(node, ${includeSiblings})`} : null;
  })()`;
}

const renderedTargetHandlers: ReadonlySet<string> = new Set([
  'handleAutomationClick',
  'handleAutomationType',
  'handleAutomationFocus',
  'handleAutomationPress',
]);

export const INJECTED_ELEMENTS_RUNTIME = `
  ${ELEMENT_DESCRIPTION_RUNTIME}

  function backendNodeRefFor(node) {
    if (!pickerNodeRefs || !node) return undefined;
    var existing = pickerNodeRefs.get(node);
    if (existing) return existing;
    pickerSeq += 1;
    var next = config.viewId + ':' + config.navigationGeneration + ':node:' + pickerSeq;
    pickerNodeRefs.set(node, next);
    return next;
  }

  function emitPickerState(request, state, selected) {
    var event = baseEvent('elements', 'elements.pickerState', {
      pickerRequestId: request.pickerRequestId,
      state: state,
      ...(selected && selected.backendNodeRef ? { backendNodeRef: selected.backendNodeRef } : {}),
      ...(selected && selected.selectorPath ? { selectorPath: selected.selectorPath } : {}),
      rectAvailable: Boolean(selected && selected.rect),
      accessibleNameAvailable: Boolean(selected && selected.accessibleName)
    });
    event.redaction.level = 'metadataOnly';
    postEvents([event]);
  }

  function postElementPickerResult(request, status, selected, errorCode) {
    postEnvelope({
      v: 1,
      kind: 'browser.diagnostics.elementPickerResult',
      browserSessionId: config.browserSessionId,
      viewId: config.viewId,
      navigationGeneration: config.navigationGeneration,
      collector: config.collector,
      result: {
        v: 1,
        pickerRequestId: request.pickerRequestId,
        viewId: config.viewId,
        navigationGeneration: config.navigationGeneration,
        tier: 'injectedPage',
        status: status,
        audited: true,
        ...(selected && selected.backendNodeRef ? { backendNodeRef: selected.backendNodeRef } : {}),
        ...(selected && selected.selectorPath ? { selectorPath: selected.selectorPath } : {}),
        ...(selected && selected.rect ? { rect: selected.rect } : {}),
        ...(selected && selected.accessibleName ? { accessibleName: selected.accessibleName } : {}),
        ...(selected && selected.tag ? { tag: selected.tag } : {}),
        ...(selected && selected.role ? { role: selected.role } : {}),
        ...(selected && selected.previous !== undefined ? { previous: selected.previous, next: selected.next } : {}),
        ...(selected && selected.componentName ? { componentName: selected.componentName } : {}),
        ...(selected && selected.sourceLocation ? { sourceLocation: selected.sourceLocation } : {}),
        ...(errorCode ? { errorCode: errorCode } : {})
      }
    });
  }

  function clearPickerHighlight() {
    if (!highlightedPickerNode) return;
    try {
      highlightedPickerNode.style.outline = highlightedPickerOutline;
    } catch (_error) {
      // Ignore highlight cleanup failures in page-owned DOM.
    }
    highlightedPickerNode = null;
    highlightedPickerOutline = '';
  }

  function setPickerHighlight(node) {
    if (node === highlightedPickerNode) return;
    clearPickerHighlight();
    highlightedPickerNode = node;
    try {
      highlightedPickerOutline = node.style.outline || '';
      node.style.outline = '2px solid Highlight';
    } catch (_error) {
      highlightedPickerNode = null;
      highlightedPickerOutline = '';
    }
  }

  function teardownElementPicker() {
    if (!activePicker) return;
    window.removeEventListener('mouseover', activePicker.handleMouseOver, true);
    window.removeEventListener('click', activePicker.handleClick, true);
    window.removeEventListener('keydown', activePicker.handleKeyDown, true);
    clearPickerHighlight();
    activePicker = null;
  }

  function selectedElementPayload(node, includeSiblings) {
    ${PICKED_ELEMENT_REFERENCE_RUNTIME}
    return {
      backendNodeRef: backendNodeRefFor(node),
      ...describePickedElement(node, includeSiblings)
    };
  }

  function startElementPicker(request) {
    if (request.diagnosticsInteractionEnabled !== true) {
      postElementPickerResult(request, 'blocked', undefined, 'collector_denied');
      return;
    }
    if (request.point) {
      var node = document.elementFromPoint(request.point.x, request.point.y);
      const selected = node ? (request.preview === true ? previewPickedElement(node)
        : selectedElementPayload(node, request.includeSiblings === true)) : undefined;
      postElementPickerResult(request, node ? 'selected' : 'cancelled', selected);
      return;
    }
    teardownElementPicker();

    function handleMouseOver(event) {
      if (!event || !event.target || event.target === document.documentElement) return;
      setPickerHighlight(event.target);
    }

    function handleClick(event) {
      if (!event || !event.target) return;
      event.preventDefault();
      event.stopPropagation();
      var selected = selectedElementPayload(event.target);
      // Diagnostic metadata keeps the structural position. The result carries the page identity.
      const position = selectorPathFor(event.target, { maxDepth: 8 });
      emitPickerState(request, 'selected', { ...selected, selectorPath: position ? 'read-only=' + position : undefined });
      postElementPickerResult(request, 'selected', selected);
      teardownElementPicker();
    }

    function handleKeyDown(event) {
      if (!event || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      emitPickerState(request, 'cancelled');
      postElementPickerResult(request, 'cancelled');
      teardownElementPicker();
    }

    activePicker = {
      request: request,
      handleMouseOver: handleMouseOver,
      handleClick: handleClick,
      handleKeyDown: handleKeyDown
    };
    window.addEventListener('mouseover', handleMouseOver, true);
    window.addEventListener('click', handleClick, true);
    window.addEventListener('keydown', handleKeyDown, true);
    emitPickerState(request, 'active');
  }

  function handleElementPickerCommand(message) {
    if (!isCurrentElementPickerCommand(message)) return;
    var request = message.request;
    if (request.action === 'cancel') {
      teardownElementPicker();
      emitPickerState(request, 'cancelled');
      postElementPickerResult(request, 'cancelled');
      return;
    }
    startElementPicker(request);
  }

  var automationTimers = [];
  ${INJECTED_AUTOMATION_DIALOG_RUNTIME}

  function isCurrentAutomationCommand(message) {
    return message
      && message.kind === 'browser.injectedRuntime.command'
      && message.module === 'automation'
      && message.runtimeId === runtime.runtimeId
      && message.browserSessionId === config.browserSessionId
      && message.viewId === config.viewId
      && message.navigationGeneration === config.navigationGeneration
      && message.collectorId === config.collector.collectorId
      && message.nonce === config.collector.nonce;
  }

  function postAutomationResult(command, startedAt, ok, data, errorCode, stale, activeTarget) {
    postEnvelope({
      v: 1,
      kind: 'browser.injectedRuntime.result',
      ...(activeTarget ? { phase: 'target', activeTarget: activeTarget } : {}),
      runtimeId: runtime.runtimeId,
      collectorId: config.collector.collectorId,
      nonce: config.collector.nonce,
      browserSessionId: config.browserSessionId,
      viewId: config.viewId,
      navigationGeneration: config.navigationGeneration,
      ...(command.frameId ? { frameId: command.frameId } : {}),
      commandId: command.commandId,
      capabilityVersion: command.capabilityVersion || config.collector.version,
      module: 'automation',
      ok: ok === true,
      fidelity: 'injectedPage',
      trusted: false,
      stale: stale === true,
      durationMs: Math.max(0, now() - startedAt),
      ...(errorCode ? { errorCode: errorCode } : {}),
      data: withAutomationDialogSummary(data || {})
    });
  }

  function withAutomationDialogSummary(data) {
    var dialogs = automationDialogSummary();
    return dialogs ? Object.assign({}, data, { javascriptDialogs: dialogs }) : data;
  }

  function summarizeAutomationRect(node) {
    var rect = rectFor(node);
    if (!rect) return undefined;
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    };
  }

  function summarizeAutomationElement(node) {
    var accessibleName = accessibleNameFor(node);
    var rect = summarizeAutomationRect(node);
    return {
      tagName: String(node && node.tagName || '').toLowerCase().slice(0, 64),
      ...(node && typeof node.getAttribute === 'function' && node.getAttribute('role') ? {
        role: String(node.getAttribute('role')).slice(0, 64)
      } : {}),
      ...(node && typeof node.getAttribute === 'function' && node.getAttribute('data-testid') ? {
        testIdAvailable: true
      } : {}),
      accessibleNameAvailable: accessibleName.length > 0,
      rectAvailable: Boolean(rect),
      ...(rect ? { rect: rect } : {})
    };
  }

  var parseLocator = ${parseLocator.toString()};
  var prepareBrowserFieldValue = ${prepareBrowserFieldValue.toString()};
  var setBrowserCheckableField = ${setBrowserCheckableField.toString()};
  var normalizeBrowserAutomationLocator = ${normalizeBrowserAutomationLocator.toString()};
  var namesBrowserAutomationTarget = ${namesBrowserAutomationTarget.toString()};
  var readBrowserAutomationFieldValue = ${readBrowserAutomationFieldValue.toString()};
  var isBrowserElementDisabled = ${isBrowserElementDisabled.toString()};
  var readBrowserFocusedElement = ${readBrowserFocusedElement.toString()};
  var resolveBrowserTextEntryTarget = ${resolveBrowserTextEntryTarget.toString()};
  ${BROWSER_LOCATOR_READERS_RUNTIME}
  var resolveBrowserLocatorElements = ${resolveBrowserLocatorElements.toString()};
  var resolveBrowserPointerTarget = ${resolveBrowserPointerTarget.toString()};

  function locatorElements(locator, allowReadOnly) {
    return locator ? resolveBrowserLocatorElements(locator, document, readName, readRole, newContextReader(), allowReadOnly) : [];
  }

  function queryAutomationElements(payload) {
    return locatorElements(normalizeBrowserAutomationLocator(payload || {}), true);
  }

  function automationEditTarget(payload, mode) {
    return resolveAutomationTarget(normalizeBrowserAutomationLocator(payload || {}), mode);
  }

  function resolveAutomationTarget(locator, mode) {
    return resolveBrowserPointerTarget(locatorElements(locator), function (element) {
      return window.getComputedStyle(element).visibility;
    }, mode, locator);
  }

  // Returns whether the event actually reached the page. The construction/dispatch failure used to
  // be swallowed here while the calling verb still posted 'ok: true, matched: true' — an agent told
  // a click succeeded when nothing was dispatched. The page's own reaction stays untrusted (a
  // handler that throws is the page's business), but whether WE dispatched is a fact the caller
  // needs, so this reports it the same way 'dispatchAutomationKeyEvent' already does.
  function dispatchAutomationEvent(node, type) {
    try {
      var event;
      if (typeof MouseEvent === 'function' && (type === 'click' || type === 'mousedown' || type === 'mouseup' || type === 'mouseover')) {
        event = new MouseEvent(type, { bubbles: true, cancelable: true, view: window });
      } else if (typeof Event === 'function') {
        event = new Event(type, { bubbles: true, cancelable: true });
      } else if (document.createEvent) {
        event = document.createEvent('Event');
        event.initEvent(type, true, true);
      }
      if (!event || !node || typeof node.dispatchEvent !== 'function') return false;
      node.dispatchEvent(event);
      return true;
    } catch (_error) {
      return false;
    }
  }

  var locatorChangeError = ${browserLocatorChangeError.toString()};

  function setAutomationValue(node, prepared, locateField) {
    var matched = false;
    try {
      prepared.set.call(node, prepared.value);
      matched = true;
      if (!dispatchAutomationEvent(node, 'input')) return { errorCode: 'runtime_unavailable', matched: matched };
      var errorCode = locateField && node.isConnected && locatorChangeError(node, locateField());
      if (errorCode) return { errorCode: errorCode, matched: matched };
      if (!dispatchAutomationEvent(node, 'change')) return { errorCode: 'runtime_unavailable', matched: matched };
      var target = locateField ? locateField() : { element: node.isConnected ? node : readBrowserFocusedElement(document) };
      var current = target.element;
      errorCode = target.errorCode || (locateField && node.isConnected && locatorChangeError(node, target))
        || (current && isNativeTextField(current) && current.value === prepared.value ? null : 'field_value_rejected');
      return { errorCode: errorCode, matched: matched };
    } catch (_error) {
      return { errorCode: 'runtime_unavailable', matched: matched };
    }
  }

  function insertAutomationText(editor, text, append, confirmTarget) {
    var root = editor.getRootNode();
    var selection = root.getSelection?.() || document.getSelection();
    if (!selection) return false;
    if (!append || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) {
      selection.selectAllChildren(editor);
      if (append) selection.collapseToEnd();
    }
    // Let custom editors handle the input themselves. The browser's editing command retains the
    // selected markup and undo history and sends the input event if it performs the insertion.
    var beforeInput = new InputEvent('beforeinput', {
      bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: text
    });
    var useDefault = editor.dispatchEvent(beforeInput);
    return confirmTarget() && (!useDefault || document.execCommand('insertText', false, text)) && confirmTarget();
  }

  function handleAutomationSnapshot(command, startedAt) {
    postAutomationResult(command, startedAt, true, {
      url: sanitizeUrl(window.location.href || ''),
      readyState: String(document.readyState || ''),
      titleAvailable: Boolean(document.title || ''),
      viewport: {
        width: Number(window.innerWidth || 0),
        height: Number(window.innerHeight || 0)
      }
    });
  }

  function handleAutomationQuery(command, startedAt) {
    var elements = queryAutomationElements(command.payload || {});
    postAutomationResult(command, startedAt, true, {
      elementCount: elements.length,
      elements: elements.map(summarizeAutomationElement)
    });
  }

  function confirmAutomationTarget(command, startedAt, node, mode) {
    var errorCode = locatorChangeError(node, automationEditTarget(command.payload, mode));
    if (!errorCode) return true;
    postAutomationResult(command, startedAt, false, {}, errorCode);
    return false;
  }

  function handleAutomationClick(command, startedAt, node) {
    try {
      if (isBrowserElementDisabled(node)) {
        postAutomationResult(command, startedAt, false, {}, 'field_value_rejected');
        return;
      }
      if (typeof node.focus === 'function') {
        node.focus();
        if (!confirmAutomationTarget(command, startedAt, node, 'rendered')) return;
      }
      if (isBrowserElementDisabled(node)) {
        postAutomationResult(command, startedAt, false, {}, 'field_value_rejected');
        return;
      }
      var pressed = dispatchAutomationEvent(node, 'mousedown');
      var released = dispatchAutomationEvent(node, 'mouseup');
      var errorCode = pressed && released ? locatorChangeError(node, automationEditTarget(command.payload, 'rendered')) : 'runtime_unavailable';
      if (!errorCode && isBrowserElementDisabled(node)) errorCode = 'field_value_rejected';
      if (errorCode || !dispatchAutomationEvent(node, 'click')) {
        postAutomationResult(command, startedAt, false, pressed ? { matched: true } : {}, errorCode || 'runtime_unavailable');
        return;
      }
      postAutomationResult(command, startedAt, true, {
        matched: true,
        element: summarizeAutomationElement(node)
      });
    } catch (_error) {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
    }
  }

  function isNativeTextField(node) {
    return node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
  }

  function handleAutomationType(command, startedAt, node) {
    var payload = command.payload || {};
    var directEdit = command.commandName === 'setValue';
    var text = readBrowserAutomationFieldValue(payload, directEdit ? 'setValue' : 'type');
    if (text === null) {
      postAutomationResult(command, startedAt, false, {}, 'unsupported_action');
      return;
    }
    var append = !directEdit && payload.append !== false;
    try {
      var focused = !node;
      var target = node || readBrowserFocusedElement(document);
      var mode = directEdit ? 'allowHidden' : 'rendered';
      function resolveField() {
        return target && resolveBrowserTextEntryTarget(target, isBrowserElementDisabled, directEdit ? 'setValue' : 'type');
      }
      var field = resolveField();
      if (!field) {
        postAutomationResult(command, startedAt, false, {}, 'field_value_rejected');
        return;
      }
      function focusField() {
        field.focus();
        if (!focused && !confirmAutomationTarget(command, startedAt, node, mode)) return false;
        if (resolveField() === field) return true;
        postAutomationResult(command, startedAt, false, {}, 'field_value_rejected');
        return false;
      }
      if (isNativeTextField(field)) {
        var checkable = directEdit && setBrowserCheckableField(field, text, function (control) {
          return locatorChangeError(control, automationEditTarget(payload, mode));
        });
        if (checkable) {
          if (checkable.errorCode) {
            postAutomationResult(command, startedAt, false, { matched: checkable.matched }, checkable.errorCode);
            return;
          }
        } else {
          var prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          var prepared = prepareBrowserFieldValue(field, (append ? field.value : '') + text, prototype);
          if (!prepared) {
            postAutomationResult(command, startedAt, false, {}, 'field_value_rejected');
            return;
          }
          if (!directEdit || field.value !== prepared.value) {
            if (!focusField()) return;
            var result = setAutomationValue(field, prepared, focused ? null : function () {
              return automationEditTarget(payload, mode);
            });
            if (result.errorCode) {
              postAutomationResult(command, startedAt, false, { matched: result.matched }, result.errorCode);
              return;
            }
          }
        }
      } else {
        if (!focusField()) return;
        var errorCode;
        function confirmEditor() {
          errorCode = !focused ? locatorChangeError(node, automationEditTarget(payload, mode)) : undefined;
          if (!errorCode && readBrowserFocusedElement(document) !== field) errorCode = 'field_value_rejected';
          return !errorCode;
        }
        if (readBrowserFocusedElement(document) !== field) {
          postAutomationResult(command, startedAt, false, {}, 'field_value_rejected');
          return;
        }
        if (!insertAutomationText(field, text, append, confirmEditor)) {
          postAutomationResult(command, startedAt, false, errorCode ? { matched: true } : {}, errorCode || 'field_value_rejected');
          return;
        }
      }
      postAutomationResult(command, startedAt, true, {
        matched: true,
        textLength: text.length,
        element: summarizeAutomationElement(field)
      });
    } catch (_error) {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
    }
  }

  function automationFileFrom(descriptor) {
    if (!descriptor || typeof descriptor !== 'object' || typeof descriptor.name !== 'string'
        || !descriptor.name || descriptor.name === '.' || descriptor.name === '..'
        || /[\\\\/\u0000]/.test(descriptor.name) || typeof descriptor.text !== 'string') return null;
    var name = descriptor.name;
    var mimeType = typeof descriptor.mimeType === 'string' ? descriptor.mimeType : 'application/octet-stream';
    // 'text' is the only content field: the egress redactor already reduces that key to a length,
    // so uploaded content can never reach a timeline. Binary is carried base64-encoded in it.
    var text = typeof descriptor.text === 'string' ? descriptor.text : '';
    try {
      if (descriptor.base64 === true) {
        var binary = atob(text);
        var bytes = new Uint8Array(binary.length);
        for (var index = 0; index < binary.length; index += 1) {
          bytes[index] = binary.charCodeAt(index);
        }
        return new File([bytes], name, { type: mimeType });
      }
      return new File([text], name, { type: mimeType });
    } catch (_error) {
      return null;
    }
  }

  function handleAutomationUpload(command, startedAt) {
    var payload = command.payload || {};
    var target = automationEditTarget(payload, 'fileInput');
    var node = target.element;
    if (!node) {
      postAutomationResult(command, startedAt, false, {}, target.errorCode);
      return;
    }
    var descriptors = Array.isArray(payload.files) ? payload.files : [];
    if (descriptors.length < 1 || (descriptors.length > 1 && !node.multiple)) {
      postAutomationResult(command, startedAt, false, {}, 'unsupported_action');
      return;
    }
    if (typeof DataTransfer !== 'function' || typeof File !== 'function') {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
      return;
    }
    try {
      var transfer = new DataTransfer();
      var attached = 0;
      for (var index = 0; index < descriptors.length; index += 1) {
        var file = automationFileFrom(descriptors[index]);
        if (!file) {
          postAutomationResult(command, startedAt, false, {}, 'unsupported_action');
          return;
        }
        transfer.items.add(file);
        attached += 1;
      }
      if (attached < 1) {
        postAutomationResult(command, startedAt, false, {}, 'unsupported_action');
        return;
      }
      node.files = transfer.files;
      if (!node.files || node.files.length !== descriptors.length) {
        postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
        return;
      }
      var notified = dispatchAutomationEvent(node, 'input');
      notified = dispatchAutomationEvent(node, 'change') && notified;
      if (!notified) {
        postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
        return;
      }
      postAutomationResult(command, startedAt, true, {
        matched: true,
        fileCount: attached,
        element: summarizeAutomationElement(node)
      });
    } catch (_error) {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
    }
  }

  // Same contract as 'dispatchAutomationEvent': the return value is whether we dispatched.
  function dispatchAutomationDragEvent(node, type, transfer) {
    try {
      var event;
      if (typeof DragEvent === 'function') {
        event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer });
      } else if (typeof MouseEvent === 'function') {
        event = new MouseEvent(type, { bubbles: true, cancelable: true, view: window });
        try { event.dataTransfer = transfer; } catch (_assignError) { /* read-only in old engines */ }
      }
      if (!event || !node || typeof node.dispatchEvent !== 'function') return false;
      node.dispatchEvent(event);
      return true;
    } catch (_error) {
      return false;
    }
  }

  function handleAutomationDrag(command, startedAt) {
    var payload = command.payload || {};
    var from = automationEditTarget({ locator: payload.from || payload.locator || payload.source }, 'rendered');
    var to = automationEditTarget({ locator: payload.to || payload.target || payload.destination }, 'rendered');
    var source = from.element;
    var target = to.element;
    if (!source || !target) {
      postAutomationResult(command, startedAt, false, {}, from.errorCode || to.errorCode);
      return;
    }
    if (typeof DataTransfer !== 'function') {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
      return;
    }
    try {
      var transfer = new DataTransfer();
      var dragged = dispatchAutomationDragEvent(source, 'dragstart', transfer);
      dragged = dispatchAutomationDragEvent(target, 'dragenter', transfer) && dragged;
      dragged = dispatchAutomationDragEvent(target, 'dragover', transfer) && dragged;
      dragged = dispatchAutomationDragEvent(target, 'drop', transfer) && dragged;
      dragged = dispatchAutomationDragEvent(source, 'dragend', transfer) && dragged;
      if (!dragged) {
        postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
        return;
      }
      postAutomationResult(command, startedAt, true, {
        matched: true,
        source: summarizeAutomationElement(source),
        target: summarizeAutomationElement(target)
      });
    } catch (_error) {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
    }
  }

  // 'hover', 'press' and 'focus' were advertised as available by the capability matrix while the
  // command router had no case for them, so each one round-tripped to 'unsupported_action' at the
  // engine. Found by the UB-1 matrix pass; these are the missing halves of that promise.
  function handleAutomationHover(command, startedAt) {
    var target = automationEditTarget(command.payload || {}, 'rendered');
    var node = target.element;
    if (!node) {
      postAutomationResult(command, startedAt, false, {}, target.errorCode);
      return;
    }
    try {
      var hovered = dispatchAutomationEvent(node, 'mouseover');
      hovered = dispatchAutomationEvent(node, 'mousemove') && hovered;
      if (!hovered) {
        postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
        return;
      }
      postAutomationResult(command, startedAt, true, {
        matched: true,
        element: summarizeAutomationElement(node)
      });
    } catch (_error) {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
    }
  }

  function handleAutomationFocus(command, startedAt, node) {
    try {
      if (typeof node.focus !== 'function') {
        postAutomationResult(command, startedAt, false, {}, 'unsupported_action');
        return;
      }
      node.focus();
      // An unfocused document can update activeElement without emitting focus.
      if (document.activeElement === node && typeof document.hasFocus === 'function' && document.hasFocus() === false) {
        dispatchAutomationEvent(node, 'focus');
      }
      if (!confirmAutomationTarget(command, startedAt, node, 'rendered')) return;
      // A following type or press without a locator goes to the focused element.
      if (document.activeElement !== node) {
        postAutomationResult(command, startedAt, false, {}, 'selector_not_found');
        return;
      }
      postAutomationResult(command, startedAt, true, {
        matched: true,
        element: summarizeAutomationElement(node)
      });
    } catch (_error) {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
    }
  }

  function dispatchAutomationKeyEvent(node, type, payload) {
    try {
      if (typeof KeyboardEvent !== 'function') return false;
      var modifiers = Array.isArray(payload.modifiers) ? payload.modifiers : [];
      var event = new KeyboardEvent(type, {
        bubbles: true,
        cancelable: true,
        key: String(payload.key || ''),
        code: String(payload.code || payload.key || ''),
        altKey: modifiers.indexOf('alt') !== -1,
        ctrlKey: modifiers.indexOf('control') !== -1,
        metaKey: modifiers.indexOf('meta') !== -1,
        shiftKey: modifiers.indexOf('shift') !== -1
      });
      var target = node || document.activeElement || document.body;
      if (!target || typeof target.dispatchEvent !== 'function') return false;
      target.dispatchEvent(event);
      return true;
    } catch (_error) {
      return false;
    }
  }

  function handleAutomationPress(command, startedAt, node) {
    var payload = command.payload || {};
    var key = String(payload.key || '');
    if (!key) {
      postAutomationResult(command, startedAt, false, {}, 'unsupported_action');
      return;
    }
    // A locator is optional: with none, the key goes to whatever currently holds focus, which is
    // how a caller follows 'type' with Enter.
    if (node && typeof node.focus === 'function') {
      try { node.focus(); } catch (_error) { /* page may refuse focus */ }
      if (!confirmAutomationTarget(command, startedAt, node, 'rendered')) return;
      if (document.activeElement !== node) {
        postAutomationResult(command, startedAt, false, {}, 'selector_not_found');
        return;
      }
    }
    var down = dispatchAutomationKeyEvent(node, 'keydown', payload);
    dispatchAutomationKeyEvent(node, 'keyup', payload);
    if (!down) {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
      return;
    }
    postAutomationResult(command, startedAt, true, {
      matched: true,
      keyLength: key.length,
      target: node ? 'element' : 'activeElement'
    });
  }

  function handleAutomationScroll(command, startedAt) {
    var payload = command.payload || {};
    var deltaX = Number(payload.deltaX || 0);
    var deltaY = Number(payload.deltaY || payload.y || 0);
    var target = namesBrowserAutomationTarget(payload) ? automationEditTarget(payload, 'rendered') : null;
    if (target && target.errorCode) {
      postAutomationResult(command, startedAt, false, {}, target.errorCode);
      return;
    }
    var node = target?.element;
    try {
      if (node && typeof node.scrollBy === 'function') {
        node.scrollBy(deltaX, deltaY);
      } else if (node) {
        node.scrollLeft = Number(node.scrollLeft || 0) + deltaX;
        node.scrollTop = Number(node.scrollTop || 0) + deltaY;
      } else if (typeof window.scrollBy === 'function') {
        window.scrollBy(deltaX, deltaY);
      }
      postAutomationResult(command, startedAt, true, {
        deltaX: deltaX,
        deltaY: deltaY,
        target: node ? 'element' : 'window'
      });
    } catch (_error) {
      postAutomationResult(command, startedAt, false, {}, 'runtime_unavailable');
    }
  }

  var matchAutomationWait = ${synthesizeBrowserWaitMatcher()};
  var readAutomationCheck = ${synthesizeBrowserCheckMatcher()};
  var isSensitiveCheckElement = ${synthesizeBrowserCheckPrivacyPredicate()};

  function handleAutomationWaitFor(command, startedAt) {
    var payload = command.payload || {};
    var pollMs = Math.max(25, Math.min(Number(payload.pollMs || 100), 1000));
    // The containing Action chooses expiry. Poll cadence is not another operation budget.
    var expiresAt = typeof payload.deadlineMs === 'number' ? payload.deadlineMs : undefined;
    var expectation = command.commandName === 'check' ? payload.expect : undefined;
    var locator = normalizeBrowserAutomationLocator(payload);
    var lastCheck;
    var settled = false;
    var pending = { commandId: command.commandId, cancel: function () { finish(false, 'user_canceled'); } };
    automationTimers.push(pending);

    function finish(ok, errorCode, data) {
      if (settled) return;
      settled = true;
      if (timerId) {
        clearTimeout(timerId);
      }
      automationTimers = automationTimers.filter(function (wait) { return wait !== pending; });
      postAutomationResult(command, startedAt, ok, data || {}, errorCode);
    }

    function check() {
      if (settled) return;
      if (expiresAt !== undefined && now() >= expiresAt) {
        if (lastCheck) finish(true, undefined, { check: lastCheck });
        else finish(false, 'timed_out');
        return;
      }
      if (expectation) {
        var observation = readAutomationCheck(expectation, expectation.kind === 'url'
          ? { url: sanitizeUrl(window.location.href) }
          : {
            elements: queryAutomationElements(payload),
            resolveTarget: resolveBrowserPointerTarget,
            readVisibility: function (element) { return window.getComputedStyle(element).visibility; },
            isSensitive: isSensitiveCheckElement,
          });
        if (observation.errorCode) {
          finish(false, observation.errorCode);
          return;
        }
        lastCheck = observation.check;
        if (lastCheck.met || expiresAt === undefined) {
          finish(true, undefined, observation);
          return;
        }
      } else {
        var match = matchAutomationWait({
          locator: locator,
          elements: locatorElements(locator, true),
          resolveTarget: resolveBrowserPointerTarget,
          readVisibility: function (element) { return window.getComputedStyle(element).visibility; },
        }, payload.condition);
        if (match) {
          if (match.errorCode) finish(false, match.errorCode);
          else finish(true, undefined, match.present ? { matched: true } : match);
          return;
        }
      }
      timerId = setTimeout(function () {
        timerId = null;
        check();
      }, expiresAt === undefined ? pollMs : Math.min(pollMs, Math.max(0, expiresAt - now())));
    }

    var timerId = null;
    check();
  }

  function handleAutomationCommand(message) {
    if (!isCurrentAutomationCommand(message)) return;
    if (message.commandName === 'cancel') {
      automationTimers.slice().forEach(function (wait) {
        if (wait.commandId === message.commandId) wait.cancel();
      });
      return;
    }
    var startedAt = now();
    var restoreDialogGuard = installAutomationDialogGuard(message.payload && message.payload.dialogResponse);
    try {
      if (${JSON.stringify(INJECTED_PAGE_AUTOMATION_ACTIONS.filter(({ action }) => isBrowserAutomationMutatingActionKind(action)).map(({ action }) => action))}.indexOf(message.commandName) !== -1) {
        var payload = message.payload || {};
        var visibleTarget = ${JSON.stringify(INJECTED_PAGE_AUTOMATION_ACTIONS.filter(({ handler }) => renderedTargetHandlers.has(handler)).map(({ action }) => action))}.indexOf(message.commandName) !== -1;
        var usesFocus = (message.commandName === 'type' || message.commandName === 'press') && !namesBrowserAutomationTarget(payload);
        var target = visibleTarget && !usesFocus ? automationEditTarget(payload, message.commandName === 'setValue' ? 'allowHidden' : 'rendered') : null;
        if (target && target.errorCode) {
          postAutomationResult(message, startedAt, false, {}, target.errorCode);
          return;
        }
        var node = target?.element;
        var rect = node && rectFor(node);
        var activeTarget = rect && (${normalizeBrowserActiveTargetRect.toString()})(rect, { width: window.innerWidth, height: window.innerHeight });
        var targetLabel = node && (${readBrowserActiveTargetLabel.toString()})(node, 512);
        if (activeTarget && targetLabel) activeTarget.label = targetLabel;
        if (activeTarget) postAutomationResult(message, startedAt, true, {}, undefined, false, activeTarget);
      }
      routeAutomationCommand(message, startedAt, node);
    } finally {
      restoreDialogGuard();
    }
  }

  function routeAutomationCommand(message, startedAt, node) {
    switch (message.commandName) {
      ${INJECTED_PAGE_AUTOMATION_ACTIONS.map(({ action, handler }) => `case '${action}': ${handler}(message, startedAt${renderedTargetHandlers.has(handler) ? ', node' : ''}); break;`).join('\n      ')}
      // Retained guest command alias; public admission uses queryElements.
      case 'locatorQuery':
        handleAutomationQuery(message, startedAt);
        break;
      case 'evaluate':
      case 'startElementPicker':
      case 'cancelElementPicker':
        postAutomationResult(message, startedAt, false, {}, 'blocked_by_policy');
        break;
      default:
        postAutomationResult(message, startedAt, false, {}, 'unsupported_action');
        break;
    }
  }

`;

export const INJECTED_DOM_SNAPSHOT_RUNTIME = `
  function countDomNodes(root) {
    // Structural counts only: number of element nodes and the deepest element nesting.
    // We never read textContent, attributes, or serialize markup — only walk element children.
    var elementCount = 0;
    var maxDepth = 0;
    var nodeCount = 0;
    try {
      if (!root || root.nodeType !== 1) {
        return { elementCount: 0, maxDepth: 0, nodeCount: 0 };
      }
      var stack = [{ node: root, depth: 1 }];
      var visited = 0;
      var maxVisited = 20000;
      while (stack.length > 0 && visited < maxVisited) {
        var current = stack.pop();
        var node = current.node;
        if (!node || node.nodeType !== 1) continue;
        visited += 1;
        nodeCount += 1;
        elementCount += 1;
        if (current.depth > maxDepth) maxDepth = current.depth;
        var children = node.children;
        if (children && typeof children.length === 'number') {
          for (var index = 0; index < children.length; index += 1) {
            stack.push({ node: children[index], depth: current.depth + 1 });
          }
        }
      }
    } catch (_error) {
      // Best-effort structural walk only; never throws page content into diagnostics.
    }
    return { elementCount: elementCount, maxDepth: maxDepth, nodeCount: nodeCount };
  }

  function emitDomSnapshot() {
    var root;
    try {
      root = document && document.documentElement;
    } catch (_error) {
      root = null;
    }
    if (!root) {
      postEvents([unavailableEvent('pageInfo', 'collector_unavailable')]);
      return;
    }
    var counts = countDomNodes(root);
    var readyState;
    try {
      readyState = String(document.readyState || '');
    } catch (_error) {
      readyState = '';
    }
    postEvents([baseEvent('pageInfo', 'pageInfo.domSnapshot', {
      nodeCount: counts.nodeCount,
      elementCount: counts.elementCount,
      maxDepth: counts.maxDepth,
      ...(readyState ? { readyState: readyState } : {})
    })]);
  }

`;
