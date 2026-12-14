# Workspace redesign — September 2026

The editable [Canva login concept](https://www.canva.com/d/CCoad3gJ3QUt2kU)
was created by importing the original responsive [HTML design](../archive/design/login-concept.html).
The production login is implemented with semantic React forms in `AuthScreen.tsx`;
it does not embed an image of a form or depend on Canva at runtime.

**Sign-in, 14 December 2026.** At the owner's request ("minimal, glass, not
overwhelming") every signed-out screen is now one frosted card over the
sign-in photos (`ui/AuthLayout.tsx`, `ui/auth.css`). The card holds only the
ZamPayroll logo and theme switch, the task, a line of what every month
covers (PAYE, NAPSA, NHIMA, payslips) and the Telos attribution. The dark
green brand panel, its tagline and its pay-day steps are gone, and so are
the sign-in lead sentence and the email placeholder. The card keeps 86% of
the page colour (84% in dark), so its text passes 4.5:1 over any photo
(`ui/tokens.test.ts`); the tint over the photo is flat, not a gradient. The
card turns solid when the device can't blur or asks for less transparency
or more contrast.

Reference study:

- [Modern Fintech Login UI — Khambra Creatives](https://dribbble.com/shots/26308228-Modern-Fintech-Login-UI-Clean-Secure-Design): split composition, isolated sign-in form and discoverable account creation.
- [Smart Payroll Dashboard — Produx Design Studio](https://dribbble.com/shots/25244763-Smart-Payroll-Dashboard-Design): payroll status hierarchy and readable financial records.

The implementation uses ink navy, warm white and a restrained copper accent.
The references informed hierarchy and layout; their artwork, names, sample
financial data and identity providers are not included in the application.

The new design includes self-service workspace creation, optional invitation
activation, password visibility, browser autofill, profile editing, a persistent
light/dark preference, company setup based on saved records, grouped navigation,
role-aware page access, and consistent tables/forms for desktop and mobile.
Existing authenticated session, CSRF and company authorization contracts remain
authoritative.

ZamPayroll is made by Telos Technologies. All product and maker names, the logo
and the accent colour come from [`brand.config.json`](../../brand.config.json); the
attribution "ZamPayroll, by Telos Technologies" appears only on sign-in, the app
footer and About. The earlier [Wamz Technologies identity](../archive/design/wamz-identity.md) is
kept as a historical record only. See the [UI redesign brief](../archive/ui-redesign.md).

## CDN photography

_Reinstated 29 November 2026 at the product owner's request (first added
9 September 2026, briefly removed in the UI redesign)._

Decorative photographs from `images.unsplash.com` appear where a person is
getting oriented, never inside payroll work:

| Placement                   | Photos (configured in `brand.config.json`)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signed-out screens          | Slideshow: [two colleagues at a laptop](https://images.unsplash.com/photo-1531482615713-2afd69097998?auto=format&w=960&q=70), [a boardroom meeting](https://images.unsplash.com/photo-1573165231977-3f0e27806045?auto=format&w=960&q=70), [a hand signing a document](https://images.unsplash.com/photo-1450101499163-c8848c66ca85?auto=format&w=960&q=70), [colleagues by a window](https://images.unsplash.com/photo-1573497491208-6b1acb260507?auto=format&w=960&q=70) |
| Get set up                  | [Open-plan office](https://images.unsplash.com/photo-1497366811353-6870744d04b2?auto=format&w=960&q=70)                                                                                                                                                                                                                                                                                                                                                                   |
| Settings → About ZamPayroll | [Office corridor](https://images.unsplash.com/photo-1497366754035-f200968a6e72?auto=format&w=960&q=70)                                                                                                                                                                                                                                                                                                                                                                    |

They are stock photographs, not ZamPayroll customers, and make no claim about a
Zambian workplace. Photos showing foreign tax forms or other companies' logos
were rejected. Payroll runs, people records, reports and settings forms stay
photo-free: those screens are for work, and every byte there should be data.

**Motion.** On the signed-out screens (`ui/PhotoSlideshow.tsx`) each photo shows
for 7 seconds while it drifts slowly (a 14-second zoom and pan, alternating
direction), then the next fades in over it in 1.2 seconds. On Get set up and
About (`ui/Photo.tsx`) the photo fades in and settles once, finishing within
5 seconds, so nothing keeps moving beside the work. Only opacity and transform
animate. People who ask their device for less motion see one still photo, and
the slideshow rests while the tab is in the background.

**Known accessibility exception (WCAG 2.2.2 Pause, Stop, Hide).** The sign-in
slideshow changes on its own and has no pause control. That fails 2.2.2, a
Level A criterion and so part of WCAG 2.2 AA. The product owner chose this on
29 November 2026 after the failure was explained, preferring photos without a
timer or pause button. Mitigations: reduced motion stops it; only decorative
photos change, never text or controls; changes are slow crossfades with no
flashing. To restore conformance, add a pause control (a small corner button
was built and reviewed) or show one photo per visit instead.

**Swapping or switching off.** `imagery` in `brand.config.json` holds the CDN
origin, an on/off switch and a list of Unsplash photo ids per placement (one
photo is enough; several make a slideshow on sign-in). A different CDN origin
must also be added to `img-src` in `apps/web/docker/default.conf`; a unit test
fails if the two disagree.

**Weak mobile data.** Each photo is cropped on the CDN to the frame it fills
(a portrait crop of at most 720px on phones and other portrait screens, a
landscape crop of at most 1200px on wide screens, behind the card), with
responsive widths and modern formats, so a phone downloads roughly 20 to
40 KB per photo. The
first photo loads lazily at low priority, so it never delays the sign-in form;
each further photo downloads only while the one before it is showing, so
someone who signs in quickly pays for one or two. Photos are skipped entirely
when the device has Save-Data on. Frames reserve their size, so nothing
shifts; if the CDN is slow, blocked or down, the photo frame hides and the
brand green shows behind the card.

**Privacy and security.** URLs contain only fixed photo ids and size
parameters, never company or employee data. Requests send no referrer and no
cookies (anonymous CORS). Nginx allows this one extra image origin; scripts,
styles, fonts and connections stay restricted to the application.

**Licence.** The [Unsplash License](https://unsplash.com/license), re-checked
29 November 2026, allows free commercial use without attribution. It forbids
selling unaltered copies and compiling photos into a competing image service;
neither applies.

**Tests.** `tests/e2e/external-requests.spec.ts` checks that sign-in contacts
no origin other than the image CDN, only for images, with no referrer, and
fetches phone-sized crops one at a time; that the photos change on their own
and hold still under reduced motion; that the form stays usable when the CDN
fails; and that Save-Data skips photos. Set `E2E_LIVE_CDN=1` to add a check
against the real CDN; CI uses the offline paths so CDN availability never
blocks a payroll release.
