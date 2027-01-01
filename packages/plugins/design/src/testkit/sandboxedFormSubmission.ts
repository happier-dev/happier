/**
 * The hosted-web frame boundary, for every test of this package that has a page: the host sandboxes plugin frames
 * without `allow-forms`, so the browser blocks a native form submission before any `submit` listener runs (Chromium:
 * "Blocked form submission … the 'allow-forms' permission is not set"). jsdom has no sandbox; this stops every
 * `submit` at the window, ahead of React's root listener, so a test sees exactly what the person saw.
 */
if (typeof window !== 'undefined') {
  window.addEventListener('submit', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}

export {};
