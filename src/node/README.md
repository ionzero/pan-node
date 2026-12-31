# Node Layer Architecture

## Purpose

The `src/node` layer handles peer connectivity and cross-node message relay for PAN.

## High-Level Flow

1. `nodeServer.js` listens for peers, and dials the ones in the configuration.
2. `peerSession.js` runs the handshake on each connection (see `../handshake`).
3. Peers that have logged in are stored in `peerRegistry.js`.
4. Everything a peer sends goes to the core in `../routing`.

## Core Modules

### Server and Peer Management

- `nodeServer.js`
  - Hosts the peer WebSocket server and opens outbound connections.
- `PeerList.js`
  - The nodes that this one knows, from the configuration and from SuperActors: which URNs belong to a node ID, whom we accept, dial and believe.
- `peerSession.js`
  - One connection, from opening to closing: limits, handshake, and passing on packets.
- `PeerDialer.js`
  - Keeps trying to connect to one peer in `connect_to`.
- `peerRegistry.js`
  - Connected peers by node ID. Keeps one link when two nodes dial each other.

### Network Abstractions

- `network/peerLink.js`
  - Base link abstraction and shared metadata/state.
- `network/links/wsPeerLink.js`
  - WebSocket-backed link implementation.

## Routing

`../routing` holds the core of the node. It serves actors and peers alike.

- `Forwarder.js`
  - Delivers packets to actors here, and passes them on to other nodes.
- `RoutingHost.js`
  - Stands between the core and the routing plugins.
- `RoutingPlugin.js`
  - What a plugin can be asked and told. Start here to write one.
- `SeenMessages.js`
  - Recognizes group messages that arrive a second time.
- `FailureNotices.js`
  - Tells the sender of a message that it could not be delivered, if the sender asked.
- `RouteQueue.js`
  - Direct messages that wait a few seconds, because their route has just been lost.
- `RemotePings.js`
  - Pings nodes that are not neighbors, for actors that may do that.
- `PendingReplies.js`
  - Remembers which actor a reply is for. Other nodes do not know that.
- `plugins/`
  - `neighborTables/` finds the way to other nodes, as in `NodeRouting.md`.
  - `taggedInterest/` finds out who wants a group, as in `GroupRouting.md`.

`../utils/SendQueue.js` holds what waits for one slow actor or peer. "Messages That Wait" in `Routing.md` explains all the queues.

Settings can change while the node runs. `../LiveConfig.js` changes them, and `../defaults.js` explains how the other parts have to use them.

`../superactor` lets SuperActors configure the node, as in `SuperActors.md` and `NodeCommands.md`. Start with `ControlPlane.js`.

`../sealing` encrypts direct messages between nodes, as in `SealedMessages.md`.

`../advertisement` holds what nodes say about themselves, signed, and their encryption keys.
