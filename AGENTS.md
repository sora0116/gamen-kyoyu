# AGENTS.md

## Project intent

This repository implements a focused browser screen-sharing service named
「画面共有」. Keep the product narrow:

- Secret URL rooms; no accounts or host role.
- Screen video only; no camera, microphone, chat, recording, or persistence.
- Up to 30 participants and 4 simultaneous screen shares.
- Every participant may publish one screen.
- A room expires five minutes after the last participant disconnects.

Do not add adjacent meeting features unless the product requirements explicitly
change.

## Architecture

This is an npm workspace using Node.js 24 and TypeScript.

- `apps/web`: React and Vite browser client.
- `apps/server`: Express API, WebSocket signaling, and mediasoup SFU.
- `packages/shared`: limits, wire events, and types shared by both applications.
- `infra`: Nginx gateway and coturn configuration.
- `docker-compose.yml`: single-host production deployment.

Room metadata, participants, and mediasoup routers are held in server memory.
Restarting the server intentionally invalidates all rooms. Do not imply durable
rooms without adding an explicit persistence and recovery design.

## Media and signaling invariants

- The server owns one mediasoup Router per active room and one mediasoup Worker
  for the process.
- Peers use separate send and receive WebRTC transports.
- Screen producers are VP8 video with three simulcast layers.
- Thumbnail consumers use the lowest spatial layer; the focused share uses the
  highest layer.
- Consumers start paused and are resumed only after the client creates its
  local consumer.
- Closing a peer must close its producers, consumers, and transports and emit
  the corresponding `share.stopped` and `participant.left` events.
- Screen-share limits must be enforced on the server, not only in the UI.
- Keep WebSocket messages as request/response pairs with `requestId`; async room
  changes remain server events.
- Add or change wire messages in `packages/shared` first, then update both
  server and client.

The browser sends three simulcast encodings. Changes to encoding count must be
coordinated with the server's accepted spatial layer range.

## Security and room access

- Room tokens are 24 random bytes encoded as base64url (32 URL-safe
  characters). Never replace them with short or sequential IDs.
- Never log room tokens deliberately. Nginx access logs currently include
  request paths, so treat logs as sensitive.
- Production WebSocket upgrades require exact `Origin === PUBLIC_ORIGIN`.
  `PUBLIC_ORIGIN` must therefore match the URL users actually open, including
  scheme and host. Origin mismatch appears at Nginx as an upstream 502 because
  the server destroys the upgrade socket.
- Keep `Referrer-Policy: no-referrer`, request size limits, room creation rate
  limiting, display-name validation, and secure TURN credentials.
- TURN credentials are time-limited coturn REST credentials derived from
  `TURN_SECRET`. Never expose the secret to the browser.
- `.env` and `certs/*.pem` are secrets or machine-specific files and must not be
  committed.

## Deployment constraints

The supported production shape is one Linux host running Docker Compose:

- Nginx terminates HTTPS and proxies `/api`, `/ws`, and the static web app.
- mediasoup publishes TCP/UDP `20000-20100`.
- coturn publishes TCP/UDP `3478`, TCP `5349`, and UDP `49160-49200`.
- `MEDIASOUP_ANNOUNCED_IP` and `TURN_EXTERNAL_IP` must be reachable by clients.
- The TLS certificate SAN must include the hostname in `PUBLIC_ORIGIN`.
- coturn starts as root only to copy mounted TLS files, then runs the server as
  `nobody:nogroup`.

Nginx resolves `web` and `server` at startup. Recreating either upstream
container may change its Docker IP. After replacing `web` or `server`, recreate
the gateway as well:

```bash
docker compose up -d --force-recreate gateway
```

When selecting mediasoup ports, avoid the host's ephemeral port range. The
current `20000-20100` default was chosen for that reason.

## UI direction

- The product title is always 「画面共有」.
- Follow the Digital Agency Design System as the visual reference:
  <https://design.digital.go.jp/dads/>
- Prefer white surfaces, neutral borders and text, blue primary actions, clear
  focus rings, readable 16px-or-larger body text, and restrained decoration.
- Keep copy functional and concise. Do not add slogans, marketing copy, English
  eyebrow labels, feature strips, or decorative explanations.
- The home page is centered on the title and the room creation action.
- Preserve keyboard-visible focus, semantic labels, alert/status roles, and
  reduced-motion behavior.
- Share controls auto-hide after 1.8 seconds of inactivity or when the pointer
  leaves the tile, in both normal and fullscreen modes. Pointer, tap, or
  keyboard activity reveals them.
- Fullscreen applies to an individual share tile via the browser Fullscreen
  API. Keep state synchronized with `fullscreenchange` so Esc works correctly.
- A room has at most one shared pointer. Only participants who are not currently
  sharing may place or drag it on another participant's share.
- Pointer coordinates are normalized to the visible video content, excluding
  `object-fit: contain` letterboxing. Preserve this mapping across grid, focused,
  fullscreen, and publisher-preview layouts.
- Pointer updates are limited to 20 per second by the server, expire after five
  seconds, and are cleared when the target share or operator disappears.
- Publishers see pointers in a separate local preview window. The pointer is
  not drawn onto the operating system's captured screen.

## Verification

For code changes, run:

```bash
npm run typecheck
npm test
npm run build
```

For deployment or WebRTC changes, also verify:

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 gateway server turn
```

Minimum integration path:

1. Create a room through `POST /api/rooms`.
2. Connect through the public WSS gateway using `Origin: PUBLIC_ORIGIN`.
3. Join the room.
4. Create a receive transport.
5. Confirm two ICE candidates and one TURN server entry are returned.
6. Test real screen publish/consume from two separate browser sessions.

Image builds and API health are insufficient for media changes. Browser WebRTC
must also be tested because NAT, firewall, certificate, and Origin failures do
not appear during TypeScript or unit tests.

## Current machine

The current deployment uses:

- Public URL: `https://koumori.matlab.nitech.ac.jp`
- Public IP: `133.68.15.55`
- Self-signed TLS certificate in `certs/`

The certificate must be trusted by each client browser or OS. These values are
machine-specific; keep reusable defaults in `.env.example`, not in source code.
