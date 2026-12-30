import * as React from 'react';

/**
 * The other pages where the value that counts can be changed, given by the page the row stands on. A page offers one
 * only to a person who may change something there; what it already read decides that.
 */
export type LeveledSettingPlaces = Readonly<{ openShared?: () => void; openTeam?: () => void; openPreset?: () => void }>;

export const LeveledSettingPlacesContext = React.createContext<LeveledSettingPlaces>({});
