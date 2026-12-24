export const TRIAGE_LATEST_WIDGET_DEFAULT_VIEW = 'needsYou';
const BY_REPOSITORY = 'byRepository';
const path = 'view';

export const TRIAGE_LATEST_WIDGET_VIEW_INPUT = {
  headerInputPath: path,
  inputs: { fields: [{ path, title: { key: 'plugins.triage.text.view', fallback: 'View' }, widget: 'select' as const,
    contextMode: 'own' as const, options: [
      { value: TRIAGE_LATEST_WIDGET_DEFAULT_VIEW, label: 'Needs you', labelKey: 'plugins.triage.surface.group.needsYou.title' },
      { value: BY_REPOSITORY, label: 'By repository', labelKey: 'plugins.triage.widget.byRepository' },
    ] }] },
  inputSchema: { type: 'object' as const, additionalProperties: false, properties: {
    [path]: { type: 'string' as const, enum: [TRIAGE_LATEST_WIDGET_DEFAULT_VIEW, BY_REPOSITORY], default: TRIAGE_LATEST_WIDGET_DEFAULT_VIEW },
  } },
};

export function readTriageLatestWidgetView(input: unknown) {
  return input !== null && typeof input === 'object' && path in input && input[path] === BY_REPOSITORY
    ? BY_REPOSITORY : TRIAGE_LATEST_WIDGET_DEFAULT_VIEW;
}
