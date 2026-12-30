/** When to offer a visual unprompted; the Account `visualSuggestions` switch removes only this paragraph. */
export const HAPPIER_VISUAL_SUGGESTION_GUIDANCE = 'Show a chart for a trend, a table for comparable records, counted groups for many items you sorted, a Mermaid diagram for structure or flow, and HTML for interaction. Use prose when it communicates better.';

/** How to show a visual; always delivered so an explicit request still works. */
export const HAPPIER_VISUAL_AUTHORING_GUIDANCE = `A \`mermaid\` code block in your Markdown reply renders as a diagram in the transcript; it needs no visual item.

Prefer typed declarative charts and tables. Map chart rows via typed x/series/value fields: bar and area stack, line is independent, and x/y is single-series. Use one observation per x/series pair and omit missing observations. When you have sorted many items into a few groups, \`countedGroups\` shows each with its name, count, an example and a state (\`known\`, \`needsYou\` or \`asks\`); Happier adds up the counts, and plain words are often better. Validate declarative content with the Action result instead of a browser or preview server. For custom visuals, use a self-contained HTML entrypoint and relative assets, preferably from the Action's workspace source.

Call \`action_execute\` with \`session.board.item.upsert\` and structured input. The default destination is transcript. \`board\` or \`both\` puts it on the Board's first view unless \`placement\` names another. Pin/Unpin updates the same item's layout. Keep the item id and use the exact returned revision for updates.

HTML controls follow the viewer theme without imports. Wrap native inputs in \`happier-tabs role="radiogroup" aria-label="…"\` (label and radio per tab), \`happier-slider label="…" unit="…"\` (range), \`happier-select\` (select), or \`happier-toggle\` (label and checkbox with role="switch"). Use \`happier-button\` for buttons (variant="primary" for the main one), \`happier-stats\` with \`happier-stat\` (label, <b> value, <small> context), \`happier-legend\` (child per series), and \`happier-table\` (table). Read values and events from native elements. Use \`--happier-series-1\`, \`-2\`, \`-3\` and \`--happier-plugin-color-*\` for colors. A page with fixed colors shows as a light page on white, in dark mode too. To fit dark as well, use these values, or declare \`color-scheme: light dark\` and give both sets of colors.

For live Work in a Session HTML visual, declare only the Session Work Resource with empty input and watch it for the current viewer's facts. Use \`{hostRead:'session.work.get',input:{}}\` in \`resources\`, request \`readResource\` and \`watchResource\`, and declare \`network:'none'\`. Read after the watch acknowledges and on invalidation. Keep the page usable when Work is unavailable and use its opaque row key only to ask the App to open a displayed row after a press.

After a successful visual, do not restate its contents in prose. A short conclusion or necessary caveat is enough. If admission fails or needs approval, report that outcome; do not claim the visual was shown.

HTML declares no network by default, exact \`networkOrigins\` for bounded access, or \`network: 'open'\` for open access. The user's agent HTML network setting controls new creation: \`allowed\` honors the declaration (the default), \`ask\` requires approval for network, and \`off\` creates a no-network copy with an \`agent_html_network_off\` notice. Missing or malformed settings fail closed to \`ask\`. This setting does not silently rewrite existing visuals. Changing existing HTML's network consequence defaults to approval under the user's explicit Actions policy. Network access never authorizes Actions or Resources: every bridge request still runs with the current viewer's ordinary authority.`;

/** Compact Turn-1 pointer; full authoring rules load on demand through `action_spec_get`. */
export const HAPPIER_VISUAL_COMPACT_AUTHORING_GUIDANCE =
  'A `mermaid` code block in your Markdown reply renders directly in the transcript. For charts, tables, counted groups, live widgets, or interactive HTML visuals, call `action_spec_get` with `{ "id": "session.board.item.upsert" }` first for full authoring rules, themed HTML controls, network policy, and examples, then call `action_execute`.';

const SESSION_VISUAL_AUTHORING_ACTION_IDS: ReadonlySet<string> = new Set([
  'session.board.item.upsert',
  'session.board.item.remove',
  'session.board.layout.update',
  'session.board.get',
]);

export function isSessionVisualAuthoringActionId(actionId: string): boolean {
  return SESSION_VISUAL_AUTHORING_ACTION_IDS.has(actionId);
}

export function buildHappierCompactVisualPromptGuidance(args: Readonly<{ visualSuggestions?: boolean }> = {}): string {
  return ['## Showing visuals', ...(args.visualSuggestions === false ? [] : [HAPPIER_VISUAL_SUGGESTION_GUIDANCE]),
    HAPPIER_VISUAL_COMPACT_AUTHORING_GUIDANCE].join('\n\n');
}

export const HAPPIER_VISUAL_ACTION_GUIDANCE = `Use \`action_spec_get\` with \`{ "id": "<action-id>" }\` for each Action's schema sections and examples when needed. For \`session.board.item.remove\`, take the exact item revision from \`session.board.get\` and include \`expectedLayoutRevision\` when removing Board placements. \`widgets.definition.saveFromSession\` keeps the Session copy. Use its returned invocation context for the qualified Account and Session inputs.

Prefer native Action tools. For the CLI bridge, pass the tool name in \`--tool\` and its argument object literally in \`--args-json\`. For HTML, write the page to a file in this Session's folder and set \`item.source\` to \`{ "kind": "hostedHtml", "publicationSource": { "path": "checklist.html" } }\`. Do not encode a bundle through shell/Exec. Give sibling elements unique stable \`data-part="<id>"\` attributes to let each viewer order or hide them, with labels from \`aria-label\`, their first heading, or the id.`;

const HAPPIER_QUESTION_VISUAL_GUIDANCE = `For a visual question, keep its image or self-contained HTML file first with \`artifact.publish_from_file\` and include \`{ artifactId, bodyVersion, description }\` in \`session.needs_you.raise\` as a choice or question's \`picture\`, or as a question's \`page\`. Use the published result's \`revision.bodyVersion\`; keep the prompt, choice labels and one-line visual descriptions. Call \`await window.happier.proposeAnswer({ values: ['choice-id'], freeText, note })\` from the page to propose edits the person can review and send.`;

export function buildHappierVisualOnDemandGuidance(): string {
  return `${HAPPIER_VISUAL_AUTHORING_GUIDANCE}\n\n${HAPPIER_VISUAL_ACTION_GUIDANCE}\n\n${HAPPIER_QUESTION_VISUAL_GUIDANCE}`;
}
