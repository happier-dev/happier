import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import * as React from 'react';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { canActivateCurrentUiContextMount, type CurrentUiContextMountedEnrichment, type CurrentUiContextMountedCommand, type CurrentUiContextHostCommand } from './currentUiContextModel';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { CurrentUiContextBridge, useCurrentUiContextMountPublisher, useOptionalCurrentUiContextReader } from './CurrentUiContextProvider';
import { useModalContentId } from '@/modal/ModalProvider';
import type { ModalCommandBridgeProps } from '@/modal/types';
import { executeMountedCurrentUiContextCommand } from './currentUiContextActionRuntime';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import type { CurrentUiContextVoiceInvocationOutcome } from './currentUiContextVoiceToolPort';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { followSignal, useCapturedPluginSurfaceFocusEligibility, usePluginSurfaceFocusEligibilityStore, type PluginSurfaceFocusEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

type LocalCommandResult = boolean | void | CurrentUiContextVoiceInvocationOutcome;
export type CurrentUiContextMountedCommandExecution = Pick<ReturnType<typeof useMountedActionExecution>, 'execute' | 'executeForCaller' | 'binding'>;

/** A command retains its original caller while the chosen mounted engine owns delivery and lifetime. */
export type CurrentUiContextCommandInvocation = Readonly<{
    execute(engine: CurrentUiContextMountedCommandExecution,
        ...args: Parameters<CurrentUiContextMountedCommandExecution['execute']>): ReturnType<CurrentUiContextMountedCommandExecution['execute']>;
    /** The child follows caller cancellation and the mounted execution once handed off. */
    executeWithMountedLifetime(engine: CurrentUiContextMountedCommandExecution,
        ...args: Parameters<CurrentUiContextMountedCommandExecution['execute']>): ReturnType<CurrentUiContextMountedCommandExecution['execute']>;
    /** The caller, for work its surface owns: a command that leaves the screen, as Retry does, doesn't end what it started. */
    mountedCaller: ActionExecutorContext;
}>;

function bindCommandInvocation(context: ActionExecutorContext, callerSignal?: AbortSignal): CurrentUiContextCommandInvocation {
    const dispatch = (origin: ActionExecutorContext, engine: CurrentUiContextMountedCommandExecution,
        ...[actionId, input, operation]: Parameters<CurrentUiContextMountedCommandExecution['execute']>) => {
        const execute = (childId: typeof actionId, childInput: unknown, caller: ActionExecutorContext) =>
            engine.executeForCaller(childId, childInput, caller, operation);
        const signal = operation?.signal ?? origin.signal;
        return origin.executeOrdinaryChildAction
            ? origin.executeOrdinaryChildAction(actionId, input, { serverId: engine.binding?.scope.serverId,
                expectedAccountId: engine.binding?.scope.accountId, signal, execute })
            : execute(actionId, input, { ...origin, signal });
    };
    const mountedCaller = { ...context, signal: callerSignal };
    return {
        execute: (...args) => dispatch(context, ...args),
        executeWithMountedLifetime: (...args) => {
            if (context.signal?.aborted) return Promise.resolve({ ok: false, errorCode: 'stale_surface', error: 'stale_surface' });
            return dispatch(mountedCaller, ...args);
        },
        mountedCaller,
    };
}

export type CurrentUiContextLocalCommand = Readonly<{
    key: string;
    title: string;
    description?: string;
    sharedEffectKey?: string;
    setCommandPalettePresented?: (presented: boolean, modalId?: string | null) => void;
    setting?: Extract<CurrentUiContextMountedCommand, { kind: 'hostLocal' }>['setting'];
    invoke(input: PluginUiJsonValueV1 | undefined, context: ActionExecutorContext,
        invocation: CurrentUiContextCommandInvocation): LocalCommandResult | Promise<LocalCommandResult>;
}>;

type ComposedCommands = NonNullable<CurrentUiContextMountedEnrichment['commands']>;
type CommandComposition = Readonly<{
    authority: ServerAccountScopeLifetime | null;
    readExecution(): CurrentUiContextMountedCommandExecution;
    /** The existing root composer still publishes while a page withdraws behind a modal. */
    modalOwner: CommandComposition | null;
    foregroundLocalCommands?: true;
    isCurrent(): boolean;
    register(owner: object, commands: ComposedCommands): () => void;
    focus(owner: object, commands: ComposedCommands, onRetire: () => void): () => void;
}>;
const EMPTY_COMMANDS: ComposedCommands = Object.freeze([]);
type CommandInventory = Readonly<{
    read(): ComposedCommands;
    subscribe(listener: () => void): () => void;
}>;
const EMPTY_COMMAND_INVENTORY: CommandInventory = { read: () => EMPTY_COMMANDS, subscribe: () => () => {} };
const CompositionContext = React.createContext<CommandComposition | null>(null);
const CommandsContext = React.createContext<CommandInventory>(EMPTY_COMMAND_INVENTORY);

function createCommandRegistry(isCurrent: () => boolean) {
    const entries = new Map<object, ComposedCommands>();
    const listeners = new Set<() => void>();
    let combined: ComposedCommands | null = null;
    const notify = () => { for (const listener of [...listeners]) listener(); };
    const changed = () => { combined = null; notify(); };
    return {
        read: (): ComposedCommands => {
            if (!isCurrent() || entries.size === 0) return EMPTY_COMMANDS;
            return combined ??= Array.from(entries.values()).flat();
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        register: (owner: object, commands: ComposedCommands) => {
            if (commands.length === 0) return () => {};
            // A refocused owner moves to its current place in the inventory.
            entries.delete(owner);
            entries.set(owner, commands);
            changed();
            return () => {
                if (entries.get(owner) !== commands) return;
                entries.delete(owner);
                changed();
            };
        },
        notify,
    };
}

/** Descendant controls retain their placement in the existing root command registry. */
export function CurrentUiContextWorkspaceCommandsBoundary(props: React.PropsWithChildren): React.ReactElement {
    const parent = React.useContext(CompositionContext);
    const composition = React.useMemo<CommandComposition | null>(() => parent && ({
        ...parent,
        register: (owner, commands) => parent.register(owner, commands.map(command => ({ ...command, workspaceHosted: true as const }))),
        focus: (owner, commands, onRetire) => parent.focus(owner,
            commands.map(command => ({ ...command, workspaceHosted: true as const })), onRetire),
    }), [parent]);
    return <CompositionContext.Provider value={composition}>{props.children}</CompositionContext.Provider>;
}

/** Publish modal commands in the root inventory with the opener's Account authority. */
export function useCurrentUiContextCommandBridge(options?: Readonly<{ foregroundLocalCommands?: boolean }>) {
    const pageComposition = React.useContext(CompositionContext);
    const modalOwner = pageComposition?.modalOwner;
    const reader = useOptionalCurrentUiContextReader();
    const publisher = useCurrentUiContextMountPublisher();
    const foregroundLocalCommands = options?.foregroundLocalCommands === true;
    return React.useMemo(() => {
        const modalComposition = pageComposition && {
            ...pageComposition,
            register: modalOwner?.register ?? pageComposition.register,
            focus: modalOwner?.focus ?? pageComposition.focus,
            ...(foregroundLocalCommands || modalOwner ? { foregroundLocalCommands: true as const } : {}),
        };
        return function CommandBridge(props: ModalCommandBridgeProps) {
            return <CompositionContext.Provider value={modalComposition}>
                <CurrentUiContextBridge publisher={publisher} reader={reader}>
                    {props.modalCommands ? <MountedModalCommands {...props.modalCommands} /> : props.children}
                </CurrentUiContextBridge>
            </CompositionContext.Provider>;
        };
    }, [pageComposition, modalOwner, foregroundLocalCommands, publisher, reader]);
}

/** A retained body keeps its incumbent composer, including workspace placement, rather than becoming a modal. */
export function useRetainedCurrentUiContextNode(children: React.ReactNode): React.ReactElement {
    const composition = React.useContext(CompositionContext);
    const reader = useOptionalCurrentUiContextReader();
    const publisher = useCurrentUiContextMountPublisher();
    return React.useMemo(() => <CompositionContext.Provider value={composition}>
        <CurrentUiContextBridge publisher={publisher} reader={reader}>{children}</CurrentUiContextBridge>
    </CompositionContext.Provider>, [children, composition, publisher, reader]);
}

function MountedModalCommands(props: NonNullable<ModalCommandBridgeProps['modalCommands']>): React.ReactNode {
    const commands = useCurrentUiContextLocalCommands(props.commands, { foregroundOverlay: true });
    return props.render(commands.invoke);
}

/** React composition only: the existing current-context publisher retains the sole command record. */
export function CurrentUiContextCommandsProvider(props: Readonly<{
    authority: ServerAccountScopeLifetime | null;
    active?: boolean;
    children: React.ReactNode;
}>): React.ReactElement {
    const parentComposition = React.useContext(CompositionContext);
    const modalOwner = parentComposition?.modalOwner ?? parentComposition;
    const { execute, executeForCaller, binding } = useMountedActionExecution(props.authority?.scope);
    const execution = React.useMemo(() => ({ execute, executeForCaller, binding }), [execute, executeForCaller, binding]);
    // Retained modal bodies borrow the incumbent composer's committed execution for each new intent.
    const committedExecution = React.useRef(execution);
    React.useLayoutEffect(() => { committedExecution.current = execution; }, [execution]);
    const latest = React.useRef({ authority: props.authority, active: props.active });
    latest.current = { authority: props.authority, active: props.active };
    const mounted = React.useRef(true);
    const committedAuthority = React.useRef(props.authority);
    React.useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const [registry] = React.useState(() => createCommandRegistry(() => mounted.current
        && latest.current.active !== false && committedAuthority.current === latest.current.authority
        && committedAuthority.current?.isCurrent() === true));
    const { register } = registry;
    const focused = React.useRef<(() => void) | null>(null);
    const focus = React.useCallback((owner: object, commands: ComposedCommands, onRetire: () => void) => {
        focused.current?.();
        const unregister = register(owner, commands);
        const clear = () => {
            if (focused.current !== clear) return;
            focused.current = null;
            unregister();
            onRetire();
        };
        focused.current = clear;
        return clear;
    }, [register]);
    const composition = React.useMemo<CommandComposition>(() => ({
        authority: props.authority,
        readExecution: () => committedExecution.current,
        modalOwner,
        isCurrent: () => mounted.current && latest.current.active !== false
            && latest.current.authority === props.authority && props.authority?.isCurrent() === true,
        register,
        focus,
    }), [props.authority, modalOwner, register, focus]);
    React.useLayoutEffect(() => {
        committedAuthority.current = props.authority;
        const subscription = props.authority?.onRetire(registry.notify);
        registry.notify();
        return () => subscription?.dispose();
    }, [props.authority, props.active, registry]);
    return <CompositionContext.Provider value={composition}>
        <CommandsContext.Provider value={registry}>{props.children}</CommandsContext.Provider>
    </CompositionContext.Provider>;
}

/** Imperative publishers can follow committed registration without re-rendering a screen. */
export function useCurrentUiContextCommandInventory(): CommandInventory {
    return React.useContext(CommandsContext);
}

/** A page appends these definitions to its own enrichment. */
export function useCurrentUiContextComposedCommands(): ComposedCommands {
    const inventory = useCurrentUiContextCommandInventory();
    return React.useSyncExternalStore(inventory.subscribe, inventory.read, inventory.read);
}

/** Focus selects one field's commands without replacing the current page's entity or commands. */
export function useCurrentUiContextFocusedCommands(contextKey: string): Readonly<{
    activate(commands: ComposedCommands): Promise<boolean>;
    clear(): void;
}> | null {
    const composition = React.useContext(CompositionContext);
    const reader = useOptionalCurrentUiContextReader();
    const publication = React.useMemo(() => {
        if (!composition || !reader) return null;
        const owner = {};
        let current: Readonly<{ commands: ComposedCommands; clear(): void; retirement: AbortController }> | null = null;
        const clear = () => { current?.clear(); };
        const eligible = () => composition.isCurrent() && canActivateCurrentUiContextMount(reader.readCurrentUiContext());
        return {
            clear,
            activate(commands: ComposedCommands): Promise<boolean> {
                if (!eligible()) return Promise.resolve(false);
                if (!current || current.commands !== commands) {
                    clear();
                    const retirement = new AbortController();
                    const unregister = composition.focus(owner, commands, () => { current = null; retirement.abort(); });
                    current = { commands, clear: unregister, retirement };
                }
                const active = current;
                // Publication is pushed by the existing context composer. Callers wait for
                // its public descriptors rather than issuing an Action against private state.
                return new Promise(resolve => {
                    const finish = (accepted: boolean) => {
                        unsubscribe();
                        active.retirement.signal.removeEventListener('abort', cancelled);
                        resolve(accepted);
                    };
                    const cancelled = () => finish(false);
                    const check = () => {
                        if (active.retirement.signal.aborted || !eligible()) { finish(false); return; }
                        const snapshot = reader.readCurrentUiContext();
                        if (commands.every(entry => snapshot?.commands.some(descriptor => {
                            const resolved = reader.resolveCurrentUiCommand(descriptor.id);
                            return resolved?.command === entry.command && !resolved.retirementSignal.aborted;
                        }))) finish(true);
                    };
                    const unsubscribe = reader.subscribe(check);
                    active.retirement.signal.addEventListener('abort', cancelled, { once: true });
                    check();
                });
            },
        };
    }, [composition, reader, contextKey]);
    React.useEffect(() => () => publication?.clear(), [publication]);
    return publication;
}

/** Parameterized host Actions borrow the same mounted record and opaque address. */
export function useCurrentUiContextMountedCommand(command: CurrentUiContextMountedCommand | null, title: string): () => string | null {
    const composition = React.useContext(CompositionContext);
    const reader = useOptionalCurrentUiContextReader();
    React.useLayoutEffect(() => command ? composition?.register(command, [{ title, command }]) : undefined,
        [command, composition, title]);
    return React.useCallback(() => {
        if (!command || !composition?.isCurrent()) return null;
        const descriptor = reader?.readCurrentUiContext()?.commands.find(candidate => {
            const resolved = reader.resolveCurrentUiCommand(candidate.id);
            return resolved?.command === command && !resolved.retirementSignal.aborted;
        });
        return descriptor?.id ?? null;
    }, [command, composition, reader]);
}

/** One declaration lifecycle for mounted host controls and page-owned command publications. */
export function useCurrentUiContextLocalCommandDefinitions(
    commands: readonly CurrentUiContextLocalCommand[],
    isCurrent: () => boolean,
    contextKey?: string,
) {
    const latest = React.useRef(commands);
    React.useLayoutEffect(() => { latest.current = commands; }, [commands]);
    type Definition = Readonly<{
        key: string;
        title: string;
        description?: string;
        setting?: CurrentUiContextLocalCommand['setting'];
        command: CurrentUiContextHostCommand;
        lifetime: { mounted: boolean };
    }>;
    const previous = React.useRef<Readonly<{ isCurrent: () => boolean; contextKey?: string; rows: readonly Definition[] }> | null>(null);
    const definitionKey = JSON.stringify(commands.map(({ key, title, description, setting, sharedEffectKey, setCommandPalettePresented }) => ({
        key, title, description, setting, sharedEffectKey, paletteDemand: setCommandPalettePresented !== undefined,
    })));
    const definitions = React.useMemo(() => {
        const prior = previous.current?.isCurrent === isCurrent && previous.current.contextKey === contextKey ? previous.current.rows : [];
        const priorByKey = new Map<string, Definition[]>();
        for (const row of prior) {
            const key = row.key;
            const matches = priorByKey.get(key);
            if (matches) matches.push(row);
            else priorByKey.set(key, [row]);
        }
        const rows = commands.map(({ key, title, description, setting, sharedEffectKey, setCommandPalettePresented }) => {
            const kept = priorByKey.get(key)?.find(row => row.title === title && row.description === description
                && row.command.sharedEffectKey === sharedEffectKey
                && (row.setting === setting || row.setting?.anchor === setting?.anchor && areServerAccountScopesEqual(row.setting?.scope, setting?.scope)));
            if (kept) return kept;
            const lifetime = { mounted: false };
            return { key, title, lifetime, ...(description === undefined ? {} : { description }),
                ...(setting === undefined ? {} : { setting }), command: {
                kind: 'hostLocal' as const,
                key,
                ...(contextKey === undefined ? {} : { contextKey }),
                ...(sharedEffectKey === undefined ? {} : { sharedEffectKey }),
                isMounted: () => lifetime.mounted,
                ...(setCommandPalettePresented ? {
                    setCommandPalettePresented: (presented: boolean, modalId?: string | null) => {
                        if (!lifetime.mounted) return;
                        latest.current.find(candidate => candidate.key === key)?.setCommandPalettePresented?.(presented, modalId);
                    },
                } : {}),
                ...(setting === undefined ? {} : { setting }),
                invoke: async ({ signal, callerSignal, input, context }: Parameters<CurrentUiContextHostCommand['invoke']>[0]) => {
                    const current = latest.current.find(candidate => candidate.key === key);
                    if (signal.aborted || !lifetime.mounted || !isCurrent() || !current) {
                        return { ok: false as const, code: 'stale_surface' as const };
                    }
                    const applied = await current.invoke(input, context, bindCommandInvocation(context, callerSignal));
                    if (typeof applied === 'object' && applied !== null) return applied;
                    return applied === false ? { ok: false as const, code: 'stale_surface' as const } : { ok: true as const };
                },
            } };
        });
        return { isCurrent, contextKey, rows };
    }, [isCurrent, contextKey, definitionKey]);
    React.useLayoutEffect(() => {
        previous.current = definitions;
        for (const row of definitions.rows) row.lifetime.mounted = true;
        return () => { for (const row of definitions.rows) row.lifetime.mounted = false; };
    }, [definitions]);
    return definitions.rows;
}

type LocalCommandInvocationState = Readonly<{
    composition: CommandComposition | null;
    reader: ReturnType<typeof useOptionalCurrentUiContextReader>;
    definitions: ReturnType<typeof useCurrentUiContextLocalCommandDefinitions>;
    commandsRef: React.RefObject<readonly CurrentUiContextLocalCommand[]>;
    unbound: 'local' | undefined;
    presentFailure: boolean;
}>;

// Native event handlers can outlive their source. Capture only a cleared-on-retire
// cell, rather than the hook render's definitions and its provider environment.
function createLocalCommandInvoker(binding: { current: LocalCommandInvocationState | null }) {
    return async (key: string, input?: PluginUiJsonValueV1, callerContext?: ActionExecutorContext,
        invocation?: CurrentUiContextCommandInvocation): Promise<boolean> => {
        const state = binding.current;
        if (!state) return false;
        const { composition, reader, definitions } = state;
        if (!composition) {
            const local = state.unbound === 'local' ? state.commandsRef.current.find(candidate => candidate.key === key) : undefined;
            if (!local) return false;
            const caller = callerContext ?? { surface: 'ui' as const, authority: 'present_user' as const,
                actionCaller: { kind: 'host' as const } };
            const applied = await local.invoke(input, caller, invocation ?? bindCommandInvocation(caller, caller.signal));
            return typeof applied === 'object' && applied !== null ? applied.ok : applied !== false;
        }
        if (!composition.isCurrent()) return false;
        const command = definitions.find(candidate => candidate.key === key)?.command;
        const origin = invocation ?? (callerContext ? bindCommandInvocation(callerContext) : undefined);
        const execution = composition.readExecution();
        const execute: CurrentUiContextMountedCommandExecution['execute'] = (actionId, actionInput) => origin
            ? origin.execute(execution, actionId, actionInput)
            : execution.execute(actionId, actionInput);
        const result = await executeMountedCurrentUiContextCommand({ reader, command, execute, input, pressedByPerson: !origin });
        if (state.presentFailure && !callerContext && !invocation && composition.isCurrent()) {
            presentActionExecutionResult(result);
        }
        return result.ok;
    };
}

/** A modal keeps its commands behind another one; elsewhere the layout may withhold them (a rail preview). */
function layoutAdmitsLocalCommands(modalId: string | null, layout: PluginSurfaceFocusEligibility | null): boolean {
    return modalId !== null || layout?.currentUiContextEffective !== false;
}

/** Whether a command declared here can run, for a control that is only its command: without it, it is no control. */
export function useCurrentUiContextLocalCommandsAdmitted(): boolean {
    return layoutAdmitsLocalCommands(useModalContentId(), useCapturedPluginSurfaceFocusEligibility());
}

export function useCurrentUiContextLocalCommands(commands: readonly CurrentUiContextLocalCommand[], options?: Readonly<{
    /** A mounted presenter may lend its commands to the exact overlay that requested them. */
    foregroundModalId?: string | null;
    foregroundOverlay?: boolean;
    contextKey?: string;
    /** Shared controls in non-page hosts (PluginPageWidgetArea, ProjectAsideDocument) may run the same
     * declaration only when composition is absent. Effects must still delegate their canonical Action
     * admission with the caller context; this grants no authority. Retired/inactive providers never fall back. */
    unbound?: 'local';
    /** Native controls may present the existing dispatcher's typed refusal. Caller-owned executions retain their own presenter. */
    presentFailure?: boolean;
}>): Readonly<{
    invoke(key: string, input?: PluginUiJsonValueV1, callerContext?: ActionExecutorContext,
        invocation?: CurrentUiContextCommandInvocation): Promise<boolean>;
}> {
    const composition = React.useContext(CompositionContext);
    const reader = useOptionalCurrentUiContextReader();
    const modalId = useModalContentId();
    const layoutEligibility = usePluginSurfaceFocusEligibilityStore();
    const foregroundModalIdRef = React.useRef(options?.foregroundModalId);
    foregroundModalIdRef.current = options?.foregroundModalId;
    const latestCommands = React.useRef(commands);
    React.useLayoutEffect(() => { latestCommands.current = commands; }, [commands]);
    // Modal commands already retain their addresses behind another modal; the
    // current-context composer selects them by modalId when that modal returns.
    // Eligibility is followed by subscription, so a layout focus move does not render the command's owner.
    const eligible = React.useMemo(() => ({
        get: () => foregroundModalIdRef.current !== undefined || layoutAdmitsLocalCommands(modalId, layoutEligibility.read()),
        subscribe: layoutEligibility.subscribe,
    }), [layoutEligibility, modalId]);
    const isCurrent = React.useCallback(() => eligible.get() && composition?.isCurrent() === true, [composition, eligible]);
    const definitions = useCurrentUiContextLocalCommandDefinitions(commands, isCurrent, options?.contextKey);
    const foregroundOverlay = options?.foregroundOverlay || (composition?.foregroundLocalCommands === true && modalId !== null);
    const recordScope = composition?.authority?.scope;
    const mountedDefinitions = React.useMemo(() => foregroundOverlay || options?.foregroundModalId !== undefined
        ? definitions.map(definition => ({ ...definition, foreground: { modalId: options?.foregroundModalId ?? modalId, recordScope } })) : definitions,
    [definitions, foregroundOverlay, options?.foregroundModalId, modalId, recordScope]);
    React.useLayoutEffect(() => followSignal(eligible, (on) => on ? composition?.register(definitions, mountedDefinitions) : undefined),
        [composition, definitions, mountedDefinitions, eligible]);
    const binding = React.useMemo<{ current: LocalCommandInvocationState | null }>(() => ({ current: null }),
        [composition, isCurrent, options?.contextKey, options?.unbound, reader]);
    React.useLayoutEffect(() => followSignal(eligible, (on) => {
        binding.current = on ? { composition, reader, definitions, commandsRef: latestCommands, unbound: options?.unbound, presentFailure: options?.presentFailure === true } : null;
        return () => { binding.current = null; };
    }), [binding, composition, reader, definitions, options?.unbound, options?.presentFailure, eligible]);
    return React.useMemo(() => ({ invoke: createLocalCommandInvoker(binding) }), [binding]);
}
