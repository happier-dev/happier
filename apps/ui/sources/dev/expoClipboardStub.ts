// Vitest/node stub for `expo-clipboard`: the platform clipboard boundary, one string held in memory.

let clipboardText = '';

export async function setStringAsync(text: string): Promise<void> {
    clipboardText = text;
}

export async function getStringAsync(): Promise<string> {
    return clipboardText;
}
