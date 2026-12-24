import * as React from 'react';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { AskHappierMark } from '@/components/sessions/bots/AskHappierOfferCard';
import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@/components/ui/selectionList';

import type { Command } from './types';
import { t } from '@/text';
import { ThemeCommandMark } from '@/components/settings/appearance/ThemeModePreview';
import { sameQueryMarks } from '@/components/ui/text/queryRanges';
import { CommandPaletteRowAccessory } from './CommandPaletteRowAccessory';

export type CommandPaletteOptionActions = Readonly<{
    onChooseTarget: (id: string, option: SelectionListOption) => void;
    onAssignShortcut: (id: string, option: SelectionListOption) => void;
}>;

/**
 * Presentation adapter between the canonical command catalog
 * (`buildCommandPaletteCommands`) and the canonical list owner
 * (`SelectionList`). It owns no command construction, availability, currentness,
 * or activation policy — only the mapping of an already-admitted command onto a
 * namespaced option row.
 */

const COMMAND_OPTION_ID_PREFIX = 'command:';

export function buildCommandPaletteOptionId(commandId: string): string {
    return `${COMMAND_OPTION_ID_PREFIX}${commandId}`;
}

const commandPresentation = Symbol('commandPresentation');
const commandActivation = Symbol('commandActivation');
type CommandOption = SelectionListOption & Readonly<{
    [commandPresentation]?: Readonly<Pick<Command, 'icon' | 'mark' | 'shortcut' | 'loadCommands' | 'chooseTarget' | 'shortcutCommandId'> & { actions?: CommandPaletteOptionActions }>;
    [commandActivation]?: Command;
}>;

/**
 * A nested row is loaded by its parent command and is in no catalog, so it carries its command into Search's
 * ordinary dismiss/activate path. A top-level row is current only while its command stays in the catalog.
 */
export function readCommandPaletteOptionCommand(option: SelectionListOption): Command | null {
    return (option as CommandOption)[commandActivation] ?? null;
}

function buildOption(command: Command, previous?: SelectionListOption, titleQuery?: string, actions?: CommandPaletteOptionActions,
    onTargetSubtitle?: string, nested = false): CommandOption {
    const icon = command.icon;
    // Under the section that already names its target ("Review keyboard navigation"), "on Review keyboard navigation"
    // would repeat the heading on every row; the target line speaks only where the row stands among others.
    const subtitle = command.subtitle && onTargetSubtitle !== undefined && command.subtitle === onTargetSubtitle
        ? undefined : command.subtitle || undefined;
    const shortcut = command.shortcut;
    const presentation = (previous as CommandOption | undefined)?.[commandPresentation];
    const themeMark = typeof command.mark === 'object' ? command.mark : null;
    if (previous && presentation && previous.label === command.title
        && previous.subtitle === subtitle && previous.subtitleLines === command.subtitleLines && previous.searchText === command.searchText
        && sameQueryMarks(command.title, previous.labelHighlightQuery, titleQuery)
        && presentation.icon === icon && presentation.mark === command.mark && presentation.shortcut === shortcut
        && presentation.loadCommands === command.loadCommands && presentation.chooseTarget === command.chooseTarget
        && presentation.shortcutCommandId === command.shortcutCommandId && presentation.actions === actions) return previous;
    const hasMenu = actions && (command.chooseTarget || command.shortcutCommandId);
    const option: CommandOption = {
        [commandPresentation]: { icon, mark: command.mark, shortcut, loadCommands: command.loadCommands, chooseTarget: command.chooseTarget, shortcutCommandId: command.shortcutCommandId, actions },
        ...(nested ? { [commandActivation]: command } : {}),
        id: buildCommandPaletteOptionId(command.id),
        testID: `command-palette:option:${command.id}`,
        label: command.title,
        // The typed query tints its matches in the command's name, as in every other Search row.
        ...(titleQuery ? { labelHighlightQuery: titleQuery } : {}),
        ...(subtitle ? { subtitle } : {}),
        ...(command.subtitleLines === undefined ? {} : { subtitleLines: command.subtitleLines }),
        ...(command.searchText === undefined ? {} : { searchText: command.searchText }),
        ...(command.mark === 'askHappier' ? { icon: () => <AskHappierMark size={ICON_SIZE.md} /> }
            : themeMark ? { icon: () => <ThemeCommandMark miniature={themeMark.miniature} /> }
            : icon ? { icon: () => <Icon name={icon} size={ICON_SIZE.md} /> } : {}),
        ...(hasMenu ? { rightAccessory: () => <CommandPaletteRowAccessory commandId={command.id} shortcut={shortcut}
            {...(command.chooseTarget ? { onChooseTarget: () => actions.onChooseTarget(option.id, option) } : {})}
            {...(command.shortcutCommandId ? { onAssignShortcut: () => actions.onAssignShortcut(option.id, option) } : {})} />,
            rightAccessoryOutsidePressable: true }
            : shortcut ? { rightAccessory: () => <KeyboardShortcutHint label={shortcut} /> } : {}),
        ...(command.loadCommands ? { openStep: {
            id: `commands:${command.id}`, title: command.title, inputPlaceholder: command.title,
            sections: [{ kind: 'dynamic' as const, id: `commands:${command.id}:entries`,
                seedFromInput: () => '',
                resolve: async () => ({ options: (await command.loadCommands!()).map(child => buildOption(child, undefined, undefined, actions, undefined, true)) }),
            }],
        } } : {}),
    } satisfies CommandOption;
    return option;
}

/**
 * Groups commands into one static section per category, preserving the
 * catalog's own order both for categories (first appearance) and for the
 * commands inside them. Matching, ranking, selection, and keyboard behavior
 * stay with SelectionList.
 */
export function buildCommandPaletteSelectionListSections(
    commands: readonly Command[],
    previousSections?: readonly SelectionListSectionDescriptor[],
    titleQuery?: string,
    actions?: CommandPaletteOptionActions,
    contextFirst = !titleQuery?.trim(),
): ReadonlyArray<SelectionListSectionDescriptor> {
    const previousOptions = new Map<string, SelectionListOption>();
    const previousStaticSectionById = new Map<string, Extract<SelectionListSectionDescriptor, { kind: 'static' }>>();
    if (previousSections) {
        for (const section of previousSections) {
            if (section.kind !== 'static') continue;
            previousStaticSectionById.set(section.id, section);
            for (const option of section.options) previousOptions.set(option.id, option);
        }
    }
    const optionsByCategory = new Map<string, SelectionListOption[]>();
    const onTargetSubtitleByCategory = new Map<string, string>();
    const appendCommand = (command: Command) => {
        // Uncategorized commands share one untitled leading section rather than
        // borrowing another category's heading.
        const category = (contextFirst ? command.contextCategory : undefined) ?? command.category ?? '';
        let onTargetSubtitle: string | undefined;
        if (category && command.subtitle) {
            onTargetSubtitle = onTargetSubtitleByCategory.get(category);
            if (onTargetSubtitle === undefined) {
                onTargetSubtitle = t('commandPalette.onTarget', { target: category });
                onTargetSubtitleByCategory.set(category, onTargetSubtitle);
            }
        }
        const option = buildOption(command, previousOptions.get(buildCommandPaletteOptionId(command.id)), titleQuery, actions, onTargetSubtitle);
        const existing = optionsByCategory.get(category);
        if (existing) {
            existing.push(option);
            return;
        }
        optionsByCategory.set(category, [option]);
    };
    if (contextFirst) {
        for (const command of commands) if (command.contextCategory) appendCommand(command);
        for (const command of commands) if (!command.contextCategory) appendCommand(command);
    } else {
        for (const command of commands) appendCommand(command);
    }
    const sections: SelectionListSectionDescriptor[] = [];
    let allRetained = previousSections !== undefined && previousSections.length === optionsByCategory.size;
    let sectionIndex = 0;
    for (const [category, options] of optionsByCategory) {
        // Match the grouping key: admitting another category must not re-key
        // an existing category and remount its unchanged commands.
        const id = `commands:${category}`;
        const title = category || undefined;
        const previousSection = previousStaticSectionById.get(id);
        let section: SelectionListSectionDescriptor;
        if (
            previousSection
            && previousSection.title === title
            && previousSection.options.length === options.length
            && options.every((option, optionIndex) => option === previousSection.options[optionIndex])
        ) {
            section = previousSection;
        } else {
            section = {
                kind: 'static',
                id,
                ...(title ? { title } : {}),
                options,
            };
        }
        if (allRetained && previousSections![sectionIndex] !== section) allRetained = false;
        sections.push(section);
        sectionIndex += 1;
    }
    return allRetained && previousSections ? previousSections : sections;
}
