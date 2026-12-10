import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import type { SessionRowTitleTone } from './resolveSessionRowPresentation';
import { resolveSessionRowPaint } from './sessionRowPaint';

export type SessionListActiveColorModeV1 = 'activityAndAttention' | 'attentionOnly' | 'allActive';
export type SessionRowTitleColorRole = 'primary' | 'secondary' | 'tertiary';

/** The one reading of the setting: a chosen mode stays, anything else takes the Account setting's own default. */
export function normalizeSessionListActiveColorMode(value: unknown): SessionListActiveColorModeV1 {
    return value === 'activityAndAttention' || value === 'attentionOnly' || value === 'allActive'
        ? value
        : settingsDefaults.sessionListActiveColorModeV1;
}

export function resolveSessionRowTitleColorRole(input: Readonly<{
    mode: SessionListActiveColorModeV1;
    selected: boolean;
    isSessionActive: boolean;
    status: WorkStatusPresentation;
    titleTone: SessionRowTitleTone;
    /** The Bots roster names who is there: a Bot's name is its identity, so activity never greys it. */
    roster?: boolean;
    /** Unread is viewer state the Work status can outrank (offline, stopped), and news must stay findable on those rows. */
    unread?: boolean;
    /** A read title is softened at rest and returns to full ink under the pointer (owner 2026-12-10). */
    hovered?: boolean;
}>): SessionRowTitleColorRole {
    if (input.roster) return 'primary';
    if (input.selected) return 'primary';
    if (input.unread) return 'primary';
    // Calm rows (ruling 2026-11-01): a stopped Session, or one whose Machine is offline, recedes to tertiary ink.
    if (input.status.bucket === 'offline' || input.status.state === 'stopped') return 'tertiary';
    if (input.hovered) return 'primary';
    if (input.mode === 'allActive') {
        return input.isSessionActive || input.titleTone !== 'quiet' ? 'primary' : 'secondary';
    }
    // A read title is softened, attention included: its dot or shelf says it needs the person, and an unread title
    // leads (owner 2026-12-10: read regular in softened ink, unread semibold in primary). The activity policy still
    // lets a working row's title lead.
    if (input.mode === 'attentionOnly') return 'secondary';
    return input.titleTone === 'normal' ? 'primary' : 'secondary';
}

/** The ink of a title colour role; Session and Run rows read it here so a state reads the same on both. */
export function sessionRowTitleInk(colors: Readonly<{ text: Readonly<{ primary: string; secondary: string; tertiary: string }> }>,
    role: SessionRowTitleColorRole): string {
    return resolveSessionRowPaint({ colors }, 'title', 'default', { titleRole: role }).foreground.color;
}
