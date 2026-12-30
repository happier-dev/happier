import * as React from 'react';
import { create } from 'zustand';

import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';

/**
 * The chat whose hand over is open. Its page stands in the chat's own place, and it is opened from the message field and
 * from Work, which on a phone is another screen of the same Session, so the choice stands beside both.
 */
const useOpenHandOver = create<Readonly<{ key: string | null }>>(() => ({ key: null }));

export function openHandOver(address: SessionAddress): void {
    useOpenHandOver.setState({ key: sessionAddressKey(address) });
}

export function closeHandOver(address: SessionAddress): void {
    useOpenHandOver.setState(current => current.key === sessionAddressKey(address) ? { key: null } : current);
}

export function useHandOverOpen(address: SessionAddress): boolean {
    const key = sessionAddressKey(address);
    return useOpenHandOver(state => state.key === key);
}

/** For the screen that shows the page: leaving the chat closes its hand over. */
export function useHandOverPageOpen(address: SessionAddress): boolean {
    const { serverId, sessionId } = address;
    React.useEffect(() => () => closeHandOver({ serverId, sessionId }), [serverId, sessionId]);
    return useHandOverOpen(address);
}
