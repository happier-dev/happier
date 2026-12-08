import type { FormHTMLAttributes, KeyboardEvent, MouseEvent } from 'react';

/**
 * A form that submits inside a hosted-web frame. The host sandboxes plugin frames without `allow-forms`, and the
 * browser then blocks native submission before `submit` fires (Chromium logs "Blocked form submission"). This form
 * never relies on native submission: Enter in a field and a press on a submit button run `onSubmit` directly,
 * after the form's own constraint validation.
 */
export function DesignForm({
  onSubmit,
  ...props
}: Omit<
  FormHTMLAttributes<HTMLFormElement>,
  'onSubmit' | 'onKeyDown' | 'onClick'
> & {
  onSubmit(form: HTMLFormElement): void;
}) {
  function run(form: HTMLFormElement) {
    if (form.checkValidity()) onSubmit(form);
    else form.reportValidity();
  }
  return (
    <form
      {...props}
      noValidate
      onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
        if (
          event.key !== 'Enter' ||
          event.nativeEvent.isComposing ||
          !(event.target instanceof HTMLInputElement)
        )
          return;
        event.preventDefault();
        run(event.currentTarget);
      }}
      onClick={(event: MouseEvent<HTMLFormElement>) => {
        const button =
          event.target instanceof Element
            ? event.target.closest('button')
            : null;
        if (button?.type !== 'submit' || button.form !== event.currentTarget)
          return;
        event.preventDefault();
        run(event.currentTarget);
      }}
    />
  );
}
