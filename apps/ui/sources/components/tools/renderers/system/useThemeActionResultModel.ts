import * as React from 'react';
import { themeSurfaceLabel } from '@/theme/css/themeSurfaceLabels';
import {
    THEME_ACTION_IDS, type ThemeActionOutput,
} from '@happier-dev/protocol/actions/themeActionFamily';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectThemeLibraryEntry, projectThemeMiniature } from '@/theme/profiles/themeProfilePresentation';
import type { ThemeLibraryEntry, ThemeProfileDocument } from '@/theme/profiles/themeProfileTypes';
import type { ThemeTryOnOwner } from '@/theme/profiles/themeTryOn';
import type { ThemeProfileCardOperation } from '@/theme/profiles/themeProfileLibrary';
import type { ThemeUiActionExecute } from '@/components/settings/appearance/themeProfiles/useThemeActionExecution';
import type { ThemeDevicePickerInput } from '@/components/settings/appearance/themeProfiles/useThemeDevicePicker';
import type { ThemeActionCardPresentation, TranscriptThemeTry } from '@/components/sessions/transcript/references/transcriptThemeAction';
import type { ThemeActionResultViewProps, ThemeResultOperation, ThemeResultOption, ThemeResultPhase, ThemeResultTheme } from '@/components/tools/renderers/system/themeActionResultViewTypes';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { usePreparedThemeCss } from '@/theme/css/usePreparedThemeCss';
import { resolveCustomThemeSourceLabel } from '@/components/settings/appearance/themeProfiles/themeProfilePresetOptions';
import { t } from '@/text';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';

type Kept = ThemeActionOutput<typeof THEME_ACTION_IDS.keep>;
type Applied = ThemeActionOutput<typeof THEME_ACTION_IDS.apply>;
type Preview = ThemeActionOutput<typeof THEME_ACTION_IDS.tryOn>;
type Outcome = Readonly<{ kind: 'preview'; output: Preview }>
    | Readonly<{ kind: 'kept'; output: Kept }>
    | Readonly<{ kind: 'applied'; output: Applied }>
    | Readonly<{ kind: 'undone'; previous: 'preview' | 'kept' | 'applied' }>;
export type ThemeActionCardEdit = Readonly<{ kind: 'document'; document: ThemeProfileDocument }>
    | Readonly<{ kind: 'entry'; entry: ThemeLibraryEntry }>;
export type ThemeActionCardFacts = Readonly<{
    preview: ThemeTryOnOwner;
    cardOperation?: Readonly<{
        read(cardId: string): ThemeProfileCardOperation | null;
        retain(handle: Kept['undoHandle'], card: ThemeProfileCardOperation): void;
    }>;
    entry: ThemeLibraryEntry | null;
    /** Base selections have display facts from the miniature owner and no library entry. */
    appliedTheme?: Pick<ThemeResultTheme, 'name' | 'mode' | 'miniature'>;
    created: boolean;
    here: string;
    /** Facts of the prior selection from the existing opened/runtime owner, never persisted by the card. */
    before?: Readonly<{ miniature: ThemeResultTheme['miniature']; surfaceStyles?: ThemeResultTheme['surfaceStyles'] }>;
    onEdit?: (target: ThemeActionCardEdit) => void;
    onUseOtherDevices?: (theme: ThemeDevicePickerInput['theme']) => void;
}>;

const tryEntries = new WeakMap<TranscriptThemeTry['input'], ThemeLibraryEntry>();

/** A card previews the Action's chosen appearance without changing the library header. */
export function projectThemeActionTryEntry({ input }: TranscriptThemeTry) {
    if (!input.document) return null;
    let entry = tryEntries.get(input);
    if (!entry) {
        entry = projectThemeLibraryEntry({ ...input.document,
            profile: { ...input.document.profile, assetAppearance: input.mode },
        });
        tryEntries.set(input, entry);
    }
    return entry;
}

/** Card-local presentation and replay data; every effect goes through the existing Action front door. */
export function useThemeActionResultModel(input: ThemeActionCardPresentation, facts: ThemeActionCardFacts,
    execute: ThemeUiActionExecute): (ThemeActionResultViewProps & Readonly<{ deviceTarget: ThemeDevicePickerInput['theme'] | null }>) | null {
    const presented = useLayoutPresentationActive();
    const call = input.call;
    const [retainedOperation] = React.useState(() => {
        const operation = facts.cardOperation?.read(input.cardId);
        return operation && (operation.optionId === null || input.options.some(option => option.id === operation.optionId)) ? operation : null;
    });
    const [localOutcome, setOutcome] = React.useState<Outcome>(() => {
        if (retainedOperation?.kind === 'kept') return { kind: 'kept', output: retainedOperation.output };
        if (retainedOperation?.kind === 'undone') return { kind: 'undone', previous: call.actionId === THEME_ACTION_IDS.apply ? 'applied' : 'kept' };
        if (call.actionId === THEME_ACTION_IDS.tryOn) return { kind: 'preview', output: call.output };
        if (call.actionId === THEME_ACTION_IDS.keep) return { kind: 'kept', output: call.output };
        return { kind: 'applied', output: call.output };
    });
    const previewRef = localOutcome.kind === 'preview' ? localOutcome.output.previewRef : null;
    const subscribePreview = React.useCallback((listener: () => void) => presented && previewRef !== null
        ? facts.preview.subscribe(listener) : () => {}, [presented, previewRef, facts.preview]);
    const readPreview = React.useCallback(() => {
        const current = facts.preview.read();
        return current && previewRef !== null && (current.previewRef === previewRef
            || input.options.some(option => option.call.output.previewRef === current.previewRef)) ? current : null;
    }, [facts.preview, input.options, previewRef]);
    const preview = React.useSyncExternalStore(subscribePreview, readPreview, readPreview);
    React.useLayoutEffect(() => presented && preview?.origin.kind === 'agent' ? facts.preview.present(preview.previewRef) : undefined,
        [facts.preview, presented, preview?.previewRef, preview?.origin.kind]);
    const [localOptionKey, setLocalOptionKey] = React.useState(() => retainedOperation ? retainedOperation.optionId : input.options.at(-1)?.id ?? null);
    // An earlier grouped proposal can settle after the final row already mounted.
    const activeOption = preview ? input.options.find(option => option.call.output.previewRef === preview.previewRef) : undefined;
    const outcome: Outcome = activeOption ? { kind: 'preview', output: activeOption.call.output } : localOutcome;
    const selectedOptionKey = activeOption?.id ?? localOptionKey;
    const selected = input.options.find(option => option.id === selectedOptionKey)?.call ?? input.replayTry;
    const [revealedCssSource, setRevealedCssSource] = React.useState<string | null>(null);
    // Replaced transcript cards retain their authored input, while preparations share CSS identity.
    const cssSource = preview?.document?.profile.css ?? selected?.input.document?.profile.css ?? '';
    const revealWebOnly = revealedCssSource === cssSource;
    const preparedCss = usePreparedThemeCss(cssSource, presented && (preview !== null || revealWebOnly));
    const surfaceStyles = preview?.document ? preparedCss.prepared?.[preview.mode] : undefined;
    const webOnlyRules = React.useMemo(() => {
        const prepared = preparedCss.prepared;
        return revealWebOnly && prepared ? prepared.detailedCoverage.rules.filter(rule => !rule.native)
            .map(rule => prepared.source.slice(rule.range.start, rule.range.end)) : undefined;
    }, [revealWebOnly, preparedCss.prepared]);
    const onRevealWebOnly = React.useCallback(() => setRevealedCssSource(cssSource), [cssSource]);
    const [busy, setBusy] = React.useState<ThemeResultOperation | null>(null);
    const [failure, setFailure] = React.useState<Extract<ThemeResultPhase, { kind: 'failed' }> | null>(null);
    const retryOperation = React.useRef<(() => Promise<void>) | null>(null);
    const previewEntry = selected ? projectThemeActionTryEntry(selected) : null;
    const entry = outcome.kind === 'kept' ? outcome.output.entry : previewEntry ?? facts.entry;
    const sourceYours = t('settingsAppearance.themeProfiles.sourceYours');
    const sourceStore = t('settingsAppearance.themeProfiles.sourceStore');
    const sourcePlugin = t('settingsAppearance.themeProfiles.sourcePlugin');
    const defaultThemeName = t('settingsAppearance.themeProfiles.defaultTheme');
    const previousOptions = React.useRef<readonly ThemeResultOption[]>(undefined);
    const options = React.useMemo(() => {
        const rows = input.options.map(option => {
            const entry = projectThemeActionTryEntry(option.call);
            return { key: option.id, name: entry?.name ?? defaultThemeName,
                description: resolveCustomThemeSourceLabel(entry?.source ?? { kind: 'yours' }, { sourceYours, sourceStore, sourcePlugin }),
                miniature: entry?.miniature ?? projectThemeMiniature({ assetAppearance: option.call.input.mode, overrides: { light: {}, dark: {} } }) };
        });
        return previousOptions.current = retainKeyedRows(previousOptions.current, rows, row => row.key);
    }, [input.options, defaultThemeName, sourceYours, sourceStore, sourcePlugin]);
    const invoke = execute;
    const perform = React.useCallback((operation: ThemeResultOperation, effect: () => Promise<void>) => {
        setBusy(operation); setFailure(null); retryOperation.current = effect;
        void effect().catch((error: unknown) => {
            setFailure({ kind: 'failed', operation, code: readActionErrorCodeV1(error) });
        }).finally(() => setBusy(null));
    }, []);
    const tryOption = React.useCallback(async (option: TranscriptThemeTry) => {
        const output = await invoke(THEME_ACTION_IDS.tryOn, option.input);
        setOutcome({ kind: 'preview', output });
        return output;
    }, [invoke]);
    const onTryOption = React.useCallback((key: string) => {
        const option = input.options.find(option => option.id === key);
        if (!option) return;
        perform('try', async () => { await tryOption(option.call); setLocalOptionKey(key); });
    }, [input.options, perform, tryOption]);
    const keepPreview = React.useCallback(async (previewRef: Preview['previewRef']) => {
        const output = await invoke(THEME_ACTION_IDS.keep, { previewRef });
        facts.cardOperation?.retain(output.undoHandle, { kind: 'kept', cardId: input.cardId, optionId: selectedOptionKey, output });
        setLocalOptionKey(selectedOptionKey);
        setOutcome({ kind: 'kept', output });
    }, [invoke, facts.cardOperation, input.cardId, selectedOptionKey]);
    const onKeep = React.useCallback(() => {
        if (outcome.kind !== 'preview') return;
        perform('keep', () => keepPreview(outcome.output.previewRef));
    }, [outcome, perform, keepPreview]);
    const onUndo = React.useCallback(() => {
        if (outcome.kind === 'undone') return;
        perform('undo', async () => {
            if (outcome.kind === 'preview') await invoke(THEME_ACTION_IDS.revert, { previewRef: outcome.output.previewRef });
            else {
                const { undoHandle } = outcome.output;
                await invoke(THEME_ACTION_IDS.undo, { undoHandle });
                facts.cardOperation?.retain(undoHandle, { kind: 'undone', cardId: input.cardId, optionId: selectedOptionKey });
            }
            setLocalOptionKey(selectedOptionKey);
            setOutcome({ kind: 'undone', previous: outcome.kind });
        });
    }, [outcome, perform, invoke, facts.cardOperation, input.cardId, selectedOptionKey]);
    const replay = React.useCallback(async () => {
        if (call.actionId === THEME_ACTION_IDS.apply) {
            setOutcome({ kind: 'applied', output: await invoke(THEME_ACTION_IDS.apply, call.input) });
        } else if (selected) {
            const preview = await tryOption(selected);
            if (outcome.kind === 'undone' && outcome.previous === 'kept') {
                await keepPreview(preview.previewRef);
            }
        }
    }, [call, selected, outcome, invoke, tryOption, keepPreview]);
    const onRedo = React.useCallback(() => perform('redo', replay), [perform, replay]);
    const onRetry = React.useCallback(() => {
        if (preparedCss.error) { preparedCss.retry(); return; }
        if (failure?.operation === 'keep' && failure.code === 'theme_preview_stale' && selected) {
            perform('keep', async () => {
                const preview = await tryOption(selected);
                await keepPreview(preview.previewRef);
            });
        } else if (failure && retryOperation.current) perform(failure.operation, retryOperation.current);
        else perform('try', replay);
    }, [preparedCss.error, preparedCss.retry, failure, selected, perform, replay, tryOption, keepPreview]);
    const display = entry ?? (call.actionId === THEME_ACTION_IDS.apply ? facts.appliedTheme
        : selected?.input.document === null ? { name: defaultThemeName, mode: selected.input.mode,
            miniature: projectThemeMiniature({ assetAppearance: selected.input.mode, overrides: { light: {}, dark: {} } }) } : null);
    if (!display) return null;
    const editTarget: ThemeActionCardEdit | null = outcome.kind === 'preview' && selected?.input.document
        ? { kind: 'document', document: selected.input.document }
        : outcome.kind === 'kept' && outcome.output.entry ? { kind: 'entry', entry: outcome.output.entry }
            : outcome.kind === 'applied' && facts.entry ? { kind: 'entry', entry: facts.entry } : null;
    const deviceTarget: ThemeDevicePickerInput['theme'] | null = outcome.kind === 'kept'
        ? { reference: outcome.output.entry?.reference ?? null, mode: outcome.output.applied.mode, name: display.name }
        : outcome.kind === 'applied' && call.actionId === THEME_ACTION_IDS.apply
            ? { reference: call.input.ref, mode: outcome.output.applied.mode, name: display.name } : null;
    const phase: ThemeResultPhase = (preparedCss.error ? { kind: 'failed' as const, operation: 'try' as const,
        code: readActionErrorCodeV1(preparedCss.error) } : null) ?? failure ?? (outcome.kind === 'preview'
        ? { kind: preview ? 'trying' : 'replaced' }
        : outcome.kind === 'undone'
            ? outcome.previous === 'preview' ? { kind: 'reverted' } : { kind: 'undone', restoredName: null }
            : { kind: outcome.kind === 'kept' && outcome.output.entry ? 'kept' : 'applied' });
    const coverage = outcome.kind === 'preview' ? outcome.output.coverage : null;
    const mode = selected?.input.mode ?? display.mode;
    const hiddenSurfaces = coverage === null ? undefined : new Set(coverage.hides
        .filter(hidden => hidden.mode === mode || hidden.mode === 'both')
        .map(hidden => hidden.address.surface));
    return { theme: { name: display.name, mode,
        miniature: previewEntry?.miniature ?? display.miniature,
        surfaceStyles,
        created: facts.created }, phase, busy, here: facts.here,
        before: facts.before?.miniature, beforeSurfaceStyles: facts.before?.surfaceStyles,
        options, currentOptionKey: phase.kind === 'trying' ? selectedOptionKey : null, coverage,
        webOnlyRules: coverage ? webOnlyRules : undefined,
        onRevealWebOnly: coverage && coverage.webOnly > 0 ? onRevealWebOnly : undefined,
        reshapes: coverage?.affectedSurfaces.map(address => themeSurfaceLabel(address.surface)),
        hides: hiddenSurfaces && Array.from(hiddenSurfaces, themeSurfaceLabel),
        onTryOption, onKeep, onUndo, onRedo, onRetry,
        onEdit: facts.onEdit && editTarget ? () => facts.onEdit!(editTarget) : undefined,
        deviceTarget,
        onUseOtherDevices: facts.onUseOtherDevices && deviceTarget ? () => facts.onUseOtherDevices!(deviceTarget) : undefined,
    };
}
