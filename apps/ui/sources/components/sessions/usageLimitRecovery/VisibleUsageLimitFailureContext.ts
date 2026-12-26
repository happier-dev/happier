import { createContext } from 'react';

/** The failure covered by the visible Session card, scoped to this presentation. */
export const VisibleUsageLimitFailureContext = createContext<string | null>(null);
