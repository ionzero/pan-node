# PAN Routing

## Purpose

This document defines what the PAN core requires of routing, and what it leaves to plugins.

The core moves packets. Plugins decide where packets go. How nodes learn routes, advertise them and reconcile them is **not** part of the core protocol.

Two plugins are defined for 1.0:

* `GroupRouting.md`: tagged group interest
* `NodeRouting.md`: neighbor tables

---

## The Two Questions

The core asks routing plugins only two things:

```text
connectionForNode(node_id, except) -> PeerConnection | none
connectionsForGroup(group_id)      -> Set<PeerConnection>
```

* The **node routing plugin** answers the first. `except` is a connection it must not return.
* The **group routing plugin** answers the second.

Both answers MUST come from local state. A lookup never waits on the network.

---

## What the Core Does

### Directed packets

Between nodes, every directed message is sealed (see `SealedMessages.md`). A message between two actors on the same node is delivered there and goes no further.

```text
onDirectedPacket(packet, ingress):
    X = packet.to.node_id

    if X is this node:
        open and deliver packet
        return

    next = connectionForNode(X, except ingress)

    if next is none:
        if ingress is a peer:
            call onNoRoute(ingress, X)
        if a route to X was lost less than RESTART_WINDOW ago:
            wait in the route queue
        else:
            undeliverable(packet, ingress, no_route)
        return

    if not mayForward(packet, ingress):
        undeliverable(packet, ingress, ttl_expired)
        return

    forward packet to next
```

**A packet from a peer that names this node as its source is dropped.** Either it went round in a circle, or the peer is pretending to be this node. This holds for group packets too.

**A packet never goes back out the connection it came in on.** If the best route leads back there, the core uses another one, or gives up.

The core never floods a directed packet to search for its destination.

`onNoRoute` lets the routing plugin correct the neighbor that sent the packet. This always happens, whether or not the sender asked to be notified.

### Failure notices

By default, a directed message that cannot be delivered is dropped silently, and no node keeps any record of it.

An actor can ask to be told by setting the `NOTIFY_ON_FAIL` flag on a message:

| Flag bit | Name             | Applies to            |
| -------: | ---------------- | --------------------- |
|        0 | `DO_NOT_ROUTE`   | All packets           |
|        1 | `NOTIFY_ON_FAIL` | Directed packets, and always set on pings |

```text
undeliverable(packet, ingress, reason):
    drop packet

    if NOTIFY_ON_FAIL is not set on packet:
        return

    if ingress is a local actor:
        tell that actor, as its own node
    else:
        send notice(packet.message_id, packet.to.node_id, reason)
            to packet.from.node_id, out through ingress
```

A notice is a small packet that is routed like a directed packet, with the highest TTL the node allows. It never has `NOTIFY_ON_FAIL` set, so a notice cannot cause another notice. It is not sealed, because it holds nothing private: a message ID, the destination node and the reason.

| Reason        | Meaning                                                              |
| ------------- | -------------------------------------------------------------------- |
| `no_route`    | A node on the way had nowhere to send it                             |
| `ttl_expired` | It ran out of hops                                                   |
| `no_actor`    | The node was reached, but the actor has gone                         |
| `no_key`      | It could not be sealed, or was sealed to a key the node no longer has |
| `queue_full`  | It had to wait somewhere, and there was no more room (see "Messages That Wait") |

The actor's connection is sealed inside the message, so the sender's node must remember who sent it. It does this **only for flagged messages**:

```text
awaitingNotice: Map<message ID, actor connection>
```

Entries are kept for `NOTICE_WAIT_MS`, 60000 by default, and the table MUST have a maximum size. A notice with no matching entry is dropped.

The notice names the node that sent it, but the sender's node passes that name on only to actors that may ping other nodes (see `ControlMessages.md`).

A notice is the network reporting on its own part of the work. It is best effort, and **receiving none does not mean the message arrived**: a node may fail while holding a message, or the notice may be lost. Confirming that a message was received and understood is up to the application.

### Messages That Wait

PAN does not store messages for later. But nodes restart, connections break for a second, and some receivers are slow for a moment. A node SHOULD NOT lose messages because of that. So there are three queues, each with a limit that the operator sets.

| Queue             | Holds                                                   | Limits                                         |
| ----------------- | ------------------------------------------------------- | ---------------------------------------------- |
| Of the routes     | Directed messages that have just lost their route       | `restart_window` 10 s, `max_waiting_bytes` 16 MB |
| Of each peer      | Messages for a peer that is slower than they arrive     | `max_queue_bytes` 16 MB                        |
| Of each actor     | The same for an actor, and messages for one that is away | `max_queue_bytes` 1 MB, `keep_for_reconnect` 30 s |

* **With a limit of 0, nothing waits.** What cannot go on at once is dropped.
* All queues of a node share one more limit, `max_total_bytes`, 256 MB by default.
* When a queue is full, the **oldest** messages are dropped. A flagged directed message is then reported with the reason `queue_full`.
* What nodes tell each other, and what a node tells its actors, goes first and is never dropped. If too much even of that is waiting, the connection is closed.
* The limits include what a message needs in memory besides its own bytes, so that they mean what they say. In our node, that is about 1000 bytes for each message.

**The route queue.** A route counts as lost when the connection to the peer breaks, or when the peer says that it has no route any more.

* The time runs from the **loss**, not from the arrival of the message. So a node that stays away delays the bad news once, and after that messages for it are refused at once, as for any other node without a route.
* As soon as there is a route again, the same or another one, the messages go on in the order in which they came.
* When the time is over, they are dropped with the reason `no_route`.
* A neighbor that sends a message which has to wait is told at once that there is no route. It can then use another way for the next one.
* Pings do not wait, because they ask whether there is a way now. Group messages do not wait either.

This helps when a node **on the way** restarts. It does not help when the node of the receiver itself restarts: its actors get new addresses, and it has a new key.

**The queue of a peer.** When a peer is lost, what was still waiting for it is treated like a new arrival: it takes another way, or goes into the route queue. Only what was already on the wire is lost.

**The queue of an actor.** See "Dropped Messages" in `ControlMessages.md`.

### Group packets

```text
onGroupPacket(packet, ingress):
    if seenMessages contains (packet.from, packet.message_id):
        drop packet
        return

    if ingress is a local actor, and it has not joined the group:
        reply with the error not_in_group
        return

    add (packet.from, packet.message_id) to seenMessages

    deliver to local actors subscribed to the group and message type,
        except the sender

    if not mayForward(packet, ingress):
        return

    for each connection C in connectionsForGroup(packet.to.group_id):
        if C != ingress:
            forward packet to C
```

A group packet never causes a notice. When its TTL runs out, or nobody wants it, it is dropped silently. `NOTIFY_ON_FAIL` is ignored.

### Forwarding limits

```text
mayForward(packet, ingress):
    if DO_NOT_ROUTE is set:
        return false

    if ingress is a peer:
        packet.ttl = packet.ttl - 1

    return packet.ttl > 0
```

`SEEN_MESSAGE_TTL_MS` defaults to 300000. The seen-message cache MUST have a maximum size.

A node MAY set a highest TTL, and lowers any higher one to it when it forwards. The default is 32.

TTL and the seen-message cache are core rules. They protect the network even when a plugin is wrong.

---

## What a Plugin Is Told

```text
onPeerConnect(peer)
onPeerDisconnect(peer)
onRoutingMessage(peer, bytes)
onNoRoute(peer, node_id)              node routing only: we had no route for
                                      a packet from this peer
```

A group routing plugin is also told when local interest starts and stops:

```text
onLocalInterest(group_id)
onLocalInterestEnded(group_id)
```

A node has local interest in a group while at least one local member wants to receive something from it. A member that only sends does not count. These calls are made only when interest starts and when it ends. The plugin is never told about individual actors or message types.

A plugin can send bytes to a directly connected peer:

```text
sendRoutingMessage(peer, bytes)
```

---

## Peers That Are Gone

A connection can end without either side being told. A node that has heard nothing from a peer for `PEER_PING_INTERVAL`, 10 seconds by default, sends it a `ping_request` in a node control packet. The peer answers with a `ping_response`, with the message ID of the request as `in_reply_to`. Any packet shows that the peer is there, so busy connections need no pings.

After `PEER_TIMEOUT` without any packet, 25 seconds by default, the node closes the connection and tells its plugins.

### Connecting again

The node that dials a peer keeps trying whenever there is no connection to that peer, and never gives up. It waits `REDIAL_DELAY_MIN` before each new try, 1 second by default. Once `RESTART_WINDOW` is over, it waits twice as long after each failure, up to `REDIAL_DELAY_MAX`, 60 seconds. The actual wait is random, between half of that and all of it, so that the peers of a node that restarts do not all return at once.

It starts from the beginning again after a connection that lasted at least a minute.

---

## Routing Messages on the Wire

These node-only packet types are defined for 1.0:

| Type   | Name            | Travels                    |
| ------ | --------------- | -------------------------- |
| `0x80` | Node control    | Between direct peers       |
| `0x81` | Routing message | Between direct peers       |
| `0x82` | Sealed message  | Across the network         |
| `0x83` | Failure notice  | Across the network         |
| `0x84` | Ping request    | Across the network         |
| `0x85` | Ping response   | Across the network         |

This section describes routing messages.

The exact bytes are in `WireFormats.md`. The payload is:

| Offset | Size | Field               |
| -----: | ---: | ------------------- |
|      0 |   16 | Routing protocol ID |
|     16 |    … | Plugin data         |

* The core uses the protocol ID to choose the plugin. It does not read the plugin data.
* A message for an unknown protocol ID, or for one that the peers did not agree on, is dropped.
* Messages from one peer are handled one after the other, in the order in which they arrived.
* Routing messages are never forwarded by the core. A plugin that wants to pass information on sends a new message.

---

## Agreement Between Peers

When two nodes connect, they agree on routing protocols as part of the handshake, one for nodes and one for groups (see `Handshake.md`).

* They use the first protocol in the dialing node's list that both support.
* If they share no protocol of a kind, they do not exchange routes of that kind. The node SHOULD tell its operator.

---

## Invariants

1. Lookups use local state only.
2. The core never depends on how a plugin works.
3. A packet never leaves on the connection it arrived on.
4. Actors never see routing. They see messages arrive, or learn that a flagged message could not be delivered.
5. Plugins never see payloads, message types or individual actors.
6. A routing message is never dropped for speed. If one cannot be sent or read, the connection is closed, so that both nodes start again from the beginning.
7. A faulty plugin can misroute or drop packets, but cannot make one circulate forever.
