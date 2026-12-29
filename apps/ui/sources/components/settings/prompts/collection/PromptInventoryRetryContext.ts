import { createContext } from 'react';

/** Recovery for the Prompts layout's scoped inventory read. */
export const PromptInventoryRetryContext = createContext<(() => void) | undefined>(undefined);
