/** The small controls the Effects and Color grading sections share: choice, switch, slider, number and effect row. */
import type { HappierValueFieldNumber } from '@happier-dev/plugin-ui/presentation';
import type { KeyboardEvent, ReactNode } from 'react';
import { DesignLiveRange } from './designEditorParts.js';
import { Field } from './designField.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';
import { say } from '../designText.js';

export function moveSegmentedChoice(
  event: KeyboardEvent<HTMLDivElement>,
  chosen: number,
  count: number,
  onPick: (index: number) => void,
) {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  // The canvas moves the selected layer on the same keys.
  event.stopPropagation();
  const next = (Math.max(chosen, 0) + step + count) % count;
  event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')[next]?.focus();
  onPick(next);
}

/** A two-to-four option choice, all visible: one Tab stop, the arrow keys move the choice. */
export function Segmented<T extends string>({
  name,
  value,
  options,
  onPick,
  disabled,
  describedBy,
}: {
  name: string;
  value: T | undefined;
  options: ReadonlyArray<readonly [value: T, text: string, icon?: DesignIconName]>;
  onPick: (value: T) => void;
  disabled?: boolean;
  /** The id of the line that says what the chosen option does. */
  describedBy?: string;
}) {
  const chosen = options.findIndex(([option]) => option === value);
  return (
    <div className="dce-seg" role="radiogroup" aria-label={name} aria-describedby={describedBy}
      onKeyDown={disabled ? undefined : (event) => moveSegmentedChoice(event, chosen, options.length, next => onPick(options[next]![0]))}>
      {options.map(([option, text, icon], index) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={value === option}
          tabIndex={index === Math.max(chosen, 0) ? 0 : -1}
          className={value === option ? 'on' : ''}
          disabled={disabled}
          onClick={() => {
            if (value !== option) onPick(option);
          }}
        >
          {icon ? <DesignIcon name={icon} size={14} /> : null}
          {text}
        </button>
      ))}
    </div>
  );
}

/** A boolean, drawn at the shared switch metrics (`--dce-switch-*`). */
export function DesignSwitch({
  name,
  on,
  onFlip,
  disabled,
}: {
  name: string;
  on: boolean;
  onFlip: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={name}
      className="dce-switch"
      disabled={disabled}
      onClick={onFlip}
    >
      <i />
    </button>
  );
}

/** The switch's own look, for the editor and the Session card. */
export const DESIGN_SWITCH_CSS = `.dce-switch{position:relative;flex:none;width:var(--dce-switch-w);height:var(--dce-switch-h);padding:0;border-radius:calc(var(--dce-switch-h) / 2);background:var(--happier-plugin-color-control,var(--dce-field));box-shadow:inset 0 0 0 1px var(--dce-border);transition:background .15s}
.dce-switch i{position:absolute;top:var(--dce-switch-pad);left:var(--dce-switch-pad);width:var(--dce-switch-thumb);height:var(--dce-switch-thumb);border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform .15s}
.dce-switch[aria-checked="true"]{background:var(--dce-sel);box-shadow:none}
.dce-switch[aria-checked="true"] i{transform:translateX(var(--dce-switch-travel))}
.dce-switch:disabled{opacity:.5}
.dce-switch:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.dce-switch,.dce-switch i{transition:none}}`;

/** A labelled slider that commits once per gesture. */
export function Slider({
  name,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onPreview,
  onCommit,
  disabled,
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  /** The value while the drag is still going. */
  onPreview?: (value: number) => void;
  onCommit: (value: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="dce-fx-slider">
      <span className="l">{name}</span>
      {disabled ? (
        <span className="v mono">
          {value}
          {unit}
        </span>
      ) : (
        <DesignLiveRange
          label={name}
          value={value}
          min={min}
          max={max}
          step={step}
          unit=""
          suffix={unit}
          onPreview={(next) => onPreview?.(Number(next))}
          onCommit={(next) => onCommit(Number(next))}
        />
      )}
    </div>
  );
}

export const numberField = (
  name: string,
  value: number,
  onCommit: ((value: number) => void) | undefined,
  lead: ReactNode = name,
  number: HappierValueFieldNumber = {},
) => (
  <Field
    lead={lead}
    label={name}
    value={String(value)}
    num
    number={number}
    {...(onCommit
      ? {
          onCommit: (typed: string) => {
            const next = Number.parseFloat(typed);
            if (Number.isFinite(next)) onCommit(next);
          },
        }
      : {})}
  />
);

/** An Effects list row: glyph, name, summary, then its editor and remove controls. */
export function EffectRow({
  icon,
  title,
  summary,
  actions,
  children,
}: {
  icon: DesignIconName;
  title: string;
  summary: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <div className={`dce-fx-row${children ? ' open' : ''}`}>
        <span className="g">
          <DesignIcon name={icon} size={15} />
        </span>
        <span className="t">{title}</span>
        <em className="mono">{summary}</em>
        {actions}
      </div>
      {children ? <div className="dce-fx-body">{children}</div> : null}
    </>
  );
}

export function RemoveButton({
  name,
  onRemove,
}: {
  name: string;
  onRemove: (() => void) | undefined;
}) {
  return onRemove ? (
    <button
      type="button"
      className="dce-ib"
      aria-label={say('plugins.design.ui.remove2', 'Remove {name}', { name })}
      title={say('plugins.design.ui.remove2', 'Remove {name}', { name })}
      onClick={onRemove}
    >
      <DesignIcon name="minus" size={14} />
    </button>
  ) : null;
}
