# App Connect v2 ("DashConnect") — dapp-side protocol code

The request codec, response crypto, answer poller and grant verifier for signing in with a mobile
Dash wallet through `dashpay://connect`. `connect.ts` is this app's own glue: it builds the request,
reads answers through `dash-platform-sdk` and turns a verified answer into one signing key.

- Protocol: platform-auth `docs/APP_CONNECT_PROFILE.md`, carried as a DIP (`dashpay/dips#181`).
- Source of the modules: `platform-auth` `src/app-connect/` (PastaPastaPasta), copied from the
  vendored copy in Dash Sites (`packages/core/src/vendor/app-connect/`, commit `31789a80`).
- The wallet side is dashpay/dash-wallet (Android) and dashwallet-ios.
- `vectors.json` is the published interoperability fixture. `vectors.test.ts` reproduces it, checks
  the URI parses back to the same request, and opens the response with an independent AES-GCM.

## Local changes

The modules are otherwise identical to the vendored source, so a protocol fix can be copied again
with these adjustments:

- Imports use `@noble/curves` / `@noble/hashes` v1 (this app has no `@noble/secp256k1`), and local
  modules are imported without a `.js` suffix.
- `group.ts`, `session.ts` and `errors.ts` are not copied: this app asks for one `singleContract`
  key and signs one document at a time, so there is no key ring to select from or split.
- `verify.ts`: `dash-platform-sdk` cannot read a key's remaining budget, so `connectPort` reports
  none and the verifier no longer rejects a key whose remaining budget is unknown. A spent key
  fails its first write instead. Every other check (bounds, purpose, level, expiry) is unchanged.
