# PAN Control Messages

## Purpose

Control messages pass between an actor and the node it is connected to. They exist only to make group and directed messages work.

They never travel further than that one connection. They are not used between nodes.

---

## Format

A control message is a packet of type `0x00`. Its payload is a JSON object in UTF-8, with a `msg_type`:

```json
{ "msg_type": "join_group", "group": "…", "message_types": ["…"] }
```

* Addresses are filled in as `packet_structure.md` describes.
* A reply carries `in_reply_to`: the message ID of the request.
* A receiver MUST ignore fields it does not know.

---

## Summary

| Message             | Direction     | Purpose                             |
| ------------------- | ------------- | ----------------------------------- |
| `helo`              | Both          | Handshake, see `Handshake.md`       |
| `auth`              | Actor to node | Handshake                           |
| `auth.ok`           | Node to actor | Handshake                           |
| `auth.failed`       | Node to actor | Handshake                           |
| `join_group`        | Actor to node | Receive messages from a group       |
| `join_group_reply`  | Node to actor |                                     |
| `leave_group`       | Actor to node | Stop receiving them                 |
| `leave_group_reply` | Node to actor |                                     |
| `undeliverable`     | Node to actor | A flagged message or a ping did not arrive |
| `messages_dropped`  | Node to actor | The actor was away or too slow, and missed something |
| `ping_request`      | Both          | "Are you there?"                    |
| `ping_response`     | Both          | "Yes"                               |
| `disconnect`        | Both          | "I am closing this connection"      |
| `error`             | Node to actor | Something the actor sent was wrong  |


---

## Joining a Group

```json
{ "msg_type": "join_group", "group": "<group ID>", "message_types": ["<message type ID>"] }
```

`message_types` is the complete list the actor wants from this group. It **replaces** any earlier list. To add a type, the actor sends the old ones and the new one together.

```json
{ "msg_type": "join_group_reply", "in_reply_to": "…", "status": "ok", "group": "…" }
```

```json
{ "msg_type": "join_group_reply", "in_reply_to": "…", "status": "failed", "group": "…",
  "error": "invalid_message_types", "message": "…" }
```

| Error                   | Meaning                                                    |
| ----------------------- | ---------------------------------------------------------- |
| `invalid_group_id`      | `group` is not a UUID                                      |
| `invalid_message_types` | The list is missing, or contains something that is not a UUID |
| `too_many_types`        | Over the node's limit for one group                        |
| `too_many_groups`       | Over the node's limit for one actor, or for the node       |

A join succeeds or fails as a whole. After a failure, the actor's earlier membership is unchanged, and it stays connected.

An `ok` means this node will deliver messages for the group from now on. Nodes further away may take a moment to learn of a new member.

### Sending to a group

An actor MUST join a group before sending to it. If it has not, its node drops the message and replies with the error `not_in_group`. The actor stays connected.

A member can send **any** message type to the group, whether or not it asked to receive that type.

An actor that only sends, such as a sensor, joins with an empty `message_types` list. It is a member, but receives nothing. Its node does not advertise interest in the group on its behalf.

The actor's own node enforces this. Other nodes cannot check it, and do not try.

An actor never receives its own group messages back.

---

## Leaving a Group

```json
{ "msg_type": "leave_group", "group": "<group ID>" }
```

```json
{ "msg_type": "leave_group_reply", "in_reply_to": "…", "status": "ok", "group": "…" }
```

Leaving always succeeds, even if the actor was not a member. The only failure is `invalid_group_id`.

When an actor disconnects, its memberships last until its reconnect time runs out. If it resumes before then, it is still in its groups.

---

## Who Control Messages Come From

**An actor receives control messages only from its own node.** News from elsewhere in the network, such as a failure notice or the answer of another node to a ping, goes to the actor's node first. That node then tells the actor in a control message of its own.

---

## Undeliverable

Sent when a directed message with `NOTIFY_ON_FAIL` set, or a ping, could not be delivered (see `Routing.md`):

```json
{ "msg_type": "undeliverable", "message_id": "<ID of the failed message>",
  "node_id": "<node it was for>", "reason": "no_actor", "reported_by": "<node ID>" }
```

The reasons are `no_route`, `ttl_expired`, `no_actor`, `no_key` and `queue_full`.

`reported_by` is the node where the message stopped. It MUST be left out unless the actor may ping other nodes (see below). Actors choose the TTL of their messages, so otherwise anyone could use this to find the nodes on the way.

Receiving none does not mean the message arrived.

---

## Dropped Messages

A node keeps messages for an actor that is slow, up to a limit. It also keeps them for an actor that has lost its connection, for a short time. This is usually less than the time in which the actor can come back with the same address. When the actor resumes, it receives them after `auth.ok`, in order.

If the node had to drop any, it says how many, once the actor has received everything else:

```json
{ "msg_type": "messages_dropped", "count": 12 }
```

The count includes group messages. The node does not know any more what was in them, so an actor that needs them has to ask the others.

Whatever was already on the wire when a connection broke is lost without being counted.

---

## Ping

Ping is PAN's own check that a **node** is there and answering. It does not depend on what the transport offers.

```json
{ "msg_type": "ping_request", "node_id": "<node ID>", "ttl": 8, "data": "…" }
```

```json
{ "msg_type": "ping_response", "in_reply_to": "…", "node_id": "<node ID>",
  "time": 1798494328, "data": "…" }
```

* `node_id` is the node to ask. If it is absent, the receiver answers for itself.
* `ttl`, from 0 to 255, is how many hops the question may travel to another node. If it is absent, the node chooses. It is not the TTL of the control packet itself, which never leaves this connection.
* `data` is optional text of up to 64 characters, returned unchanged.
* `time` is the clock of the **node** that answers, in seconds since 1970, UTC. A device without a clock can use it. It may be wrong, and on its way from a distant node someone could have changed it. An actor that answers leaves it out.

**An actor pings its own node** to learn whether the connection still works. The node always answers.

**A node pings an actor** to find dead connections. An actor MUST answer. A node closes a connection that stays silent for `ACTOR_TIMEOUT`, and treats it as lost, so it can be resumed.

| Setting               | Default | Notes                                            |
| --------------------- | ------: | ------------------------------------------------ |
| `ACTOR_PING_INTERVAL` |    30 s | Only when nothing else has arrived from the actor |
| `ACTOR_TIMEOUT`       |    90 s |                                                  |

**An actor pings another actor** with a directed message of its application, if the application has one. PAN has no message for that.

### Pinging another node

This shows how the network is built, so a node MUST refuse it by default, with the error `not_allowed`. The operator can allow it for all actors or for certain identities, with `allow_remote_ping`.

If the actor may, its node carries the question across the network (see `WireFormats.md`) and passes the answer back. The other node sees which node is asking, but not which actor.

A ping always asks to be reported when it cannot be delivered. The actor then receives `undeliverable`, with the ID of its request as `message_id`. Reports can be lost too, so the actor still needs a time limit.

### Finding the way to a node

As with IP, a ping loses one from its TTL at each node, and the node where it reaches 0 reports back. An actor that sends pings with a TTL of 0, 1, 2 and so on therefore learns each node on the way:

| TTL | Reply                                                 |
| --: | ----------------------------------------------------- |
|   0 | `undeliverable`, `ttl_expired`, reported by its own node |
|   1 | `undeliverable`, `ttl_expired`, reported by the first node on the way |
|   2 | `undeliverable`, `ttl_expired`, reported by the second one |
|   3 | `ping_response`, so the node is three hops away       |

Each ping finds its own way. If routes change in the meantime, the result can mix two ways.

---

## Disconnecting

```json
{ "msg_type": "disconnect", "reason": "…" }
```

`reason` is optional text. The sender then closes the connection.

* **From an actor:** it is leaving on purpose. The node removes it from its groups at once, and its connection ID cannot be resumed.
* **From a node:** it is closing down or wants the actor gone. The actor may try again later or use another node.

A connection that closes without this message is treated as lost, and can be resumed.

---

## Errors

```json
{ "msg_type": "error", "error_type": "speed_limit_exceeded", "in_reply_to": "…", "message": "…" }
```

`in_reply_to` is included when the node could read the message ID.

| Error type             | Meaning                                     | What the node does              |
| ---------------------- | ------------------------------------------- | ------------------------------- |
| `invalid_message`      | The packet could not be read or was not valid | Drops it; closes if repeated  |
| `message_too_large`    | Over the size limit                         | Drops it; closes if repeated    |
| `speed_limit_exceeded` | Too many messages, with `limit` and `window` | Drops it; closes if repeated    |
| `unknown_message`      | Unknown `msg_type`                          | Ignores the message             |
| `not_allowed`          | Pinged another node without permission      | Ignores the request             |
| `not_in_group`         | Sent to a group it has not joined           | Drops the message               |
| `violation`            | Tried something that only SuperActors may do | Closes the connection          |
| `wrong_address`        | The source is not the actor's own address   | Closes the connection           |

A mistake in one request MUST NOT disconnect the actor, except for `violation`, `wrong_address` and repeated errors.

It is a violation to use the group ID with all zeros, to set the `PRIVILEGED` flag, or to send `control_plane` (see `SuperActors.md`).

Actors ignore control messages they do not know.
