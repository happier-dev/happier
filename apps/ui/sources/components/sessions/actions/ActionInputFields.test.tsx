import { describe, expect, it, vi } from 'vitest';
import {
    InputFieldHintSchema as ActionInputFieldHintSchema} from '@happier-dev/protocol/inputs/inputFields';
import {
    QualifiedConnectedAccountRefSchema} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import {
    type EffectiveInputField as EffectiveActionInputField,
    resolveEffectiveInputFields as resolveEffectiveActionInputFields,
} from '@happier-dev/protocol/inputs/inputFieldRuntime';
import {
    getActionSpec} from '@happier-dev/protocol/actions/actionSpecs';
import { findTestInstanceByTypeContainingText, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { act, type ReactTestInstance } from 'react-test-renderer';
import type { DropdownMenuProps } from '@/components/ui/forms/dropdown/DropdownMenu';
import { installSessionActionsCommonModuleMocks } from './sessionActionsTestHelpers';

installSessionActionsCommonModuleMocks();
const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

function effectiveField(
    field: unknown,
    state: Partial<Pick<EffectiveActionInputField, 'visible' | 'required' | 'disabled'>> = {},
): EffectiveActionInputField {
    const parsed = ActionInputFieldHintSchema.parse(field);
    return {
        ...parsed,
        visible: state.visible ?? true,
        required: state.required ?? (parsed.required === true),
        disabled: state.disabled ?? false,
    };
}

// The renderer types every instance's props as an open record; the Dropdown owner's props type is read once here.
const readDropdownProps = (instance: ReactTestInstance) => instance.props as DropdownMenuProps;

it('runs a create choice in an empty project picker without writing it into the draft', async () => {
    const field = effectiveField({ path: 'projectId', title: 'Railway project', widget: 'select', optionsSourceId: 'railway.projects' });
    const create = vi.fn();
    const patch = vi.fn();
    const screen = await renderScreen(<ActionInputFields fields={[field]} input={{}} editable
        resolveFieldOptions={Object.assign(() => [], { state: () => ({ status: 'ready' as const, options: [] }) })}
        resolveChoiceAction={() => ({ label: 'Create Railway project', run: create })}
        onPatch={patch} />);
    await openChoices(screen, 'Railway project');
    // It makes a choice rather than being one: it is no row of the choices but the step after them.
    expect(choiceRow(screen, 'Create Railway project')).toBeUndefined();
    const entry = screen.findAllByType('Pressable').find(node => (node.props.role ?? node.props.accessibilityRole) === 'button'
        && node.props.accessibilityLabel === 'Create Railway project');
    expect(entry).toBeDefined();
    await pressTestInstanceAsync(entry);
    expect(create).toHaveBeenCalledOnce();
    expect(patch).not.toHaveBeenCalled();
});
it('ends each marked account row with its state and closes the menu with the host\'s note (lab o-2acc)', async () => {
    const field = effectiveField({ path: 'account', title: 'Account', widget: 'select', optionsSourceId: 'connected.accounts' });
    const note = { icon: 'lock', text: 'Its key stays on maya-mbp' } as const;
    const screen = await renderScreen(<ActionInputFields fields={[field]} input={{ account: 'fathom' }} editable presentMarkedOptions frame="field"
        resolveFieldOptions={() => [{ value: 'fathom', label: 'fathom' }, { value: 'maya', label: 'maya-personal' }]}
        resolveOptionMark={() => <></>}
        resolveOptionStatus={(_field, option) => option.value === 'maya' ? { label: 'Signed out', tone: 'warning' } : { label: 'Connected' }}
        resolveChoiceFooter={() => note}
        resolveFieldTestID={() => 'account'}
        onPatch={vi.fn()} />);
    const dropdown = readDropdownProps(screen.findByType(DropdownMenu));
    const [fathom, maya] = dropdown.items;
    expect(fathom!.rightElement).toBeDefined();
    expect(maya!.accessibilityLabel ?? '').toContain('Signed out');
    expect(dropdown.footerNote).toEqual(note);
    // On a flow grid it is a field like its siblings: its label over the box, no settings row around it (lab o-2).
    expect(dropdown.itemTrigger).toBeUndefined();
    expect(screen.getTextContent()).toContain('Account');
    expect(screen.findByTestId('account')?.props.accessibilityLabel).toBe('Account: fathom');
});
it('places the resource mode switch last and uses the plugin mark on the choice and selected field', async () => {
    const field = effectiveField({ path: 'worker', title: 'Worker', widget: 'select',
        inputType: { pluginId: 'example.workers', localId: 'worker' } });
    const newResource = vi.fn();
    const onPatch = vi.fn();
    const screen = await renderScreen(<ActionInputFields fields={[field]} input={{ worker: 'storefront' }} editable
        resolveFieldOptions={() => [{ value: 'storefront', label: 'Storefront', icon: 'terminal' }]}
        resolveChoiceAction={() => ({ label: 'New Worker…', run: newResource, presentation: 'dropdown' })}
        onPatch={onPatch} />);
    const dropdown = readDropdownProps(screen.findByType(DropdownMenu));
    const [worker, create] = dropdown.items;
    expect(dropdown.items.map(item => item.title)).toEqual(['Storefront', 'New Worker…']);
    expect(worker?.icon).toBeTruthy();
    expect(dropdown.itemTrigger?.field?.leading).toEqual(worker?.icon);
    dropdown.onSelect(create!.id);
    expect(newResource).toHaveBeenCalledOnce();
    expect(onPatch).not.toHaveBeenCalled();
});
/** The compact choice field names its reading and opens its rows in place; open it, then find a row by label. */
async function openChoices(screen: Awaited<ReturnType<typeof renderScreen>>, title: string) {
    const trigger = screen.findAllByType('Pressable').find(node => String(node.props.accessibilityLabel ?? '').startsWith(`${title}:`));
    expect(trigger).toBeDefined();
    await pressTestInstanceAsync(trigger);
}
const choiceRow = (screen: Awaited<ReturnType<typeof renderScreen>>, label: string) => screen.findAllByType('Pressable')
    .find(node => {
        const role = node.props.role ?? node.props.accessibilityRole;
        return (role === 'checkbox' || role === 'radio')
            && String(node.props.accessibilityLabel ?? '').startsWith(label);
    });

// The field's choices float in the host's Popover; render it in place so the real rows are driven.
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal as never) as never);
describe('ActionInputFields', () => {
    it('shows the default reading without writing an option into the draft', async () => {
        const fields = [
            effectiveField({ path: 'limit', title: 'Limit', widget: 'integer', unsetLabel: 'All items' }),
            effectiveField({
                path: 'mode', title: 'Mode', widget: 'select', unsetLabel: 'Automatic',
                options: [{ label: 'Fast', value: 'fast' }, { label: 'Thorough', value: 'thorough' }],
            }),
        ];
        const onPatch = vi.fn();
        const screen = await renderScreen(<ActionInputFields fields={fields} input={{}} editable
            resolveFieldOptions={() => [{ label: 'Fast', value: 'fast' }, { label: 'Thorough', value: 'thorough' }]}
            onPatch={onPatch} />);
        expect(screen.findAllByType('TextInput').some(node => node.props.placeholder === 'All items')).toBe(true);
        expect(screen.getTextContent()).toContain('Automatic');
        expect(onPatch).not.toHaveBeenCalled();
    });

    it.each([
        ['marks the default among a few choices instead of repeating it above them', 'Fast', [], 'Fast'],
        ['reads the default in the closed list instead of above it', 'High (default)', ['Low', 'Medium', 'High', 'Highest'], undefined],
    ] as const)('%s', async (_name, unsetLabel, more, marked) => {
        const options = ['Fast', 'Thorough', ...more].map(label => ({ label, value: label.toLowerCase() }));
        const onPatch = vi.fn();
        const screen = await renderScreen(<ActionInputFields input={{}} editable onPatch={onPatch} resolveFieldOptions={() => options}
            fields={[effectiveField({ path: 'mode', title: 'Mode', widget: 'select', unsetLabel, options })]} />);
        expect(screen.getTextContent().split(unsetLabel)).toHaveLength(2);
        const pressables = screen.findAllByType('Pressable');
        if (marked) expect(pressables.filter(node => node.props['aria-checked'] || node.props.accessibilityState?.checked)
            .map(node => node.props.accessibilityLabel)).toEqual([marked]);
        else expect(pressables.map(node => node.props.accessibilityLabel)).toEqual([`Mode: ${unsetLabel}`]);
        expect(onPatch).not.toHaveBeenCalled();
    });

    it('keeps an absent choice distinct from an unavailable saved choice', async () => {
        const { formatActionInputFieldChoice } = await import('./ActionInputFields');
        const field = effectiveField({ path: 'profileId', title: 'Profile', widget: 'select', optionsSourceId: 'browser.profiles.available' });
        expect(formatActionInputFieldChoice(field, null, () => [])).toBeNull();
        expect(formatActionInputFieldChoice(field, '', () => [])).toBeNull();
        expect(formatActionInputFieldChoice(field, 'missing-definition', () => [])).not.toBeNull();
        expect(formatActionInputFieldChoice(field, null, () => [{ value: null, label: 'Use default' }])).toBe('Use default');
    });

    it('names a removed saved query after the choices settle and lets the user replace it', async () => {
        const field = effectiveField({ path: 'savedQuery', title: 'Saved query', widget: 'select',
            inputType: { pluginId: 'happier.database', localId: 'saved-query' } });
        const savedQuery = { ownerAccountId: 'account-1', rowId: 'query-1', revision: 1 };
        const replacement = { ownerAccountId: 'account-1', rowId: 'query-2', revision: 1 };
        const missing = 'agentInput.agent.noLongerAvailable';
        const onPatch = vi.fn();
        const renderField = (state: import('./inputFieldOptionsStore').InputFieldOptionsState, editable = true) => (
            <ActionInputFields fields={[field]} input={{ savedQuery }} frame="none" editable={editable}
                resolveFieldOptions={Object.assign(() => state.options, { state: () => state })}
                onPatch={onPatch} />
        );
        const screen = await renderScreen(renderField({ status: 'ready',
            options: [{ label: 'Quarterly report', value: { ...savedQuery } }] }));
        expect(screen.getTextContent()).toContain('Quarterly report');

        for (const state of [
            { status: 'loading', options: [] },
            { status: 'failed', options: [], errorCode: 'target_unavailable' },
            { status: 'ready', options: [], nextCursor: 'another-page' },
            { status: 'ready', options: [], unlisted: true },
        ] as const) {
            await screen.update(renderField(state));
            expect(screen.getTextContent()).not.toContain(missing);
        }
        await screen.update(renderField({ status: 'ready', options: [] }, false));
        expect(screen.getTextContent()).not.toContain(missing);

        await screen.update(renderField({ status: 'ready', options: [] }));
        expect(screen.getTextContent()).toContain(missing);
        expect(onPatch).not.toHaveBeenCalled();

        await screen.update(renderField({ status: 'ready', options: [{ label: 'Monthly report', value: replacement }] }));
        expect(screen.getTextContent()).toContain(missing);
        await openChoices(screen, 'Saved query');
        const next = choiceRow(screen, 'Monthly report');
        expect(next).toBeDefined();
        await pressTestInstanceAsync(next);
        expect(onPatch).toHaveBeenCalledWith({ savedQuery: replacement });
    });

    it('says that a saved Preset is not among the choices instead of reading as not chosen', async () => {
        const field = effectiveField({ path: 'profileId', title: 'Preset', widget: 'select',
            optionsSourceId: 'sessions.spawn.profiles.available' });
        const renderField = (state: import('./inputFieldOptionsStore').InputFieldOptionsState, profileId?: string) => (
            <ActionInputFields fields={[field]} input={{ profileId }} frame="none" editable
                resolveFieldOptions={Object.assign(() => state.options, { state: () => state })} onPatch={vi.fn()} />
        );
        const ready = { status: 'ready', options: [{ label: 'Careful reviewer', value: 'preset-1' }] } as const;
        const screen = await renderScreen(renderField(ready, 'preset-1'));
        expect(screen.getTextContent()).toContain('Careful reviewer');

        await screen.update(renderField(ready, 'preset-gone'));
        expect(screen.getTextContent()).toContain('common.unavailable');
        expect(screen.getTextContent()).not.toContain('preset-gone');

        await screen.update(renderField({ status: 'loading', options: [] }, 'preset-gone'));
        expect(screen.getTextContent()).not.toContain('common.unavailable');
        await screen.update(renderField(ready));
        expect(screen.getTextContent()).not.toContain('common.unavailable');
    });

    it('holds a dependent choice field closed until the field it reads from is chosen, without a failure line', async () => {
        const machine = effectiveField({ path: 'machineId', title: 'Machine', widget: 'select', optionsSourceId: 'sessions.spawn.machines.available' });
        const profile = effectiveField({ path: 'profileId', title: 'Browser profile', widget: 'select',
            optionsSourceId: 'browser.profiles.available', allowCustomValue: true });
        const resolveFieldOptions = Object.assign((field: { optionsSourceId?: string }) =>
            field.optionsSourceId === 'sessions.spawn.machines.available' ? [{ value: 'm1', label: 'Build box' }] : [], {
            state: (field: { optionsSourceId?: string }) => field.optionsSourceId === 'browser.profiles.available'
                ? { status: 'failed' as const, options: [], errorCode: 'missing_option_dependency', requiredDraftPath: 'machineId' }
                : { status: 'ready' as const, options: [{ value: 'm1', label: 'Build box' }] },
            retry: vi.fn(),
        });
        const screen = await renderScreen(<ActionInputFields fields={[machine, profile]} input={{}} editable
            resolveFieldOptions={resolveFieldOptions} onPatch={vi.fn()} />);
        const trigger = screen.findAllByType('Pressable').find(node => String(node.props.accessibilityLabel ?? '').startsWith('Browser profile:'));
        expect(trigger?.props.accessibilityLabel).toBe('Browser profile: workflows.start.choicesNeedField');
        expect(trigger?.props.disabled).toBe(true);
        expect(findTestInstanceByTypeContainingText(screen.tree, 'Text', 'workflows.start.choicesFailed')).toBeFalsy();
    });

    it('does not also flag a field that is waiting on another as missing', async () => {
        const machine = effectiveField({ path: 'machineId', title: 'Machine', widget: 'select', required: true,
            optionsSourceId: 'sessions.spawn.machines.available' });
        const profile = effectiveField({ path: 'profileId', title: 'Browser profile', widget: 'select', required: true,
            optionsSourceId: 'browser.profiles.available' });
        const resolveFieldOptions = Object.assign(() => [], {
            state: (field: { optionsSourceId?: string }) => field.optionsSourceId === 'browser.profiles.available'
                ? { status: 'failed' as const, options: [], errorCode: 'missing_option_dependency', requiredDraftPath: 'machineId' }
                : { status: 'ready' as const, options: [] },
            retry: vi.fn(),
        });
        const screen = await renderScreen(<ActionInputFields fields={[machine, profile]} input={{}} editable
            resolveFieldOptions={resolveFieldOptions} resolveFieldIssue={() => 'Fill this in to continue.'} onPatch={vi.fn()} />);
        // Only the Machine, which has something to fill in, says so; the profile already says what to choose first.
        expect(screen.getTextContent().split('Fill this in to continue.')).toHaveLength(2);
    });

    // A machine flow's form before its account is connected (lab machine-pick-1204 o-2none): every field, text or number,
    // is the same closed box saying when it opens, with nothing to type into yet.
    it('holds text and number fields closed with the host\'s waiting reading', async () => {
        const image = effectiveField({ path: 'image', title: 'Image', widget: 'text' });
        const vcpus = effectiveField({ path: 'vcpus', title: 'vCPUs', widget: 'integer' });
        const resolveFieldOptions = Object.assign(() => [], { retry: vi.fn() });
        const screen = await renderScreen(<ActionInputFields fields={[image, vcpus]} input={{ image: 'sandbox/universal', vcpus: 2 }} editable
            resolveFieldOptions={resolveFieldOptions} resolveFieldWaitsOn={() => ({ reading: 'After you connect' })} onPatch={vi.fn()} />);
        const triggers = screen.findAllByType('Pressable').filter(node => String(node.props.accessibilityLabel ?? '').endsWith(': After you connect'));
        expect(triggers.map(node => node.props.accessibilityLabel)).toEqual(['Image: After you connect', 'vCPUs: After you connect']);
        expect(triggers.every(node => node.props.disabled === true)).toBe(true);
        expect(screen.findAllByType('TextInput')).toHaveLength(0);
    });

    it('explains an unavailable Notify channel source and lets the person retry', async () => {
        const field = effectiveField({ path: 'channels', title: 'Send to', widget: 'multiselect',
            optionsSourceId: 'notifications.channels.available' });
        const retry = vi.fn();
        const resolveFieldOptions = Object.assign(() => [], {
            state: () => ({ status: 'failed' as const, options: [], errorCode: 'target_unavailable' }), retry,
        });
        const screen = await renderScreen(<ActionInputFields fields={[field]} input={{}} editable
            resolveFieldOptions={resolveFieldOptions} onPatch={vi.fn()} />);
        expect(screen.getTextContent()).toContain('workflows.problem.targetUnavailable');
        const action = screen.findAllByType('Pressable').find(node => node.props.accessibilityLabel === 'common.retry');
        expect(action).toBeDefined();
        await pressTestInstanceAsync(action);
        expect(retry).toHaveBeenCalledOnce();
    });

    it('says that a choice only an own computer can answer needs one to be on', async () => {
        const field = effectiveField({ path: 'channels', title: 'Send to', widget: 'multiselect',
            optionsSourceId: 'notifications.channels.available' });
        const resolveFieldOptions = Object.assign(() => [], {
            state: () => ({ status: 'failed' as const, options: [], errorCode: 'target_unavailable',
                diagnostic: { reason: 'own_reachable_machine_absent' as const } }), retry: vi.fn(),
        });
        const screen = await renderScreen(<ActionInputFields fields={[field]} input={{}} editable
            resolveFieldOptions={resolveFieldOptions} onPatch={vi.fn()} />);
        expect(screen.getTextContent()).toContain('workflows.start.choicesNeedOwnComputer');
    });

    it('says why a choice could not load when its owner names the missing Machine', async () => {
        // The walk-through's Narrator on an Account with no Machine: the options owner refuses with
        // `machine_not_selected`, and the person reads that cause rather than only "couldn't load".
        const field = effectiveField({ path: 'narrator.engineId', title: 'Narrator', widget: 'select',
            optionsSourceId: 'review.engines.available' });
        const resolveFieldOptions = Object.assign(() => [], {
            state: () => ({ status: 'failed' as const, options: [], errorCode: 'machine_not_selected' }), retry: vi.fn(),
        });
        const screen = await renderScreen(<ActionInputFields fields={[field]} input={{}} editable
            resolveFieldOptions={resolveFieldOptions} onPatch={vi.fn()} />);
        expect(screen.getTextContent()).toContain('workflows.start.choicesFailed');
        expect(screen.getTextContent()).toContain('workflows.page.unavailable.machine_not_selected');
    });

    it('opens an empty options destination through the enclosing surface without writing the draft', async () => {
        const { PluginSurfaceDestinationNavigationBindingProvider } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
        const field = effectiveField({ path: 'source', title: 'Source', widget: 'select',
            inputType: { pluginId: 'example.inputs', localId: 'sources' } });
        const destination = { pluginId: 'example.provider', localId: 'settings/sources' };
        const emptyAction = { label: { key: 'connect', fallback: 'Connect {name}', params: { name: 'Provider' } }, destination };
        const openSurface = vi.fn(async () => ({ ok: true as const }));
        const onPatch = vi.fn();
        const resolveFieldOptions = Object.assign(() => [], {
            state: () => ({ status: 'ready' as const, options: [], emptyAction }),
        });
        const screen = await renderScreen(<PluginSurfaceDestinationNavigationBindingProvider binding={{
            targetKind: 'app', openSurface, registerOwner: () => () => {},
        }}>
            <ActionInputFields fields={[field]} input={{}} editable resolveFieldOptions={resolveFieldOptions} onPatch={onPatch} />
        </PluginSurfaceDestinationNavigationBindingProvider>);
        const connect = screen.findAllByType('Pressable').find(node => node.props.accessibilityLabel === 'Connect Provider');
        expect(connect).toBeDefined();
        await pressTestInstanceAsync(connect);
        // Outside a pane region the opener carries no region to return to.
        expect(openSurface.mock.calls).toEqual([[{ destination }, undefined, null, undefined]]);
        expect(onPatch).not.toHaveBeenCalled();
    });

    it('writes a new Browser profile name from the shared suggested-choice control', async () => {
        const field = effectiveField({ path: 'profileId', title: 'Profile', widget: 'select',
            optionsSourceId: 'browser.profiles.available', allowCustomValue: true });
        const onPatch = vi.fn();
        const screen = await renderScreen(<ActionInputFields fields={[field]} input={{ profileId: 'work' }} editable
            resolveFieldOptions={() => [{ value: 'work', label: 'Work' }, { value: 'personal', label: 'Personal' }]}
            resolveFieldTestID={() => 'profile-name'} onPatch={onPatch} />);
        await openChoices(screen, 'Profile');
        screen.changeTextByTestId('profile-name', 'new-profile');
        // A typed name counts once it is entered, not at every letter.
        expect(onPatch).not.toHaveBeenCalled();
        const typed = screen.findAll(node => node.props.testID === 'profile-name' && typeof node.props.onSubmitEditing === 'function')[0];
        await act(async () => typed!.props.onSubmitEditing());
        expect(onPatch.mock.calls).toEqual([[{ profileId: 'new-profile' }]]);
    });
    it('chooses Software without replacing prepared target arrays or their other items', async () => {
        const current = { pluginId: 'fixture.software', recipeId: 'fonts', revision: '1' };
        const chosen = { ...current, recipeId: 'ffmpeg' };
        const item = { kind: 'softwareRecipe', selection: { ref: current, inputs: {} } };
        const first = { homeId: 'home', machineId: 'first', desiredRevision: 0, recipePlans: [],
            sources: [{ kind: 'direct', setup: { items: [item, item] } }] };
        const second = { ...first, machineId: 'second' };
        const input = { homeId: 'home', machineId: 'host', targets: [first, second] };
        const spec = getActionSpec('machines.setup.apply');
        const fields = resolveEffectiveActionInputFields(spec, input)
            .filter(field => field.optionsSourceId === 'machines.setup.software.available');
        const onPatch = vi.fn();
        const screen = await renderScreen(<ActionInputFields fields={fields} input={input} editable
            resolveFieldOptions={() => [{ value: current, label: 'Fonts' }, { value: chosen, label: 'FFmpeg' }]}
            onPatch={onPatch} />);
        await pressTestInstanceAsync(choiceRow(screen, 'FFmpeg'));
        expect(onPatch).toHaveBeenCalledTimes(1);
        const changed = { ...input, ...onPatch.mock.calls[0]?.[0] };
        expect(spec.inputSchema.safeParse(changed).success).toBe(true);
        expect(changed.targets).toEqual([{ ...first, sources: [{ ...first.sources[0], setup: {
            items: [{ ...item, selection: { ...item.selection, ref: chosen } }, item],
        } }] }, second]);
        expect(changed.targets[1]).toBe(second);
        expect(changed.targets[0]?.sources[0]?.setup.items[1]).toBe(item);
        expect(input.targets[0]?.sources[0]?.setup.items[0]).toBe(item);
    });
    it('retains one array-valued group choice and writes its replacement as one choice', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const onPatch = vi.fn();
        const screen = await renderScreen(<ActionInputFields
            fields={[effectiveField({ path: 'breakdown', title: 'Group by', widget: 'select', optionsSourceId: 'usage.query.breakdown' })]}
            input={{ breakdown: ['source', 'machine'] }}
            editable
            resolveFieldOptions={() => [
                { value: ['source', 'machine'], label: 'Saved group' },
                { value: ['model'], label: 'Model' },
            ]}
            getChipAccessibilityLabel={({ option, selected }) => `${option.label}: ${selected ? 'selected' : 'unselected'}`}
            onPatch={onPatch}
        />);
        const saved = findTestInstanceByTypeContainingText(screen.tree, 'Pressable', 'Saved group');
        expect(saved?.props.accessibilityLabel).toBe('Saved group: selected');
        expect(saved?.props.accessibilityState?.checked).toBe(true);
        await pressTestInstanceAsync(findTestInstanceByTypeContainingText(screen.tree, 'Pressable', 'Model'));
        expect(onPatch).toHaveBeenCalledWith({ breakdown: ['model'] });
    });

    it('presents a declared setup question without replacing its noun or changing the submitted value', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const field = effectiveField({ path: 'project', title: 'Project', prompt: 'Which project?', widget: 'text' });
        const onPatch = vi.fn();
        const screen = await renderScreen(<ActionInputFields fields={[field]} input={{ project: 'chosen' }}
            editable resolveFieldOptions={() => []} resolveFieldTestID={() => 'setup-project'} onPatch={onPatch} />);
        const input = screen.findAllByType('TextInput').find(node => node.props.accessibilityLabel === 'Which project?');
        expect(input).toBeDefined();
        expect(field.title).toBe('Project');
        screen.changeTextByTestId('setup-project', 'next');
        expect(onPatch).toHaveBeenCalledWith({ project: 'next' });
    });
    it('does not clear the last selected value for required multiselect fields', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const onPatch = vi.fn();

        const screen = await renderScreen(<ActionInputFields
            fields={[
                effectiveField({
                    path: 'engineIds',
                    title: 'Review engines',
                    widget: 'multiselect',
                    required: true,
                    optionsSourceId: 'test.reviewEngines',
                }),
            ]}
            input={{ engineIds: ['claude'] }}
            editable
            resolveFieldOptions={() => [
                { value: 'claude', label: 'Claude' },
                { value: 'codex', label: 'Codex' },
            ]}
            onPatch={onPatch}
        />);

        const claudeChip = findTestInstanceByTypeContainingText(screen.tree, 'Pressable', 'Claude');
        expect(claudeChip).toBeDefined();

        await pressTestInstanceAsync(claudeChip);

        expect(onPatch).not.toHaveBeenCalled();
    });

    it('atomically replaces a required max-one multiselect selection with the latest pressed option', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const onPatch = vi.fn();

        const screen = await renderScreen(<ActionInputFields
            fields={[effectiveField({
                path: 'engineIds',
                title: 'Review engines',
                widget: 'multiselect',
                required: true,
                maxSelections: 1,
                optionsSourceId: 'test.reviewEngines',
            })]}
            input={{ engineIds: ['claude'] }}
            editable
            resolveFieldOptions={() => [
                { value: 'claude', label: 'Claude' },
                { value: 'codex', label: 'Codex' },
            ]}
            onPatch={onPatch}
        />);

        await openChoices(screen, 'Review engines');
        const claudeChip = choiceRow(screen, 'Claude');
        const codexChip = choiceRow(screen, 'Codex');
        expect(claudeChip?.props.disabled).toBe(true);
        expect(codexChip?.props.disabled).not.toBe(true);

        await pressTestInstanceAsync(codexChip);

        expect(onPatch).toHaveBeenCalledWith({ engineIds: ['codex'] });
    });

    it('renders the canonical boolean widget and patches an actual boolean value', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const onPatch = vi.fn();

        const screen = await renderScreen(<ActionInputFields
            fields={[effectiveField({
                path: 'includeArchived',
                title: 'Include archived',
                widget: 'boolean',
            })]}
            input={{ includeArchived: false }}
            editable
            resolveFieldOptions={() => []}
            onPatch={onPatch}
        />);

        const enabled = screen.findAllByType('Pressable')
            .find((node) => (node.props.role ?? node.props.accessibilityRole) === 'switch');
        expect(enabled).toBeDefined();

        await pressTestInstanceAsync(enabled);

        expect(onPatch).toHaveBeenCalledWith({ includeArchived: true });
    });

    it('presents a single-select field as one radiogroup with radio options', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

        const screen = await renderScreen(<ActionInputFields
            fields={[effectiveField({
                path: 'mode',
                title: 'Connection mode',
                widget: 'select',
                optionsSourceId: 'test.connectionMode',
            })]}
            input={{ mode: 'poll' }}
            editable
            resolveFieldOptions={() => [
                { value: 'poll', label: 'Polling' },
                { value: 'webhook', label: 'Webhook' },
            ]}
            onPatch={() => undefined}
        />);

        const radioGroup = screen.findAllByType('View')
            .find((node) => node.props.role === 'radiogroup' && node.props.accessibilityLabel === 'Connection mode');
        const webhook = findTestInstanceByTypeContainingText(screen.tree, 'Pressable', 'Webhook');

        expect(radioGroup).toBeDefined();
        expect(webhook?.props.role ?? webhook?.props.accessibilityRole).toBe('radio');
    });

    it('compares selected Connected Account refs semantically and preserves the exact selected value', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const onPatch = vi.fn();
        const account = QualifiedConnectedAccountRefSchema.parse({
            service: { pluginId: 'com.acme.accounts', localId: 'service' },
            accountId: 'account-1',
        });
        const screen = await renderScreen(<ActionInputFields
            fields={[effectiveField({
                path: 'credentialRefs',
                title: 'Accounts',
                widget: 'multiselect',
                optionsSourceId: 'test.connectedAccounts',
            })]}
            input={{ credentialRefs: [{ ...account, service: { ...account.service } }] }}
            editable
            resolveFieldOptions={() => [{ value: account, label: 'Work account' }]}
            onPatch={onPatch}
        />);

        await openChoices(screen, 'Accounts');
        await pressTestInstanceAsync(choiceRow(screen, 'Work account'));

        expect(onPatch).toHaveBeenCalledWith({ credentialRefs: [] });
    });

    it('selects an unselected Connected Account ref exactly and renders its safe option description', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const onPatch = vi.fn();
        const account = QualifiedConnectedAccountRefSchema.parse({
            service: { pluginId: 'com.acme.accounts', localId: 'service' },
            accountId: 'account-2',
        });
        const screen = await renderScreen(<ActionInputFields
            fields={[effectiveField({
                path: 'credentialRef',
                title: 'Account',
                widget: 'select',
                connectedAccountOptions: true,
            })]}
            input={{}}
            editable
            resolveFieldOptions={() => [{
                value: account,
                label: 'Work account',
                description: 'Connected through Acme',
            }]}
            onPatch={onPatch}
        />);

        await openChoices(screen, 'Account');
        const workAccount = choiceRow(screen, 'Work account: Connected through Acme');
        expect(workAccount).toBeDefined();

        await pressTestInstanceAsync(workAccount);

        expect(onPatch).toHaveBeenCalledWith({ credentialRef: account });
    });

    it('projects secret, URL, and numeric widgets through the shared text-field owner', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const onPatch = vi.fn();
        const screen = await renderScreen(<ActionInputFields
            fields={[
                effectiveField({ path: 'token', title: 'Token', widget: 'secret' }),
                effectiveField({ path: 'endpoint', title: 'Endpoint', widget: 'url' }),
                effectiveField({ path: 'limit', title: 'Limit', widget: 'integer' }),
            ]}
            input={{ token: 'hidden', endpoint: 'https://example.test', limit: 2 }}
            editable
            resolveFieldOptions={() => []}
            resolveFieldTestID={(field) => `action-field-${field.path}`}
            onPatch={onPatch}
        />);

        const inputs = screen.findAllByType('TextInput');
        expect(inputs).toHaveLength(3);
        expect(inputs[0]?.props.secureTextEntry).toBe(true);
        expect(inputs[1]?.props.keyboardType).toBe('url');
        expect(inputs[2]?.props.keyboardType).toBe('numeric');

        screen.changeTextByTestId('action-field-limit', '7');
        expect(onPatch).toHaveBeenCalledWith({ limit: 7 });
    });

    it('projects field descriptions and text placeholders through the shared host form', async () => {
        const { ActionInputFields } = await import('./ActionInputFields');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const endpointDescription = 'Use a reachable HTTPS endpoint.';
        const transportDescription = 'Choose how this connection receives events.';
        const enabledDescription = 'Deliver matching events while this connection is enabled.';
        const endpointPlaceholder = 'https://example.com/webhook';

        const screen = await renderScreen(<ActionInputFields
            fields={[
                effectiveField({
                    path: 'endpoint',
                    title: 'Webhook endpoint',
                    description: endpointDescription,
                    placeholder: endpointPlaceholder,
                    widget: 'url',
                }),
                effectiveField({
                    path: 'transport',
                    title: 'Transport',
                    description: transportDescription,
                    widget: 'select',
                    optionsSourceId: 'test.transport',
                }),
                effectiveField({
                    path: 'enabled',
                    title: 'Enabled',
                    description: enabledDescription,
                    widget: 'boolean',
                }),
            ]}
            input={{ endpoint: '', transport: 'webhook', enabled: true }}
            editable
            resolveFieldOptions={() => [
                { value: 'webhook', label: 'Webhook' },
                { value: 'poll', label: 'Polling' },
            ]}
            onPatch={() => undefined}
        />);

        const inputs = screen.findAllByType('TextInput');
        expect({
            descriptions: [
                endpointDescription,
                transportDescription,
                enabledDescription,
            ].map((description) => Boolean(
                findTestInstanceByTypeContainingText(screen.tree, 'Text', description),
            )),
            placeholder: inputs[0]?.props.placeholder,
        }).toEqual({
            descriptions: [true, true, true],
            placeholder: endpointPlaceholder,
        });
    });
});
