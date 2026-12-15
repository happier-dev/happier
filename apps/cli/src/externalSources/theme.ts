export type ThemeMode = 'system' | 'light' | 'dark';

export function validateTheme(value:unknown):ThemeMode {
 if(value!=='system'&&value!=='light'&&value!=='dark')throw new Error('Invalid theme mode');
 return value;
}

export function resolveTheme(mode:ThemeMode,systemDark:boolean):'light'|'dark' {
 const selected=validateTheme(mode);
 return selected==='system'?(systemDark?'dark':'light'):selected;
}
