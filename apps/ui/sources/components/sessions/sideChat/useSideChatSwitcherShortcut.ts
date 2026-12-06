import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';

export function useSideChatSwitcherShortcut(toggleSwitcher?: () => void): void {
    useKeyboardShortcutHandlers(toggleSwitcher ? { 'sideChat.switcher.open': toggleSwitcher } : {});
}
