/**
 * The HTML form of a mail with one action button. Tables and inline styles only, because mail programs
 * ignore most other CSS. Many of them also block pictures until the reader allows them, so the logo has
 * the company name as its alt text and nothing important is inside a picture.
 */
export interface ActionMail {
  company: string;
  /** Public address of the logo (light, for a dark header). Without it the company name is written. */
  logoUrl?: string;
  title: string;
  greeting: string;
  message: string;
  buttonLabel: string;
  link: string;
  note: string;
}

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const FONT = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";

export function actionMailHtml(mail: ActionMail): string {
  const m = Object.fromEntries(
    Object.entries(mail).map(([k, v]) => [k, escape(v ?? '')]),
  ) as Record<keyof ActionMail, string>;
  const head = mail.logoUrl
    ? `<img src="${m.logoUrl}" alt="${m.company}" width="220" style="display:block;margin:0 auto;border:0;width:220px;max-width:80%;height:auto;color:#c2fdf0;font-size:22px;font-weight:700;">`
    : `<span style="color:#c2fdf0;font-size:22px;font-weight:700;">${m.company}</span>`;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${m.title}</title></head>
<body style="margin:0;padding:0;background:#f3f5f7;${FONT}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f7;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e1e7e9;">
<tr><td align="center" bgcolor="#063b39" style="background:#063b39;padding:28px 24px;${FONT}">${head}</td></tr>
<tr><td style="background:#00dfc2;height:4px;line-height:4px;font-size:0;">&nbsp;</td></tr>
<tr><td style="padding:36px 32px 8px;${FONT}color:#14262b;">
<h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;">${m.title}</h1>
<p style="margin:0 0 12px;font-size:16px;line-height:1.6;">${m.greeting}</p>
<p style="margin:0;font-size:16px;line-height:1.6;">${m.message}</p>
</td></tr>
<tr><td align="center" style="padding:28px 32px;">
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="#063b39" style="background:#063b39;border-radius:12px;">
<a href="${m.link}" style="display:inline-block;padding:16px 40px;${FONT}font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;">${m.buttonLabel}</a>
</td></tr></table>
</td></tr>
<tr><td style="padding:0 32px 32px;${FONT}color:#5b6b70;font-size:14px;line-height:1.6;">
<p style="margin:0 0 16px;">${m.note}</p>
<p style="margin:0;border-top:1px solid #e1e7e9;padding-top:16px;font-size:12px;">Button not working? Copy this link into your browser:<br><a href="${m.link}" style="color:#0f625e;word-break:break-all;">${m.link}</a></p>
</td></tr>
</table>
<p style="margin:20px 0 0;${FONT}font-size:12px;color:#8a979b;">${m.company} CRM &middot; This is an automatic email.</p>
</td></tr>
</table>
</body>
</html>
`;
}
