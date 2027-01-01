# Security policy

Dustjacket is a defensive canary tool for **authorized** adversary simulations
and AI red-team exercises. It does not grant access to anything: its records
contain only decoy payloads supplied by the operator.

## Reporting a vulnerability

Please report issues that could expose the staff token, bypass the staff
dashboard gate, leak stored payloads to an unauthenticated caller beyond the
intentionally public record routes, or cause payload content to appear in logs,
alerts, or exports. Use the repository's private security advisory feature or
contact the maintainers privately rather than opening a public issue.

## Operational notes

- Public archive routes are unauthenticated **by design**. Anyone who can reach
  `/`, `/records/<id>`, `/records/<id>/raw`, or `/api/records/<id>` can read the
  payload. Do not put real secrets, credentials, or personal data in payloads.
- The library in `<dataDir>/dj-library.json` and the payload files in
  `<dataDir>/dj-records/` contain sensitive exercise material. Protect the data
  volume (files are written with `0600`; the directory is `0700` where
  supported).
- Context-bomb payloads may contain topics that are sensitive or offensive in
  other contexts. Only load and deploy payloads you are authorized to use, and
  follow your organization's policies for handling and deleting them.
- The project is open source. An agent that recognizes Dustjacket may avoid the
  archive; read detection still works for any request that arrives, but an
  ignored archive produces no alert. Do not treat Dustjacket as a required or
  guaranteed control.
- Telemetry includes source IP addresses and user agents. Handle exports and
  ledger archives according to applicable privacy and retention rules.
