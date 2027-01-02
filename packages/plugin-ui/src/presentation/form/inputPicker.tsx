import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Platform, View } from 'react-native';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { actionInputOptionValueKey, readActionInputOptionValue } from '@happier-dev/plugin-sdk/actions/input-hints';

import { useOptionalHappierUiAccessibility } from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import type { HappierActionInputField } from './actionInputFields.js';
import { HappierSpinner, iconMatchedSpinnerSize } from '../feedback/Spinner.js';
import { HAPPIER_BUTTON_DISABLED_OPACITY, resolveHappierButtonChrome, useHappierButtonMaterial } from '../interaction/buttonChrome.js';
import { HappierSurfaceGradientLayer } from '../layout/SurfaceGradientLayer.js';
import { HappierPressable, type HappierPressableStyleState } from '../interaction/Pressable.js';
import { happierDiscretePressStyle, happierInteractionTransitionStyle } from '../interaction/pressFeedback.js';
import type { HappierFocusable, HappierPortableStyle } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { useHappierTypeRoleStyle } from '../text/typeRole.js';

/** The declared field, input type and choice constraints needed by its picker. */
export type HappierInputPickerField = Pick<HappierActionInputField, 'inputType' | 'options' | 'optionsSourceId' | 'connectedAccountOptions' | 'allowCustomValue'>
  & Partial<Pick<HappierActionInputField, 'widget'>> & Readonly<{
  path: string;
  title: string;
}>;

/** One choice the field already shows, from the host's single options read. */
export type HappierInputPickerOption = Readonly<{
  value: unknown;
  label: string;
  description?: string;
  disabled?: boolean;
}>;

export type HappierInputPickerRequest = Readonly<{
  field: HappierInputPickerField;
  /** The field's current value; the picker starts from it and never changes it itself. */
  value: unknown;
  /**
   * Choices the field shows now. Declared field/type sources own inventory constraints;
   * an empty presentation list alone declares none.
   */
  options?: readonly HappierInputPickerOption[];
  /** Aborted when the field goes away; the host then answers `cancelled`. */
  signal: AbortSignal;
}>;

/**
 * What a picker settles to. `selected` carries a value the host already checked with the same
 * schema and options an agent's value meets; `cancelled` changes nothing; `error` is a field error
 * in the reader's language.
 */
export type HappierInputPickerResult =
  | Readonly<{ status: 'selected'; value: unknown }>
  | Readonly<{ status: 'cancelled' }>
  | Readonly<{ status: 'error'; message: string }>;

export type HappierInputPickerAffordance = Readonly<{
  /** The control's visible label, in the reader's language. */
  label: string;
  /** Its accessible name when the visible label alone does not say which field it chooses for. */
  accessibilityLabel?: string;
}>;

/**
 * The host's custom-picker port. The host owns which pickers are admitted, mounting the
 * plugin's picker, its lifetime and validating the answer; a form only asks. A field whose
 * type is unknown, removed, replaced or declares no picker gets `null` and keeps its ordinary
 * control, so its saved value stays as it is.
 */
export type HappierInputPickerPort = Readonly<{
  describe: (field: HappierInputPickerField) => HappierInputPickerAffordance | null;
  /** Whether this contributed type's schema defines a string for an advisory select. */
  allowsTextEntry?: (field: HappierInputPickerField) => boolean;
  /** Keep stable while the picking context is current; replacement cancels its open request. */
  pick: (request: HappierInputPickerRequest) => Promise<HappierInputPickerResult>;
}>;

const HappierInputPickerContext = createContext<HappierInputPickerPort | null>(null);

/** Installs the host's picker port for every typed field beneath it. Hosts provide it; authors do not. */
export function HappierInputPickerProvider(props: Readonly<{
  port: HappierInputPickerPort | null;
  children?: ReactNode;
}>): ReactElement {
  return <HappierInputPickerContext.Provider value={props.port}>{props.children}</HappierInputPickerContext.Provider>;
}

export function useHappierInputPickerPort(): HappierInputPickerPort | null {
  return useContext(HappierInputPickerContext);
}

export type HappierInputPickerState = Readonly<{
  allowsTextEntry: boolean;
  /** Null when this field has no admitted picker; the field keeps its ordinary control. */
  affordance: HappierInputPickerAffordance | null;
  /** The last attempt's field error, cleared by the next attempt or another value. */
  error: string | null;
  /** Opens the picker. Resolves once it settles; the field's value changes only on `selected`. */
  open: () => Promise<void>;
  /** The trigger's focus handle, so focus comes back to it when the picker closes. */
  controlRef: (instance: HappierFocusable | null) => void;
}>;

/**
 * One picker lifecycle for a typed field, shared by every form that renders one (Actions,
 * Workflows, widget setup and the public Form). It never writes on cancel or error, ignores an
 * answer that arrives after the field went away, and returns focus to the trigger.
 */
export function useHappierInputPicker(input: Readonly<{
  field: HappierInputPickerField;
  value: unknown;
  options?: readonly HappierInputPickerOption[];
  onSelect: (value: unknown) => void;
}>): HappierInputPickerState {
  const port = useHappierInputPickerPort();
  const affordance = port?.describe(input.field) ?? null;
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(input);
  latest.current = input;
  const currentValue = readActionInputOptionValue(input.value);
  const currentValueKey = currentValue === undefined ? null : actionInputOptionValueKey(currentValue);
  // Authors may replace Form hints without replacing the host port.
  // Resolved choices are supplied when opening and can refresh while the picker is in use.
  const contextSnapshot = [
    input.field.path,
    input.field.widget,
    input.field.inputType && ('hostType' in input.field.inputType
      ? ['host', input.field.inputType.hostType, input.field.inputType.hostType === 'usageQuery' ? input.field.inputType.field : undefined]
      : ['plugin', input.field.inputType.pluginId, input.field.inputType.localId]),
    currentValueKey,
    input.field.options,
    input.field.optionsSourceId,
    input.field.connectedAccountOptions,
    input.field.allowCustomValue,
  ];
  const contextSnapshotRef = useRef<{ rev: number; snapshot: unknown } | null>(null);
  if (
    contextSnapshotRef.current === null
    || !sameStrictJsonValue(contextSnapshotRef.current.snapshot, contextSnapshot, { omitUndefinedObjectMembers: true })
  ) {
    contextSnapshotRef.current = { rev: (contextSnapshotRef.current?.rev ?? 0) + 1, snapshot: contextSnapshot };
  }
  const contextKey = contextSnapshotRef.current.rev;
  const controlNode = useRef<HappierFocusable | null>(null);
  const attempt = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // Presentation can refresh while the same host still owns the request.
  // Replacing its picking callback retires that context; changing copy does not.
  const pick = port?.pick;
  useEffect(() => () => {
    attempt.current?.abort();
    attempt.current = null;
  }, [pick, contextKey]);
  // Another value, however it was chosen, answers the last attempt's error.
  useEffect(() => setError(null), [currentValueKey]);
  const controlRef = useCallback((instance: HappierFocusable | null) => {
    // The pressable releases its handle while busy; keep the last live one for the return.
    if (instance !== null) controlNode.current = instance;
  }, []);
  const open = useCallback(async () => {
    if (port === null) return;
    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    setError(null);
    const { field, value, options } = latest.current;
    const result = await port.pick({ field, value, ...(options === undefined ? {} : { options }), signal: controller.signal })
      .catch((): HappierInputPickerResult => ({ status: 'cancelled' }));
    if (controller.signal.aborted || attempt.current !== controller) {
      if (mounted.current && attempt.current === null) {
        // The host took the picker away while it was open; it says why.
        if (result.status === 'error') setError(result.message);
        restoreFocus(controlNode.current);
      }
      return;
    }
    attempt.current = null;
    if (result.status === 'selected') latest.current.onSelect(result.value);
    else if (result.status === 'error') setError(result.message);
    restoreFocus(controlNode.current);
  }, [port]);
  return { affordance, error, open, controlRef,
    allowsTextEntry: input.field.allowCustomValue === true && port?.allowsTextEntry?.(input.field) === true };
}

/** Back to the trigger, unless the reader already moved focus somewhere else on purpose. */
function restoreFocus(node: HappierFocusable | null): void {
  if (node === null) return;
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
  }
  node.focus();
}

/**
 * The custom-picker affordance beneath a typed field: a quiet secondary control that stays the
 * same width while the picker is open and announces itself busy.
 */
export function HappierInputPickerButton(props: Readonly<{
  picker: HappierInputPickerState;
  theme: HappierUiTheme;
  disabled?: boolean;
  testID?: string;
}>): ReactElement | null {
  const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion ?? false;
  const material = useHappierButtonMaterial(props.theme);
  const labelStyle = useHappierTypeRoleStyle('label', props.theme);
  const affordance = props.picker.affordance;
  if (affordance === null) return null;
  const disabled = props.disabled === true;
  const { foreground } = resolveHappierButtonChrome({ theme: props.theme, variant: 'secondary', disabled, focused: false });
  const resolveStyle = (state: HappierPressableStyleState): HappierPortableStyle => ({
    ...resolveHappierButtonChrome({ theme: props.theme, variant: 'secondary', disabled: state.disabled, focused: state.focused, pressed: state.pressed, ...material }).style,
    alignSelf: 'flex-start',
    opacity: state.disabled && !state.busy ? HAPPIER_BUTTON_DISABLED_OPACITY : 1,
    ...happierDiscretePressStyle(state.pressed && !state.disabled, reducedMotion),
    ...happierInteractionTransitionStyle(state, ['transform', 'opacity'], reducedMotion),
  });
  return (
    <HappierPressable
      testID={props.testID}
      accessibilityLabel={affordance.accessibilityLabel ?? affordance.label}
      disabled={disabled}
      onPress={props.picker.open}
      controlRef={props.picker.controlRef}
      style={resolveStyle}
    >
      {(state) => (
        <>
          <HappierSurfaceGradientLayer gradient={resolveHappierButtonChrome({ theme: props.theme, variant: 'secondary', disabled: state.disabled, focused: state.focused, pressed: state.pressed }).gradient} borderRadius={props.theme.radii.control} />
          {state.busy ? (
            <HappierSpinner
              size={iconMatchedSpinnerSize(props.theme.typography.label.fontSize)}
              color={foreground}
              testID={props.testID ? `${props.testID}-spinner` : undefined}
            />
          ) : null}
          <View style={state.busy ? { opacity: 0 } : undefined}>
            <HappierText style={{ ...labelStyle, color: foreground }}>{affordance.label}</HappierText>
          </View>
        </>
      )}
    </HappierPressable>
  );
}
