import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { DocumentTabStrip } from '@/components/ui/navigation/DocumentTabStrip';
import type { SessionTerminalMemberV1, SessionTerminalWorkspaceV1 } from '@happier-dev/protocol/terminal/workspace';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { useSessionTerminalTabMenu } from '@/components/sessions/terminal/strip/useSessionTerminalTabMenu';
import type { SessionTerminalTabDescriptor } from '@/components/sessions/terminal/presentation/describeSessionTerminal';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/components/ui/popover', async importOriginal => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const { SessionTerminalPageView } = await import('./SessionTerminalPage');
const { SessionTerminalWorkspaceView } = await import('@/components/sessions/terminal/strip/SessionTerminalWorkspaceView');

const tabs: readonly SessionTerminalTabDescriptor[] = [{ tabId: 'owned-elsewhere', title: 'Retained Shell', mark: { kind: 'shell' }, status: null,
    members: [{ terminalId: 'owned-elsewhere', title: 'Retained Shell', mark: { kind: 'shell' }, status: null, detail: null, place: null, url: null, borrowed: false }] }];
const workspace: SessionTerminalWorkspaceV1 = { v: 1, activeTabId: 'owned-elsewhere', showList: false,
    tabs: [{ id: 'owned-elsewhere', focusedTerminalId: 'owned-elsewhere', terminals: [{ id: 'owned-elsewhere', target: { kind: 'workspace_shell' } }], root: { kind: 'leaf', terminalId: 'owned-elsewhere' } }] };
const context = { agentId: null, agentName: null, agentAsking: false, agentTerminalHost: null,
    sessionMachineId: null, sessionMachineName: null, machineName: () => null };

describe('Terminal page renderer ownership', () => {
    afterEach(standardCleanup);
    it('opens the focused Shell’s full address from the phone terminal', async () => {
        const url = 'http://localhost:5173/a-path-longer-than-fifty-terminal-columns/with-another-segment';
        const withAddress = [{ ...tabs[0]!, members: [{ ...tabs[0]!.members[0]!, url }] }];
        const open = vi.fn();
        const screen = await renderScreen(<SessionTerminalPageView
            workspace={workspace} tabs={withAddress} context={context}
            onAction={() => {}} onOpenUrl={open} renderTerminal={() => null} testIdPrefix="phone-address" />);
        await act(async () => screen.pressByTestId('phone-address-live-open'));
        expect(open).toHaveBeenCalledWith(url, 'owned-elsewhere');
    });
    it.each(['phone', 'desktop'] as const)('keeps four visited Shell instances mounted across %s tab activation', async device => {
        const mounts = new Map<string, number>();
        const unmounts: string[] = [];
        function TerminalInstance(props: Readonly<{ id: string }>) {
            React.useEffect(() => {
                mounts.set(props.id, (mounts.get(props.id) ?? 0) + 1);
                return () => { unmounts.push(props.id); };
            }, [props.id]);
            return React.createElement('TerminalInstance', { id: props.id });
        }
        const members = Array.from({ length: 4 }, (_, index) => ({ id: `shell-${index}`, target: { kind: 'workspace_shell' as const } }));
        const allTabs = members.map(member => ({ id: member.id, focusedTerminalId: member.id, terminals: [member], root: { kind: 'leaf' as const, terminalId: member.id } }));
        const descriptors = members.map(member => ({ ...tabs[0]!, tabId: member.id,
            members: [{ ...tabs[0]!.members[0]!, terminalId: member.id }] }));
        const leaf = (member: SessionTerminalMemberV1) => <TerminalInstance key={member.id} id={member.id} />;
        const render = (activeTabId: string, openTabs = allTabs) => {
            const current: SessionTerminalWorkspaceV1 = { v: 1, tabs: openTabs, activeTabId, showList: false };
            return device === 'phone'
                ? <SessionTerminalPageView workspace={current} tabs={descriptors} context={context}
                    onAction={() => {}} renderTerminal={leaf} testIdPrefix="retained" />
                : <SessionTerminalWorkspaceView scopeId="retained-four" workspace={current} tabs={descriptors}
                    renderLeaf={leaf} minimumTerminalWidthPx={320} onFocusTerminal={() => {}} onResize={() => {}}
                    onActivateTab={() => {}} onCloseTab={() => {}} onNewShell={() => {}}
                    newMenuOpen={false} onNewMenuOpenChange={() => {}} newMenuItems={[]} onNewMenuSelect={() => {}} canSplit={false}
                    onSplit={() => {}} tabMenuItems={() => []} onTabMenuSelect={() => {}} paneMenuItems={[]} onPaneMenuSelect={() => {}}
                    onHide={() => {}} onOpenUrl={() => {}} testIdPrefix="retained" />;
        };
        const screen = await renderScreen(render('shell-0'));
        expect([...mounts]).toEqual([['shell-0', 1]]); // Unvisited Shells do not start hidden work.
        for (const member of members.slice(1)) await screen.update(render(member.id));
        expect(unmounts).toEqual([]);
        const before = [...mounts];
        for (const member of [...members, ...members].reverse()) await screen.update(render(member.id));
        expect([...mounts]).toEqual(before);
        expect(unmounts).toEqual([]);
        await screen.update(render('shell-0', allTabs.filter(tab => tab.id !== 'shell-2')));
        expect(unmounts).toEqual(['shell-2']);
        await screen.unmount();
    });
    it.each([
        ['phone', true], ['desktop', true], ['phone', false], ['desktop', false],
    ] as const)('keeps Shell discovery on %s with New Shell availability %s when another host owns the canvas', async (device, canOpenNewShell) => {
        const invoked: string[] = [];
        const leaf = () => React.createElement('OwnedTerminalLeaf');
        const screen = await renderScreen(device === 'phone'
            ? <SessionTerminalPageView workspace={workspace} tabs={tabs} context={context} renderTerminals={false}
                onAction={action => { invoked.push(action); }} renderTerminal={leaf} canOpenNewShell={canOpenNewShell} testIdPrefix="elsewhere" />
            : <SessionTerminalWorkspaceView scopeId="page-presentation" workspace={workspace} tabs={tabs}
                renderTerminals={false} canOpenNewShell={canOpenNewShell}
                renderLeaf={leaf} minimumTerminalWidthPx={320} onFocusTerminal={() => { invoked.push('focus'); }} onResize={() => {}}
                onActivateTab={() => { invoked.push('focus'); }} onCloseTab={() => {}} onNewShell={() => { invoked.push('new'); }}
                newMenuOpen={false} onNewMenuOpenChange={() => {}} newMenuItems={[]} onNewMenuSelect={() => {}} canSplit={false}
                onSplit={() => {}} tabMenuItems={() => []} onTabMenuSelect={() => {}} paneMenuItems={[]} onPaneMenuSelect={() => {}}
                onHide={() => {}} onOpenUrl={() => {}} testIdPrefix="elsewhere" />);
        expect(screen.root.findAll(node => (node.type as unknown) === 'OwnedTerminalLeaf')).toHaveLength(0);
        expect(screen.findByTestId('elsewhere-list-row-owned-elsewhere')).toBeDefined();
        await act(async () => screen.findByType(DocumentTabStrip).props.onActivate('owned-elsewhere'));
        expect(invoked).toEqual([device === 'phone' ? 'session.terminals.focus' : 'focus']);
        expect(Boolean(screen.findByTestId(device === 'phone' ? 'elsewhere-new-shell' : 'elsewhere-strip-new'))).toBe(canOpenNewShell);
    });
    it.each(['phone', 'desktop'] as const)('acts on the split half whose row opened the menu, not on the focused half (%s)', async device => {
        const half = (terminalId: string, title: string) => ({ ...tabs[0]!.members[0]!, terminalId, title });
        const splitTabs = [{ ...tabs[0]!, tabId: 'split', title: 'Server', members: [half('server', 'Server'), half('tests', 'Tests')] }];
        const split: SessionTerminalWorkspaceV1 = { v: 1, activeTabId: 'split', showList: false, tabs: [{ id: 'split', focusedTerminalId: 'tests',
            terminals: [{ id: 'server', target: { kind: 'workspace_shell' } }, { id: 'tests', target: { kind: 'workspace_shell' } }],
            root: { kind: 'split', id: 'halves', ratio: 0.5,
                first: { kind: 'leaf', terminalId: 'server' }, second: { kind: 'leaf', terminalId: 'tests' } } }] };
        const ran: Array<readonly [string, Readonly<Record<string, unknown>> | undefined]> = [];
        const run = (actionId: string, input?: Readonly<Record<string, unknown>>) => { ran.push([actionId, input]); };
        function Host({ current }: Readonly<{ current: SessionTerminalWorkspaceV1 }>) {
            const menu = useSessionTerminalTabMenu({ scopeId: 'row-menu', workspace: current, tabs: splitTabs, run });
            return device === 'phone'
                ? <SessionTerminalPageView workspace={current} tabs={splitTabs} context={context} renderTerminals={false} tabMenu={menu}
                    onAction={run} renderTerminal={() => null} testIdPrefix="rows" />
                : <SessionTerminalWorkspaceView scopeId="row-menu" workspace={current} tabs={splitTabs} renderTerminals={false}
                    renderLeaf={() => null} minimumTerminalWidthPx={320} onFocusTerminal={() => {}} onResize={() => {}}
                    onActivateTab={() => {}} onCloseTab={() => {}} onNewShell={() => {}}
                    newMenuOpen={false} onNewMenuOpenChange={() => {}} newMenuItems={[]} onNewMenuSelect={() => {}} canSplit={false}
                    onSplit={() => {}} tabMenuItems={menu.items} onTabMenuSelect={menu.select} paneMenuItems={[]} onPaneMenuSelect={() => {}}
                    onHide={() => {}} onOpenUrl={() => {}} testIdPrefix="rows" />;
        }
        const screen = await renderScreen(<Host current={split} />);
        const openRowMenu = (terminalId: string) => act(async () => {
            screen.findByTestId(`rows-list-row-${terminalId}`)?.props.onLongPress({ nativeEvent: {} });
        });
        const openMenu = () => screen.findAllByType(DropdownMenu).find(menu => menu.props.items.some((item: { id: string }) => item.id === 'restart'));

        await openRowMenu('server');
        expect(openMenu()?.props.items.find((item: { id: string }) => item.id === 'restart').subtitle).toContain('Server');
        await act(async () => openMenu()?.props.onSelect('restart'));
        await openRowMenu('server');
        await act(async () => openMenu()?.props.onSelect('close'));
        await openRowMenu('tests');
        await act(async () => openMenu()?.props.onSelect('close'));
        expect(ran).toEqual([
            ['session.terminals.restart', { terminalId: 'server' }],
            ['session.terminals.close', { terminalId: 'server' }],
            ['session.terminals.close', { terminalId: 'tests' }],
        ]);

        // The half of an open menu ends elsewhere: nothing may reach its neighbour.
        await openRowMenu('server');
        const select = openMenu()!.props.onSelect;
        await screen.update(<Host current={{ ...split, tabs: [{ ...split.tabs[0]!, terminals: [split.tabs[0]!.terminals[1]!],
            root: { kind: 'leaf', terminalId: 'tests' } }] }} />);
        expect(openMenu()).toBeUndefined();
        await act(async () => select('close'));
        expect(ran.filter(([, input]) => input?.terminalId === 'tests')).toHaveLength(1);
    });
    it.each(['phone', 'desktop'] as const)('says why a list of Shells stands in for the terminal when the host explains it (%s)', async device => {
        const note = 'These Shells are still running on devbox.';
        const leaf = () => React.createElement('OwnedTerminalLeaf');
        const screen = await renderScreen(device === 'phone'
            ? <SessionTerminalPageView workspace={workspace} tabs={tabs} context={context} renderTerminals={false} listNote={note}
                onAction={() => {}} renderTerminal={leaf} testIdPrefix="recovered" />
            : <SessionTerminalWorkspaceView scopeId="page-recovered" workspace={workspace} tabs={tabs} renderTerminals={false} listNote={note}
                renderLeaf={leaf} minimumTerminalWidthPx={320} onFocusTerminal={() => {}} onResize={() => {}}
                onActivateTab={() => {}} onCloseTab={() => {}} onNewShell={() => {}}
                newMenuOpen={false} onNewMenuOpenChange={() => {}} newMenuItems={[]} onNewMenuSelect={() => {}} canSplit={false}
                onSplit={() => {}} tabMenuItems={() => []} onTabMenuSelect={() => {}} paneMenuItems={[]} onPaneMenuSelect={() => {}}
                onHide={() => {}} onOpenUrl={() => {}} testIdPrefix="recovered" />);
        expect(screen.findByTestId('recovered-list-note')?.props.children).toBe(note);
        expect(screen.findByTestId('recovered-list-row-owned-elsewhere')).toBeDefined();
    });
});
