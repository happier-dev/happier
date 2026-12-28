import { expect, it } from 'vitest';

import { renderCommunityListingMarkdown } from './communityListingMarkdown';

it('renders a Windows-ended listing with its table and literal code', () => {
    const markdown = [
        '# Details', '', '| Name | Value |', '| --- | --- |', '| Example | **Enabled** |', '',
        '```txt', 'a < b', 'next', '```',
    ].join('\r\n');
    expect(renderCommunityListingMarkdown(markdown)).toBe([
        '<h3>Details</h3>', '<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>Example</td><td><strong>Enabled</strong></td></tr></tbody></table>', '<pre><code>a &lt; b\nnext</code></pre>',
    ].join('\n'));
});
