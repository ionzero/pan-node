# Node Layer Architecture

## Purpose

The `src/node` layer handles node identity, peer connectivity, and cross-node message relay for PAN.

## High-Level Flow

1. `nodeRouter.js` establishes the local node ID (load persisted ID or generate one).
2. `nodeServer.js` starts the node WebSocket server and manages peer handshake/auth.
3. Authenticated peers are stored in `peerRegistry.js`.
4. `network/switchPlane.js` listens to message-bus events and delegates routing.
5. `routing/nodeRouter.js` + `routing/fabricManager.js` forward outbound packets to peers and deliver inbound packets to local actors.

## Core Modules

### Identity and State

- `nodeRouter.js`
  - Loads/generates node ID.
  - Persists node ID to disk when configured.
- `nodeStatus.js`
  - Stores node state (node ID, clusterhead/gateway flags).

### Server and Peer Management

- `nodeServer.js`
  - Hosts peer WebSocket server.
  - Performs node handshake (`helo -> iam -> auth`).
  - Validates Vouchsafe auth tokens and trusted identities.
  - Registers/removes peers in `peerRegistry`.
- `peerRegistry.js`
  - In-memory map of connected peers keyed by remote node ID.
- `specialActorRegistry.js`
  - Tracks special actors and declared capabilities.

### Network Abstractions

- `network/peerLink.js`
  - Base link abstraction and shared metadata/state.
- `network/links/wsPeerLink.js`
  - WebSocket-backed link implementation.
- `network/links/localPeerLink.js`
  - Local/in-process link implementation.
- `network/linkManagers/wsLinkManager.js`
  - Creates and manages inbound/outbound WebSocket links.
- `queues/packetQueue.js`
  - FIFO queue for serialized outbound packet writes.

### Routing and Relay

- `network/switchPlane.js`
  - Subscribes to node message bus events and delegates routing work.
- `routing/nodeRouter.js`
  - Routing-plane entry point for outbound/inbound packet handling.
- `routing/fabricManager.js`
  - Packet fanout to peers and local packet delivery to actors.

## Event Bus Integration

`switchPlane` binds node-side routing to `nodeMessages` events:

- `outbound:actor_broadcast` -> forward broadcast over peer fabric.
- `outbound:actor_direct` -> forward direct message over peer fabric.
- `inbound:node_packet` -> deliver packet to local actor recipients.

## Current Direction

The node layer now mirrors the actor layer structure:

- Server lifecycle in `nodeServer` (similar to `actorServer`).
- Link abstraction (`PeerLink` / `WsPeerLink`) similar to `ActorConnection` role.
- Routing delegation (`switchPlane` -> routing plane) similar to server -> router separation in the actor stack.
