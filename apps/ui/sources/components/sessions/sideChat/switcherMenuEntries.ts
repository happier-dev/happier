import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';

type SwitcherMenuEntry = DropdownMenuItem & Readonly<{
    address: SessionAddress;
    record?: CurrentUiContextRecordRef;
}>;

type Section = Readonly<{
    name: 'record' | 'active' | 'recent';
    category: string;
    addresses: readonly SessionAddress[];
    titles: readonly string[];
    record?: CurrentUiContextRecordRef;
}>;

export function projectSwitcherMenuEntries(
    sections: readonly Section[],
    previous?: ReadonlyMap<string, SwitcherMenuEntry>,
): ReadonlyMap<string, SwitcherMenuEntry> {
    const entries = new Map<string, SwitcherMenuEntry>();
    for (const { name, category, addresses, record, titles } of sections) {
        addresses.forEach((address, index) => {
            const id = `${name}:${sessionAddressKey(address)}`;
            const title = titles[index]!;
            const retained = previous?.get(id);
            if (retained && retained.title === title && retained.category === category
                && retained.record?.kind === record?.kind && retained.record?.id === record?.id) {
                entries.set(id, retained);
                return;
            }
            entries.set(id, {
                id, title, category, testID: `side-chat-switcher-${name}-${address.sessionId}`,
                address: { serverId: address.serverId, sessionId: address.sessionId }, record,
            });
        });
    }
    return entries;
}
