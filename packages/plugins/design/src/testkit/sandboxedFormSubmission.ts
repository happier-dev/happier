/**
 * The hosted-web frame boundary: the host sandboxes plugin frames without `allow-forms`, so the browser blocks a
 * native form submission before any `submit` listener runs (Chromium: "Blocked form submission … the 'allow-forms'
 * permission is not set"). jsdom has no sandbox; this stops every `submit` at the window, ahead of React's root
 * listener, so a test sees exactly what the person saw. Returns the number of blocked submissions and a disposer.
 */
export function blockSandboxedFormSubmission(view: Window = window) {
  const blocked = { count: 0 };
  const block = (event: Event) => {
    blocked.count++;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  view.addEventListener('submit', block, true);
  return {
    blocked,
    dispose: () => view.removeEventListener('submit', block, true),
  };
}
