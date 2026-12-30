import React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { flattenTestStyle, renderScreen, withPopoverWebGlobals } from '@/dev/testkit';
import { layoutHitArea } from '@/dev/testkit/harness/hitFrameReach';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { View } from 'react-native';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { SelectionList, type SelectionListOption, type SelectionListSectionDescriptor } from '@/components/ui/selectionList';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockEnv = vi.hoisted(() => ({
  windowWidth: 800,
}));

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    useWindowDimensions: () => ({ width: mockEnv.windowWidth, height: 900 }),
    Dimensions: {
      get: () => ({
        width: mockEnv.windowWidth,
        height: 900,
        scale: 1,
        fontScale: 1,
      }),
    },
  });
});

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({
    translate: (key, params) => key === 'runs.runDetails.httpStatus' ? `HTTP ${params?.status}` : key,
  });
});

// Test Renderer has no measured native recycler viewport. Keep real list/row ownership,
// while the canonical boundary renders one section header and the first two option cells.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(),
    renderItems: true, renderItemLimit: 3, memoizeItems: true }).module;
});

describe('OptionPickerOverlay', () => {
  it('keeps auxiliary list choices full bleed while card choices retain their card shape', async () => {
    const { OptionPickerPaneRow } = await import('./OptionPickerPaneRow');
    const { OptionPickerSelectedControlsContext } = await import('./optionPickerSelectedControlsState');
    for (const multiColumn of [false, true]) {
      const screen = await renderScreen(
        <OptionPickerSelectedControlsContext.Provider value={{ multiColumn }}>
          <OptionPickerPaneRow testID="auxiliary-choice" accessibilityLabel="Custom model" title="Custom model" onPress={() => {}} />
        </OptionPickerSelectedControlsContext.Provider>,
      );
      const row = screen.findAll(node => node.props.testID === 'auxiliary-choice' && typeof node.props.style === 'function')[0]!;
      const style = flattenTestStyle(row.props.style({ pressed: false, hovered: true }));
      expect(style.borderRadius).toBe(multiColumn ? 12 : 0);
      if (!multiColumn) expect(style.marginHorizontal).toBe(0);
    }
  });

  it('keeps resource recovery rows distinct from Automatic without selecting a model', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const recovered: string[] = [];
    const onSelect = vi.fn();
    const screen = await renderScreen(<OptionPickerOverlay
      title="Model" options={[]} selectedValue={null} getValueKey={() => 'automatic'}
      emptyText="Empty" canEnterCustomValue={false} onSelect={onSelect}
      sections={[
        { id: 'native', options: [{ value: null, label: 'Automatic' }] },
        ...['first', 'second'].map(id => ({ id, options: [{ value: null, label: id,
          onActivate: () => { recovered.push(id); } }] })),
        { id: 'disabled', options: [{ value: null, label: 'Disabled', disabled: true }] },
      ]}
    />);
    const list = screen.findByType(SelectionList);
    const rows: readonly SelectionListOption[] = list.props.rootStep.sections.flatMap((section: SelectionListSectionDescriptor) =>
      section.kind === 'static' ? section.options : []);
    expect(rows.map(row => row.label)).toEqual(['Automatic', 'first', 'second', 'Disabled']);
    expect(new Set(rows.map(row => row.id)).size).toBe(4);
    expect(list.props.selectedOptionId).toBe(rows[0]!.id);
    await act(async () => {
      for (const row of rows.slice(1)) list.props.onSelect(row.id);
    });
    expect(recovered).toEqual(['first', 'second']);
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => list.props.onSelect(rows[0]!.id));
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it('does not rebuild unrelated descriptors when one selected control changes', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const { Switch } = await import('@/components/ui/forms/Switch');
    let unrelatedLabelReads = 0;
    const options = Array.from({ length: 400 }, (_, index) => ({
      value: `model-${index}`,
      get label() { if (index > 1) unrelatedLabelReads += 1; return `Model ${index}`; },
    }));
    const onSelect = vi.fn();
    const picker = (value: 'false' | 'true') => <OptionPickerOverlay title="Model" options={options}
      selectedValue="model-0" emptyText="Empty" canEnterCustomValue={false} onSelect={onSelect}
      selectedOptionControls={[{ option: { id: 'fast', name: 'Fast', type: 'boolean',
        options: [{ value: 'false', name: 'Off' }, { value: 'true', name: 'On' }], currentValue: value },
        effectiveValue: value, isPending: false }]} />;
    const screen = await renderScreen(picker('false'));
    expect(screen.findByTestId('model-picker-overlay-option:model-0')).not.toBeNull();
    expect(screen.findByTestId('model-picker-overlay-option:model-1')).not.toBeNull();
    const controlValues = () => screen.findAllByType(Switch).map(node => node.props.value);
    expect(controlValues().length).toBeGreaterThan(0);
    expect(controlValues().every(value => value === false)).toBe(true);
    const baseline = screen.findByType(SelectionList).props.rootStep.sections;
    unrelatedLabelReads = 0;
    await act(async () => screen.update(picker('true')));
    expect(unrelatedLabelReads).toBe(0);
    expect(screen.findByType(SelectionList).props.rootStep.sections).toBe(baseline);
    expect(controlValues().length).toBeGreaterThan(0);
    expect(controlValues().every(value => value === true)).toBe(true);
    unrelatedLabelReads = 0;
    await screen.update(<OptionPickerOverlay title="Model" options={options}
      selectedValue="model-1" emptyText="Empty" canEnterCustomValue={false} onSelect={onSelect} />);
    expect(unrelatedLabelReads).toBe(0);
    expect(screen.findByType(SelectionList).props.rootStep.sections).toBe(baseline);
    expect(screen.findByTestId('model-picker-overlay-option-selected-indicator:model-1')).not.toBeNull();
    expect(screen.findByTestId('model-picker-overlay-option-selected-indicator:model-0')).toBeNull();
  });

  it('shows in full what choosing a Team model means once above its models', async () => {
    const { TeamCredentialResourceCatalogEntryV1Schema } = await import('@happier-dev/protocol/teams');
    const { teamCredentialDisplayNameFixture } = await import('@/dev/testkit/fixtures/teamFixtures');
    const { buildSessionModelPickerSections } = await import('../modelPicker/buildSessionModelPickerSections');
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
      id: 'resource-1', teamId: 'team-1', sourceOwnerDisplayName: 'Team member',
      displayName: teamCredentialDisplayNameFixture('Team model'), resourceRevision: 7,
      readiness: { kind: 'available' }, recoveryAction: null,
      mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current',
      sessionUsePolicy: 'team_visibility_required', connectedServiceSelections: [],
      sourcePresentation: { kind: 'provider', provider: {
        identity: { pluginId: 'provider.anthropic', localId: 'anthropic' }, definitionRevision: 1,
      } },
      providerModels: [{
        selection: { kind: 'team_credential_provider_model', resourceId: 'resource-1', teamId: 'team-1',
          expectedResourceRevision: 7, deliveryMode: 'direct', agentTargetKey, modelId: 'claude-sonnet' },
        descriptor: { id: 'claude-sonnet', name: 'Claude Sonnet' },
        application: { agentTargetKey, implementationIdentity: { pluginId: 'provider.anthropic', localId: 'anthropic' },
          endpointTemplateId: 'messages', protocol: 'anthropic-messages' },
        sourceRevision: 'direct-source-v1', direct: { sourceMemberKey: 'provider-slot', sourceVersion: 'direct-source-v1' },
        availability: 'available',
      }],
    });
    const sections = buildSessionModelPickerSections({ declarationContext: { kind: 'account' }, agentTargetKey,
      nativeModels: [], providerGroups: [], hiddenNativeModelKeys: new Set(), providerProjectionAuthoritative: true,
      teamCredentialResources: [resource] });
    const note = sections[0]!.note!;
    const onSelect = vi.fn();
    const screen = await renderScreen(<OptionPickerOverlay
      title="Model" multiColumn options={[]} sections={sections} selectedValue={null}
      getValueKey={value => value === null ? 'automatic' : 'direct-model'}
      emptyText="Empty" canEnterCustomValue={false} onSelect={onSelect}
    />);
    const row = screen.findByTestId('model-picker-overlay-option:direct-model');
    expect(row).not.toBeNull();
    expect(note).toContain('teams.credentials.usePolicy.visibilityNote');
    expect(note).toContain('teams.credentials.directUse.sharedUserVisibility');
    expect(row!.findAll(node => node.props.children === note)).toHaveLength(0);
    const paintedNotes = screen.root.findAll(node => node.props.children === note);
    expect(paintedNotes.length).toBeGreaterThan(0);
    // The complete disclosure wraps; it is never clipped to a line allowance.
    for (const text of paintedNotes) expect(text.props.numberOfLines).toBeUndefined();
    expect(onSelect).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('model-picker-overlay-option:direct-model');
    expect(onSelect).toHaveBeenCalledWith(resource.providerModels[0]!.selection);
  });

  it('keeps model rows ahead of status notes that arrive after a selection', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    function Picker() {
      const [selected, setSelected] = React.useState('model-a');
      return (
        <OptionPickerOverlay
          title="Model"
          showTitle={false}
          multiColumn
          fillAvailableSpace
          options={[
            { value: 'model-a', label: 'Model A' },
            { value: 'model-b', label: 'Model B' },
          ]}
          selectedValue={selected}
          emptyText="Empty"
          canEnterCustomValue={false}
          onSelect={setSelected}
          notes={selected === 'model-b' ? ['Discovery is unavailable'] : []}
        />
      );
    }
    const screen = await renderScreen(<Picker />);
    // With nothing to say the grid keeps no status slot: the rows own the whole pane down to its edge.
    expect(screen.findByTestId('model-picker-overlay-notes')).toBeNull();
    expect(screen.findByTestId('model-picker-overlay-title-row')).toBeNull();
    await screen.pressByTestIdAsync('model-picker-overlay-option:model-b');
    const text = screen.getTextContent();
    expect(text).toContain('Discovery is unavailable');
    expect(text.indexOf('Discovery is unavailable')).toBeGreaterThan(
      text.indexOf('Model B'),
    );
    expect(screen.findByTestId('model-picker-overlay-notes')).not.toBeNull();
    expect(screen.findByTestId('model-picker-overlay-title-row')).toBeNull();
  });
  it('keeps one fixed row, the search with the pane\'s actions, above the list that scrolls when it fills a pane', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const options = Array.from({ length: 12 }, (_, index) => ({
      value: `model-${index}`,
      label: `Model ${index}`,
    }));
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={['Model discovery note']}
        fillAvailableSpace
        multiColumn
        headerAccessory={<View testID="pane-action" />}
        options={options}
        selectedValue="model-0"
        emptyText="Empty"
        canEnterCustomValue
        getCustomValue={(value: string) => value}
        onSubmitCustomValue={() => {}}
        onSelect={() => {}}
      />,
    );

    const scrollOwner = screen.findByTestId(
      'model-picker-overlay-selection-list:bodyScroll',
    );
    expect(scrollOwner).toBeTruthy();
    const inside = (testID: string) =>
      (scrollOwner?.findAll((node) => node.props?.testID === testID).length ??
        0) > 0;
    // Owner 12-15: the list scrolls and the search row stays, so revealing the chosen model never scrolls it away.
    expect(screen.findByTestId('model-picker-overlay-search')).toBeTruthy();
    expect(inside('model-picker-overlay-search')).toBe(false);
    const searchRow = screen.findByTestId('model-picker-overlay-selection-list:header');
    expect(searchRow?.findAll((node) => node.props?.testID === 'pane-action').length).toBeGreaterThan(0);
    // No title takes the pane's space.
    expect(screen.findAll((node) => node.props?.testID === 'model-picker-overlay-title-row'
      && node.findAll((child) => child.props?.children === 'Model').length > 0)).toEqual([]);
    expect(inside('model-picker-overlay-summary')).toBe(true);
    expect(inside('model-picker-overlay-option:model-0')).toBe(true);
    expect(inside('model-picker-overlay-custom')).toBe(true);
    expect(inside('model-picker-overlay-notes')).toBe(true);
  });

  it('keeps the same fixed search row, with the pane\'s actions, for a filling pane of fewer than ten options', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        showTitle={false}
        fillAvailableSpace
        multiColumn
        headerAccessory={<View testID="pane-action" />}
        options={[
          { value: 'default', label: 'Default' },
          { value: 'fast', label: 'Fast' },
          { value: 'deep', label: 'Deep' },
        ]}
        selectedValue="default"
        emptyText="Empty"
        canEnterCustomValue={false}
        onSelect={() => {}}
      />,
    );
    const scrollOwner = screen.findByTestId('model-picker-overlay-selection-list:bodyScroll');
    expect(scrollOwner).toBeTruthy();
    const inside = (testID: string) =>
      (scrollOwner?.findAll((node) => node.props?.testID === testID).length ?? 0) > 0;
    // A short catalog still fills the pane: its top row stays put while the cards scroll (owner 12-15).
    expect(screen.findByTestId('model-picker-overlay-search')).toBeTruthy();
    expect(inside('model-picker-overlay-search')).toBe(false);
    expect(inside('pane-action')).toBe(false);
    const searchRow = screen.findByTestId('model-picker-overlay-selection-list:header');
    expect(searchRow?.findAll((node) => node.props?.testID === 'pane-action').length).toBeGreaterThan(0);
  });

  it('projects controlled multiple selections through the canonical selection list', async () => {
    const onSelect = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Models"
        options={[
          { value: 'model-a', label: 'Model A' },
          { value: 'model-b', label: 'Model B' },
        ]}
        selectedValue="model-a"
        selectedValues={['model-a', 'model-b']}
        emptyText="Empty"
        canEnterCustomValue={false}
        onSelect={onSelect}
      />,
    );

    expect(screen.findByType(SelectionList).props.selection).toEqual({
      kind: 'multiple',
      selectedIds: new Set(['model-a', 'model-b']),
    });
    // The list draws each chosen row's one check; the picker draws no second in list presentation.
    for (const id of ['model-a', 'model-b']) {
      expect(
        screen.findAll(
          (node) =>
            typeof node.type === 'string' &&
            typeof node.props?.testID === 'string' &&
            node.props.testID.endsWith(`option-selected-mark:${id}`),
        ),
      ).toHaveLength(1);
      expect(
        screen.findAllHostsByTestId(
          `model-picker-overlay-option-selection-status:${id}`,
        ),
      ).toHaveLength(0);
    }
    await act(async () => {
      screen.findByType(SelectionList).props.onSelect('model-b');
    });
    expect(onSelect).toHaveBeenCalledWith('model-b');
  });
  /**
   * Flattens NESTED style arrays, like `StyleSheet.flatten` does.
   *
   * A one-level reduce is not enough: the app `Text` primitive hands its host
   * `[Typography.default(), callerStyle]`, so a caller that itself passed an
   * array (every themed component does) lands as `[{…}, [{…}, {…}]]`. Spread
   * one level and the inner array becomes numeric keys while the primitive's
   * REGULAR default is the last real `fontFamily` seen — which reported a
   * semiBold active segment as `Inter-Regular` and looked like a lost weight.
   */
  function flattenStyle(style: unknown): Record<string, unknown> {
    if (!Array.isArray(style)) {
      return (style ?? {}) as Record<string, unknown>;
    }

    return style.reduce<Record<string, unknown>>(
      (acc, entry) => ({
        ...acc,
        ...flattenStyle(entry),
      }),
      {},
    );
  }

  function flattenStyleFromCallback(
    styleProp: unknown,
    state: { pressed: boolean; hovered?: boolean },
  ): Record<string, unknown> {
    if (typeof styleProp !== 'function') {
      throw new Error('Expected style prop to be a function');
    }
    const resolved = (styleProp as (s: any) => unknown)(state);
    const resolvedArray = Array.isArray(resolved) ? resolved : [resolved];
    return Object.assign({}, ...resolvedArray.filter(Boolean));
  }

  function resolveInteractiveStyle(
    styleProp: unknown,
  ): Record<string, unknown> {
    return flattenStyle(
      typeof styleProp === 'function'
        ? (
            styleProp as (
              state: Readonly<{
                pressed: boolean;
                hovered: boolean;
                focused: boolean;
              }>,
            ) => unknown
          )({
            pressed: false,
            hovered: false,
            focused: false,
          })
        : styleProp,
    );
  }

  function hasAncestor(node: any, possibleAncestor: any): boolean {
    let current = node?.parent;
    while (current) {
      if (current === possibleAncestor) return true;
      current = current.parent;
    }
    return false;
  }

  function findInteractiveAncestor(node: any): any | null {
    let current = node?.parent;
    while (current) {
      if (
        String(current.type) === 'Pressable' ||
        current.props?.accessibilityRole === 'button'
      ) {
        return current;
      }
      current = current.parent;
    }
    return null;
  }

  function findAncestorByAccessibilityRole(
    node: ReactTestInstance | null,
    role: string,
  ): ReactTestInstance | null {
    let current = node?.parent;
    while (current) {
      if (current.props?.accessibilityRole === role) return current;
      current = current.parent;
    }
    return null;
  }

  it('carries typed values with the same model id by their exact stable key', async () => {
    type ModelRef = Readonly<{
      agentTargetKey: string;
      providerConnectionId: string | null;
      modelId: string;
    }>;
    const native: ModelRef = {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: null,
      modelId: 'shared-model',
    };
    const external: ModelRef = {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: 'connection-work',
      modelId: 'shared-model',
    };
    const onSelect = vi.fn();
    const onToggle = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const getValueKey = (value: ModelRef) =>
      JSON.stringify([
        value.agentTargetKey,
        value.providerConnectionId,
        value.modelId,
      ]);
    const externalKey = getValueKey(external);
    const screen = await renderScreen(
      <OptionPickerOverlay<ModelRef>
        title="Model"
        options={[]}
        sections={[
          {
            id: 'native',
            title: 'Built-in',
            options: [{ value: native, label: 'Shared model' }],
          },
          {
            id: 'work',
            title: 'OpenRouter · Work',
            options: [{ value: external, label: 'Shared model' }],
          },
        ]}
        selectedValue={native}
        getValueKey={getValueKey}
        emptyText="empty"
        canEnterCustomValue={false}
        favoriteOptions={{
          values: new Set([externalKey]),
          onToggle,
        }}
        onSelect={onSelect}
      />,
    );

    expect(
      screen.findByTestId('model-picker-overlay-selection-list'),
    ).toBeTruthy();
    await screen.pressByTestIdAsync(
      `model-picker-overlay-option:${externalKey}`,
    );
    expect(onSelect).toHaveBeenCalledWith(external);

    await screen.pressByTestIdAsync(
      `model-picker-overlay-option-favorite:${externalKey}`,
    );
    expect(onToggle).toHaveBeenCalledWith(
      expect.objectContaining({ value: external }),
    );
  });

  it('keeps the inline custom editor available for typed callers without reconstructing a typed value', async () => {
    type ModelRef = Readonly<{
      agentTargetKey: string;
      providerConnectionId: string | null;
      modelId: string;
    }>;
    const selected: ModelRef = {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: 'connection-work',
      modelId: 'listed-model',
    };
    const onSubmitCustomValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay<ModelRef>
        title="Model"
        options={[{ value: selected, label: 'Listed model' }]}
        selectedValue={selected}
        getValueKey={(value) =>
          JSON.stringify([
            value.agentTargetKey,
            value.providerConnectionId,
            value.modelId,
          ])
        }
        emptyText="empty"
        canEnterCustomValue
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={() => {}}
      />,
    );

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    act(() => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        '  unlisted-model  ',
      );
    });
    expect(onSubmitCustomValue).not.toHaveBeenCalled();
    await act(async () => {
      screen
        .findByTestId('model-picker-overlay-custom-input')
        ?.props.onBlur?.();
    });
    expect(onSubmitCustomValue).toHaveBeenCalledWith('unlisted-model');
  });

  it('replaces the custom row action with the text input so interactive controls never nest', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'default', label: 'Default' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        onSelect={() => {}}
      />,
    );

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    const customInput = screen.findByTestId(
      'model-picker-overlay-custom-input',
    );
    expect(customInput).toBeTruthy();
    expect(findInteractiveAncestor(customInput)).toBeNull();
  });

  it('moves focus into the named custom input and returns it to the trigger on Escape', async () => {
    const triggerFocus = vi.fn();
    const inputFocus = vi.fn();
    const onSubmitCustomValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'default', label: 'Default' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={() => {}}
      />,
      {
        createNodeMock: (element) => {
          const elementProps = element.props as { testID?: string };
          if (elementProps.testID === 'model-picker-overlay-custom')
            return { focus: triggerFocus };
          if (elementProps.testID === 'model-picker-overlay-custom-input')
            return { focus: inputFocus };
          return {};
        },
      },
    );

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    expect(inputFocus).toHaveBeenCalledOnce();

    const input = screen.findByTestId('model-picker-overlay-custom-input');
    expect(input?.props.accessibilityLabel).toBe(
      'modelPickerOverlay.customInputA11y',
    );
    const inputStyle = flattenStyle(input?.props.style);
    expect(inputStyle.minHeight ?? inputStyle.height).toBe(
      HAPPIER_PAGE_METRICS.controlHeightPx,
    );

    const escapeEvent = {
      key: 'Escape',
      nativeEvent: { key: 'Escape' },
      preventDefault: vi.fn(),
    };
    await act(async () => input?.props.onKeyDown?.(escapeEvent));

    expect(escapeEvent.preventDefault).toHaveBeenCalledOnce();
    expect(screen.findByTestId('model-picker-overlay-custom-input')).toBeNull();
    expect(screen.findByTestId('model-picker-overlay-custom')).toBeTruthy();
    expect(triggerFocus).toHaveBeenCalledOnce();
    expect(onSubmitCustomValue).not.toHaveBeenCalled();
  });

  it('keeps an already-selected custom value closed after Escape and returns focus to its trigger', async () => {
    const triggerFocus = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'default', label: 'Default' }]}
        selectedValue="unlisted-model"
        emptyText="empty"
        canEnterCustomValue
        onSelect={() => {}}
      />,
      {
        createNodeMock: (element) => {
          const elementProps = element.props as { testID?: string };
          if (elementProps.testID === 'model-picker-overlay-custom')
            return { focus: triggerFocus };
          return {};
        },
      },
    );

    const input = screen.findByTestId('model-picker-overlay-custom-input');
    expect(input).toBeTruthy();

    await act(async () =>
      input?.props.onKeyDown?.({
        key: 'Escape',
        nativeEvent: { key: 'Escape' },
        preventDefault: vi.fn(),
      }),
    );

    expect(screen.findByTestId('model-picker-overlay-custom-input')).toBeNull();
    expect(
      screen.findByTestId('model-picker-overlay-custom')?.props
        .accessibilityRole,
    ).toBe('button');
    expect(triggerFocus).toHaveBeenCalledOnce();
  });

  it('owns custom-editor Escape ahead of the enclosing popover capture layer', async () => {
    const triggerFocus = vi.fn();
    const enclosingPopoverEscape = vi.fn(() => true);
    const {
      dispatchEscapeToLayerStack,
      ESCAPE_LAYER_PRIORITIES,
      registerEscapeLayer,
    } = await import('@/keyboard/escape');
    const unregisterPopover = registerEscapeLayer({
      priority: ESCAPE_LAYER_PRIORITIES.popover,
      allowEditableTarget: true,
      onEscape: enclosingPopoverEscape,
    });

    try {
      const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
      const screen = await renderScreen(
        <OptionPickerOverlay
          title="Model"
          options={[{ value: 'default', label: 'Default' }]}
          selectedValue="default"
          emptyText="empty"
          canEnterCustomValue
          onSelect={() => {}}
        />,
        {
          createNodeMock: (element) => {
            const elementProps = element.props as { testID?: string };
            if (elementProps.testID === 'model-picker-overlay-custom')
              return { focus: triggerFocus };
            return {};
          },
        },
      );

      await screen.pressByTestIdAsync('model-picker-overlay-custom');
      const escapeEvent = {
        key: 'Escape',
        target: { tagName: 'INPUT' },
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      };
      await act(async () => {
        expect(dispatchEscapeToLayerStack(escapeEvent)).toBe(true);
      });

      expect(enclosingPopoverEscape).not.toHaveBeenCalled();
      expect(
        screen.findByTestId('model-picker-overlay-custom-input'),
      ).toBeNull();
      expect(triggerFocus).toHaveBeenCalledOnce();

      await act(async () => {
        expect(
          dispatchEscapeToLayerStack({
            key: 'Escape',
            target: { tagName: 'BUTTON' },
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
            stopImmediatePropagation: vi.fn(),
          }),
        ).toBe(true);
      });
      expect(enclosingPopoverEscape).toHaveBeenCalledOnce();
    } finally {
      unregisterPopover();
    }
  });

  describe('multiColumn', () => {
    /**
     * Count the visual row wrappers the SelectionList `columns` variant
     * introduces — the `flex-start` flex rows. Matched by LAYOUT rather than
     * by role: a columned pane is a grid, so these carry `role="row"`, and
     * keying on the role would make this count agree with whatever the a11y
     * resolver decided. Restricted to HOST elements, since the composite that
     * renders them carries the same props and would otherwise double every
     * count. A column block alone sets a `columnGap`, which excludes the
     * overlay's own `flex-start` rows.
     */
    function countColumnRows(
      screen: Awaited<ReturnType<typeof renderScreen>>,
    ): number {
      return (screen.root as any).findAll((node: any) => {
        if (typeof node.type !== 'string') return false;
        const style = node.props.style;
        const flat = Array.isArray(style)
          ? Object.assign({}, ...style.filter(Boolean))
          : ((style as Record<string, unknown> | undefined) ?? {});
        return flat.flexDirection === 'row' && flat.alignItems === 'flex-start'
          && flat.columnGap !== undefined;
      }).length;
    }

    /**
     * Column count is decided from the list's OWN measured width, so the
     * container's `onLayout` is the only signal that moves it. The window
     * width is deliberately irrelevant here: this list lives in a `flex: 1`
     * detail pane beside a fixed 190px rail inside a capped popover.
     */
    async function measureSelectionList(
      screen: Awaited<ReturnType<typeof renderScreen>>,
      widthPx: number,
    ): Promise<void> {
      const list = screen.findByTestId(
        'model-picker-overlay-selection-list',
      ) as any;
      const onLayout = list?.props?.onLayout as
        | ((event: unknown) => void)
        | undefined;
      if (typeof onLayout !== 'function') {
        throw new Error(
          'expected the columned selection list to measure its own width',
        );
      }
      await act(async () => {
        onLayout({
          nativeEvent: { layout: { x: 0, y: 0, width: widthPx, height: 400 } },
        });
      });
    }

    async function renderPicker(multiColumn: boolean) {
      const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
      return renderScreen(
        <OptionPickerOverlay
          title="Model"
          effectiveLabel="Default"
          notes={[]}
          multiColumn={multiColumn}
          options={[
            { value: 'default', label: 'Default', description: 'd' },
            { value: 'fast', label: 'Fast', description: 'f' },
            { value: 'balanced', label: 'Balanced', description: 'b' },
            { value: 'deep', label: 'Deep', description: 'x' },
          ]}
          selectedValue="default"
          emptyText="empty"
          canEnterCustomValue={false}
          onSelect={() => {}}
        />,
      );
    }

    it('stays on one column when the pane is too narrow for two cards', async () => {
      mockEnv.windowWidth = 1280;
      const screen = await renderPicker(true);

      await measureSelectionList(screen, 400);

      expect(countColumnRows(screen)).toBe(0);
      for (const value of ['default', 'fast', 'balanced', 'deep']) {
        expect(
          screen.findByTestId(`model-picker-overlay-option:${value}`),
        ).toBeTruthy();
      }
    });

    it('resolves two columns at the engine pane width beside the agent rail', async () => {
      mockEnv.windowWidth = 1440;
      const screen = await renderPicker(true);

      // 479px is the detail-pane list width MEASURED live in the /new engine
      // popover at 1440 (720px popover, 215px rendered rail, the pane's insets).
      // The previous 240px minimum was derived from an assumed 506px pane and
      // collapsed this real pane to one column, which is why 0.3 showed a list.
      await measureSelectionList(screen, 479);

      expect(countColumnRows(screen)).toBe(1);
      for (const value of ['default', 'fast', 'balanced', 'deep']) {
        expect(
          screen.findByTestId(`model-picker-overlay-option:${value}`),
        ).toBeTruthy();
      }
    });

    // Cards of a two-column block share one anatomy, so each keeps two description lines whether its text is
    // shorter or missing; a single column has nothing to line up with, so its cards keep their own height.
    function reservedDescriptionHeights(screen: Awaited<ReturnType<typeof renderScreen>>, value: string) {
      const card = screen.findByTestId(`model-picker-overlay-option:${value}`);
      return (card?.findAll((node) => typeof node.type === 'string'
        && typeof flattenTestStyle(node.props?.style)?.minHeight === 'number'
        && (flattenTestStyle(node.props?.style)?.minHeight as number) > 0
        && flattenTestStyle(node.props?.style)?.lineHeight !== undefined) ?? [])
        .map((node) => flattenTestStyle(node.props.style)?.minHeight);
    }

    async function renderUnevenCards() {
      const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
      return renderScreen(
        <OptionPickerOverlay
          title="Model"
          showTitle={false}
          multiColumn
          options={[
            { value: 'default', label: 'Default' },
            { value: 'opus', label: 'Opus 5.5', description: 'Latest Opus model for long-running agentic coding.' },
          ]}
          selectedValue="opus"
          emptyText="Empty"
          canEnterCustomValue={false}
          onSelect={() => {}}
        />,
      );
    }

    it('gives every card of a two-column block the same description height, so the columns line up', async () => {
      mockEnv.windowWidth = 1440;
      const screen = await renderUnevenCards();
      await measureSelectionList(screen, 479);
      expect(countColumnRows(screen)).toBe(1);
      const withoutText = reservedDescriptionHeights(screen, 'default');
      const withText = reservedDescriptionHeights(screen, 'opus');
      expect(withoutText.length).toBeGreaterThan(0);
      expect(withoutText[0]).toBe(withText[0]);
    });

    it('reserves no description lines on cards stacked in one column', async () => {
      mockEnv.windowWidth = 1280;
      const screen = await renderUnevenCards();
      await measureSelectionList(screen, 400);
      expect(countColumnRows(screen)).toBe(0);
      expect(screen.findByTestId('model-picker-overlay-option:default')).toBeTruthy();
      expect(reservedDescriptionHeights(screen, 'default')).toEqual([]);
      expect(reservedDescriptionHeights(screen, 'opus')).toEqual([]);
    });

    /**
     * The card and the grid are one delivery: without a card each cell has
     * no edge, and the two columns read as two flush lists sharing a
     * gutter. This asserts the OPT-IN reaches the row — the card's own
     * geometry and fill are pinned in
     * `selectionList/__tests__/SelectionListOptionRow.cardPresentation.test.tsx`.
     */
    it('gives every option a card, with the selected one filled, when multiColumn is on', async () => {
      mockEnv.windowWidth = 1440;
      const screen = await renderPicker(true);
      await measureSelectionList(screen, 506);

      const wrapperOf = (value: string) =>
        screen.findByTestId(
          `model-picker-overlay-selection-list:options:option-wrapper:${value}`,
        );
      const fillOf = (value: string) => {
        const style = wrapperOf(value)?.props.style;
        const flat = Array.isArray(style)
          ? Object.assign(
              {},
              ...(style.flat(Infinity) as unknown[]).filter(Boolean),
            )
          : ((style as Record<string, unknown> | undefined) ?? {});
        return flat as Record<string, unknown>;
      };

      expect(fillOf('default').borderRadius).toBeGreaterThan(0);
      expect(fillOf('default').overflow).toBe('hidden');
      // Selected and unselected cards must not resolve to the same ink,
      // or the selection would be invisible.
      expect(fillOf('default').backgroundColor).not.toBe(
        fillOf('fast').backgroundColor,
      );

      // The selection mark rides in the card's corner overlay.
      expect(
        screen.findByTestId(
          'model-picker-overlay-selection-list:options:option-card-accessory:default',
        ),
      ).toBeTruthy();
    });

    it('recomposes to one column of flush rows on a phone, even where the pane would fit two cards', async () => {
      // A large phone's sheet measures ~416pt, which clears two 200pt cards; their descriptions
      // then truncate to the words that tell models apart. Phones recompose to one column.
      mockEnv.windowWidth = 440;
      const screen = await renderPicker(true);
      // A single-column list need not measure itself; when it does, give it the phone sheet's width.
      const onLayout = (screen.findByTestId('model-picker-overlay-selection-list') as any)?.props?.onLayout;
      if (typeof onLayout === 'function') await measureSelectionList(screen, 416);

      expect(countColumnRows(screen)).toBe(0);
      expect(
        screen.findAllByTestId(
          'model-picker-overlay-selection-list:options:option-card-accessory:default',
        ),
      ).toHaveLength(0);
    });

    it('leaves rows flush — no card — when the caller has not opted in', async () => {
      mockEnv.windowWidth = 1280;
      const screen = await renderPicker(false);

      expect(
        screen.findByTestId(
          'model-picker-overlay-selection-list:options:option-wrapper:default',
        )?.props.style,
      ).toBeUndefined();
      expect(
        screen.findAllByTestId(
          'model-picker-overlay-selection-list:options:option-card-accessory:default',
        ),
      ).toHaveLength(0);
    });

    it('keeps the list in one column unless the caller opts in', async () => {
      mockEnv.windowWidth = 1280;
      const screen = await renderPicker(false);

      const list = screen.findByTestId(
        'model-picker-overlay-selection-list',
      ) as any;
      expect(list).toBeTruthy();
      expect(list.props.columns).toBeUndefined();
      expect(countColumnRows(screen)).toBe(0);
    });
  });

  it("says a search found nothing, never the caller's empty-catalog text, while it still has options (DESIGN-9 N50)", async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const options = Array.from({ length: 12 }, (_, index) => ({
      value: `role-${index}`,
      label: `Role ${index}`,
    }));
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Role"
        options={options}
        selectedValue=""
        emptyText="No roles yet"
        canEnterCustomValue={false}
        onSelect={vi.fn()}
      />,
    );
    const input = screen.findAll(
      (node) =>
        (node.type as unknown) === 'TextInput' &&
        typeof node.props.onChangeText === 'function',
    )[0]!;
    await act(async () => {
      input.props.onChangeText('zzzz');
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const text = screen.getTextContent();
    expect(text).toContain('selectionList.emptyMatch');
    expect(text).not.toContain('No roles yet');

    const empty = await renderScreen(
      <OptionPickerOverlay
        title="Role"
        options={[]}
        selectedValue=""
        emptyText="No roles yet"
        canEnterCustomValue={false}
        onSelect={vi.fn()}
      />,
    );
    expect(empty.getTextContent()).toContain('No roles yet');
  });

  it('selects a named option', async () => {
    const onSelect = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={['note']}
        options={[
          { value: 'default', label: 'Default', description: 'd' },
          { value: 'fast', label: 'Fast', description: 'f' },
        ]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={onSelect}
      />,
    );

    expect(
      screen.findByTestId('model-picker-overlay-option:fast'),
    ).toBeTruthy();
    expect(screen.findByTestId('model-picker-overlay-summary')).toBeTruthy();

    await screen.pressByTestIdAsync('model-picker-overlay-option:fast');

    expect(onSelect).toHaveBeenCalledWith('fast');
  });

  it("shows a row's source suffix after its name", async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[
          {
            value: 'same',
            label: 'gpt-5.6-luna',
            labelSuffix: '· via Work pool',
            description: 'd',
          },
          { value: 'other', label: 'Fast', description: 'f' },
        ]}
        selectedValue="other"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={vi.fn()}
      />,
    );

    const text = screen.getTextContent();
    expect(text).toContain('gpt-5.6-luna');
    expect(text).toContain('· via Work pool');
  });

  it('marks the current choice with exactly one check in list presentation', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[
          { value: 'default', label: 'Default', description: 'd' },
          { value: 'fast', label: 'Fast', description: 'f' },
        ]}
        selectedValue="fast"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={vi.fn()}
      />,
    );

    // The list owns the one trailing check of a single-choice row; the picker must not draw a second.
    expect(
      screen.findAll(
        (node) =>
          typeof node.type === 'string' &&
          typeof node.props?.testID === 'string' &&
          node.props.testID.endsWith('option-selected-mark:fast'),
      ),
    ).toHaveLength(1);
    expect(
      screen.findAllHostsByTestId(
        'model-picker-overlay-option-selection-status:fast',
      ),
    ).toHaveLength(0);
  });

  it('activates a recovery destination without committing the unavailable value', async () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[{ value: 'unavailable', label: 'Shared model', onActivate }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={onSelect}
      />,
    );

    await screen.pressByTestIdAsync('model-picker-overlay-option:unavailable');

    expect(onActivate).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('hides search input when option count is below threshold', async () => {
    const onSelect = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[
          { value: 'default', label: 'Default', description: '' },
          { value: 'fast', label: 'Fast', description: '' },
        ]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={onSelect}
      />,
    );

    expect(screen.findByTestId('model-picker-overlay-search')).toBeNull();
  });

  it('filters options through the search input and selects the filtered match', async () => {
    const onSelect = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const options = [
      { value: 'default', label: 'Default', description: '' },
      ...Array.from({ length: 20 }).map((_, idx) => ({
        value: `model-${idx}`,
        label: idx === 7 ? 'GPT-5.2' : `Model ${idx}`,
        description: '',
      })),
    ];

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={options}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={onSelect}
      />,
    );

    expect(screen.findByTestId('model-picker-overlay-search')).toBeTruthy();
    await act(async () => {
      screen.changeTextByTestId('model-picker-overlay-search', 'gpt');
    });

    expect(
      screen.findByTestId('model-picker-overlay-option:model-7'),
    ).toBeTruthy();
    await screen.pressByTestIdAsync('model-picker-overlay-option:model-7');

    expect(onSelect).toHaveBeenCalledWith('model-7');
  });

  it('renders empty text when there are no options', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[]}
        selectedValue="default"
        emptyText="No models available"
        canEnterCustomValue={false}
        onSelect={() => {}}
      />,
    );

    expect(screen.getTextContent()).toContain('No models available');
  });

  it('says only that models are loading while a probe runs over zero rows, and the empty text once it settles', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const picker = (
      probe: React.ComponentProps<typeof OptionPickerOverlay>['probe'],
    ) => (
      <OptionPickerOverlay
        title="Model"
        options={[]}
        selectedValue="default"
        emptyText="No models available"
        canEnterCustomValue={false}
        probe={probe}
        onSelect={() => {}}
      />
    );

    const loading = await renderScreen(
      picker({ phase: 'loading', onRefresh: () => {} }),
    );
    expect(loading.getTextContent()).toContain(
      'modelPickerOverlay.loadingModelsA11y',
    );
    expect(loading.getTextContent()).not.toContain('No models available');

    const refreshing = await renderScreen(
      picker({ phase: 'refreshing', onRefresh: () => {} }),
    );
    expect(refreshing.getTextContent()).toContain(
      'modelPickerOverlay.refreshingModelsA11y',
    );
    expect(refreshing.getTextContent()).not.toContain('No models available');

    const settled = await renderScreen(
      picker({ phase: 'idle', onRefresh: () => {} }),
    );
    expect(settled.getTextContent()).toContain('No models available');
    expect(settled.getTextContent()).not.toContain(
      'modelPickerOverlay.loadingModelsA11y',
    );
  });

  it('shows only the failure and Retry while another source is loading, with usable rows', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const { mergeOptionPickerProbes } = await import('./mergeOptionPickerProbes');
    const onRefresh = vi.fn();
    const onSelect = vi.fn();
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'known-model', label: 'Known model' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        probe={mergeOptionPickerProbes([{ phase: 'loading' }, {
          phase: 'idle', failed: true, refreshErrorMessage: 'Codex could not list models', onRefresh,
          failureCause: {
            phase: 'client_start', failureReason: 'unknown',
            actionCause: { phase: 'codex.models.list', errorClass: 'TypeError', errorCode: null, httpStatus: 429 },
          },
        }])}
        onSelect={onSelect}
      />,
    );
    expect(screen.getTextContent()).not.toContain('modelPickerOverlay.loadingModelsA11y');
    await screen.pressByTestIdAsync('model-picker-overlay-option:known-model');
    expect(onSelect).toHaveBeenCalledWith('known-model');
    const retry = screen.findAll(node => node.props.accessibilityLabel === 'common.retry'
      && typeof node.props.onPress === 'function')[0];
    expect(retry).toBeDefined();
    await act(async () => { await retry!.props.onPress(); });
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(screen.getTextContent().split('Codex could not list models')).toHaveLength(2);
    expect(screen.getTextContent()).not.toContain('codex.models.list');
    await act(async () => { screen.pressByTestId('model-picker-overlay-probe-failure-details-toggle'); });
    expect(screen.getTextContent()).toContain('codex.models.list');
    expect(screen.getTextContent()).toContain('429');
  });

  it('shows the model catalog reason in the existing Details disclosure with a usable row and Retry', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const { mergeOptionPickerProbes } = await import('./mergeOptionPickerProbes');
    const detail = 'Cannot verify the computer certificate.\nCertificate authority missing.';
    const onRefresh = vi.fn();
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'known-model', label: 'Known model' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        probe={mergeOptionPickerProbes([{ phase: 'loading' }, {
          phase: 'idle', failed: true, diagnosticDetail: detail, onRefresh,
        }])}
        onSelect={() => {}}
      />,
    );

    expect(screen.getTextContent()).toContain('agentInput.model.unavailable');
    expect(screen.getTextContent()).toContain('Known model');
    expect(screen.getTextContent()).not.toContain('Cannot verify the computer certificate.');
    await screen.pressByTestIdAsync('model-picker-overlay-probe-failure-details-toggle');
    expect(screen.getTextContent()).toContain(detail);
    const retry = screen.findAll(node => node.props.accessibilityLabel === 'common.retry'
      && typeof node.props.onPress === 'function')[0];
    await act(async () => { await retry!.props.onPress(); });
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('keeps OpenCode startup output inside model probe technical details', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const output = 'Error: Unexpected error';
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        probe={{
          phase: 'idle', failed: true, refreshErrorMessage: 'OpenCode stopped before it was ready (exit code 1).',
          failureCause: {
            phase: 'client_start', code: 'agent_startup_transport_failed', failureReason: 'unknown',
            providerErrorCode: 1, providerErrorMessage: output,
            actionCause: {
              phase: 'managed_service.health', errorClass: 'Error',
              errorCode: 'plugin_managed_server_process_exited', httpStatus: null,
            },
          },
        }}
        onSelect={() => {}}
      />,
    );

    expect(screen.getTextContent()).not.toContain(output);
    await screen.pressByTestIdAsync('model-picker-overlay-probe-failure-details-toggle');
    expect(screen.getTextContent()).toContain(output);
  });

  it('renders a loading hint when the probe is loading and only the default option is available', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[{ value: 'default', label: 'Default' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        probe={{ phase: 'loading', onRefresh: () => {} }}
        onSelect={() => {}}
      />,
    );

    expect(screen.getTextContent()).toContain(
      'modelPickerOverlay.loadingModelsA11y',
    );
  });

  it('commits a custom value on blur without pushing each keystroke up-tree', async () => {
    const onSubmitCustomValue = vi.fn();
    const onSelect = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        customLabel="Custom model"
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={onSelect}
      />,
    );

    expect(screen.findByTestId('model-picker-overlay-custom')).toBeTruthy();
    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    expect(
      screen.findByTestId('model-picker-overlay-custom-input'),
    ).toBeTruthy();
    await act(async () => {
      screen.changeTextByTestId('model-picker-overlay-custom-input', 'c');
    });
    await act(async () => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        '  custom-model  ',
      );
    });

    expect(onSubmitCustomValue).not.toHaveBeenCalled();

    expect(screen.findByTestId('model-picker-overlay-custom-save')).toBeNull();
    await act(async () => {
      screen
        .findByTestId('model-picker-overlay-custom-input')
        ?.props.onBlur?.();
    });

    expect(onSubmitCustomValue).toHaveBeenCalledTimes(1);
    expect(onSubmitCustomValue).toHaveBeenCalledWith('custom-model');
    expect(onSelect).not.toHaveBeenCalled();

    await screen.unmount();
    expect(onSubmitCustomValue).toHaveBeenCalledTimes(1);
  });

  it('commits a pending custom value when the picker unmounts without blur', async () => {
    const onSubmitCustomValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'default', label: 'Default' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={() => {}}
      />,
    );

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    await act(async () => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        'custom-model',
      );
    });
    expect(onSubmitCustomValue).not.toHaveBeenCalled();

    await screen.unmount();

    expect(onSubmitCustomValue).toHaveBeenCalledTimes(1);
    expect(onSubmitCustomValue).toHaveBeenCalledWith('custom-model');
  });

  it('does not commit a pending custom draft when a listed option is selected', async () => {
    const onSubmitCustomValue = vi.fn();
    const onSelect = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[
          { value: 'default', label: 'Default' },
          { value: 'fast', label: 'Fast' },
        ]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={onSelect}
      />,
    );

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    await act(async () => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        'half-typed',
      );
    });

    const listedOption = screen.findByTestId(
      'model-picker-overlay-option:fast',
    );
    await act(async () => {
      listedOption?.props.onPressIn?.();
      screen
        .findByTestId('model-picker-overlay-custom-input')
        ?.props.onBlur?.();
    });
    await screen.pressByTestIdAsync('model-picker-overlay-option:fast');

    expect(onSelect).toHaveBeenCalledWith('fast');
    expect(onSubmitCustomValue).not.toHaveBeenCalled();
  });

  it('abandons the pending draft before a listed-option callback unmounts the picker', async () => {
    const onSubmitCustomValue = vi.fn();
    let closePicker = false;
    let unmountPicker: () => Promise<void> = async () => {};
    const onSelect = vi.fn(() => {
      if (closePicker) void unmountPicker();
    });
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[
          { value: 'default', label: 'Default' },
          { value: 'fast', label: 'Fast' },
        ]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={onSelect}
      />,
    );
    unmountPicker = screen.unmount;

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    await act(async () => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        'half-typed',
      );
    });

    closePicker = true;
    await screen.pressByTestIdAsync('model-picker-overlay-option:fast');

    expect(onSelect).toHaveBeenCalledWith('fast');
    expect(onSubmitCustomValue).not.toHaveBeenCalled();
  });

  it('discards a custom draft after a listed option wins and does not revive it on reopen', async () => {
    const onSubmitCustomValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[
          { value: 'default', label: 'Default' },
          { value: 'fast', label: 'Fast' },
        ]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={() => {}}
      />,
    );

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    await act(async () => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        'half-typed',
      );
    });
    await screen.pressByTestIdAsync('model-picker-overlay-option:fast');
    await screen.pressByTestIdAsync('model-picker-overlay-custom');

    expect(
      screen.findByTestId('model-picker-overlay-custom-input')?.props.value,
    ).toBe('');
    await screen.unmount();
    expect(onSubmitCustomValue).not.toHaveBeenCalled();
  });

  it('allows the same custom value to be selected again after a listed option', async () => {
    const onSubmitCustomValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[
          { value: 'default', label: 'Default' },
          { value: 'fast', label: 'Fast' },
        ]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={() => {}}
      />,
    );

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    await act(async () => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        'my-model',
      );
    });
    await act(async () => {
      screen
        .findByTestId('model-picker-overlay-custom-input')
        ?.props.onSubmitEditing?.();
    });
    expect(onSubmitCustomValue).toHaveBeenCalledTimes(1);

    await screen.pressByTestIdAsync('model-picker-overlay-option:fast');
    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    await act(async () => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        'my-model',
      );
    });
    await act(async () => {
      screen
        .findByTestId('model-picker-overlay-custom-input')
        ?.props.onSubmitEditing?.();
    });

    expect(onSubmitCustomValue).toHaveBeenCalledTimes(2);
    expect(onSubmitCustomValue).toHaveBeenLastCalledWith('my-model');
  });

  it('discards a custom draft when a listed selection arrives from outside the picker', async () => {
    const onSubmitCustomValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    let setSelected: ((value: string) => void) | null = null;
    function Host() {
      const [selectedValue, setSelectedValue] = React.useState('default');
      setSelected = setSelectedValue;
      return (
        <OptionPickerOverlay
          title="Model"
          options={[
            { value: 'default', label: 'Default' },
            { value: 'fast', label: 'Fast' },
          ]}
          selectedValue={selectedValue}
          emptyText="empty"
          canEnterCustomValue
          onSubmitCustomValue={onSubmitCustomValue}
          onSelect={() => {}}
        />
      );
    }
    const screen = await renderScreen(<Host />);

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    await act(async () => {
      screen.changeTextByTestId(
        'model-picker-overlay-custom-input',
        'half-typed',
      );
      setSelected?.('fast');
    });
    await screen.pressByTestIdAsync('model-picker-overlay-custom');

    expect(
      screen.findByTestId('model-picker-overlay-custom-input')?.props.value,
    ).toBe('');
    await screen.unmount();
    expect(onSubmitCustomValue).not.toHaveBeenCalled();
  });

  it('keeps the custom editor open across parent rerenders while the selected listed value has not changed yet', async () => {
    const onSubmitCustomValue = vi.fn();
    const onSelect = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const renderOverlay = () => (
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        customLabel="Custom model"
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={onSelect}
      />
    );

    const screen = await renderScreen(renderOverlay());

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    expect(
      screen.findByTestId('model-picker-overlay-custom-input'),
    ).toBeTruthy();

    await act(async () => {
      await screen.update(renderOverlay());
    });

    expect(
      screen.findByTestId('model-picker-overlay-custom-input'),
    ).toBeTruthy();
  });

  it('keeps the fallback model-list scope stable across non-structural parent rerenders', async () => {
    await withPopoverWebGlobals(async () => {
      const options = Array.from({ length: 100 }, (_, index) => ({
        value: `model-${index}`,
        label: `Model ${index}`,
      }));
      const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
      const renderOverlay = (
        effectiveLabel: string,
        renderedOptions = options,
      ) => (
        <OptionPickerOverlay
          title="Model"
          effectiveLabel={effectiveLabel}
          options={renderedOptions}
          selectedValue="model-0"
          emptyText="empty"
          canEnterCustomValue={false}
          onSelect={() => {}}
        />
      );
      const screen = await renderScreen(renderOverlay('Model 0'));
      const rootStepBefore = screen.findByType(SelectionList).props.rootStep;

      await act(async () => {
        await screen.update(renderOverlay('Model 0 · refreshed'));
      });

      expect(screen.findByType(SelectionList).props.rootStep).toBe(
        rootStepBefore,
      );

      await act(async () => {
        await screen.update(
          renderOverlay('Model 0 · refreshed', [
            ...options,
            { value: 'model-100', label: 'Model 100' },
          ]),
        );
      });

      expect(screen.findByType(SelectionList).props.rootStep).not.toBe(
        rootStepBefore,
      );
    });
  });

  it('keeps the explicitly sectioned model-list scope stable across non-structural parent rerenders', async () => {
    await withPopoverWebGlobals(async () => {
      const sections = [
        {
          id: 'provider-models',
          title: 'Provider models',
          options: Array.from({ length: 100 }, (_, index) => ({
            value: `model-${index}`,
            label: `Model ${index}`,
          })),
        },
      ];
      const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
      const renderOverlay = (
        effectiveLabel: string,
        renderedSections = sections,
      ) => (
        <OptionPickerOverlay
          title="Model"
          effectiveLabel={effectiveLabel}
          options={[]}
          sections={renderedSections}
          selectedValue="model-0"
          emptyText="empty"
          canEnterCustomValue={false}
          onSelect={() => {}}
        />
      );
      const screen = await renderScreen(renderOverlay('Model 0'));
      const rootStepBefore = screen.findByType(SelectionList).props.rootStep;

      await act(async () => {
        await screen.update(renderOverlay('Model 0 · refreshed'));
      });

      expect(screen.findByType(SelectionList).props.rootStep).toBe(
        rootStepBefore,
      );

      await act(async () => {
        await screen.update(
          renderOverlay('Model 0 · refreshed', [
            {
              ...sections[0]!,
              options: [
                ...sections[0]!.options,
                { value: 'model-100', label: 'Model 100' },
              ],
            },
          ]),
        );
      });

      expect(screen.findByType(SelectionList).props.rootStep).not.toBe(
        rootStepBefore,
      );
    });
  });

  it('shows the selected listed option after async options hydrate a previously custom-looking value', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const onSubmitCustomValue = vi.fn();

    const renderOverlay = (
      options: Array<{ value: string; label: string; description?: string }>,
    ) => (
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="gpt-5.5"
        notes={[]}
        options={options}
        selectedValue="openai-codex/gpt-5.5"
        emptyText="empty"
        canEnterCustomValue
        customLabel="Custom model"
        onSubmitCustomValue={onSubmitCustomValue}
        onSelect={() => {}}
      />
    );

    const screen = await renderScreen(
      renderOverlay([{ value: 'default', label: 'Default', description: '' }]),
    );

    expect(
      screen.findByTestId('model-picker-overlay-custom-input'),
    ).toBeTruthy();

    await act(async () => {
      await screen.update(
        renderOverlay([
          { value: 'default', label: 'Default', description: '' },
          {
            value: 'openai-codex/gpt-5.5',
            label: 'gpt-5.5',
            description: 'OpenAI',
          },
        ]),
      );
    });

    expect(
      Boolean(screen.findByTestId('model-picker-overlay-custom-input')),
    ).toBe(false);
    expect(
      Boolean(
        screen.findByTestId(
          'model-picker-overlay-option-selected-indicator:openai-codex/gpt-5.5',
        ),
      ),
    ).toBe(true);

    await screen.pressByTestIdAsync('model-picker-overlay-custom');
    expect(
      screen.findByTestId('model-picker-overlay-custom-input')?.props.value,
    ).toBe('');
    await screen.unmount();
    expect(onSubmitCustomValue).not.toHaveBeenCalled();
  });

  it('shows a loading indicator when models are being probed', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={() => {}}
        probe={{ phase: 'loading' }}
      />,
    );

    expect(
      screen.findByProps({
        accessibilityLabel: 'modelPickerOverlay.loadingModelsA11y',
      }),
    ).toBeTruthy();
  });

  it('renders the catalog refresh control as an icon only, with no border and no background fill', async () => {
    const onRefresh = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={() => {}}
        probe={{ phase: 'idle', onRefresh }}
      />,
    );

    const surface = flattenStyle(
      screen.findByTestId('model-picker-overlay-refresh-surface')?.props.style,
    );
    expect(surface.borderWidth).toBeUndefined();
    expect(surface.backgroundColor).toBeUndefined();
    expect(surface.width).toBe(24);
    expect(surface.height).toBe(24);

    // The drawn box shrank, but the press box did not: the frame reaches the
    // platform floor on the free (vertical) axis.
    const frame = resolveInteractiveStyle(
      screen.findByTestId('model-picker-overlay-refresh')?.props.style,
    );
    expect(frame.height).toBe(24);
    expect(frame.width as number).toBeGreaterThanOrEqual(24);
  });

  it('swaps the refresh glyph for the loader while the catalog is refreshing', async () => {
    const onRefresh = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={() => {}}
        probe={{ phase: 'refreshing', onRefresh }}
      />,
    );

    // Click the icon, show the loader, refresh (owner, 11-05): drawn at the same size,
    // announced as in flight, and not pressable.
    const control = screen.findByTestId('model-picker-overlay-refresh');
    expect(control?.props.accessibilityLabel).toBe(
      'modelPickerOverlay.refreshingModelsA11y',
    );
    expect(control?.props.accessibilityState).toMatchObject({ busy: true });
    expect(screen.findByTestId('model-picker-overlay-refresh-spinner')).not.toBeNull();
    const surface = flattenStyle(
      screen.findByTestId('model-picker-overlay-refresh-surface')?.props.style,
    );
    expect(surface.width).toBe(24);
    expect(surface.height).toBe(24);
    expect(
      screen.findByTestId('model-picker-overlay-refresh-progress'),
    ).toBeNull();
  });

  it('draws the favourite star at its compact glyph size in list presentation', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        favoriteOptions={{ values: new Set<string>(), onToggle: () => {} }}
        favoriteActionVisibility="all"
        onSelect={() => {}}
      />,
    );

    const surface = flattenStyle(
      screen.findByTestId(
        'model-picker-overlay-option-favorite:default-surface',
      )?.props.style,
    );
    expect(surface.width).toBe(20);
    expect(surface.height).toBe(20);

    // The star is corner art paired with the selection check, so it is drawn at
    // the SAME glyph size — a bigger star inside the same 20px box only reads as
    // a cramped, heavier twin of the mark it sits beside.
    const star = screen
      .findByTestId('model-picker-overlay-option-favorite:default')
      ?.findAll((node) => node.props?.name === 'star')[0];
    expect(star?.props.size).toBe(14);

    // The star keeps its drawn 20 px box; its hit area (not asserted here) reaches the pointer floor.
    const frame = resolveInteractiveStyle(
      screen.findByTestId('model-picker-overlay-option-favorite:default')?.props
        .style,
    );
    expect(frame.height).toBe(20);
  });

  it('draws the favourite star and the selection check at one glyph size in a card corner', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        multiColumn
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        favoriteOptions={{
          values: new Set<string>(['default']),
          onToggle: () => {},
        }}
        favoriteActionVisibility="all"
        onSelect={() => {}}
      />,
    );

    const indicators = screen.findByTestId(
      'model-picker-overlay-option-selection-status:default',
    );
    const check = indicators?.findAll(
      (node) => node.props?.name === 'check',
    )[0];
    const star = screen
      .findByTestId('model-picker-overlay-option-favorite:default')
      ?.findAll((node) => node.props?.name === 'star')[0];
    expect(check?.props.size).toBe(14);
    expect(star?.props.size).toBe(check?.props.size);
  });

  it('calls refresh handler from the picker when provided', async () => {
    const onRefresh = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Default"
        notes={[]}
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={() => {}}
        probe={{ phase: 'idle', onRefresh }}
      />,
    );

    expect(screen.findByTestId('model-picker-overlay-refresh')).toBeTruthy();
    expect(
      screen.findByProps({
        accessibilityLabel: 'modelPickerOverlay.refreshModelsA11y',
      }),
    ).toBeTruthy();
    await screen.pressByTestIdAsync('model-picker-overlay-refresh');

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the refresh affordance inside the header row so it stays visible inside overflow-clipped surfaces', async () => {
    const onRefresh = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="Use CLI settings"
        notes={[]}
        options={[
          { value: 'default', label: 'Use CLI settings', description: '' },
        ]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={() => {}}
        headerAccessory={
          <View testID="model-picker-overlay-header-accessory" />
        }
        probe={{ phase: 'idle', onRefresh }}
      />,
    );

    const refresh = screen.findByTestId('model-picker-overlay-refresh');
    const headerAccessory = screen.findByTestId(
      'model-picker-overlay-header-accessory',
    );
    expect(refresh).toBeTruthy();
    expect(headerAccessory).toBeTruthy();
    expect(typeof refresh?.props.style).toBe('function');

    const resolved = refresh?.props.style({ pressed: false }) as unknown;
    const resolvedArray = Array.isArray(resolved) ? resolved : [resolved];
    const base = resolvedArray[0] as any;
    // If the refresh control is positioned outside the header row (e.g. negative right offsets),
    // it can be clipped by overflow-hidden popover surfaces (like agent-input pickers).
    expect(base?.right).toBeUndefined();
    expect(base?.position).not.toBe('absolute');

    // The refresh button and header accessory should stay together in the same
    // trailing title-row action group so the accessory does not float between
    // the title text and the refresh affordance.
    expect(hasAncestor(refresh, headerAccessory?.parent?.parent)).toBe(true);

    // The refresh button should still be part of the title row subtree.
    let cursor: any = refresh;
    let titleRow: any = null;
    for (let i = 0; i < 8 && cursor?.parent; i += 1) {
      cursor = cursor.parent;
      const style = cursor?.props?.style;
      if (!style) continue;
      const styleObject = Array.isArray(style)
        ? Object.assign({}, ...style.filter(Boolean))
        : style;
      if (
        styleObject &&
        styleObject.flexDirection === 'row' &&
        styleObject.alignItems === 'flex-start'
      ) {
        titleRow = cursor;
        break;
      }
    }

    expect(titleRow).toBeTruthy();
  });

  it('renders selected model controls inside the selected row card and routes option changes without nested actions', async () => {
    const onSelectOptionControlValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="gpt-5.4"
        notes={[]}
        options={[
          {
            value: 'gpt-5.4',
            label: 'gpt-5.4',
            description: 'Latest frontier model.',
          },
          {
            value: 'gpt-5.4-mini',
            label: 'gpt-5.4-mini',
            description: 'Smaller model.',
          },
        ]}
        selectedValue="gpt-5.4"
        emptyText="empty"
        canEnterCustomValue={false}
        selectedOptionControls={[
          {
            option: {
              id: 'reasoning_effort',
              name: 'Thinking',
              type: 'select',
              currentValue: 'medium',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'medium', name: 'Medium' },
                { value: 'high', name: 'High' },
              ],
            },
            effectiveValue: 'medium',
            isPending: false,
          },
          {
            option: {
              id: 'speed',
              name: 'Fast',
              type: 'boolean',
              currentValue: 'standard',
              options: [
                { value: 'standard', name: 'Standard' },
                { value: 'fast', name: 'Fast' },
              ],
            },
            effectiveValue: 'standard',
            isPending: false,
          },
        ]}
        onSelectOptionControlValue={onSelectOptionControlValue}
        onSelect={() => {}}
      />,
    );

    const selectedCard = screen.findByTestId(
      'model-picker-overlay-option:gpt-5.4',
    );
    expect(selectedCard).not.toBeNull();
    const selectedControls = screen.findByTestId(
      'model-picker-overlay-selected-controls',
    );
    expect(selectedControls).toBeTruthy();

    // The controls belong to the selected model, so they render inside that row's
    // wrapper — not in a detached panel that floats below the whole list.
    const selectedWrapper = screen.findByTestId(
      'model-picker-overlay-selection-list:options:option-wrapper:gpt-5.4',
    );
    expect(selectedWrapper).toBeTruthy();
    expect(hasAncestor(selectedControls, selectedWrapper)).toBe(true);

    // …but never inside the row's own Pressable: nesting them there would make every
    // switch flip and segment tap also re-commit the model selection.
    expect(hasAncestor(selectedControls, selectedCard)).toBe(false);
    expect(findInteractiveAncestor(selectedControls)).toBeNull();

    // And they belong to the SELECTED row alone.
    const unselectedWrapper = screen.findByTestId(
      'model-picker-overlay-selection-list:options:option-wrapper:gpt-5.4-mini',
    );
    expect(unselectedWrapper).toBeTruthy();
    expect(hasAncestor(selectedControls, unselectedWrapper)).toBe(false);

    const selectedReasoningLabel = screen
      .findByTestId(
        'model-picker-overlay-selected-option-control-option:reasoning_effort:medium',
      )
      ?.findByType('Text' as never);

    expect(selectedReasoningLabel).toBeTruthy();
    expect(flattenStyle(selectedReasoningLabel?.props.style)).toMatchObject(
      Typography.default('semiBold'),
    );

    await screen.pressByTestIdAsync(
      'model-picker-overlay-selected-option-control-option:reasoning_effort:high',
    );

    expect(onSelectOptionControlValue).toHaveBeenCalledWith(
      'reasoning_effort',
      'high',
    );

    const speedControl = selectedControls?.findAll(
      (node) =>
        node.props?.testID ===
        'model-picker-overlay-selected-option-control:speed',
    )[0];
    const speedSwitch = speedControl?.findAll(
      (node) =>
        typeof node.props?.onValueChange === 'function' &&
        Object.prototype.hasOwnProperty.call(node.props, 'value'),
    )[0];

    expect(speedSwitch).toBeTruthy();
    expect(
      selectedControls?.findAll(
        (node) =>
          node.props?.testID ===
          'model-picker-overlay-selected-option-control-switch:speed',
      ),
    ).not.toHaveLength(0);
    expect(findInteractiveAncestor(speedSwitch)).toBeNull();

    const speedSwitchTarget = screen.findByTestId(
      'model-picker-overlay-selected-option-control-switch:speed',
    );
    expect(speedSwitchTarget?.props.accessibilityLabel).toBe(
      'modelPickerOverlay.optionControlA11y',
    );

    const reasoningTab = screen.findByTestId(
      'model-picker-overlay-selected-option-control-option:reasoning_effort:medium',
    );
    expect(reasoningTab?.props.accessibilityLabel).toBe('Medium');
    expect(reasoningTab?.props.accessibilityRole).toBe('radio');
    expect(reasoningTab?.props.accessibilityState).toEqual({
      checked: true,
      disabled: false,
    });
    let reasoningGroup = reasoningTab?.parent;
    while (
      reasoningGroup &&
      reasoningGroup.props.accessibilityRole !== 'radiogroup'
    ) {
      reasoningGroup = reasoningGroup.parent;
    }
    expect(reasoningGroup?.props.accessibilityLabel).toBe(
      'modelPickerOverlay.optionControlA11y',
    );

    await act(async () => {
      speedSwitch?.props.onValueChange?.(true);
    });

    expect(onSelectOptionControlValue).toHaveBeenCalledWith('speed', 'fast');
  });

  // The picker used to read only `option.disabled`, so an overridden control rendered as a
  // live, fully interactive segmented bar highlighting the STORED value while the agent ran
  // something else entirely.
  it('shows the forced running value, names the overriding option, and refuses interaction', async () => {
    const onSelectOptionControlValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'claude-opus-5', label: 'Opus 5' }]}
        selectedValue="claude-opus-5"
        emptyText="empty"
        canEnterCustomValue={false}
        selectedOptionControls={[
          {
            option: {
              id: 'reasoning_effort',
              name: 'Thinking',
              description: 'How hard the model thinks.',
              type: 'select',
              currentValue: 'low',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'high', name: 'High' },
                { value: 'xhigh', name: 'XHigh' },
              ],
            },
            effectiveValue: 'low',
            isPending: false,
            disabled: true,
            disabledByOptionName: 'Ultracode',
            overriddenEffectiveValue: 'xhigh',
          },
          {
            option: {
              id: 'ultracode',
              name: 'Ultracode',
              type: 'boolean',
              currentValue: 'true',
            },
            effectiveValue: 'true',
            isPending: false,
          },
        ]}
        onSelectOptionControlValue={onSelectOptionControlValue}
        onSelect={() => {}}
      />,
    );

    // The override note takes the description's place.
    const overriddenNote = screen.findByTestId(
      'model-picker-overlay-selected-option-control-overridden:reasoning_effort',
    );
    expect(overriddenNote?.props.children).toBe(
      'agentInput.acp.optionOverriddenBy',
    );
    expect(screen.getTextContent()).not.toContain('How hard the model thinks.');

    // The FORCED value is highlighted, not the stored one.
    const forcedTab = screen.findByTestId(
      'model-picker-overlay-selected-option-control-option:reasoning_effort:xhigh',
    );
    const storedTab = screen.findByTestId(
      'model-picker-overlay-selected-option-control-option:reasoning_effort:low',
    );
    expect(forcedTab?.props.accessibilityState).toEqual({
      checked: true,
      disabled: true,
    });
    expect(storedTab?.props.accessibilityState).toEqual({
      checked: false,
      disabled: true,
    });

    // Every segment announces as disabled and none of them can be selected.
    await screen.pressByTestIdAsync(
      'model-picker-overlay-selected-option-control-option:reasoning_effort:high',
    );
    expect(onSelectOptionControlValue).not.toHaveBeenCalled();

    // The overriding toggle itself stays live.
    const ultracodeSwitch = screen.findByTestId(
      'model-picker-overlay-selected-option-control-switch:ultracode',
    );
    expect(ultracodeSwitch?.props.disabled).not.toBe(true);
  });

  it('dims without highlighting any segment when the forced value has no matching choice', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[{ value: 'claude-opus-5', label: 'Opus 5' }]}
        selectedValue="claude-opus-5"
        emptyText="empty"
        canEnterCustomValue={false}
        selectedOptionControls={[
          {
            option: {
              id: 'reasoning_effort',
              name: 'Thinking',
              type: 'select',
              currentValue: 'low',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'high', name: 'High' },
              ],
            },
            effectiveValue: 'low',
            isPending: false,
            disabled: true,
            disabledByOptionName: 'Ultracode',
          },
        ]}
        onSelectOptionControlValue={vi.fn()}
        onSelect={() => {}}
      />,
    );

    for (const value of ['low', 'high'] as const) {
      const tab = screen.findByTestId(
        `model-picker-overlay-selected-option-control-option:reasoning_effort:${value}`,
      );
      expect(tab?.props.accessibilityState).toEqual({
        checked: false,
        disabled: true,
      });
    }
  });

  it('renders option icons beside the model title and provider subtitle', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Favorites"
        effectiveLabel="Fable 5"
        notes={[]}
        options={[
          {
            value: 'claude-fable-5',
            label: 'Fable 5',
            description: 'Claude',
            icon: React.createElement('ProviderLogo', {
              testID: 'provider-logo:claude',
            }),
          },
        ]}
        selectedValue="claude-fable-5"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={() => {}}
      />,
    );

    const option = screen.findByTestId(
      'model-picker-overlay-option:claude-fable-5',
    );
    expect(option).toBeTruthy();
    expect(
      option?.findAll(
        (node) =>
          node.props?.testID ===
          'model-picker-overlay-option-icon:claude-fable-5',
      ),
    ).toHaveLength(1);
    expect(
      option?.findAll((node) => node.props?.testID === 'provider-logo:claude'),
    ).toHaveLength(1);
    expect(
      screen.findByTestId(
        'model-picker-overlay-option-selected-indicator:claude-fable-5',
      ),
    ).toBeTruthy();
    expect(
      option?.findAll(
        (node) =>
          String(node.type) === 'Text' && node.props?.children === 'Fable 5',
      ),
    ).toHaveLength(1);
    expect(
      option?.findAll(
        (node) =>
          String(node.type) === 'Text' && node.props?.children === 'Claude',
      ),
    ).toHaveLength(1);
  });

  it('renders runtime status in the trailing selection-status group without replacing a leading provider icon', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Models"
        options={[
          {
            value: 'gpt-5.6-terra',
            label: 'GPT 5.6 Terra',
            icon: <View testID="provider-logo:terra" />,
            trailingStatusIcon: <View testID="runtime-status:terra" />,
          },
          { value: 'gpt-5.6-sol', label: 'GPT 5.6 Sol' },
        ]}
        selectedValue="gpt-5.6-sol"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={vi.fn()}
      />,
    );

    expect(
      screen.findByTestId('model-picker-overlay-option-icon:gpt-5.6-terra'),
    ).toBeTruthy();
    expect(screen.findByTestId('provider-logo:terra')).toBeTruthy();
    expect(
      screen.findByTestId(
        'model-picker-overlay-option-status-icon:gpt-5.6-terra',
      ),
    ).toBeTruthy();
    expect(screen.findByTestId('runtime-status:terra')).toBeTruthy();
  });

  it('stacks runtime status below the checkmark when the selected model is also running', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    // The stacked corner (check above status) is the card's; a single-choice list row gets its
    // check from SelectionList instead (see "exactly one check in list presentation").
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Models"
        multiColumn
        options={[
          {
            value: 'gpt-5.6-sol',
            label: 'GPT 5.6 Sol',
            trailingStatusIcon: <View testID="runtime-status:sol" />,
          },
        ]}
        selectedValue="gpt-5.6-sol"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={vi.fn()}
      />,
    );

    const statusGroup = screen.findByTestId(
      'model-picker-overlay-option-selection-status:gpt-5.6-sol',
    );
    const statusIcon = screen.findByTestId(
      'model-picker-overlay-option-status-icon:gpt-5.6-sol',
    );
    expect(statusGroup).toBeTruthy();
    expect(statusIcon?.parent).toBe(statusGroup);
    expect(statusGroup?.children).toHaveLength(2);
  });

  it('renders the favorite toggle only beside the selected option row and routes favorite changes separately from selection', async () => {
    const onSelect = vi.fn();
    const onToggleFavorite = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="GPT 5.4"
        notes={[]}
        options={[
          {
            value: 'gpt-5.4',
            label: 'GPT 5.4',
            description: 'Frontier model.',
          },
          {
            value: 'gpt-5.4-mini',
            label: 'GPT 5.4 Mini',
            description: 'Smaller model.',
          },
        ]}
        selectedValue="gpt-5.4"
        emptyText="empty"
        canEnterCustomValue={false}
        favoriteOptions={{
          values: new Set(['gpt-5.4']),
          onToggle: onToggleFavorite,
        }}
        onSelect={onSelect}
      />,
    );

    expect(
      screen.findByTestId('model-picker-overlay-option-favorite:gpt-5.4'),
    ).toBeTruthy();
    expect(
      screen.findByTestId('model-picker-overlay-option-favorite:gpt-5.4-mini'),
    ).toBeNull();

    await screen.pressByTestIdAsync(
      'model-picker-overlay-option-favorite:gpt-5.4',
    );

    expect(onToggleFavorite).toHaveBeenCalledWith(
      expect.objectContaining({
        value: 'gpt-5.4',
        label: 'GPT 5.4',
      }),
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  // Favorite state used to be carried by the button TONE alone, and the two tones resolve to
  // the SAME ink in the dark theme (`button.secondary.tint` === `text.primary` === #EFEFEF) —
  // so a favorited model and a merely favoritable one drew an identical outline star. The
  // glyph weight is the state, per the icon seam's filled/outline contract.
  it('draws a favorited model with a filled star and a merely favoritable one outlined', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[
          { value: 'gpt-5.4', label: 'GPT 5.4' },
          { value: 'gpt-5.4-mini', label: 'GPT 5.4 Mini' },
        ]}
        selectedValue="gpt-5.4"
        emptyText="empty"
        canEnterCustomValue={false}
        favoriteOptions={{
          values: new Set(['gpt-5.4-mini']),
          onToggle: vi.fn(),
        }}
        onSelect={vi.fn()}
      />,
    );

    function findStarGlyph(value: string) {
      const action = screen.findByTestId(
        `model-picker-overlay-option-favorite:${value}`,
      );
      expect(action).toBeTruthy();
      // Outermost match is the element this component authored; deeper phosphor nodes
      // receive the seam's defaulted weight and would mask a missing declaration.
      const glyph = action?.findAll((node) => node.props?.name === 'star')[0];
      expect(glyph).toBeTruthy();
      return glyph!;
    }

    const favorited = findStarGlyph('gpt-5.4-mini');
    const favoritable = findStarGlyph('gpt-5.4');

    expect(favorited.props.weight).toBe('fill');
    expect(favoritable.props.weight).toBe('regular');
    expect(favorited.props.color).not.toBe(favoritable.props.color);
  });

  it('uses sibling favorite and refresh actions with real press targets, translated names and tooltip wiring', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const { IconButton } = await import('@/components/ui/buttons/IconButton');
    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        options={[
          {
            value: 'gpt-5.4',
            label: 'GPT 5.4',
            description: 'Frontier model.',
            accessibilityLabel: 'Gateway, Work, GPT 5.4',
          },
        ]}
        selectedValue="gpt-5.4"
        emptyText="empty"
        canEnterCustomValue={false}
        favoriteOptions={{ values: new Set(['gpt-5.4']), onToggle: vi.fn() }}
        probe={{ phase: 'idle', onRefresh: vi.fn() }}
        onSelect={vi.fn()}
      />,
    );

    const row = screen.findByTestId('model-picker-overlay-option:gpt-5.4');
    const favoriteAction = screen.findByTestId(
      'model-picker-overlay-option-favorite:gpt-5.4',
    );
    expect(row).toBeTruthy();
    expect(favoriteAction).toBeTruthy();
    expect(hasAncestor(favoriteAction, row)).toBe(false);
    expect(favoriteAction?.props.accessibilityLabel).toBe(
      'Gateway, Work, GPT 5.4, profiles.actions.removeFromFavorites',
    );

    for (const [action, tooltip] of [
      [favoriteAction, 'profiles.actions.removeFromFavorites'],
      [screen.findByTestId('model-picker-overlay-refresh'), 'modelPickerOverlay.refreshModelsA11y'],
    ] as const) {
      // IconButton's DOM owner test drives real Tab/focus and verifies its portal tooltip.
      const configuredAction = screen.findAllByType(IconButton).find(node => node.props.testID === action?.props.testID);
      expect(configuredAction?.props.tooltip).toBe(tooltip);
      // This fixture uses a precise web pointer. The canonical pointer floor is WCAG 2.2 AA SC 2.5.8
      // (24x24 CSS px), reached by hit area; native/coarse pointers use the touch floor.
      const drawn = resolveInteractiveStyle(action?.props.style);
      const area = await layoutHitArea(
        () => screen.findByTestId(action?.props.testID),
        {
          width: Number(drawn.width ?? drawn.minWidth),
          height: Number(drawn.height ?? drawn.minHeight),
        },
      );
      expect(area.height).toBeGreaterThanOrEqual(24);
      expect(area.width).toBeGreaterThanOrEqual(24);
    }
  });

  it('keeps the favorite toggle hit target above option card content', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="GPT 5.4"
        notes={[]}
        options={[
          {
            value: 'gpt-5.4',
            label: 'GPT 5.4',
            description:
              'A long description that wraps under the right-side icon area.',
          },
        ]}
        selectedValue="gpt-5.4"
        emptyText="empty"
        canEnterCustomValue={false}
        favoriteOptions={{
          values: new Set(['gpt-5.4']),
          onToggle: vi.fn(),
        }}
        onSelect={vi.fn()}
      />,
    );

    const indicator = screen.findByTestId(
      'model-picker-overlay-option-selected-indicator:gpt-5.4',
    );
    const indicatorStyle = flattenStyle(indicator?.props.style);

    expect(indicator?.props.pointerEvents).toBe('box-none');
    expect(indicatorStyle.zIndex).toBeGreaterThan(0);
  });

  it('uses caller-provided search and refresh copy when supplied', async () => {
    const onRefresh = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Branches"
        effectiveLabel="Current branch"
        notes={[]}
        options={Array.from({ length: 12 }).map((_, index) => ({
          value: `branch-${index}`,
          label: `Branch ${index}`,
          description: '',
        }))}
        selectedValue="branch-0"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={() => {}}
        searchPlaceholder="Search branches…"
        probe={{
          phase: 'idle',
          onRefresh,
          refreshAccessibilityLabel: 'Refresh branches',
        }}
      />,
    );

    expect(
      screen.findByProps({ testID: 'model-picker-overlay-search' }).props
        .placeholder,
    ).toBe('Search branches…');

    expect(
      screen.findByProps({ testID: 'model-picker-overlay-refresh' }).props
        .accessibilityLabel,
    ).toBe('Refresh branches');
  });

  it('renders caller-provided summary content, header accessory, and option test id prefix', async () => {
    const onSelect = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Mode"
        effectiveLabel=""
        notes={['The selected model will be used when this session resumes.']}
        options={[
          { value: 'build', label: 'Build', description: 'Default behavior.' },
          {
            value: 'review',
            label: 'Review',
            description: 'Review and critique mode.',
          },
        ]}
        selectedValue="build"
        emptyText="empty"
        canEnterCustomValue={false}
        onSelect={onSelect}
        summary={
          <Text testID="agent-input-session-mode-summary">
            Build mode summary
          </Text>
        }
        headerAccessory={<View testID="agent-input-session-mode-refresh" />}
        optionTestIDPrefix="agent-input-session-mode-option"
      />,
    );

    expect(
      screen.findByTestId('agent-input-session-mode-summary'),
    ).toBeTruthy();
    expect(screen.getTextContent()).toContain(
      'The selected model will be used when this session resumes.',
    );
    expect(
      screen.findByTestId('agent-input-session-mode-refresh'),
    ).toBeTruthy();
    expect(
      screen.findByTestId('agent-input-session-mode-option:review'),
    ).toBeTruthy();

    await screen.pressByTestIdAsync('agent-input-session-mode-option:review');

    expect(onSelect).toHaveBeenCalledWith('review');
  });

  it('applies hover background styling to the custom option card on web', async () => {
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel=""
        notes={[]}
        options={[{ value: 'default', label: 'Default', description: '' }]}
        selectedValue="default"
        emptyText="empty"
        canEnterCustomValue
        onSelect={() => {}}
      />,
    );

    const customCard = screen.findByTestId('model-picker-overlay-custom');
    if (!customCard) {
      throw new Error('Expected custom option card to render');
    }
    const base = flattenStyleFromCallback(customCard.props.style, {
      pressed: false,
      hovered: false,
    });
    const hovered = flattenStyleFromCallback(customCard.props.style, {
      pressed: false,
      hovered: true,
    });
    expect(hovered.backgroundColor).not.toBe(base.backgroundColor);
  });

  it('presents a grouped select control by group in the selected row and selects by value', async () => {
    const onSelectOptionControlValue = vi.fn();
    const { OptionPickerOverlay } = await import('./OptionPickerOverlay');
    const options = [
      { value: 'luna', name: 'Luna' },
      { value: 'sol', name: 'Sol' },
      { value: 'terra', name: 'Terra' },
    ];

    const screen = await renderScreen(
      <OptionPickerOverlay
        title="Model"
        effectiveLabel="gpt-5.4"
        notes={[]}
        options={[{ value: 'gpt-5.4', label: 'gpt-5.4', description: 'Latest.' }]}
        selectedValue="gpt-5.4"
        emptyText="empty"
        canEnterCustomValue={false}
        selectedOptionControls={[
          {
            option: {
              id: 'tier',
              name: 'Tier',
              type: 'select',
              currentValue: 'luna',
              options,
              groups: [
                { id: 'quick', name: 'Quick', options: options.slice(0, 1) },
                { id: 'deep', name: 'Deep', options: options.slice(1) },
              ],
            },
            effectiveValue: 'luna',
            isPending: false,
          },
        ]}
        onSelectOptionControlValue={onSelectOptionControlValue}
        onSelect={() => {}}
      />,
    );

    const prefix = 'model-picker-overlay-selected-option-control-option:tier';
    expect(screen.findByTestId('model-picker-overlay-selected-controls')?.findAllByType('Text' as never).map((node) => node.props.children))
      .toEqual(expect.arrayContaining(['Quick', 'Deep']));
    // One tab per value, inside its own group.
    for (const [group, value] of [['quick', 'luna'], ['deep', 'sol'], ['deep', 'terra']] as const) {
      expect(screen.findByTestId(`${prefix}:${group}:${value}`)).toBeTruthy();
      expect(screen.findAllByTestId(`${prefix}:${value}`)).toHaveLength(0);
    }
    await screen.pressByTestIdAsync(`${prefix}:deep:terra`);
    expect(onSelectOptionControlValue).toHaveBeenCalledWith('tier', 'terra');
  });
});
