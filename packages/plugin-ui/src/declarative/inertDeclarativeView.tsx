import { createContext, createElement, useContext, type ComponentProps, type ReactNode } from 'react';
import { PluginDeclarativeNodeV2Schema } from '@happier-dev/plugin-sdk/ui';
import {
  readPluginDeclarativeDataFieldV1,
  readPluginDeclarativeDataRowsV1,
} from '@happier-dev/plugin-sdk/ui';

import type { HappierUiTheme } from '../environment/index.js';
import { useOptionalHappierUiTypography } from '../environment/context.js';
import { HappierMarkdown } from '../presentation/content/Markdown.js';
import { HappierSpinner } from '../presentation/feedback/Spinner.js';
import type { HappierCountedGroupsWords } from '../presentation/data/CountedGroups.js';
import { HappierText } from '../presentation/text/Text.js';
import { resolveHappierTypeRoleStyle } from '../presentation/text/typeRole.js';
import {
  readDeclarativeText,
  renderDeclarativeNode,
  type DeclarativeRenderingHost,
  type DeclarativeTablePaging,
} from './declarativeNodes.js';

/** Host copy an anonymous reader needs; the host localizes it, the renderer never invents it. */
export type InertDeclarativeLabels = Readonly<{
  success: string;
  warning: string;
  error: string;
  incomplete: string;
  /** Absent, a page reads English, the public pages' language. */
  countedGroups?: HappierCountedGroupsWords;
}>;

const ENGLISH_COUNTED_GROUPS_WORDS: HappierCountedGroupsWords = {
  states: { known: 'I know this', needsYou: 'I need you here', asks: 'I’ll ask you' },
  knownNow: 'I know this now',
  reading: 'Reading…',
  total: (count) => `${count} in all`,
  example: (line) => `“${line}”`,
  markUnit: (count) => `each mark is ${count}`,
};

const InertThemeContext = createContext<HappierUiTheme | null>(null);

/**
 * The document's plain text in the reading face of the page around it. A host Text without a type role has no
 * family of its own, and on the web that is the browser's default face, not the page's.
 */
function InertText({ style, ...props }: ComponentProps<DeclarativeRenderingHost['Text']>) {
  const role = resolveHappierTypeRoleStyle('body', useContext(InertThemeContext), useOptionalHappierUiTypography());
  return createElement(HappierText, { ...props, style: { ...role, ...style } });
}

function createInertRenderingHost(
  labels: InertDeclarativeLabels,
): DeclarativeRenderingHost {
  return {
    Text: InertText,
    renderIcon: () => null,
    renderMarkdown: (input) => createElement(HappierMarkdown, input),
    renderSpinner: (color) =>
      createElement(HappierSpinner, { color, animationEnabled: false }),
    toneAccessibilityLabel: (tone) =>
      tone === 'success'
        ? labels.success
        : tone === 'warning'
          ? labels.warning
          : tone === 'danger'
            ? labels.error
            : null,
    incompleteText: labels.incomplete,
    countedGroupsWords: labels.countedGroups ?? ENGLISH_COUNTED_GROUPS_WORDS,
    readDataNode: (value) => {
      const parsed = PluginDeclarativeNodeV2Schema.safeParse(value);
      return parsed.success ? parsed.data : null;
    },
    readDataField: readPluginDeclarativeDataFieldV1,
    readDataRows: readPluginDeclarativeDataRowsV1,
    renderAction: () => null,
  };
}

/**
 * Renders an already-admitted inert document for a reader with no Account: no Actions, settings,
 * Resources, collections or targeted surfaces. Public Session visuals and public profile blocks share
 * this one traversal so an anonymous page never grows a second renderer.
 */
export function renderInertDeclarativeView(
  root: unknown,
  theme: HappierUiTheme,
  labels: InertDeclarativeLabels,
): ReactNode {
  return renderDeclarativeView(root, theme, labels);
}

/** A signed-in detail can read more rows from its own admitted document Resource. */
export function renderDeclarativeView(
  root: unknown,
  theme: HappierUiTheme,
  labels: InertDeclarativeLabels,
  tablePaging?: DeclarativeTablePaging,
  localize = readDeclarativeText,
): ReactNode {
  return createElement(InertThemeContext.Provider, { value: theme }, renderDeclarativeNode(root, {
    tablePaging,
    host: createInertRenderingHost(labels),
    presentationTheme: theme,
    minimumTouchTarget: 0,
    localize,
    resolveAction: () => null,
    renderField: () => null,
    renderCollectionList: () => null,
  }));
}
