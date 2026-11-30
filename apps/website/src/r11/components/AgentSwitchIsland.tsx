import { useEffect, useRef } from 'react';
import { switchHTML, mountSwitch } from '../data/agents.js';

/**
 * The Agents page's "one thread, any agent" demo (#switch-agent), reused where another page makes the same case
 * (the comparison pages). Markup and behaviour stay owned by `switchHTML`/`mountSwitch` in data/agents.js; its styles
 * live in /r11/styles/features/agents.css, which the host page links. The host's R11AgentsIsland repaints its marks
 * when the theme changes.
 */
export function AgentSwitchIsland() {
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (ref.current) mountSwitch(ref.current);
    }, []);

    return <div ref={ref} dangerouslySetInnerHTML={{ __html: switchHTML() }} />;
}
