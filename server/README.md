# server

`index.mjs` exposes the OpenAI-shaped API and translates Logicc's SSE stream into
OpenAI chunks. `token.mjs` resolves a Clerk token, preferring a connected
extension tab and falling back to CDP (`cdp.mjs`).

Run through `../start.sh`; running `node index.mjs` directly requires
`UPSTREAM_PROXY` and a token source to already be in place.
