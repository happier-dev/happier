import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type {
  PluginUiActionReference,
  PluginUiActionControl,
  PluginUiActionControlController,
  PluginUiActionControlPresentation,
} from '@happier-dev/plugin-sdk/ui';
import { PluginError, type JsonValue, type PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import { usePluginHostApi } from '../hostApi/context.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { PluginUiPhoneSheetActionContext, type ButtonSize } from './Button.js';
import { usePluginTranslation } from './PluginUiProvider.js';
import { resolveAuthorText } from './resolveAuthorText.js';

export type ActionControlProps = Readonly<{
  action: PluginUiActionReference;
  /** Fresh preparation and original execution settlement; never a person-authorized executor. */
  controller: PluginUiActionControlController;
  /** Operands displayed by a host-supported in-place review. The host admits the confirm press. */
  reviewedInput?: JsonValue;
  title?: string;
  titleKey?: string;
  accessibilityLabel?: string;
  variant?: PluginUiActionControlPresentation['variant'];
  /** `small` beside a dense layout's small Buttons, where the host draws the control in place. A phone's foot keeps its own. */
  size?: ButtonSize;
  /** Leading glyph from the portable icon vocabulary. */
  icon?: PluginUiActionControlPresentation['icon'];
  /** One line under the title; the host then draws the control as a pressable row, not a button. */
  description?: string;
  /** The row leads somewhere (a Composer, a page): the host ends it in its disclosure chevron. */
  disclosure?: boolean;
  disabled?: boolean;
  signal?: PluginCancellationOptions['signal'];
  /** Unsupported or withdrawn hosts keep the author's explanation, with no raw-execution fallback. */
  fallback?: ReactNode;
  onUnavailable?: (error: unknown) => void;
}>;

/**
 * Registers a host-owned control. A same-realm host draws its button here, inside whatever
 * presentation hosts this declaration; a framed carrier (hosted-web) keeps it in the mount's slot
 * outside the iframe. The host owns the physical button either way. Presentation updates do not
 * replace the controller preparing a run.
 */
export function ActionControl(props: ActionControlProps): ReactNode {
  const host = usePluginHostApi();
  const renderInline = useOptionalPluginUiPresentationHost()?.renderActionControl;
  const translate = usePluginTranslation();
  const size = useContext(PluginUiPhoneSheetActionContext) ? 'sheet' as const : props.size;
  const title = resolveAuthorText(translate, props.title, props.titleKey)
    ?? translate('happier.plugin-ui.action.execute', 'Run');
  const { accessibilityLabel, disabled, variant, icon, description, disclosure, signal } = props;
  const actionKey = typeof props.action === 'string' ? `b:${props.action}`
    : `p:${props.action.pluginId.length}:${props.action.pluginId}:${props.action.localId}`;
  const nextPresentation: PluginUiActionControlPresentation = {
    title,
    ...(accessibilityLabel === undefined ? {} : { accessibilityLabel }),
    ...(disabled === undefined ? {} : { disabled }),
    ...(variant === undefined ? {} : { variant }),
    ...(icon === undefined ? {} : { icon }),
    ...(description === undefined ? {} : { description }),
    ...(disclosure === undefined ? {} : { disclosure }),
  };
  const latest = useRef(props);
  const presentation = useRef(nextPresentation);
  useLayoutEffect(() => {
    latest.current = props;
    presentation.current = nextPresentation;
  });
  const binding = useRef<PluginUiActionControl | null>(null);
  const [bound, setBound] = useState<PluginUiActionControl | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useLayoutEffect(() => {
    const lifetime = new AbortController();
    let mounted: PluginUiActionControl | undefined;
    // Settlement returns to the controller that prepared this invocation, even
    // if the author's current controller changes before the response arrives.
    let preparing = latest.current.controller;
    const retire = () => {
      lifetime.abort();
      if (binding.current === mounted) binding.current = null;
      setBound(null);
      mounted?.dispose();
    };
    signal?.addEventListener('abort', retire, { once: true });
    if (signal?.aborted) lifetime.abort();
    setUnavailable(false);
    if (!host.version().methods.includes('actionControl')) {
      setUnavailable(true);
      latest.current.onUnavailable?.(new PluginError({ code: 'unsupported_method' }));
      return () => { signal?.removeEventListener('abort', retire); retire(); };
    }
    void host.actionControl({ action: latest.current.action, presentation: presentation.current }, {
      prepare(options) {
        preparing = latest.current.controller;
        return preparing.prepare(options);
      },
      onSettled(execution) { preparing.onSettled(execution); },
    }, { signal, withdrawalSignal: lifetime.signal }).then(control => {
      if (lifetime.signal.aborted) { control.dispose(); return; }
      mounted = control;
      binding.current = control;
      setBound(control);
      // A render can update the presentation while admission is pending.
      void control.update(presentation.current).catch(error => {
        if (lifetime.signal.aborted) return;
        setUnavailable(true);
        latest.current.onUnavailable?.(error);
      });
    }, error => {
      if (lifetime.signal.aborted) return;
      setUnavailable(true);
      latest.current.onUnavailable?.(error);
    });
    return () => { signal?.removeEventListener('abort', retire); retire(); };
  }, [host, actionKey, signal]);

  useEffect(() => {
    const control = binding.current;
    if (!control) return;
    let active = true;
    void control.update(presentation.current).catch(error => {
      if (!active) return;
      setUnavailable(true);
      latest.current.onUnavailable?.(error);
    });
    return () => { active = false; };
  }, [host, actionKey, signal, title, accessibilityLabel, disabled, variant, icon, description, disclosure]);

  if (unavailable) return props.fallback ?? null;
  return renderInline ? renderInline({ control: bound, presentation: nextPresentation, reviewedInput: props.reviewedInput,
    ...(size === undefined ? {} : { size }) }) : null;
}

// The host draws it as a labelled button: in a stretching column it keeps its own width (`isHappierInlineControl`).
ActionControl.happierInlineControl = true as const;
// Folded into a phone page's ⋯ it stays mounted and the host draws it as a row of that menu (`splitHappierPageMenuRows`).
ActionControl.happierPageMenuRow = true as const;
