/** One line of a usage approval: a closed fact in plain words. */
export const reviewLine = (path: string, title: string, ...options: readonly (readonly [value: string, label: string, labelKey: string])[]) => ({
  path, title, widget: 'select' as const, options: options.map(([value, label, key]) => ({ value, label, labelKey: key })),
});
