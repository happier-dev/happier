/**
 * Renders the keyboard shortcut reference from the client's command registry.
 *
 * Two reasons this is generated rather than written. Bindings drift with every
 * platform tweak, and a shortcut list that is wrong is worse than none — you
 * press the key, nothing happens, and you stop trusting the page. And the
 * August 2026 release notes state the old command palette opens with `/`, which is
 * not what the registry says on any platform; a generated page cannot repeat
 * that mistake.
 *
 * Read the command registry's actual exported declarations and runtime metadata,
 * including mapped ordinals, rather than reconstructing a second registry from
 * source formatting.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const COMMANDS = join(REPO, 'apps', 'ui', 'sources', 'keyboard', 'commands.ts');
const SOURCE_RUNTIME = join(REPO, 'packages', 'cli-common', 'registerSourceRuntime.mjs');
export const OUTPUT_PATH = join(HERE, '..', 'content', 'docs', 'apps', 'keyboard-shortcuts.mdx');

/**
 * Human names for command ids, grouped the way someone looking for a shortcut
 * thinks about them rather than the way the registry is ordered.
 */
const GROUPS = [
  {
    title: 'Workspace navigation',
    commands: {
      'workspace.recent.open': 'Switch to recent…',
      'workspace.recent.next': 'Next recent place (hold, then release to open)',
      'workspace.recent.previous': 'Previous recent place',
      'workspace.history.back': 'Go back in the app',
      'workspace.history.forward': 'Go forward in the app',
      'workspace.tab.next': 'Next workspace tab (visual order)',
      'workspace.tab.previous': 'Previous workspace tab (visual order)',
    },
  },
  {
    title: 'Moving between sessions',
    commands: {
      'session.new': 'New item on this page, otherwise a new session',
      'session.mru.next': 'Next recently used session',
      'session.mru.previous': 'Previous recently used session',
      'session.visible.next': 'Next session in the list',
      'session.visible.previous': 'Previous session in the list',
    },
  },
  {
    title: 'The session list',
    commands: {
      'sessions.row.moveUp': 'Move the focused session up',
      'sessions.row.moveDown': 'Move the focused session down',
      'sessions.row.moveToFolder': 'Move to a folder',
      'sessions.row.moveToWorkspaceRoot': 'Move out to the workspace root',
      'sessions.selection.toggleFocused': 'Select or deselect the focused row',
      'sessions.selection.extendUp': 'Extend the selection up',
      'sessions.selection.extendDown': 'Extend the selection down',
      'sessions.selection.selectAll': 'Select every session',
      'sessions.selection.clear': 'Clear the selection',
      'sessions.triage.settle': 'Settle highlighted or selected sessions',
      'sessions.triage.snooze': 'Snooze highlighted or selected sessions',
      'sessions.triage.toggleRead': 'Toggle read/unread for highlighted or selected sessions',
      'sessions.triage.archive': 'Archive highlighted or selected sessions',
      'sessions.triage.open': 'Open the highlighted session',
      'sessions.triage.openInSideChat': 'Open the highlighted session in a Side Chat',
      'sessionList.filter.open': 'Open list filters',
      ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => [
        `sessionList.space.select${index + 1}`, `Select space ${index + 1}`,
      ])),
    },
  },
  {
    title: 'Inbox',
    commands: {
      'session.pending.next': 'Go to the next item that needs you',
      'inbox.item.next': 'Highlight the next item',
      'inbox.item.previous': 'Highlight the previous item',
      'inbox.item.open': 'Open the highlighted item',
      'inbox.item.settle': 'Settle the highlighted item',
      'inbox.item.snooze': 'Snooze the highlighted item',
      'inbox.item.read.toggle': 'Toggle read/unread for the highlighted item',
      'inbox.item.archive': 'Archive the highlighted item',
    },
  },
  {
    title: 'Writing and sending',
    commands: {
      'composer.focus': 'Jump to the composer',
      'composer.sendImmediate': 'Send now',
      'composer.sendPending': 'Queue without opening the composer',
      'composer.abortConfirm': 'Stop the current turn',
      'voice.toggle': 'Start or end Voice',
      'mode.cycle': 'Cycle session mode',
      'permission.cycle': 'Cycle permission mode',
    },
  },
  {
    title: 'Reading the transcript',
    commands: {
      'transcript.scroll.top': 'Jump to the top',
      'transcript.scroll.bottom': 'Jump to the live tail',
      'transcript.scroll.pageUp': 'Page up',
      'transcript.scroll.pageDown': 'Page down',
      'transcript.selection.selectAll': 'Select every message',
      'transcript.selection.copy': 'Copy the selected messages',
      'transcript.selection.sendToSession': 'Send the selection to another session',
      'transcript.selection.cancel': 'Cancel the selection',
    },
  },
  {
    title: 'Side Chats',
    commands: {
      'sideChat.switcher.open': 'Open the Side Chat switcher',
      'sideChat.window.togglePlacement': 'Dock or float the front Side Chat',
    },
  },
  {
    title: 'Files',
    commands: {
      'search.files': 'Open a workspace file',
      'search.symbols': 'Find a symbol in the open file',
      'search.textInFiles': 'Search text in workspace files',
    },
  },
  {
    title: 'Everything else',
    commands: {
      'commandPalette.open': 'Open Search',
      'shortcutsHelp.open': 'Show this list in the app',
      'settings.open': 'Open settings',
    },
  },
];

export async function readKeyboardCommands(commandsPath = COMMANDS) {
  // The registry imports authored workspace metadata, so use its canonical loader.
  await import(pathToFileURL(SOURCE_RUNTIME).href);
  const module = await import(pathToFileURL(commandsPath).href);
  const registry = module.defaultKeyboardCommands;
  if (!Array.isArray(registry) || registry.length === 0) throw new Error('keyboard commands.ts exported no commands');
  const commands = new Map();
  const platformLabels = { macos: 'macOS', windows: 'Windows', linux: 'Linux', ios: 'iOS', android: 'Android' };
  for (const command of registry) {
    if (typeof command.id !== 'string') throw new Error('keyboard command has no identity');
    const bindings = [];
    for (const binding of command.defaultBindings ?? (command.defaultBinding ? [command.defaultBinding] : [])) {
      const platforms = binding.platforms ?? [];
      const blocked = binding.blockedSurfaces ?? [];
      const operatingSystems = platforms.filter(platform => platform !== 'web').map(platform => platformLabels[platform]).join(', ');
      let scope = null;
      if (platforms.includes('web') || blocked.includes('native')) scope = 'web';
      else if (blocked.includes('web')) scope = 'everywhere else';
      if (binding.webHost && scope !== 'everywhere else') {
        scope = scope === 'web' ? binding.webHost : `${binding.webHost} and native`;
      }
      if (operatingSystems) scope = scope ? `${operatingSystems} ${scope}` : operatingSystems;
      bindings.push({ key: binding.binding, scope });
    }
    commands.set(command.id, bindings);
  }
  return commands;
}

function formatBindings(bindings) {
  if (!bindings || bindings.length === 0) return '_Unbound by default_';
  return bindings
    .map((b) => (b.scope ? `\`${b.key}\` (${b.scope})` : `\`${b.key}\``))
    .join(' · ');
}

export async function renderKeyboardReferenceMarkdown({
  commandsPath = COMMANDS,
} = {}) {
  const commands = await readKeyboardCommands(commandsPath);

  const grouped = GROUPS.map((group) => {
    const rows = Object.entries(group.commands)
      .filter(([id]) => commands.has(id))
      .map(([id, label]) => `| ${label} | ${formatBindings(commands.get(id))} |`);
    return rows.length ? `### ${group.title}\n\n| Action | Default |\n| --- | --- |\n${rows.join('\n')}` : null;
  }).filter(Boolean);

  const covered = new Set(GROUPS.flatMap((g) => Object.keys(g.commands)));
  const uncovered = [...commands.keys()].filter((id) => !covered.has(id));

  const extras = uncovered.length
    ? `\n### Not yet grouped\n\n| Command | Default |\n| --- | --- |\n${uncovered
        .map((id) => `| \`${id}\` | ${formatBindings(commands.get(id))} |`)
        .join('\n')}\n`
    : '';

  return `---
title: Keyboard shortcuts
description: Every rebindable shortcut and Search, with the defaults for web and native.
---

Happier has ${commands.size} keyboard commands. Every one can be rebound, and the defaults
differ between the web client and the native apps where the platform already
claims a key.

In unreleased 0.3 development, shortcuts and Search are always available. Use
**Settings → Keyboard shortcuts** to disable or rebind individual commands.

\`Mod\` means Command on macOS and iOS, and Control everywhere else. Where a
binding is written literally as \`Ctrl\`, it is Control on every platform
including macOS — that is deliberate, because the key is standing in for a
platform convention rather than for "the modifier key".

## Search

The fastest way to reach anything without remembering a binding. Search finds
built-in commands, sessions, projects, settings pages, messages, workspace
files and commits in one grouped list.

${formatBindings(commands.get('commandPalette.open'))}

${commands.has('shortcutsHelp.open') ? `Open shortcuts help with ${formatBindings(commands.get('shortcutsHelp.open'))} outside text fields
when single-key shortcuts are enabled, or run **Open shortcuts help** from Search.
Search rows show your current binding, including changes made in Keyboard shortcuts.

` : ''}In unreleased 0.3 development source, Search includes enabled catalog Actions.
Session Actions use the highlighted or selected rows while the session list has
focus; otherwise they use the open Session. Contextual Actions appear first before
you type, and their rows show the target they will use. Press Enter to run with
that context, or Alt+Enter to open the input form and choose a different target.
When no target is available, the form asks for one. The Session picker puts
**Needs you** first, followed by recent Sessions.

Assign an Action shortcut in **Settings → Keyboard shortcuts**, in the Action's
**Shortcut** field under **Settings → Actions**, or with **Assign shortcut…** on
its Search row. These commands have no default binding and use the same execution
path as their Search row.

**Go to the next item that needs you** shares one binding between Search and
Keyboard shortcuts. Earlier bindings saved for its duplicate Action command
carry over. After a successful answer in **Inbox → Needs you**, or Settle of
the item open beside its list, Happier opens the next item and focuses its
primary control. An answer or Settle inside a Session stays on that Session and
offers Next above the composer. When nothing remains, Next moves focus to the
Inbox empty-state heading.

Saved Workflows also appear by name in Search and **Settings → Keyboard shortcuts**
in unreleased 0.3 development source. They have no default binding. A shortcut runs
the saved recipe with defaults from the current Session when all required inputs
are ready; otherwise it opens the existing Workflow start preparation. A saved
review preset keeps its detached review placement and uses this Session as its
source. Each start retains ordinary Action approvals and paid-run confirmation.
Deleting a recipe keeps its configured shortcut available for repair; it never
runs a different recipe.

${commands.has('search.files') ? `In unreleased 0.3 development source, file quick open uses this same Search
surface, scoped to the workspace. Its registered shortcut is
${formatBindings(commands.get('search.files'))}.
The browser or operating system may claim a binding before Happier receives it.
See [Files and the editor](/code/files-and-editor) for the file workflow.

` : ''}## Shortcuts

In unreleased 0.3 development source, Open list filters and Select space follow
the focused Sessions, Workflows or Discussions list. Space numbers follow that
list's displayed space order. Turning spaces off suspends space selection
shortcuts while leaving the filter command available. The default space-number
bindings do not apply in Windows or Linux browsers; the title menu remains
available there. Space selection leaves the workspace tab shortcuts unchanged.

In unreleased 0.3 development source, the New shortcut creates the current list's
item: a Workflow, Document, Discussion, Project, Board, deployment, Bot or Profile.
It runs the page's existing create flow, and Search names what it will create.
Pages without a create action keep New session. Existing bindings for
\`session.new\` apply to both behaviors; Alt+N still does nothing in a text field.

In unreleased 0.3 development source, next/previous session in the list works
while typing on Windows and Linux. On macOS, Option+Up/Down keeps native
paragraph movement in text fields; use the Control+Option alternative in the
table to navigate sessions while typing. The native recent-session shortcuts
also work while typing.

On web and desktop, hold Alt while stepping through the list to move the
highlighted row without opening passed sessions. Release Alt to open the
highlighted session once. The macOS Control+Option alternative settles when
you release Option. A recent-session command rebound on web or desktop also
previews while you hold Control and opens on release. Escape cancels the jump
and keeps the open session; leaving the window opens the highlighted session.
Native session navigation opens each session immediately. The desktop
Control+Tab default remains Recent Places.

In unreleased 0.3 development source, on web and desktop, Escape leaves the open
session for Home when nothing else is open and you aren't typing in a text field;
your draft is kept.

${grouped.join('\n\n')}
${extras}
${commands.has('workspace.tab.new') ? `The development-only 0.3 workspace adds tab shortcuts for the focused pane.
They work while editing: \`Mod+T\` opens an empty tab, \`Mod+W\` closes the active
tab, \`Mod+Shift+W\` closes the pane's unpinned tabs, \`Mod+1\` through \`Mod+8\`
select a position, and \`Mod+9\` selects the last
tab. A browser may
claim these keys before Happier receives them; you can rebind them if needed.

In multi-selectable lists, \`x\` toggles the focused row, Shift+Up/Down extends
the range, and Escape clears. Shift-click selects a range; Select in a row's
menu starts selection with that row. Ordinary clicks then toggle rows; Done
exits. Long-press opens the row menu and hover alone never shows a checkbox.
Command-click on macOS or Ctrl-click on Windows/Linux opens an openable row in
a kept workspace tab, like Alt-click or middle-click, even during selection.

` : ''}Shortcuts respect focus. Most do nothing while you are typing in the composer,
which is why sending has its own explicitly editable-safe binding rather than
relying on you leaving the field first.

On web and desktop you don't need a shortcut to start writing: typing a
character outside a text field moves into the composer. See
[Type anywhere to write](/sessions/session-settings#type-anywhere-to-write).

## Rails and panel destinations (0.3 development)

In unreleased 0.3 development, each app destination and built-in panel tab can
be assigned a shortcut in **Settings → Keyboard shortcuts**. New destination
commands are unbound by default except Sessions, Inbox, Machines and Projects:
use Mod+Alt+Shift+1 through 4, respectively, on web and desktop. These differ
from workspace tab selection (Mod+Alt+digits in a browser). Unavailable destinations keep their assignment
visible; a binding does not enable a feature or make an unavailable tab open.

Assign **Focus left rail**, **Focus session list**, **Focus right panel tabs**
or **Focus main content** to jump directly to a region. Focus returns to its
last control when it is still available. In a vertical rail, Up and Down move
between controls, Home and End reach the ends, and Enter or Space activates
the focused control. More opens the existing overflow menu.

Controls with an effective shortcut show it in their tooltip and while shortcut
hints are held. Unbound controls have no shortcut badge.

## Inline chip editing (0.3 development)

The unreleased 0.3 composer treats each reference chip as one item. Left and
Right Arrow step across the whole chip. Backspace immediately after a chip
selects it; a second Backspace removes it. Delete immediately before a chip
removes it whole. Undo restores a deleted chip. Removing an attachment from
the tray also removes its chips; undo does not bring the removed attachment
back.

Copy and cut write readable reference markers. Pasting text keeps it plain,
so it cannot recreate a chip. Deleting an image chip keeps the image in the
tray. See [Attachments and image previews](/apps/attachments).

## Changing them

**Settings → Keyboard shortcuts** lists every command with its current bindings.
In 0.3 development builds, use **Search by key** to press a shortcut and find its
assignments. Expand a command to add or remove alternative keys and see its
source and context. Each shortcut is a single stroke; sequences are not supported.

For an Action shortcut, choose **Current** (the default) to use the available
context, or **Ask** to open the input form first so you can choose the target.
The choice belongs to that binding and syncs with your other keyboard preferences.

On web and desktop, **Inspect a key** checks the next delivered key in its actual
focus context without running its command. It explains candidates and why they
were excluded; Escape cancels. Inspection is person-invoked and records no typing.
A key intercepted by the browser or operating system cannot be inspected.

The page lets you set your own shortcuts. Conflicts are detected as you assign them, and your
choices sync with your account, so a binding changed on one connected device
can follow you to the others.

## Related

- [Session settings](/sessions/session-settings)
- [Prompts and templates](/extending/prompts) — what else Search can reach.
`;
}

const isEntrypoint = process.argv[1] ? resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isEntrypoint) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(OUTPUT_PATH, await renderKeyboardReferenceMarkdown(), 'utf8');
  console.log(`wrote ${OUTPUT_PATH}`);
}
