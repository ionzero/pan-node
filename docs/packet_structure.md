# PAN Packet Format Specification

This document defines PAN packet formats, routing envelopes, and ingress formats.

PAN packets are **version-dispatched by the first byte**. All other structure
and semantics are defined by the selected major version.

---

## Terminology

This document uses the following terms consistently throughout.

* **Actor**
  An *actor* is an application or client that connects to a PAN node in order to
  send and receive messages. Actors do not participate in routing decisions and
  never forward packets. They communicate only with the node they are directly
  connected to.

* **Node**
  A *node* is a PAN routing participant. Nodes accept connections from actors,
  connect to other nodes, and are responsible for validating, routing,
  forwarding, and delivering packets.

* **Node-to-node connection**
  A *node-to-node connection* is a connection between two PAN nodes used for
  routing and control traffic. These connections are never exposed to actors.

* **Packet**
  A *packet* is the fundamental unit of communication in PAN. A packet consists
  of routing metadata and a payload. PAN routes packets based only on routing
  metadata; payload interpretation is application-defined.

* **Control Packet**
  A *control packet* is used for node↔actor coordination and protocol control.
  Control packets are always addressed to a node (never to a specific connection)
  and are never routed beyond a single node boundary.

* **Directed Packet**
  A *directed packet* is addressed to a specific destination node and connection.
  It represents point-to-point communication.

* **Broadcast Packet**
  A *broadcast packet* is addressed to a group and delivered to all actors or
  connections subscribed to that group, subject to routing rules.

* **Group**
  A *group* is a logical identifier used as the destination of broadcast
  packets. Groups define fan-out scope but do not imply membership management or
  persistence beyond routing behavior.

* **Message Type**
  A *message type* is an identifier used with broadcast packets to distinguish
  different categories or streams of messages within the same group.

* **TTL (Time To Live)**
  *TTL* is a hop counter that limits how many routing hops a packet may traverse.
  Each node that receives a packet from another node decrements TTL by one; when
  TTL reaches zero, the packet is no longer forwarded.

* **Spread**
  *Spread* is reserved. The field remains in the packet, but PAN 1.0 nodes ignore
  it. Routing decides where a broadcast packet goes.

* **Node-only Packet**
  A *node-only packet* is a packet type reserved for node-to-node protocol
  communication. These packets are never delivered to actors.

---

## 1. Version Dispatch Mechanism

The **first byte of every PAN packet** is the **Major Version**.

```

Byte 0 → Major Version

```

This byte determines how the remainder of the packet MUST be interpreted.

Rules:

* No other field position or meaning is guaranteed across versions.
* Implementations MUST inspect the major version byte before parsing any other fields.
* Unsupported major versions MUST be rejected.

### Defined Major Versions

| Major Version  | Meaning                               |
| -------------- | ------------------------------------- |
| `0x01`         | Binary routing envelope (v0x01.0x00)  |
| `0x7B` (`'{'`) | JSON header format (actor-side only)  |

---
## 2. Packet Type and Node-Only Rule

Packet types are encoded as a **single byte** in the routing envelope.

### Node-Only Bit Rule

* The **highest-order bit (`0x80`)** indicates a **node-only packet**
* If `(packet_type & 0x80) != 0`:

  * The packet MUST NOT be delivered to actors
  * The packet MUST be handled only by PAN nodes
  * The packet MUST be dropped if received on an actor-facing connection

This allows a single enforcement rule when delivering to actors:

```

if (packet_type & 0x80) != 0 → discard for actor

```

---

## 3. Routing Packet Types (v0x01)

The following routing packet types are defined for **v0x01.0x00**:

|       Value | Meaning              | Notes                               |
| ----------: | -------------------- | ----------------------------------- |
|      `0x00` | Control              | Node ↔ actor control-plane messages |
|      `0x01` | Directed             | Point-to-point delivery             |
|      `0x02` | Broadcast            | Group-based delivery                |
|      `0x80` | Node control         | Handshake between nodes             |
|      `0x81` | Routing message      | Between routing plugins             |
|      `0x82` | Sealed message       | A directed packet between nodes     |
|      `0x83` | Failure notice       | A flagged message was not delivered |
|      `0x84` | Ping request         | Is that node there?                 |
|      `0x85` | Ping response        | Yes                                 |
| `0x86–0xFF` | Node-only (reserved) | Node-to-node protocol traffic       |

All packet types with the high bit set are reserved for **node-only** use in v1.
Their contents are defined in `WireFormats.md` and `SealedMessages.md`.

A directed packet (`0x01`) travels only between an actor and its node. Between
nodes it is always sealed, as type `0x82`.

---

## 4. PAN Packet Format v0x01.0x00

### Binary Routing Envelope

### 4.1 Design Goals

* All routing decisions are made without parsing structured data
* All routing fields are fixed-width and binary encoded
* Everything beyond the routing envelope is opaque payload
* All identifiers are 128-bit values
* Multi-byte integers use **network byte order (big-endian)**

#### Identifier Size and Format

PAN uses **128-bit identifiers** for nodes, connections, groups, message types,
and message IDs.

This size was chosen because:

* It provides a negligible probability of collision at PAN scale
* Identifiers can be directly represented as UUIDs (RFC 4122)
* Identifiers are fixed-width and efficient to compare
* It supports derived or namespaced identifiers without coordination

Identifiers are treated as opaque values by the protocol. Any textual
representation is an implementation detail.

A node ID comes from the node's configuration and never changes. See `NodeAdvertisement.md`.

---

### 4.2 Packet Overview

```

+----------------------+------------------+
| Routing Envelope     | Payload          |
| (88 bytes)           | (variable)       |
+----------------------+------------------+

```

The packet length field includes **both envelope and payload**.

#### Packet Size Limits

The packet length field is a 16-bit unsigned integer.

PAN enforces the following limits:

* **Maximum packet size:** 24 KiB (24 × 1024 bytes), header included, in both formats
* **Maximum payload from an application:** 16 KiB (16 × 1024 bytes). This is the limit for directed and broadcast packets. Sealed messages may use 80 bytes more, so that sealing never makes a valid message too large
* All other packets, such as control and routing messages, are limited only by the size of the packet

This cap:

* Simplifies framing and buffer management
* Avoids excessive fragmentation
* Keeps PAN focused on messaging, not bulk transfer

Applications requiring larger data transfers must implement chunking at the
application layer.

---


### 4.3 Routing Envelope Layout (88 bytes)

All offsets are relative to the start of the packet.

| Offset | Size | Field                           | Description                            |
| -----: | ---: | ------------------------------- | -------------------------------------- |
|      0 |    1 | Major Version                   | Must be `0x01`                         |
|      1 |    1 | Minor Version                   | Must be `0x00`                         |
|      2 |    2 | Packet Length                   | Total packet length (bytes)            |
|      4 |    1 | Spread                          | Reserved, ignored by 1.0 nodes         |
|      5 |    1 | TTL                             | Time-to-live (hop count)               |
|      6 |    1 | Routing Packet Type             | See packet type table                  |
|      7 |    1 | Flags                           | Routing behavior flags                 |
|      8 |   16 | From Node ID                    | Originating node                       |
|     24 |   16 | From Connection ID              | Originating connection                 |
|     40 |   16 | To Node ID / Group ID           | Destination node or group. The group ID with all zeros is reserved for SuperActors |
|     56 |   16 | To Connection ID / Message Type | Destination connection or message type |
|     72 |   16 | Message ID                      | Unique packet identifier               |
|     88 |    … | Payload                         | Opaque payload data                    |

---

### 4.4 TTL and Spread Semantics

* **TTL**
  * Decremented by 1 when a node receives the packet from another node
  * When TTL reaches 0, the packet MUST NOT be forwarded, but may still be
    delivered to local actors
  * Nodes MAY impose a maximum TTL

* **Spread**
  * Senders SHOULD set it to 0
  * Nodes pass it on unchanged and MUST NOT act on it

---

### 4.5 Flags

#### Defined Flags

* **Bit 0 – DO_NOT_ROUTE**

If set:

* The packet MUST NOT be forwarded beyond the receiving node
* TTL is ignored for forwarding purposes

* **Bit 1 – NOTIFY_ON_FAIL**

If set on a directed packet:

* The sender is told if the network finds that the packet cannot be delivered.
  See `Routing.md`
* It is always set on a ping request between nodes, and works the same there
* It has no effect on other packet types

* **Bit 2 – PRIVILEGED**

The packet comes from a SuperActor, and is only for SuperActors:

* It MUST NOT be delivered to an ordinary actor, nor accepted from one
* Nodes set it. A group packet has it if, and only if, it is for the control
  group. See `SuperActors.md`

All other flag bits are reserved and MUST be set to 0 unless defined by a future version.

---

### 4.6 Addressing Semantics

Interpretation of destination fields depends on `routing packet type`.

#### Directed (`0x01`)

* `To Node ID` → destination node
* `To Connection ID` → destination connection

#### Broadcast (`0x02`)

* `To Node ID` → group ID
* `To Connection ID` → message type ID

#### Control (`0x00`)

* Addressing is **directed-style**
* `To Node ID` → node
* `To Connection ID` → **NULL_ID**

#### Node-only (`0x8# -> 0xFF`)

* Interpretation defined strictly by node-to-node protocol rules
* MUST NOT be delivered to actors

---

### 4.7 Message ID

* 128-bit identifier
* Used for duplicate suppression, loop detection, failure notices, and correlation
* Must be unique per originating packet

---

### 4.8 Payload

* Begins at byte offset **88**
* Length = `packet_length - 88`
* Opaque to PAN routing logic
* Interpretation is defined by packet type and application semantics

PAN nodes MUST NOT inspect payload contents for routing decisions.

---

## 5. Control Message Rules (v0x01)

### 5.1 `NULL_ID`

* **NULL_ID** is the all-zero 128-bit identifier:
  `00000000-0000-0000-0000-000000000000`

---

### 5.2 Control Message Invariants

Control messages are strictly **node <-> actor** traffic. Their contents are
defined in `ControlMessages.md` and `Handshake.md`.

They are never routed beyond a single node boundary, so their TTL MUST be 0 or 1.

---
### Pre-authentication: Actor → Node (Control)

An actor must perform a handshake with a node to obtain the node's id and the
actor's connection id.  During this handshake, the actor is expected to use 
the `NULL_ID` for all identifiers in the control packet:

For actor-originated control packets:

* `packet_type = 0x00`
* `to.node_id = NULL_ID`
* `to.conn_id = NULL_ID`
* `from.node_id = NULL_ID`
* `from.conn_id = NULL_ID`

Once the node has provided its `node_id` and the actor's `conn_id`, the actor 
should use those ids exclusively going forward.

### Actor → Node (Control)

An actor MAY send control messages **only** to the node it is connected to.

For actor-originated control packets:

* `packet_type = 0x00`
* `to.node_id = connected_node_id`
* `to.conn_id = NULL_ID`
* `from.node_id = connected_node_id`
* `from.conn_id = actor_conn_id`

Any post-authentication control packet violating these rules MUST be rejected. 

---

### Node → Actor (Control)

A node MAY send control messages **only** to actors directly connected to it.

For node-originated control packets:

* `packet_type = 0x00`
* `from.node_id = node_id`
* `from.conn_id = NULL_ID`
* `to.node_id = node_id`
* `to.conn_id = actor_conn_id`

Delivery to a specific actor connection is a **local node decision** and is not represented in the routing envelope.

---

## 6. PAN Packet Format v0x7B.0x00

### JSON Header Format

Major version `0x7B` has a JSON header instead of a binary one. It makes PAN easy
to use from environments where building a binary envelope is inconvenient, and
easy to read while debugging.

The **payload is always raw bytes**, exactly as in the binary format. It is not
JSON-encoded or base64-encoded.

Packets in this format are **never forwarded between PAN nodes**.

---

### 6.1 Scope and Usage

Version `0x7B` MAY be used only on **actor-facing connections**.

Encoding mode is **per connection**, not per packet. If an actor sends `0x7B`,
the node MUST respond with `0x7B` or close the connection. Mixing formats on one
connection is not permitted.

---

### 6.2 Layout

| Offset | Size | Field         | Description                              |
| -----: | ---: | ------------- | ---------------------------------------- |
|      0 |    1 | Major Version | `0x7B`                                   |
|      1 |    1 | Minor Version | `0x00`                                   |
|      2 |    2 | Packet Length | Total packet length, including these bytes |
|      4 |    2 | Header Length | Length of the JSON header, at most 442   |
|      6 |    … | Header        | JSON object, UTF-8                       |
|      … |    … | Payload       | Raw bytes, up to the packet length       |

---

### 6.3 Header

```json
{
  "type": "broadcast",
  "ttl": 8,
  "flags": 0,
  "spread": 0,
  "from": { "node_id": "uuid", "conn_id": "uuid" },
  "to": { "group_id": "uuid", "message_type": "uuid" },
  "msg_id": "uuid"
}
```

| `type`      | Binary type | `to` contains                 |
| ----------- | ----------- | ----------------------------- |
| `control`   | `0x00`      | `node_id`, `conn_id`          |
| `direct`    | `0x01`      | `node_id`, `conn_id`          |
| `broadcast` | `0x02`      | `group_id`, `message_type`    |

* `flags` and `spread` default to 0 when absent. All other fields are required.
* `ttl`, `flags` and `spread` MUST be integers from 0 to 255.
* Any other `type` MUST be rejected, including the node-only types.
* A receiver MUST ignore header fields it does not know, and MUST NOT pass them on.

---

### 6.4 Payloads

PAN never infers what a payload contains, and never parses the payload of a
directed or broadcast packet. An application that sends JSON encodes it before
sending and decodes it after receiving.

A library MAY encode a structured value as JSON when sending, as a convenience.
It MUST deliver received payloads as bytes, because it cannot know what they are.

After decoding, a packet is indistinguishable from one that arrived in the binary
format.

---

## 7. Summary of Invariants

* Byte 0 always determines packet interpretation
* Binary routing envelopes are fixed-length and JSON-free
* Node-only packets are enforced by a single bit check
* Control messages are node ↔ actor only
* NULL_ID represents node-level addressing
* The JSON header is a convenience for actors, not a network format
* Payloads are raw bytes in every format
* Between nodes, directed packets are always sealed
* If an actor communicates using `v0x7B`, the node MUST either respond using `v0x7B` or terminate the connection.

---

## Status

This document defines PAN packet formats **v0x01.0x00** and **v0x7B.0x00**.

The v0x01.0x00 binary routing envelope is the canonical internal and on-wire
representation for routed PAN traffic.
