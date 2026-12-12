import { createUnistylesMock } from './testkit/mocks/unistyles';

// Node composition has no React Native stylesheet compiler or theme boot.
export const { StyleSheet, UnistylesRuntime, ScopedTheme, useUnistyles } = await createUnistylesMock();
