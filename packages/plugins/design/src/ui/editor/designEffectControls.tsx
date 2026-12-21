/** The small controls the Effects and Color grading sections share: choice, switch, slider, number and effect row. */
import type { ReactNode } from 'react';
import { DesignLiveRange } from './designEditorParts.js';
import { Field } from './designField.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';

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
      onKeyDown={(event) => {
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
        if (!step || disabled) return;
        event.preventDefault();
        // The canvas moves the selected layer on the same keys.
        event.stopPropagation();
        const next = (Math.max(chosen, 0) + step + options.length) % options.length;
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')[next]?.focus();
        onPick(options[next]![0]);
      }}>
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

/** A labelled slider that commits once per gesture. */
export function Slider({
  name,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onCommit,
  disabled,
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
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
          onPreview={() => {}}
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
) => (
  <Field
    lead={lead}
    label={name}
    value={String(value)}
    num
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
      aria-label={`Remove ${name}`}
      title={`Remove ${name}`}
      onClick={onRemove}
    >
      <DesignIcon name="minus" size={14} />
    </button>
  ) : null;
}
