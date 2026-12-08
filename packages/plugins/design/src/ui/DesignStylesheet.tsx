import { useMemo } from 'react';

/**
 * Encodes a stylesheet into a `data:text/css` URL so hosted-web guests satisfy
 * `style-src data:` without triggering inline `<style>` CSP violations.
 */
export function designStylesheetDataUri(css: string): string {
  return `data:text/css;charset=utf-8,${encodeURIComponent(css)}`;
}

export function DesignStylesheet({ css }: Readonly<{ css: string }>) {
  const href = useMemo(() => designStylesheetDataUri(css), [css]);
  return <link rel="stylesheet" href={href} />;
}
