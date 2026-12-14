# ADR 0037: Remembered devices and QR setup for two-step sign-in

- Status: Accepted
- Date: 2026-12-14
- Amends: ADR 0017 (two-step sign-in), ADR 0031 (retention)

## Context

Everyone who can see pay or bank data must use two-step sign-in. Asking for
a code at every sign-in on the same office computer quickly becomes
annoying, and people who are annoyed look for ways around security. Setting
up the authenticator was also slower than it needs to be: the app showed a
link (useful only on the same phone) and a 32-character key to type.

## Decision

1. **QR code at setup.** The setup step shows the `otpauth://` link as a QR
   code, drawn in the browser as SVG with `uqr` 0.1.3 (MIT, no
   dependencies, pinned). The secret never goes to an image service or any
   other network address. The link and the typed key stay as alternatives
   for a phone that can't scan its own screen.
2. **Remember this device for 30 days.** After a correct code (at setup, at
   sign-in, or with a recovery code), a ticked-by-default checkbox asks the
   server to remember this browser. The checkbox says to untick it on a
   shared computer.
   - The browser keeps a random 32-byte token in the HttpOnly,
     `SameSite=Strict` cookie `zampayroll_device`, sent only to `/api/auth`.
     `app.mfa_remembered_devices` stores its SHA-256 digest, a plain
     browser and system name from a fixed list (such as "Firefox on
     Windows", never the raw user agent), and timestamps.
   - `app.remember_mfa_device` only works within 10 minutes of a passed
     second step in the same session, so a stolen session cookie cannot be
     turned into a month-long bypass later. Each person keeps at most ten;
     the oldest are forgotten.
   - At sign-in, after a correct password, `app.use_remembered_mfa_device`
     marks the session as having passed two-step if the token belongs to
     the same person and the device is still usable. **The password is
     always required.** A token from another person's device does nothing.
3. **When a device stops counting.** It expires after 30 days. It is also
   unusable, with no extra writes, once it is older than the last password
   change or the authenticator's setup, so a password reset, a password
   change and the operator's two-step reset (ADR 0030) all end every
   remembered device. People can list their remembered devices and forget
   them all under **Password and sign-in**.
4. **Audit and retention.** `authentication.mfa-device-remembered`,
   `authentication.mfa-remembered-device-used` and
   `authentication.mfa-devices-forgotten` are appended by the functions.
   `app.apply_retention()` deletes devices 30 days after they expire or are
   forgotten, like revoked sessions.
5. **Access.** The runtime role has no privileges on the table and reaches
   it only through the four security-definer functions; PUBLIC has none.

## Consequences

- A person on their own computer enters a code about once a month instead
  of at every sign-in. Someone with the password but not the device, or
  with a device but not the password, still can't get in.
- On a shared computer, the person must untick the box; the next person
  still needs their own password, and the device token only ever counts for
  the account that created it.
- Losing a laptop with a remembered device: change the password, or use
  **Forget all devices**; either ends the device at once.
