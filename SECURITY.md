# Security Policy

handmux exposes a **real, writable tmux session** — and optionally a public tunnel to it — so its
security matters. Thanks for helping keep it safe.

## Reporting a vulnerability

**Please report security issues privately. Do not open a public issue or PR.**

Use GitHub's private vulnerability reporting:
[**Report a vulnerability**](https://github.com/handmux/handmux/security/advisories/new).

Include a description, reproduction steps, and the impact. We'll acknowledge within a few days and keep
you posted on a fix. Please give us reasonable time to release a fix before any public disclosure.

When you write up a report, **redact your access token, tunnel URL, and any VAPID/iFlytek keys.**

## Supported versions

handmux is pre-1.0; only the latest released version receives security fixes.

## Security model (what to expect)

- **Protect the token and your authorized browsers.** The startup QR code contains the address only.
  Enter the token separately. New installations also enable trusted-device and address checks.
  Check your settings on upgraded installations. If device protection is off, anyone with the token
  and access to the service can control your terminal.
- **Approve only requests you recognize.** Check the browser and address before approving. Revoke lost
  devices and replace exposed tokens using `handmux setup`. Save and restart to apply the change.
  Restarting alone does not rotate a saved token.
  See the [authorization guide](https://handmux.com/docs#cmd-auth).
- **Use a trusted network.** Local HTTP does not encrypt traffic. For remote access use HTTPS and
  choose your tunnel or reverse proxy carefully. A public URL makes the service reachable remotely.
- **Authorized access includes writes.** The terminal can run commands with your user permissions.
  File edits can change the working tree, and a confirmed Git fetch can update remote-tracking refs.

## Out of scope

- Attacks that require already knowing the access token.
- Running handmux bound to a public interface **without** a tunnel/proxy and **without** a token — that's
  a misconfiguration, not a vulnerability.
- Third-party tunnel providers (Cloudflare) and their infrastructure.
