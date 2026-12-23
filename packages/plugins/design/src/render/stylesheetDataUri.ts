/**
 * Encodes a stylesheet into a `data:text/css` URL so hosted-web guests satisfy
 * `style-src data:` without triggering inline `<style>` CSP violations.
 */
export function designStylesheetDataUri(css: string): string {
  return `data:text/css;charset=utf-8,${encodeURIComponent(css)}`;
}
