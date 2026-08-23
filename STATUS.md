# PAN 

### Current State and Notes

Pan works as a local server, but the authentication process is revised and
peer to peer / node-to-node functionality is not working. 

Need to reassess app and decide if the current layout of the application code
is overcomplicated or if it's just what is necessary.

Need to assess what is 'must have now' and what is 'could be revised later' 
type functionality.  We need PAN for rightthere.app and Hookify, so working
beats perfect.

---
2026-08-21: TODO: Review App completeness ETA:1h

Need to figure out what is actually done and not done so we can create a ToDo.
use opencode to review TODO.md and make it correctly reflect the TODO

---
2026-08-21: TODO: Graphify app ETA:20m

Run graphify on the app so we have a baseline

---
2026-08-21: TODO: Review and document agent auth procedure ETA:90m

Review the agent auth procedure and make sure it's documented clearly.

---
2026-08-21: TODO: Enxure actor module is in sync with node code ETA:60m

---

- [ ] Align node server configuration with the shipped config files.
  - [x] Decide whether the node server should use `identity_file` or the existing `jwt_config` shape.
  - [x] Update `src/config.json5` and `src/config.json5.example` to match the chosen contract.
  - [ ] Add validation so startup fails early on bad peer config.

- [ ] Implement the missing node network abstractions.
  - [x] Add `src/node/network/peerLink.js`.
  - [x] Add `src/node/network/links/wsPeerLink.js`.
  - [x] Add `src/node/network/links/localPeerLink.js`.
  - [ ] Add `src/node/network/linkManagers/wsLinkManager.js`.
  - [ ] Add `src/node/queues/packetQueue.js`.

This is interesting things.
