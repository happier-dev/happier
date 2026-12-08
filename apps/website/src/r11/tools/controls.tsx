import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * The form and output pieces the four tool islands share. Client-safe: nothing here touches `window` during render,
 * so the server markup and the first client render match.
 */

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="tl-field">
      <label className="tl-field__label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint ? <div className="tl-field__hint">{hint}</div> : null}
    </div>
  );
}

export function TextInput({
  label,
  value,
  onChange,
  placeholder,
  hint,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: ReactNode;
  type?: 'text' | 'url' | 'date' | 'email';
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <input
          id={id}
          className="tl-input"
          type={type}
          value={value}
          placeholder={placeholder}
          spellCheck={type === 'text'}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
    </Field>
  );
}

export function TextArea({
  label,
  value,
  onChange,
  placeholder,
  hint,
  rows = 3,
  mono = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: ReactNode;
  rows?: number;
  mono?: boolean;
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <textarea
          id={id}
          className={`tl-input tl-input--area${mono ? ' tl-input--mono' : ''}`}
          rows={rows}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
    </Field>
  );
}

/** A small set of mutually exclusive choices drawn as one segmented control (native radios underneath). */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  hideLabel = false,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  hideLabel?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className="tl-seg">
      <legend className={hideLabel ? 'sr' : 'tl-field__label'}>{label}</legend>
      <div className="tl-seg__track">
        {options.map((option) => (
          <label
            key={option.value}
            className="tl-seg__opt"
            data-on={option.value === value ? '' : undefined}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Copy to the clipboard; the label confirms for a moment and a live region announces it. */
export function CopyButton({
  text,
  label = 'Copy',
  variant = 'ghost',
}: {
  text: string;
  label?: string;
  variant?: 'ghost' | 'solid';
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 1800);
  };

  return (
    <button
      type="button"
      className={`btn btn--${variant} tl-btn`}
      onClick={copy}
    >
      <span aria-live="polite">
        {state === 'copied'
          ? 'Copied'
          : state === 'failed'
            ? 'Select and copy'
            : label}
      </span>
    </button>
  );
}

export function DownloadButton({
  text,
  filename,
}: {
  text: string;
  filename: string;
}) {
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([text], { type: 'text/plain;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return (
    <button type="button" className="btn btn--ghost tl-btn" onClick={download}>
      Download
    </button>
  );
}

/** A file's worth of output: a bar with its name and actions, then the text. */
export function CodeOutput({
  label,
  text,
  actions,
  tabs,
}: {
  label?: string;
  text: string;
  actions: ReactNode;
  tabs?: ReactNode;
}) {
  return (
    <div className="tl-out">
      <div className="tl-out__bar">
        {tabs ?? <span className="tl-out__name mono">{label}</span>}
        <div className="tl-out__acts">{actions}</div>
      </div>
      <pre
        className="tl-out__code"
        tabIndex={0}
        aria-label={label ? `${label} output` : 'Output'}
      >
        <code>{text}</code>
      </pre>
    </div>
  );
}
