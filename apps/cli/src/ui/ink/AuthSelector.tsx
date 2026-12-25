import React, { useState } from 'react';
import { Text, useInput, Box } from 'ink';
import { ACCENT_HEX } from '@happier-dev/cli-common/output';
import type { CliHomeCertificateMethod } from '@/auth/cliHomeCertificateSignIn';
import { resolveAuthSelectorInput, type AuthMethod } from './authSelectorInput';

export type { AuthMethod } from './authSelectorInput';

interface AuthSelectorProps {
    onSelect: (method: AuthMethod) => void;
    onCancel: () => void;
    certificateMethods: readonly CliHomeCertificateMethod[];
}

const AUTH_OPTIONS: ReadonlyArray<Readonly<{
    method: AuthMethod;
    label: string;
    description: string;
}>> = [
    {
        method: 'mobile',
        label: 'Mobile app (recommended)',
        description: 'Scan a QR code with Happier on your phone.',
    },
    {
        method: 'web',
        label: 'Web browser',
        description: 'Open one copyable link in any browser.',
    },
    { method: 'certificate', label: 'Client certificate', description: 'Sign in with the certificate approved for this Home.' },
    { method: 'certificate-enroll', label: 'Client certificate and recovery key', description: 'Set up an encrypted account. If you already have one, you’ll see how to get back in.' },
];

export const AuthSelector: React.FC<AuthSelectorProps> = ({ onSelect, onCancel, certificateMethods }) => {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const options = AUTH_OPTIONS.filter(({ method }) => method === 'web' || method === 'mobile' || certificateMethods.includes(method));
    
    useInput((input, key) => {
        const action = resolveAuthSelectorInput(input, key, selectedIndex, options.map(({ method }) => method));
        setSelectedIndex(action.selectedIndex);
        if (action.cancelled) onCancel();
        else if (action.selectedMethod) onSelect(action.selectedMethod);
    });

    return (
        <Box flexDirection="column" paddingY={1}>
            <Box marginBottom={1}>
                <Text bold>Connect this computer</Text>
            </Box>
            <Box marginBottom={1}>
                <Text>Choose where to finish signing in. Use the same Happier account as your other devices.</Text>
            </Box>

            <Box flexDirection="column">
                {options.map((option, index) => {
                    const isSelected = selectedIndex === index;
                    
                    return (
                        <Box key={option.method} marginBottom={index === options.length - 1 ? 0 : 1} flexDirection="column">
                            <Text color={isSelected ? ACCENT_HEX : undefined} bold={isSelected}>
                                {isSelected ? '› ' : '  '}{index + 1}. {option.label}
                            </Text>
                            <Text dimColor>     {option.description}</Text>
                        </Box>
                    );
                })}
            </Box>

            <Box marginTop={1}>
                <Text dimColor>Use ↑/↓ or 1–{options.length}, then Enter. Esc cancels.</Text>
            </Box>
        </Box>
    );
};
