# PAN

We need PAN for rightthere.app and Hookify, so working beats perfect.

The design for 1.0 is in `docs/` and in the PAN design guide. A single node works for
connecting, joining, and group and direct messages. So do several nodes that are
connected to each other. Group and direct messages cross any number of nodes.

**Phases:** 1 foundations · 2 handshake · 3 actor features · 4 routing · 5 whole-system · 6 cleanup · 7 packaging · 8 release candidate.
`size:` is s, m or l, and is a rough guess.

Some items need items in the other repos. Use the shared `pstatus.conf` so that pstatus can see them.

---
2026-12-26 DONE: Settle the remaining 1.0 specs into docs/ id:SPEC-PACKET phase:1 type:docs size:s done:2026-12-26

Bring `docs/packet_structure.md` in line with the other specs.

- [x] Add the packet types, flags and sealed size limit from `UTIL-CONST`
- [x] `Spread` stays in the packet, and 1.0 nodes ignore it
- [x] Describe the JSON format the code uses: framed JSON header, then raw payload bytes, with `type` and `msg_id`
- [x] A node ID is derived from the node's URN

---
2026-12-26 DONE: Write docs/Handshake.md id:SPEC-HANDSHAKE phase:1 type:docs size:m done:2026-12-26

The design guide describes the handshake in prose. The spec needs exact messages and claims.

- [x] Helo: the caller's nonce
- [x] Node attestation: purpose, caller's nonce, node's nonce, URN, node ID, certificate fingerprint, optional hostnames
- [x] Auth token: purpose, node's nonce, node's URN, and optional supporting vouches
- [x] No `exp`, and `nbf` set to null: nodes may have no correct clock, and Vouchsafe rejects a token from a clock 2 seconds ahead
- [x] Which certificate hash is the fingerprint
- [x] Node to node: the same steps, routing protocols each side supports, and each side checked against the approved peers

---
2026-12-26 DONE: Write docs/ControlMessages.md id:SPEC-CONTROL phase:1 type:docs size:s done:2026-12-26

Every message between an actor and its node, with its fields and replies.

- [x] join, leave, disconnect, error
- [x] Undeliverable: message ID and reason
- [x] A join replaces the actor's message types for that group
- [x] `ping` is a PAN-level check and does not depend on the transport

---
2026-12-26 DONE: Define the byte layout of routing messages and notices id:SPEC-WIRE phase:1 needs:SPEC-PACKET type:docs size:s done:2026-12-26

The routing specs give the fields but not their encoding.

- [x] Routing protocol IDs for neighbor tables and tagged interest
- [x] `route`, `advertisement`, `keepalive`
- [x] `interest`, `ended`
- [x] Failure notice

---
2026-12-26 DONE: Make the node start from a clean clone id:NODE-START phase:1 type:bug size:s done:2026-12-26

- [x] Add `json5` to the dependencies
- [x] Rename `src/panApp.js` to `src/panCore.js`. Everything already imports the new name
- [x] The installed `pan-node` command does nothing: the main-module check in `main.js` fails through npm's symlink

---
2026-12-26 DONE: Fix the example config and check config at startup id:NODE-CONFIG phase:1 needs:NODE-START type:bug size:s done:2026-12-26

- [x] The example uses `client_server` and `client_registry`. The code reads `actor_server` and `actor_registry`
- [x] Remove the old `jwt_config`
- [x] Say clearly which directory relative paths start from. The config file and identity files differ now
- [x] Stop with a clear message on a missing or wrong setting, including peers

---
2026-12-26 DONE: Stop clients from being able to crash the node id:NODE-CRASH phase:1 needs:NODE-START type:bug priority:high size:s done:2026-12-26

- [x] A 3-byte bad WebSocket frame kills the node on either port, without logging in. The sockets have no `error` handler
- [x] An outbound peer that is down at startup also kills the node

---
2026-12-26 DONE: Set up tests that run id:NODE-TESTS phase:1 needs:NODE-CONFIG,NODE-CRASH,UTIL-TESTS type:test size:m done:2026-12-26

None of the test files run today: they use old imports and an old message format.

- [x] A helper that starts a node on a free port and connects actors
- [x] Replace the old files with tests for connect, auth, join and broadcast
- [x] A regression test for each bug in `NODE-CRASH`
- [x] `npm test` runs it

---
2026-12-26 DONE: Make the configured limits work id:NODE-LIMITS phase:1 needs:NODE-TESTS type:bug size:m done:2026-12-27

- [x] `spam_protection` is ignored, so every actor is held to 50 messages per 10 seconds
- [x] Error counts never reset, because the default for `error_reset_window` works out to NaN
- [x] `max_groups` and `max_connections` are ignored
- [x] Limit groups per actor
- [x] Set the WebSocket maximum message size, so large messages are refused before they are read
- [x] Apply a limit to peers too

---
2026-12-26 DONE: Shut down cleanly id:NODE-SHUTDOWN phase:1 needs:NODE-TESTS type:bug size:s done:2026-12-26

- [x] Shutdown hangs while any actor is connected
- [x] `actorRegistry.shutdown` uses `sessions`, which does not exist
- [x] Clear the reconnect timers
- [x] Handle SIGINT as well as SIGTERM

---
2026-12-26 DONE: Derive the node ID from the Vouchsafe URN id:NODE-ID phase:2 needs:NODE-TESTS size:s done:2026-12-27

See `docs/NodeAdvertisement.md`. `nodeRouter.js` already has the root ID and the derivation.

- [x] Remove the random ID and `persisted_node_id.txt`
- [x] Use one identity for the actor and peer servers

---
2026-12-26 TODO: Read encrypted identity files id:NODE-PASSPHRASE phase:2 needs:NODE-ID size:s

`create_vouchsafe_id` encrypts identity files unless told not to, and the node cannot read those yet. It explains this at startup.

- [ ] Take the passphrase from a file or an environment variable, never from the command line
- [ ] Use Vouchsafe's own `loadIdentity`

---
2026-12-26 DONE: Load or generate a TLS certificate at startup id:NODE-CERT phase:2 needs:NODE-CONFIG size:m done:2026-12-27

- [x] Use the operator's certificate when there is one
- [x] Otherwise generate a self-signed one that names the URN. Node.js cannot do this by itself, so it needs a small library
- [x] Config for hostnames, and for a certificate held by a proxy
- [x] Read a renewed certificate without a restart

---
2026-12-26 DONE: Send the new node attestation id:NODE-HELO phase:2 needs:SPEC-HANDSHAKE,NODE-ID,NODE-CERT size:m done:2026-12-27

- [x] Include the actor's nonce, a node nonce, the fingerprint and the hostnames
- [x] No `exp`, and `nbf` null
- [x] Hostnames come only from the config
- [x] Allow 120 seconds to log in, because an app may be asking its user. It is 10 today

---
2026-12-26 DONE: Check login tokens properly id:NODE-AUTH phase:2 needs:NODE-HELO type:bug priority:high size:m done:2026-12-27

- [x] Check purpose, node nonce and node URN. Today a node accepts any Vouchsafe token, even its own helo token
- [x] Trusted-only mode rejects everyone: the code reads `result.chain`, and Vouchsafe 2.1.1 returns `chains`
- [x] It must also work when the actor sends no supporting tokens
- [x] Vouched actors send a reusable `credential` as well as the login token. A vouch covers one token, so nobody can vouch for a login token in advance
- [x] The credential must come from the same URN as the login token
- [x] Set the actor's identifier in trusted-only mode, or reconnecting never works
- [x] Accept one login per connection. Three quick ones all succeed today and leave orphaned actors
- [x] Clean up if the connection closes during login
- [x] A bad vouch or a failed config load must never let someone in

---
2026-12-26 DONE: Use the same handshake between nodes id:NODE-PEER-AUTH phase:2 needs:NODE-AUTH priority:high size:m done:2026-12-27

- [x] The dialing node verifies the other one. Today a fake node that knows only the public URN is accepted
- [x] Tokens name the node they are for
- [x] Check each side against the operator's approved peers
- [x] The node ID must match the URN
- [x] Refuse the JSON format from peers. Nodes use only binary with each other
- [x] Nothing is recorded about a peer until it has logged in. Today a stranger can claim a peer's ID and knock the real one out
- [x] Time limit for peers that connect and say nothing
- [x] Handle two nodes dialing each other at the same time
---
2026-12-26 DONE: Fix direct messages on one node id:NODE-DIRECT phase:3 needs:NODE-TESTS type:bug priority:high size:s done:2026-12-27

- [x] Every local direct message fails and disconnects the sender
- [x] So does messaging an actor that has gone

---
2026-12-26 DONE: Fix group join and leave id:NODE-JOIN phase:3 needs:SPEC-CONTROL,NODE-TESTS type:bug size:s done:2026-12-27

- [x] A join replaces the previous message types (existing TODO in `groupManager.js`)
- [x] Joining with no message types disconnects the actor. It must work: that is how an actor that only sends joins
- [x] An actor must join a group before sending to it. Today anyone can send. Reply `not_in_group` and stay connected
- [x] A member may send any message type
- [x] Check that message types are UUIDs
- [x] A join over the limit must not be half applied

---
2026-12-26 DONE: Fix the disconnect message and ping id:NODE-CONTROL phase:3 needs:SPEC-CONTROL,NODE-TESTS type:bug size:s done:2026-12-27

- [x] `disconnect` throws, because `cleanActor` does not exist
- [x] `ping_request` always returns an error, because it rejects its own `msg_type`. Make it work for our own node. Other nodes come with `NODE-PING`
- [x] Error names, `in_reply_to` and what closes a connection follow `docs/ControlMessages.md`
- [x] Other error replies built with `conn.send` have no version and throw

---
2026-12-26 DONE: Let actors use the binary format id:NODE-BINARY phase:3 needs:NODE-AUTH size:s done:2026-12-27

The node always answers actors in JSON today. `pan-util` already gives the same packet for both formats.

- [x] The first packet decides the format of the connection
- [x] Changing format later closes the connection
- [x] Remove the imports of `validateMessageFromActor` and `validateMessageToActor`, which nothing uses

---
2026-12-26 DONE: Notice dead connections, and make reconnect settings work id:NODE-KEEPALIVE phase:3 needs:NODE-AUTH size:s done:2026-12-27

- [x] Ping quiet actors with PAN's own `ping_request`, not the WebSocket one, and close the ones that stop answering
- [x] Use `allow_reconnect` and `reconnect_timeout`. Two minutes is hard-coded
- [x] Remove the `console.log` that prints actor details on reconnect

---
2026-12-26 DONE: Build core forwarding id:NODE-CORE phase:4 needs:NODE-PEER-AUTH,NODE-DIRECT,SPEC-WIRE size:l done:2026-12-28

Everything in `docs/Routing.md` except the plugins and notices.

- [x] Plugin interface, with test plugins
- [x] Seen-message cache with a maximum size
- [x] TTL goes down at each hop, and TTL 0 and `DO_NOT_ROUTE` stop a packet. Today they still cross nodes
- [x] A packet never goes back out the connection it came in on
- [x] The peer registry stores the link, not the socket. This one mistake is why no traffic crosses today

---
2026-12-26 DONE: Sign, send and store node advertisements id:NODE-ADV phase:4 needs:NODE-CORE size:m done:2026-12-28

See `docs/NodeAdvertisement.md`.

- [x] Create, verify and store them
- [x] Save the sequence number across restarts
- [x] Rotate keys on a timer, keep old ones for the grace period
- [x] SIGHUP forces a rotation, and loads a renewed certificate. It does not reload the config

---
2026-12-26 DONE: Build the node routing plugin id:NODE-ROUTE-NODES phase:4 needs:NODE-ADV size:l done:2026-12-28

See `docs/NodeRouting.md`.

- [x] Exchange tables on connect, then send only changes
- [x] Marks, and ignoring routes that contain our own
- [x] Tell each peer the best route that does not go through it
- [x] Update and loss delays, with only the node next to the break waiting the long one
- [x] Correct a neighbor at once when it sends a packet we cannot route
- [x] Keepalives and peer timeout
- [x] Agree on routing protocols in the handshake
- [x] Remove `plugins/directPeers.js`

---
2026-12-26 DONE: Build the group routing plugin id:NODE-ROUTE-GROUPS phase:4 needs:NODE-CORE,NODE-JOIN size:l done:2026-12-28

See `docs/GroupRouting.md`.

- [x] Tags, one per peer per group
- [x] Random delay before announcing a leave
- [x] `ended` messages, passed on once
- [x] A new tag when ours is ended by mistake
- [x] Echo replacement after a random delay
- [x] Ending the tags of a peer that disappeared
- [x] Remove `plugins/floodGroups.js`
- [x] New tags replace echoes at once. Without that, a member in a circle could miss someone who just joined for up to 30 seconds

---
2026-12-26 DONE: Seal directed messages between nodes id:NODE-SEAL phase:4 needs:NODE-ROUTE-NODES,UTIL-CONST size:m done:2026-12-28

See `docs/SealedMessages.md`. `@hpke/core` with `@hpke/chacha20poly1305` worked in a trial: 80 bytes added, under 1 ms at each end.

- [x] Seal at the sender's node, open at the destination
- [x] Drop unsealed directed messages from peers
- [x] Drop duplicates and messages whose envelope was changed

---
2026-12-26 DONE: Send failure notices when asked id:NODE-NOTIFY phase:4 needs:NODE-SEAL,SPEC-CONTROL size:m done:2026-12-28

- [x] Only for messages with `NOTIFY_ON_FAIL`, and never for group messages
- [x] All four reasons
- [x] Remember the sending actor only for flagged messages, with a time limit and a maximum size
- [x] A notice never causes another notice
- [x] The actor hears it from its own node, which names the reporting node only to actors that may ping other nodes

---
2026-12-26 DONE: Carry pings across the network id:NODE-PING phase:4 needs:NODE-ROUTE-NODES,NODE-CONTROL size:s done:2026-12-28

Types `0x84` and `0x85` in `docs/WireFormats.md`.

Decided 2026-12-28: pings are for nodes. Whether actors can ping each other is up to the application.

- [x] An actor can ping other nodes if `allow_remote_ping` says so. Off by default
- [x] Always reported when it cannot be delivered, so that small TTLs show the way to a node
- [x] Remember which actor asked, with a time limit and a maximum size
- [x] Limit how many requests a node answers: they count toward the message limit of the peer

---
2026-12-28 DONE: Limit what waits for a slow actor id:NODE-SLOW-ACTOR phase:3 needs:NODE-LIMITS size:s done:2026-12-30

- [x] A queue for each actor, that drops the oldest messages and says how many
- [x] The same queue keeps messages for a few seconds while the actor is away
- [x] One limit for all queues of the node, counted with the memory that messages really need

---
2026-12-30 DONE: Keep messages while a peer restarts id:NODE-ROUTE-QUEUE phase:4 needs:NODE-SLOW-ACTOR,NODE-REDIAL size:m done:2026-12-30

"Messages That Wait" in `docs/Routing.md`.

- [x] Directed messages wait up to 10 seconds from the loss of their route
- [x] What waits for a slow peer takes another way when the peer is lost
- [x] A slow peer loses messages, and is no longer disconnected
- [x] Try to reach a lost peer every second at first, and notice a silent one sooner
- [x] Every limit can be set, and with 0 nothing waits

---
2026-12-30 DONE: Decide which settings can change while the node runs id:SPEC-LIVE-CONFIG phase:4 needs:NODE-ROUTE-QUEUE type:docs size:m done:2026-12-30

Everything, except what the node sets up once: identities, TLS, ports and a few others.

---
2026-12-30 DONE: Change settings while the node runs id:NODE-LIVE-CONFIG phase:4 needs:SPEC-LIVE-CONFIG size:m done:2026-12-30

- [x] All defaults in one file, `src/defaults.js`, and every part looks its settings up each time
- [x] `SIGHUP` reads the files again. A mistake changes nothing, and nobody loses a connection without a reason
- [x] `pan-node:limits:v1` for SuperActors
- [x] `actors.json5` and `peers.json5`

---
2026-12-30 DONE: Give nodes an ID that does not depend on their key id:NODE-STABLE-ID phase:4 needs:NODE-PEER-LISTS size:m done:2026-12-30

"Node IDs" in `docs/NodeAdvertisement.md`.

- [x] The node ID is in the configuration. The list of known nodes says which URNs belong to it
- [x] The list can be shared by all nodes. `connect_to` and `accept_from` in the main configuration say what a node does with it
- [x] `only_known_nodes` decides about distant nodes that are not in the list
- [x] One identity for peers, and one for actors, which may be the same
- [x] A node can show actors a credential and vouches in the helo

---
2026-12-28 DONE: Decide whether peers can be admitted by a vouch id:NODE-PEER-VOUCH phase:4 needs:NODE-PEER-AUTH size:s done:2026-12-28

No. An agreement with Bob does not cover Bob's friends. A peer's credential can go to a SuperActor instead, which decides (`NODE-SA-ADMIT`).

---
2026-12-28 DONE: Write docs/SuperActors.md id:SPEC-SUPER phase:4 type:docs size:m done:2026-12-28

---
2026-12-28 DONE: Separate the peers to connect to from those that may connect id:NODE-PEER-LISTS phase:4 needs:NODE-PEER-AUTH,SPEC-SUPER size:s done:2026-12-28

`connect_to` and `accept_from`. The old names are refused, with a message that says what to do.

---
2026-12-28 DONE: Add the PRIVILEGED flag and the control group to the core id:NODE-PRIVILEGED phase:4 needs:SPEC-SUPER,NODE-SEAL size:s done:2026-12-28

- [x] Privileged messages reach only SuperActors, and all others only ordinary actors
- [x] Actors that use the flag or the control group are disconnected
- [x] The flags are part of what a seal protects

---
2026-12-28 DONE: Report the node's time in ping answers id:NODE-TIME phase:4 needs:NODE-PING size:s done:2026-12-28

---
2026-12-28 DONE: Let SuperActors connect id:NODE-SA-LISTEN phase:4 needs:NODE-PRIVILEGED size:m done:2026-12-28

- [x] A unix socket by default, or a port, on 127.0.0.1 unless configured otherwise. Nothing at all without SuperActors in the configuration
- [x] Only the node's own user can open the socket, and a leftover file is replaced after a crash
- [x] Its own login purpose. `auth.ok` names the purposes that are granted
- [x] An address can be resumed only on the same side
- [x] The control group: `control_group_max_ttl` and `accept_from_outside`
- [x] Violations and the lockout

---
2026-12-28 DONE: Carry commands in the control plane message id:NODE-SA-COMMANDS phase:4 needs:NODE-SA-LISTEN size:m done:2026-12-28

- [x] Only one module knows about Vouchsafe
- [x] The checks, in the order of the spec
- [x] Answers, also for commands that are declined

---
2026-12-28 DONE: Let SuperActors manage peers id:NODE-SA-PEERS phase:4 needs:NODE-SA-COMMANDS size:m done:2026-12-28

- [x] The commands of `pan-node:peers:v1`, as in `NodeCommands.md`
- [x] The configuration wins over every command

---
2026-12-28 DONE: Let SuperActors approve logins id:NODE-SA-ADMIT phase:4 needs:NODE-SA-COMMANDS size:m done:2026-12-28

- [x] The messages of `pan-node:admit:v1`, as in `NodeCommands.md`
- [x] For actors and for peers, each only if the operator turned it on
- [x] No answer means no

---
2026-12-26 DONE: Reconnect to peers automatically id:NODE-REDIAL phase:4 needs:NODE-PEER-AUTH size:s done:2026-12-28

A dropped or unreachable peer is retried with a growing, slightly random delay.

---
2026-12-26 TODO: Test real multi-node networks id:NODE-MESH phase:5 needs:NODE-ROUTE-NODES,NODE-ROUTE-GROUPS,NODE-NOTIFY,NODE-PING,NODE-REDIAL,NODE-SA-PEERS,NODE-SA-ADMIT,NODE-SLOW-ACTOR type:test priority:high size:l

Several real nodes in one test run, in a line, a triangle and a larger looped mesh.

- [ ] Broadcast and direct messages across several hops
- [ ] A link drops: another route takes over
- [ ] A partition heals
- [ ] A node crashes and comes back
- [ ] No interest left over after everyone leaves a group in a loop
- [ ] A hostile peer: bad packets, false IDs, changed envelopes

---
2026-12-26 TODO: Remove code 1.0 does not use id:NODE-CLEAN phase:6 needs:NODE-MESH type:cleanup size:s

- [ ] Clusterhead and gateway state in `nodeStatus.js`
- [ ] `panConnection.js`, and the stubs that relay auth to an actor
- [ ] `localPeerLink.js`, unless something uses them by now
- [ ] `jsonwebtoken`, and leftover `console.log` lines
- [ ] The old `fabricManager.js`, if the plugins replaced it

---
2026-12-26 TODO: Split files over 200 lines id:NODE-SPLIT phase:6 needs:NODE-CLEAN type:cleanup size:m

`actorServer.js` (536), `nodeServer.js` (461) and `actorAuthManager.js` (292) today. New code should start under 200.

---
2026-12-26 TODO: Apply the chosen licenses id:NODE-LICENSE phase:7 type:release size:s

Decided 2026-12-26: people are free to use the tools and the protocol, but companies
must not hold back changes to the software.

- [ ] pan-node: AGPL-3.0. The LICENSE file is right, `package.json` says LGPL-2.1
- [ ] pan-util and pan-actor: LGPL-2.1. Both say BSD-3-Clause today
- [ ] Specs in `docs/`: MIT, with their own LICENSE file there
- [ ] State the license in each README

---
2026-12-26 TODO: Write the pan-node README id:NODE-README phase:7 needs:NODE-MESH type:docs size:m

- [ ] Install, create an identity, start a node
- [ ] Certificates, proxies and hostnames
- [ ] Peering two nodes
- [ ] Settings, and rotating keys
- [ ] One node on a laptop or phone hotspot, with no internet
- [ ] What a node can and cannot see
- [ ] Say that the identity in `src/tests/data` is public and must never be used

---
2026-12-26 TODO: Run tests automatically on GitHub id:NODE-CI phase:7 needs:NODE-TESTS type:release size:s

For all three repos, on the supported Node.js versions.

---
2026-12-26 TODO: Prepare the pan-node 1.0.0 package id:NODE-PKG phase:7 needs:NODE-LICENSE,NODE-README,NODE-SPLIT,UTIL-PKG type:release size:s

- [ ] Rename it from `pan2` to `@ionzero/pan-node`
- [ ] Use published versions of the other packages instead of GitHub links
- [ ] Choose which files are included

---
2026-12-26 TODO: Run a release candidate on real networks id:RELEASE-RC phase:8 needs:NODE-PKG,ACT-PKG type:release priority:high size:l

- [ ] Two or more nodes in different places, for several days
- [ ] One node with no internet
- [ ] A real app on it: rightthere.app or Hookify
- [ ] Then release 1.0.0

---
2026-08-21 TODO: Graphify app ETA:20m id:NODE-GRAPHIFY

Run graphify on the app so we have a baseline

---
2026-08-21 DONE: Review App completeness ETA:1h done:2026-12-26

Reviewed in December 2026. The result is this list.
