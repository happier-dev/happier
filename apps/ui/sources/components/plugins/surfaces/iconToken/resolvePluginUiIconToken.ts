import {
    PLUGIN_UI_ICON_TOKENS_V1,
    type PluginUiIconTokenV1,
} from '@happier-dev/protocol/plugins/ui';
import { I18nManager } from 'react-native';

import type { IconName } from '@/components/ui/icons/Icon';

/**
 * Single canonical resolver for the plugin-UI icon-token vocabulary
 * (`PluginUiIconTokenV1`, declared in
 * `packages/protocol/src/plugins/contributions/ui/tokens.ts`).
 *
 * Plugin display descriptors carry a semantic `iconToken`; this app-private
 * adapter owns the one exhaustive projection into the generated renderer
 * catalog. Icon fonts and their historical glyph spellings never leave this
 * owner.
 */

const PLUGIN_UI_ICON_TOKEN_TO_ICON_NAME: Readonly<Record<PluginUiIconTokenV1, IconName>> = Object.freeze({
    action: 'lightning',
    browser: 'globe',
    copy: 'copy',
    file: 'file',
    folder: 'folder',
    globe: 'globe',
    info: 'info',
    preview: 'eye',
    refresh: 'arrow-clockwise',
    settings: 'gear',
    terminal: 'terminal',
    warning: 'warning',
    add: 'plus',
    back: 'arrow-left',
    check: 'check',
    close: 'x',
    error: 'x-circle',
    external: 'arrow-square-out',
    forward: 'arrow-right',
    more: 'dots-three',
    search: 'magnifying-glass',
    'change-open': 'git-pull-request',
    'change-complete': 'git-merge',
    issue: 'radio-button',
    bug: 'bug',
    pin: 'push-pin',
    conversations: 'chats-circle',
    waveform: 'waveform',
    desktop: 'desktop',
    pause: 'pause',
    failure: 'warning-circle',
    unavailable: 'cloud-slash',
    denied: 'lock',
    review: 'eye',
    attention: 'hand',
    escalating: 'pulse',
    'merge-ready': 'git-merge',
    mention: 'chat-circle',
    assigned: 'user-circle',
    new: 'sparkle',
    waiting: 'clock',
    list: 'list',
    board: 'kanban',
    filter: 'funnel-simple',
    watch: 'eye',
    link: 'link',
    tag: 'tag',
    asset: 'cube',
    branch: 'git-branch',
    commit: 'git-commit',
    download: 'download',
    locked: 'lock',
    run: 'play',
    stop: 'stop',
    send: 'paper-plane-tilt',
    generate: 'sparkle',
    workflow: 'play-circle',
    neutral: 'minus-circle',
    task: 'check-square',
    rocket: 'rocket',
    star: 'star',
    flag: 'flag',
    target: 'target',
    flask: 'flask',
    book: 'book',
    heart: 'heart',
    shield: 'shield',
    edit: 'pencil-simple',
    delete: 'trash',
    pulse: 'pulse',
    chart: 'chart-line',
    database: 'database',
    table: 'table',
    view: 'eye',
    server: 'hard-drives',
    laptop: 'laptop',
    cloud: 'cloud',
    bolt: 'lightning',
    chat: 'chat',
    undo: 'arrow-counter-clockwise',
    mic: 'microphone',
    grid: 'squares-four',
    calendar: 'calendar',
    image: 'image',
    robot: 'robot',
    people: 'users',
    done: 'check-circle',
    key: 'key',
    checklist: 'list-checks',
    bell: 'bell',
});

/** Glyph rendered for a missing or non-canonical semantic icon token. */
export const PLUGIN_UI_ICON_FALLBACK: IconName = 'puzzle-piece';

const PLUGIN_UI_ICON_TOKEN_SET: ReadonlySet<string> = new Set(PLUGIN_UI_ICON_TOKENS_V1);

/**
 * The token that draws `name`: one of `preferred` first (a picker's own choices), then the token spelled like the
 * glyph, then any; null when no token draws it.
 */
export function findPluginUiIconTokenForIconName(name: IconName, preferred: readonly PluginUiIconTokenV1[] = []): PluginUiIconTokenV1 | null {
    const drawing = PLUGIN_UI_ICON_TOKENS_V1.filter(token => PLUGIN_UI_ICON_TOKEN_TO_ICON_NAME[token] === name);
    return preferred.find(token => drawing.includes(token)) ?? drawing.find(token => token === name) ?? drawing[0] ?? null;
}

export type PluginUiIconDirection = 'ltr' | 'rtl';

function normalizeIconToken(token: string | null | undefined): PluginUiIconTokenV1 | null {
    if (typeof token !== 'string') {
        return null;
    }
    const trimmed = token.trim();
    return PLUGIN_UI_ICON_TOKEN_SET.has(trimmed) ? (trimmed as PluginUiIconTokenV1) : null;
}

/** Resolve a semantic plugin icon to the app's generated private renderer catalog. */
export function resolvePluginUiIconName(
    token: string | null | undefined,
    direction: PluginUiIconDirection = I18nManager.isRTL ? 'rtl' : 'ltr',
): IconName {
    const normalized = normalizeIconToken(token);
    if (direction === 'rtl') {
        if (normalized === 'back') return 'arrow-right';
        if (normalized === 'forward') return 'arrow-left';
    }
    return normalized ? PLUGIN_UI_ICON_TOKEN_TO_ICON_NAME[normalized] : PLUGIN_UI_ICON_FALLBACK;
}
