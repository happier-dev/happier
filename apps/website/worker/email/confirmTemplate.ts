import { escapeHtml, renderEmail } from './layout.ts';

export function confirmTemplate({ origin, email, confirmUrl }: { origin: string; email: string; confirmUrl: string }) {
    const subject = 'Confirm your email for Happier 0.3 Alpha';
    const address = escapeHtml(email);
    const link = escapeHtml(confirmUrl);
    return {
        subject,
        ...renderEmail({
            origin,
            subject,
            preheader: `Confirm ${email} to get Happier 0.3 Alpha emails.`,
            html: `<h1>Confirm your email.<br><span class="dim">Then you’re on the list.</span></h1>
<p>We’ll send Happier 0.3 Alpha emails to <strong>${address}</strong>.</p>
<a class="button" href="${link}">Confirm email</a>
<p class="note">This link works for 7 days. If the button doesn’t open, paste it into your browser:<br><a href="${link}" style="font-size:12.5px;line-height:19px;text-decoration:none;word-break:break-all">${link}</a></p>
<hr style="margin:28px 0 20px">
<p class="note" style="margin:0">Didn’t ask for this? Ignore this email and you won’t hear from us.</p>`,
            text: `Confirm your email for Happier 0.3 Alpha.

We’ll send Happier 0.3 Alpha emails to ${email}. Open this link and press Confirm email. The link works for 7 days:

${confirmUrl}

Didn’t ask for this? Ignore this email and you won’t hear from us.`,
        }),
    };
}
