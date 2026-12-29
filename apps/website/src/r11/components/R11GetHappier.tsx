import type React from 'react';
import { ALPHA_MODE } from '../engines/alpha-shim.js';

/** The one button that gets a visitor Happier: Join 0.3 Alpha until the alpha is out, then the desktop app. The install
 *  command lives on /download only. `waitlist` names where the waitlist was opened from. */
export function R11GetHappier({ waitlist }: { waitlist: string }): React.ReactElement {
    return ALPHA_MODE ? (
        <button type="button" className="btn btn--solid" data-open-waitlist={waitlist}>
            Join 0.3 Alpha
        </button>
    ) : (
        <a className="btn btn--solid" href="/download">
            Get the desktop app
        </a>
    );
}
