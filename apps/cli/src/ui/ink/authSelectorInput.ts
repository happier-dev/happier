import type { CliHomeCertificateMethod } from '@/auth/cliHomeCertificateSignIn';

export type AuthMethod = 'mobile' | 'web' | CliHomeCertificateMethod;

type AuthSelectorKey = Readonly<{
    upArrow?: boolean;
    downArrow?: boolean;
    return?: boolean;
    escape?: boolean;
    ctrl?: boolean;
}>;

export function resolveAuthSelectorInput(
    input: string,
    key: AuthSelectorKey,
    selectedIndex: number,
    methods: readonly AuthMethod[] = ['mobile', 'web'],
): Readonly<{ selectedIndex: number; selectedMethod?: AuthMethod; cancelled?: boolean }> {
    if (key.escape || (key.ctrl && input === 'c')) return { selectedIndex, cancelled: true };
    const shortcut = /^[1-9]$/u.test(input) ? Number(input) - 1 : -1;
    const shortcutMethod = methods[shortcut];
    if (shortcutMethod) return { selectedIndex: shortcut, selectedMethod: shortcutMethod };
    if (key.upArrow) return { selectedIndex: Math.max(0, selectedIndex - 1) };
    if (key.downArrow) return { selectedIndex: Math.min(methods.length - 1, selectedIndex + 1) };
    const selectedMethod = key.return ? methods[selectedIndex] : undefined;
    return selectedMethod ? { selectedIndex, selectedMethod } : { selectedIndex };
}
