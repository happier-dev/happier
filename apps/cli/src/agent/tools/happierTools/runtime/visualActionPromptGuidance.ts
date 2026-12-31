/** When to offer a visual unprompted; the Account `visualSuggestions` switch removes only this paragraph. */
export const HAPPIER_VISUAL_SUGGESTION_GUIDANCE = 'Show a chart for a trend, a table for comparable records, counted groups for many items you sorted, a Mermaid diagram for structure or flow, and HTML for interaction. Use prose when it communicates better.';

/** How to show a visual; always delivered so an explicit request still works. */
export const HAPPIER_VISUAL_AUTHORING_GUIDANCE = `A \`mermaid\` code block in your Markdown reply renders as a diagram in the transcript; it needs no visual item.

Prefer typed declarative charts and tables. Map chart rows via typed x/series/value fields: bar and area stack, line is independent, and x/y is single-series. Use one observation per x/series pair and omit missing observations. When you have sorted many items into a few groups, \`countedGroups\` shows each with its name, count, an example and a state (\`known\`, \`needsYou\` or \`asks\`); Happier adds up the counts unless you set \`total\` to the number you actually read when only some items are grouped. Plain words are often better. Validate declarative content with the Action result instead of a browser or preview server. For custom visuals, use a self-contained HTML entrypoint and relative assets, preferably from the Action's workspace source.

While reading, you can publish the counted-groups item with \`reading: true\` and an empty array. Update the same item with groups when ready and omit \`reading\`. Set \`sourceName\` only for a source you actually read. If you know the service's qualified identity, also set \`sourceService: { pluginId, localId }\`. To link a group to a question, first publish its groups, then raise the question with \`session.needs_you.raise\` in \`continue\` mode with an explicit assumption. Use the successful result's request ID as that group's \`requestId\`, and declare the node's \`requestId: { path: ['requestId'], type: 'string' }\` mapping in one update. Keep the group's state \`needsYou\`; Happier reads the answer from the question. Do not send another item update just because it was answered.

Call \`action_execute\` with \`session.board.item.upsert\` and structured input. The default destination is transcript. \`board\` or \`both\` puts it on the Board's first view unless \`placement\` names another. Pin/Unpin updates the same item's layout. Keep the item id and use the exact returned revision for updates.

HTML controls follow the viewer theme without imports. Wrap native inputs in \`happier-tabs role="radiogroup" aria-label="…"\` (label and radio per tab), \`happier-slider label="…" unit="…"\` (range), \`happier-select\` (select), or \`happier-toggle\` (label and checkbox with role="switch"). Use \`happier-button\` for buttons (variant="primary" for the main one), \`happier-stats\` with \`happier-stat\` (label, <b> value, <small> context), \`happier-legend\` (child per series), and \`happier-table\` (table). Read values and events from native elements. Use \`--happier-series-1\`, \`-2\`, \`-3\` and \`--happier-plugin-color-*\` for colors. A page with fixed colors shows as a light page on white, in dark mode too. To fit dark as well, use these values, or declare \`color-scheme: light dark\` and give both sets of colors.

A page that shows a plugin Resource, runs an Action or follows this Session's Work declares each one in \`item.source.requestedCapabilities\` and reaches it through \`window.happier\`, which is there without an import. Only what is declared answers; everything else is refused, and every call has the current viewer's rights. Declare:
- a Resource: \`{ hostMethods: ['readResource', 'watchResource'], resources: [{ pluginId, localId }] }\`
- an Action: \`{ hostMethods: ['executeAction'], actions: ['<action-id>'] }\`; run it after a press, not on load
- Work: \`{ hostMethods: ['readResource', 'watchResource'], resources: [{ hostRead: 'session.work.get', input: {} }], network: 'none' }\`, alone on its page

\`\`\`html
<script type="module">
const api = await window.happier.connect();
const work = { hostRead: 'session.work.get', input: {} };
const read = async ref => JSON.parse(new TextDecoder().decode((await api.readResource(ref)).bytes));
const show = async () => { const { status, summary, rows } = await read(work); /* draw rows: row.title, row.status.word */ };
await api.watchResource(work, event => { if (event.kind === 'invalidated') void show(); });
await show();
</script>
\`\`\`

Watch first, then read, and read again on \`invalidated\`. A refused or failed call rejects: catch it and keep the heading. Never put an error code on the page. For Work, leave the rest empty, because Happier says below the page what is missing; for an Action, say in plain words that it didn't work. \`summary.outstanding\` counts all open work, also what needs the viewer (\`needsYou\`) or is \`stalled\`, so don't call it all running. After a press on a Work row with \`openable\`, \`api.openResource({ kind: 'sessionWorkRow', key: row.key })\` opens it in Happier. For an Action, call \`await api.executeAction('<action-id>', input)\`. If it asks the viewer first, it resolves with \`kind: 'approval_request_created'\`: say that it waits for a yes, not that it is done.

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

Prefer native Action tools. For the CLI bridge, pass the tool name in \`--tool\` and its argument object literally in \`--args-json\`. For HTML, write the page to a file in this Session's folder and set \`item.source\` to \`{ "kind": "hostedHtml", "publicationSource": { "path": "checklist.html" } }\`. Say in one short sentence what the page shows in \`<meta name="description" content="…">\`; Happier shows it under the page's name. Do not encode a bundle through shell/Exec. Give sibling elements unique stable \`data-part="<id>"\` attributes to let each viewer order or hide them, with labels from \`aria-label\`, their first heading, or the id.`;

const HAPPIER_QUESTION_VISUAL_GUIDANCE = `For a visual question, keep its image or self-contained HTML file first with \`artifact.publish_from_file\` and include \`{ artifactId, bodyVersion, description }\` in \`session.needs_you.raise\` as a choice or question's \`picture\`, or as a question's \`page\`. Use the published result's \`revision.bodyVersion\`; keep the prompt, choice labels and one-line visual descriptions. Call \`await window.happier.proposeAnswer({ values: ['choice-id'], freeText, note })\` from the page to propose edits the person can review and send.`;

export function buildHappierVisualOnDemandGuidance(): string {
  return `${HAPPIER_VISUAL_AUTHORING_GUIDANCE}\n\n${HAPPIER_VISUAL_ACTION_GUIDANCE}\n\n${HAPPIER_QUESTION_VISUAL_GUIDANCE}`;
}
