import { Platform } from 'react-native';

import { isHappierTextEntryTarget, resolveHappierPointerPlatform } from '@happier-dev/plugin-ui/presentation';
import { isDesktopHost } from '@/utils/platform/desktopHost';

import { WEB_MENU_ROW_SELECTOR } from './webFocusableElements';
import { getKeyboardCommand, resolveKeyboardCommands } from './commands';
import { formatKeybindingLabel, getKeybindingMatchFailure, isPrimaryModifierMouseEvent, parseKeybindingRule } from './bindings';
import type { ParsedKeybindingRule } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import type {
    KeyboardCommand,
    KeyboardCommandId,
    KeyboardContext,
    KeyboardPlatform,
    KeyboardSurface,
    KeyboardWebHost,
    KeybindingRule,
    NormalizedKeyboardEvent,
} from './types';

export type KeyboardShortcutDisposition = 'handled' | 'pass';
type FindKeyboardCommandId = Extract<KeyboardCommandId, `find.${string}`>;
type ActionKeyboardCommandId = Extract<KeyboardCommandId, `action:${string}` | `session.action:${string}`>;
export type KeyboardActionInvocation = Readonly<{ targetMode?: KeybindingRule['targetMode'] }>;
// Ordinary callbacks keep their released zero-argument contract and ignored return values.
// Find consumes keyboard events and composer focus can carry its initiating character.
// Any handler may explicitly release a chord.
export type KeyboardShortcutHandlers = Partial<{
    [Id in KeyboardCommandId]: Id extends FindKeyboardCommandId
        ? ((event?: NormalizedKeyboardEvent) => void) | ((event?: NormalizedKeyboardEvent) => KeyboardShortcutDisposition)
        : Id extends ActionKeyboardCommandId
            ? ((invocation?: KeyboardActionInvocation) => void) | ((invocation?: KeyboardActionInvocation) => KeyboardShortcutDisposition)
            : Id extends 'composer.focus'
                ? ((typedCharacter?: string) => void) | ((typedCharacter?: string) => KeyboardShortcutDisposition)
                : (() => void) | (() => KeyboardShortcutDisposition);
}>;

export function isActionKeyboardCommand(commandId: KeyboardCommandId): commandId is ActionKeyboardCommandId {
    return commandId.startsWith('action:') || commandId.startsWith('session.action:');
}

export function isFindKeyboardCommand(commandId: KeyboardCommandId): commandId is FindKeyboardCommandId {
    return commandId === 'find.open' || commandId === 'find.next' || commandId === 'find.previous';
}

export type KeyboardShortcutDispatcherOptions = Readonly<{
    /** Held by a registration that owns its keys while registered (the open media stage): the single-key preference does not gate them. */
    ownedCommandIds?: readonly KeyboardCommandId[];
    platform: KeyboardPlatform;
    surface?: KeyboardSurface;
    webHost?: KeyboardWebHost;
    singleKeyShortcutsEnabled: boolean;
    disabledCommandIds: readonly string[];
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    handlers: KeyboardShortcutHandlers;
    getContext: () => KeyboardContext;
}>;

export type KeyboardShortcutLabelOptions = Readonly<{
    /** Held by a registration that owns its keys while registered (the open media stage): the single-key preference does not gate them. */
    ownedCommandIds?: readonly KeyboardCommandId[];
    webHost?: KeyboardWebHost;
    disabledCommandIds?: readonly string[];
    overrides?: Readonly<Record<string, readonly KeybindingRule[]>>;
    singleKeyShortcutsEnabled?: boolean;
    handlers?: KeyboardShortcutHandlers;
    context?: KeyboardContext;
}>;

export type NativeHardwareKeyboardEventLike = Readonly<{
    key: string;
    code?: string;
    modifiers: Readonly<{
        shift: boolean;
        ctrl: boolean;
        meta: boolean;
        alt: boolean;
    }>;
    repeat: boolean;
    /** Native responder/activity-owned fact; absent legacy payloads must fail closed. */
    isEditableTarget?: boolean;
}>;

const NON_SINGLE_KEY_RE = /^(?:F\d+|Arrow(?:Up|Down|Left|Right)|Enter|Escape)$/;

function isSingleKeyParsedRule(parsed: ParsedKeybindingRule): boolean {
    // Navigation keys are independent of single-character shortcuts such as j/k.
    if (NON_SINGLE_KEY_RE.test(parsed.key ?? parsed.code ?? '')) return false;
    return parsed.mod !== true
        && parsed.alt !== true
        && parsed.ctrl !== true
        && parsed.meta !== true
        && parsed.shift !== true;
}

export function getEffectiveKeyboardBindings(
    commandId: KeyboardCommandId,
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>,
): readonly KeybindingRule[] {
    const override = overrides[commandId];
    const command = getKeyboardCommand(commandId);
    if (override && override.length > 0) {
        const defaultAllowInEditable = command?.defaultBindings?.find((rule) => rule.allowInEditable != null)?.allowInEditable
            ?? command?.defaultBinding?.allowInEditable;
        const defaultNativeConsumable = command?.nativeConsumable ?? command?.defaultBindings?.find((rule) => rule.nativeConsumable != null)?.nativeConsumable
            ?? command?.defaultBinding?.nativeConsumable;
        return override.map((rule) => {
            // Commands without defaults (including derived Actions) may opt into typing-safe
            // Mod chords. An Alt-only override still belongs to text input unless explicitly allowed.
            const allowInEditable = defaultAllowInEditable
                ?? (parseKeybindingRule(rule).mod === true ? command?.allowInEditable : undefined);
            return {
                ...rule,
                ...(rule.allowInEditable == null && allowInEditable != null ? { allowInEditable } : {}),
                ...(rule.nativeConsumable == null && defaultNativeConsumable != null
                    ? { nativeConsumable: defaultNativeConsumable }
                    : {}),
            };
        });
    }
    const defaults = command?.defaultBindings?.length ? command.defaultBindings
        : command?.defaultBinding ? [command.defaultBinding] : [];
    return defaults.map(rule => rule.allowInEditable == null && command?.allowInEditable != null
        ? { ...rule, allowInEditable: command.allowInEditable }
        : rule);
}

export function resolveKeyboardWebHost(): KeyboardWebHost {
    return isDesktopHost() ? 'desktop' : 'browser';
}

type KeybindingAvailabilityOptions = Readonly<{
    platform: KeyboardPlatform;
    surface: KeyboardSurface;
    webHost?: KeyboardWebHost;
    singleKeyShortcutsEnabled: boolean;
    commandId?: KeyboardCommandId;
    ownedCommandIds?: readonly KeyboardCommandId[];
}>;

function getParsedKeybindingAvailabilityFailure(
    parsed: ParsedKeybindingRule,
    conflictScope: KeybindingRule['conflictScope'],
    options: KeybindingAvailabilityOptions,
): 'platform' | 'host' | 'single-key' | null {
    if (
        parsed.platforms
        && !parsed.platforms.includes(options.platform)
        && !(options.surface === 'web' && parsed.platforms.includes('web'))
    ) {
        return 'platform';
    }
    if (parsed.blockedSurfaces?.includes(options.surface)) return 'platform';
    if (options.surface === 'web' && parsed.webHost
        && parsed.webHost !== (options.webHost ?? resolveKeyboardWebHost())) return 'host';
    const focusedCommand = options.commandId !== undefined
        && (getKeyboardCommand(options.commandId)?.singleKeyScope === 'focused'
            || options.ownedCommandIds?.includes(options.commandId) === true);
    if (!options.singleKeyShortcutsEnabled && !focusedCommand && isSingleKeyParsedRule(parsed) && conflictScope !== 'findInput') return 'single-key';
    return null;
}

export function getKeybindingAvailabilityFailure(
    rule: KeybindingRule,
    options: KeybindingAvailabilityOptions,
): 'platform' | 'host' | 'single-key' | null {
    return getParsedKeybindingAvailabilityFailure(parseKeybindingRule(rule), rule.conflictScope, options);
}

export function isKeybindingRuleAvailable(rule: KeybindingRule, options: KeybindingAvailabilityOptions): boolean {
    return getKeybindingAvailabilityFailure(rule, options) === null;
}

const FUNCTION_KEY_RE = /^F\d+$/;

function resolveNativeConsumableKeyFromParsed(
    parsed: ParsedKeybindingRule,
): string | null {
    if (parsed.code === 'Enter' || parsed.key === 'Enter') return 'Enter';
    if (parsed.code === 'Escape' || parsed.key === 'Escape') return 'Escape';
    if (parsed.code === 'ArrowUp' || parsed.key === 'ArrowUp') return 'ArrowUp';
    if (parsed.code === 'ArrowDown' || parsed.key === 'ArrowDown') return 'ArrowDown';
    if (parsed.code?.startsWith('Key') && parsed.code.length === 4) return parsed.code.slice(3).toLowerCase();
    if (parsed.code?.startsWith('Digit') && parsed.code.length === 6) return parsed.code.slice(5);
    if (parsed.code === 'Period') return '.';
    if (parsed.code === 'BracketLeft') return '[';
    if (parsed.code === 'BracketRight') return ']';
    if (parsed.code === 'Slash') return '/';
    if (FUNCTION_KEY_RE.test(parsed.key ?? parsed.code ?? '')) return parsed.key ?? parsed.code ?? null;
    if (parsed.key?.length === 1) return parsed.key.toLowerCase();
    return null;
}

function buildNativeConsumableSignatureFromParsed(
    parsed: ParsedKeybindingRule,
    platform: KeyboardPlatform,
    nativeConsumable: boolean,
): string | null {
    if (!nativeConsumable) return null;
    const key = resolveNativeConsumableKeyFromParsed(parsed);
    if (!key) return null;
    const mod = parsed.mod ? resolveNativeConsumableMod(platform) : null;
    return `${key}|shift=${parsed.shift === true}|ctrl=${parsed.ctrl === true || mod === 'ctrl'}|meta=${parsed.meta === true || mod === 'meta'}|alt=${parsed.alt === true}`;
}

export function buildNativeConsumableSignature(
    rule: KeybindingRule,
    platform: KeyboardPlatform,
    nativeConsumable: boolean,
): string | null {
    if (!nativeConsumable) return null;
    return buildNativeConsumableSignatureFromParsed(parseKeybindingRule(rule), platform, true);
}

function resolveNativeConsumableMod(platform: KeyboardPlatform): 'meta' | 'ctrl' {
    return platform === 'macos' || platform === 'ios' ? 'meta' : 'ctrl';
}

export function commandHasAvailableKeyboardHandler(params: Readonly<{
    commandId: KeyboardCommandId;
    /** Held by a registration that owns its keys while registered (the open media stage): the single-key preference does not gate them. */
    ownedCommandIds?: readonly KeyboardCommandId[];
    platform: KeyboardPlatform;
    surface: KeyboardSurface;
    webHost?: KeyboardWebHost;
    singleKeyShortcutsEnabled: boolean;
    disabledCommandIds: readonly string[];
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    handlers: KeyboardShortcutHandlers;
    context: KeyboardContext;
}>): boolean {
    const command = getKeyboardCommand(params.commandId);
    if (!command || getCommandHandlerFailure(command, params, params.context) !== null) return false;
    return getEffectiveKeyboardBindings(params.commandId, params.overrides).some((rule) => isKeybindingRuleAvailable(rule, {
        commandId: command.id,
        ownedCommandIds: params.ownedCommandIds,
        platform: params.platform,
        surface: params.surface,
        webHost: params.webHost,
        singleKeyShortcutsEnabled: params.singleKeyShortcutsEnabled,
    }));
}

export function hasAnyAvailableKeyboardHandler(options: KeyboardShortcutDispatcherOptions): boolean {
    const surface = options.surface ?? 'native';
    const context = options.getContext();
    return resolveKeyboardCommands(options.overrides).some((command) => commandHasAvailableKeyboardHandler({
        commandId: command.id,
        ownedCommandIds: options.ownedCommandIds,
        platform: options.platform,
        surface,
        webHost: options.webHost,
        singleKeyShortcutsEnabled: options.singleKeyShortcutsEnabled,
        disabledCommandIds: options.disabledCommandIds,
        overrides: options.overrides,
        handlers: options.handlers,
        context,
    }));
}

export function resolveNativeHardwareKeyboardConsumableEventSignatures(
    options: KeyboardShortcutDispatcherOptions,
): readonly string[] {
    const surface = options.surface ?? 'native';
    const context = options.getContext();
    const signatures = new Set<string>();

    for (const command of resolveKeyboardCommands(options.overrides)) {
        if (!commandHasAvailableKeyboardHandler({
            commandId: command.id,
            ownedCommandIds: options.ownedCommandIds,
            platform: options.platform,
            surface,
            webHost: options.webHost,
            singleKeyShortcutsEnabled: options.singleKeyShortcutsEnabled,
            disabledCommandIds: options.disabledCommandIds,
            overrides: options.overrides,
            handlers: options.handlers,
            context,
        })) {
            continue;
        }

        for (const rule of getEffectiveKeyboardBindings(command.id, options.overrides)) {
            // Unmodified Enter belongs to the native responder except in the Find input.
            const parsed = parseKeybindingRule(rule);
            if ((command.id === 'find.next' || command.id === 'find.previous')
                && parsed.code === 'Enter' && !parsed.mod && !parsed.ctrl && !parsed.meta && !parsed.alt
                && context.findInputFocused !== true) continue;
            if (getParsedKeybindingAvailabilityFailure(parsed, rule.conflictScope, {
                commandId: command.id,
                ownedCommandIds: options.ownedCommandIds,
                platform: options.platform,
                surface,
                webHost: options.webHost,
                singleKeyShortcutsEnabled: options.singleKeyShortcutsEnabled,
            }) !== null) {
                continue;
            }
            const signature = buildNativeConsumableSignatureFromParsed(
                parsed,
                options.platform,
                rule.nativeConsumable === true || command.defaultBinding?.nativeConsumable === true,
            );
            if (signature) {
                // The native responder knows whether the target is editable at key time.
                signatures.add(rule.allowInEditable === true ? signature : `outsideEditable:${signature}`);
            }
        }
    }

    return Array.from(signatures);
}

export type KeyboardEventInspectionLossReason =
    | 'editable' | 'focus' | 'host' | 'disabled' | 'no-handler' | 'single-key'
    | 'platform' | 'composing' | 'repeat' | 'precedence';

export type KeyboardEventInspectionCandidate = Readonly<{
    commandId: KeyboardCommandId;
    rule: KeybindingRule;
    ruleIndex: number;
    label: string;
    reason: KeyboardEventInspectionLossReason | null;
}>;

export type KeyboardEventInspection = Readonly<{
    candidates: readonly KeyboardEventInspectionCandidate[];
    /** The first eligible handler; inspection never invokes it or predicts a handler's explicit pass. */
    winner: KeyboardEventInspectionCandidate | null;
}>;

function getCommandHandlerFailure(
    command: KeyboardCommand,
    options: Pick<KeyboardShortcutDispatcherOptions, 'disabledCommandIds' | 'handlers'>,
    context: KeyboardContext,
): 'disabled' | 'no-handler' | 'focus' | null {
    if (options.disabledCommandIds.includes(command.id)) return 'disabled';
    if (!options.handlers[command.id]) return 'no-handler';
    if (command.when && !command.when(context)) return 'focus';
    return null;
}

/** Shared lazy resolution keeps dispatch short-circuiting at the first matching handler. */
function* getKeyboardEventCandidates(
    event: NormalizedKeyboardEvent,
    options: KeyboardShortcutDispatcherOptions,
    commands: readonly KeyboardCommand[],
    includeRejected = false,
): Generator<Omit<KeyboardEventInspectionCandidate, 'label'>> {
    const surface = options.surface ?? 'native';
    const context = options.getContext();
    for (const command of commands) {
        const commandFailure = getCommandHandlerFailure(command, options, context);
        if (commandFailure && !includeRejected) continue;
        const bindings = getEffectiveKeyboardBindings(command.id, options.overrides);
        for (let ruleIndex = 0; ruleIndex < bindings.length; ruleIndex += 1) {
            const rule = bindings[ruleIndex]!;
            const parsed = parseKeybindingRule(rule);
            const matchFailure = getKeybindingMatchFailure(parsed, event, {
                platform: options.platform, surface, context, allowRepeat: command.allowRepeat,
            });
            if (matchFailure === 'key' || matchFailure === 'modifiers') continue;
            const reason = commandFailure ?? getParsedKeybindingAvailabilityFailure(parsed, rule.conflictScope, {
                ...options, commandId: command.id, surface,
            }) ?? matchFailure;
            yield { commandId: command.id, rule, ruleIndex, reason };
        }
    }
}

export function inspectKeyboardEvent(
    event: NormalizedKeyboardEvent,
    options: KeyboardShortcutDispatcherOptions | readonly KeyboardShortcutDispatcherOptions[],
): KeyboardEventInspection {
    const phases: readonly KeyboardShortcutDispatcherOptions[] = Array.isArray(options)
        ? options : [options as KeyboardShortcutDispatcherOptions];
    const registeredCommandIds = new Set(phases.flatMap(phase => Object.entries(phase.handlers)
        .flatMap(([commandId, handler]) => handler ? [commandId] : [])));
    const seenUnregisteredCommandIds = new Set<KeyboardCommandId>();
    const candidates: KeyboardEventInspectionCandidate[] = [];
    let winner: KeyboardEventInspectionCandidate | null = null;
    for (const phase of phases) {
        const commands = resolveKeyboardCommands(phase.overrides).filter(command => {
            if (phase.handlers[command.id]) return true;
            if (registeredCommandIds.has(command.id) || seenUnregisteredCommandIds.has(command.id)) return false;
            seenUnregisteredCommandIds.add(command.id);
            return true;
        });
        for (const candidate of getKeyboardEventCandidates(event, phase, commands, true)) {
            const result: KeyboardEventInspectionCandidate = {
                ...candidate,
                label: formatKeybindingLabel(candidate.rule, phase.platform),
                reason: candidate.reason ?? (winner ? 'precedence' : null),
            };
            candidates.push(result);
            if (result.reason === null) winner = result;
        }
    }
    return { candidates, winner };
}

export function createKeyboardShortcutDispatcher(options: KeyboardShortcutDispatcherOptions) {
    const commands = resolveKeyboardCommands(options.overrides);
    return (event: NormalizedKeyboardEvent): boolean => {
        for (const candidate of getKeyboardEventCandidates(event, options, commands)) {
            if (candidate.reason !== null) continue;
            if (isFindKeyboardCommand(candidate.commandId)) return options.handlers[candidate.commandId]?.(event) !== 'pass';
            if (isActionKeyboardCommand(candidate.commandId)) return options.handlers[candidate.commandId]?.({ targetMode: candidate.rule.targetMode }) !== 'pass';
            return options.handlers[candidate.commandId]?.() !== 'pass';
        }
        return false;
    };
}

export function normalizeNativeHardwareKeyboardEvent(event: NativeHardwareKeyboardEventLike): NormalizedKeyboardEvent {
    return {
        key: event.key,
        code: event.code ?? '',
        altKey: event.modifiers.alt,
        ctrlKey: event.modifiers.ctrl,
        metaKey: event.modifiers.meta,
        shiftKey: event.modifiers.shift,
        repeat: event.repeat,
        isComposing: false,
    };
}

export function normalizeKeyboardEvent(event: KeyboardEvent): NormalizedKeyboardEvent {
    return {
        key: event.key,
        code: event.code,
        ...(event.getModifierState?.('AltGraph') === true ? { altGraphKey: true } : {}),
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        isComposing: event.isComposing === true,
    };
}

export function isPrimaryModifierWebMouseEvent(event: unknown, phase?: 'click' | 'mousedown'): boolean {
    return Platform.OS === 'web' && isPrimaryModifierMouseEvent(event, resolveKeyboardPlatform(), phase);
}

export function resolveKeyboardPlatform(): KeyboardPlatform {
    if (Platform.OS === 'ios') return 'ios';
    if (Platform.OS === 'android') return 'android';
    // `Platform.OS` collapses every desktop browser to `web`, and the shared
    // collection owner already asks the browser which hardware it is on. Asking
    // again here is how a reader ends up with Command for shortcuts and Control
    // for list selection in one window, so this reads that single answer.
    if (Platform.OS === 'web') return resolveHappierPointerPlatform('web');
    return 'linux';
}

/** A retained hidden column may still own document.activeElement after its panel is maximized. */
export function isKeyboardTargetHidden(target: EventTarget | null): boolean {
    let element = target as HTMLElement | null;
    if (element?.nodeType !== 1) return false;
    // This runs on every keydown, and the composer's editor sits ~70 elements deep. The browser
    // answers for all ancestors at once: one selector for the attributes, and `checkVisibility` for
    // display: none on the node or an ancestor and for the node's own computed visibility (which an
    // ancestor's hidden or collapse is inherited into). Engines without it walk the ancestors.
    if (element.closest('[hidden],[aria-hidden="true"],[inert]')) return true;
    if (typeof element.checkVisibility === 'function') return !element.checkVisibility({ visibilityProperty: true });
    const view = element.ownerDocument?.defaultView;
    while (element?.nodeType === 1) {
        if (element.hidden || element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('inert')) return true;
        const style = view?.getComputedStyle(element);
        if (style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse') return true;
        element = element.parentElement;
    }
    return false;
}

const ENTER_PRESSES = `button,a,[role="button"],[role="link"],[role="tab"],[role="switch"],[role="radio"],[role="checkbox"],${WEB_MENU_ROW_SELECTOR}`;

/**
 * Whether Enter presses the control in focus. A surface that takes Enter for itself (a story's next page) leaves
 * it to such a control. Wider than `isInteractiveTarget`: J and K still move the list after a tab was clicked.
 */
export function isEnterPressTarget(target: EventTarget | null): boolean {
    return (target as Element | null)?.closest?.(ENTER_PRESSES) != null;
}

export function readKeyboardContextFromEventTarget(target: EventTarget | null): KeyboardContext {
    const element = target as HTMLElement | null;
    const tagName = String(element?.tagName ?? '').toLowerCase();
    const isEditableTarget = isHappierTextEntryTarget(element);
    return {
        isEditableTarget,
        isComposerTarget: isEditableTarget && element?.closest?.('[data-testid="session-composer-input"], [data-testid="new-session-composer-input"]') != null,
        isInteractiveTarget: tagName === 'button' || tagName === 'a'
            || element?.closest?.(`[role="button"],[role="slider"],[role="radio"],[role="checkbox"],${WEB_MENU_ROW_SELECTOR}`) != null,
        ownsMoveKeys: element?.closest?.(`[role="slider"],${WEB_MENU_ROW_SELECTOR}`) != null,
        isComposing: false,
    };
}

export function buildKeyboardShortcutLabels(
    platform: KeyboardPlatform,
    surface: KeyboardSurface = 'native',
    options: KeyboardShortcutLabelOptions = {},
): Partial<Record<KeyboardCommandId, string>> {
    const singleKeyShortcutsEnabled = options.singleKeyShortcutsEnabled === true;
    return Object.fromEntries(
        resolveKeyboardCommands(options.overrides)
            .filter((command) => !options.disabledCommandIds?.includes(command.id))
            .filter((command) => !options.handlers || Boolean(options.handlers[command.id]))
            .filter((command) => !options.context || !command.when || command.when(options.context))
            .map((command) => {
                const binding = getEffectiveKeyboardBindings(command.id, options.overrides ?? {})
                    .find((rule) => isKeybindingRuleAvailable(rule, {
                        commandId: command.id,
                        ownedCommandIds: options.ownedCommandIds,
                        platform,
                        surface,
                        webHost: options.webHost,
                        singleKeyShortcutsEnabled,
                    }));
                return binding ? [command.id, formatKeybindingLabel(binding, platform)] : null;
            })
            .filter((entry): entry is [KeyboardCommandId, string] => entry != null),
    ) as Partial<Record<KeyboardCommandId, string>>;
}
