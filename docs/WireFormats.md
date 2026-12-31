# PAN Wire Formats: Between Nodes

## Purpose

This document gives the exact bytes of the packets that only nodes send. The meaning of each is described in `Routing.md`, `NodeRouting.md` and `GroupRouting.md`. Sealed messages are described in `SealedMessages.md`.

* All packets use the 88-byte binary envelope in `packet_structure.md`.
* Integers are unsigned, with the most significant byte first.
* An ID is 16 bytes. Text is UTF-8.

---

## Envelopes

| Type   | Name            | From node  | To node              | TTL     | `DO_NOT_ROUTE` |
| ------ | --------------- | ---------- | -------------------- | ------- | -------------- |
| `0x80` | Node control    | The sender | The peer, or `NULL_ID` | 1     | Set            |
| `0x81` | Routing message | The sender | The peer             | 1       | Set            |
| `0x82` | Sealed message  | See `SealedMessages.md` |         |         |                |
| `0x83` | Failure notice  | The node reporting | The original sender's node | Highest allowed | Not set |
| `0x84` | Ping request    | The node asking | The node being asked | From the request | Not set       |
| `0x85` | Ping response   | The node answering | The node that asked | Highest allowed | Not set      |

* Both connection IDs are `NULL_ID` in every type except `0x82`.
* Each packet has its own new message ID, except a ping request, which keeps the ID of the actor's request.
* In `0x80` and `0x81`, a source node that is not the peer closes the connection.
* A type from `0x86` to `0xFF` is unknown in 1.0, and is dropped without a reply.

---

## Node Control (`0x80`)

The payload is a JSON object with a `msg_type`, as in `ControlMessages.md`.

| Message                                  | Described in   |
| ---------------------------------------- | -------------- |
| `helo`, `auth`, `auth.ok`, `auth.failed` | `Handshake.md` |
| `disconnect`                             | `ControlMessages.md` |
| `ping_request`, `ping_response`          | `Routing.md`   |

---

## Failure Notice (`0x83`)

33 bytes:

| Offset | Size | Field                                |
| -----: | ---: | ------------------------------------ |
|      0 |   16 | Message ID of the failed message     |
|     16 |   16 | Node ID the message was addressed to |
|     32 |    1 | Reason                               |

| Value | Reason        |
| ----: | ------------- |
|     1 | `no_route`    |
|     2 | `ttl_expired` |
|     3 | `no_actor`    |
|     4 | `no_key`      |
|     5 | `queue_full`  |

An unknown reason is reported to the actor as `no_route`.

The source of the packet is the node that reports. The actor's node tells the actor about it as `ControlMessages.md` describes.

---

## Ping (`0x84` and `0x85`)

These carry a ping between nodes. They are routed like directed packets.

A request MUST have `NOTIFY_ON_FAIL` set. The node where it cannot go on, including the one where its TTL reaches 0, sends a failure notice, just as for a sealed message. A response never has the flag.

**Request:** the payload is the `data` text, up to 256 bytes. It may be empty.

**Response:**

| Offset | Size | Field                     |
| -----: | ---: | ------------------------- |
|      0 |   16 | Message ID of the request |
|     16 |    8 | The time of the answering node, in seconds since 1970, UTC |
|     24 |    … | The same `data`           |

The asking node remembers which actor asked, for up to 60 seconds, in the same table as for failure notices. A response that matches nothing, or comes from another node than the one asked, is dropped.

A node does not answer a request with more than 256 bytes. Requests count toward the message limit of the peer that sent them.

---

## Routing Messages (`0x81`)

| Offset | Size | Field                                       |
| -----: | ---: | ------------------------------------------- |
|      0 |   16 | Routing protocol ID                         |
|     16 |    1 | Kind, defined by the protocol               |
|     17 |    … | Contents, defined by the protocol and kind  |

A protocol ID is a UUIDv5 of the protocol's name, in the namespace `219dd24f-63c4-5e35-b886-da1b21ecc0e0`:

| Protocol         | Name                    | ID                                     |
| ---------------- | ----------------------- | -------------------------------------- |
| Neighbor tables  | `pan/neighbor-tables/1` | `9fc98705-97a5-58da-a8b2-f719de5d8f32` |
| Tagged interest  | `pan/tagged-interest/1` | `fe67ba67-0750-5b3a-a60c-dea3275ee258` |

The number at the end is the version. A change that older nodes would misread gets a new number, and so a new ID. Peers agree on protocols during the handshake.

A kind the receiver does not know is ignored. Contents that end too early or have bytes left over are an error, and close the connection.

### Neighbor Tables

**Kind 1, routes.** One or more entries, until the end of the packet:

| Size  | Field                                   |
| ----: | --------------------------------------- |
|    16 | Node ID                                 |
|     1 | Number of marks, N                      |
| 8 × N | Marks, starting with the destination's own |

N = 0 means "you cannot reach this node through me."

**Kind 2, advertisement.** The rest of the packet is one advertisement token, as text.

### Tagged Interest

**Kind 1, interest.** One or more entries, until the end of the packet:

| Size | Field                                      |
| ---: | ------------------------------------------ |
|   16 | Group ID                                   |
|   16 | Tag, or `NULL_ID` for "no longer"          |

**Kind 2, ended.** One or more entries, until the end of the packet:

| Size   | Field             |
| -----: | ----------------- |
|     16 | Group ID          |
|      1 | Number of tags, N |
| 16 × N | Tags              |

### Large tables

Entries are never split between packets. A table that does not fit in one packet is sent in several, in any order. Each entry stands on its own, so no start or end marker is needed.

---

## Sizes

A route entry with 4 marks takes 49 bytes, so a full table of 100 nodes fits easily in one packet. One packet holds more than 750 group interests.
