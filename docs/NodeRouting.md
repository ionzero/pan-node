# PAN Node Routing: Neighbor Tables

## Purpose

This is the first node routing plugin for PAN. It answers one question for the core: **which peer connection leads to node X?** See `Routing.md` for how the core uses the answer.

It is meant for networks of up to a few hundred nodes. Other networks can use a different plugin without changing the core.

---

## Core Idea

Each node tells its direct peers which nodes it can reach. Each node keeps what every peer told it, and uses the shortest route.

* Nodes exchange routes **only with direct peers**. A node changes its table only because of its own connections or something a direct peer told it.
* When peers connect, they exchange tables. After that, they send **only changes**.
* A node keeps every peer's answer, so if one connection drops it can switch to another at once.

When a partition heals, the peers exchange tables again and each node's view repairs itself.

---

## Marks

A route is a list of random **marks**, one for each node it passes through:

```text
X: [k7, p2, m9]
```

Before passing a route on, a node adds its own mark. Only that node can recognize it.

* If a node finds its own mark in a route, the route leads back through itself. It ignores that route.
* The number of marks is the distance.

A node uses a different random mark for each destination, so marks cannot be combined into a map of the network. A mark is 8 random bytes and stays the same until the node restarts.

---

## State

```text
routes:         Map<Peer, Map<NodeID, [Mark...]>>    what each peer told us
told:           Map<Peer, Map<NodeID, [Mark...]>>    what we last told each peer
myMark:         Map<NodeID, Mark>                    our mark for each destination
advertisements: Map<NodeID, Advertisement>           newest from each node
```

---

## Choosing a Route

```text
connectionForNode(X, except):
    candidates = every peer P, other than `except`, where routes[P][X]
        exists,
        does not contain our own mark, and
        has at most MAX_ROUTE_LENGTH marks

    if none:
        return none

    return the peer with the shortest route,
        keeping the current choice if it is tied for shortest
```

---

## What to Tell a Peer

Each peer is told our best route **that does not go through that peer**.

```text
routeFor(X, P):
    if X is this node:
        return [myMark[X]]

    best = connectionForNode(X, except P)
    if best is none:
        return none

    return routes[best][X] + myMark[X]
```

This matters. If a node's best route to X goes through P, but it also has a backup, P must hear about the backup. Otherwise P cannot use it when its own route fails.

---

## When to Tell a Peer

When something changes, the node compares `routeFor(X, P)` with `told[P][X]` for each peer. If they differ, it sends an update:

| Change                                                    | When to send                                 |
| --------------------------------------------------------- | -------------------------------------------- |
| The peer had no route from us and now does                | Immediately                                  |
| The route changed                                         | After a random `UPDATE_DELAY`                |
| We lost our last route because a peer told us so          | After a random `UPDATE_DELAY`                |
| We lost our last route because **our own connection dropped** | After `LOST_DELAY`                       |

The comparison is repeated just before sending. If the route has returned, nothing is sent.

**Changes are quick, losses are slow.** A node whose connection drops waits a long time before announcing the loss, because the peer will probably return. Only that node waits. Once it does announce the loss, others pass it on promptly, so the delay does not add up hop by hop.

Until then, a packet sent along the lost route stops at the break. It waits there for a few seconds (see "Messages That Wait" in `Routing.md`), and the node there corrects the neighbor that sent it (see "Correcting a Neighbor").

---

## Messages

All messages are between direct peers only.

| Message                    | Meaning                                                           |
| -------------------------- | ----------------------------------------------------------------- |
| `route(node_id, [mark...])` | "I can reach this node." Replaces what we last said about it.    |
| `route(node_id, none)`     | "You cannot reach this node through me."                          |
| `advertisement(token)`     | A node's signed advertisement (see `NodeAdvertisement.md`)        |

---

## Receiving

```text
onRoute(P, X, marks):
    if X is this node:
        ignore
    if marks is none:
        remove routes[P][X]
    else if we hold no verified advertisement for X:
        ignore
    else:
        routes[P][X] = marks
    update peers about X
```

```text
onAdvertisement(P, A):
    if A.sequence <= advertisements[A.node_id].sequence:
        ignore
    if A does not pass verification:
        ignore
    advertisements[A.node_id] = A
    send A to every other peer we have given a route to A.node_id
```

A node sends X's advertisement to a peer before the first route to X, and again whenever a newer one arrives. New advertisements are sent immediately. In a stable network, these are nearly all of the traffic.

---

## Correcting a Neighbor

When a packet for X arrives from P and this node has no other route, P's table is wrong. The node tells P at once, without the usual delay:

```text
onNoRoute(P, X):
    if told[P][X] is not none:
        send route(X, none) to P immediately
        told[P][X] = none
```

P then uses its next route, if it has one. The correction is sent once, not for every packet, and does not depend on `NOTIFY_ON_FAIL`.

A wrong entry is therefore corrected the first time it is used.

---

## Peer Connections

```text
onPeerConnect(P):
    clear anything known about P
    send P our advertisement, then every route we have for it

onPeerDisconnect(P):
    remove everything P told us
    switch to other routes at once, where they exist
    update other peers, using the delays above
```

The core notices when a peer is gone without closing the connection (see `Routing.md`). Since it never drops a routing message, the two tables cannot drift apart while the connection lasts.

---

## Settings

| Setting              | Default    | Notes                                              |
| -------------------- | ---------: | -------------------------------------------------- |
| `UPDATE_DELAY`       | 5 to 30 s  | Random, so that several changes are sent together  |
| `LOST_DELAY`         |     1 hour | How long to wait for a dropped peer to return      |
| `MAX_ROUTE_LENGTH`   |         32 | The horizon: how far away a node can be seen       |

**`MAX_ROUTE_LENGTH` should be at least as large as the highest TTL that messages may use.** Otherwise an actor can receive a group message from someone it has no route back to.

---

## Traffic

With stable connections, the only regular network-wide traffic is key rotation. At 100 nodes, with hourly rotation and advertisements of about 850 bytes, each link carries about 2 MB per day in each direction.

---

## Simulation Results

Random looped meshes of 4 to 15 nodes, with a connection dropping, a node crashing or one of them returning every few minutes:

| Result                                                      | With marks | Without marks |
| ----------------------------------------------------------- | ---------: | ------------: |
| Reachable node, delivered on the first try                  |     99.93% |        99.95% |
| Reachable node, still failing after three retries           |      0.02% |         0.03% |
| Unreachable node, packet looped until its TTL ran out        |       0.4% |         11.7% |
| Update messages per link, per minute                        |       0.54 |          1.25 |

Once changes stopped, every reachable node could be reached, and no stale routes remained after `LOST_DELAY`.

### The reference implementation

The figures above come from a simulation of the design. These come from the code of `pan-node`, in networks of 4 to 15 nodes with a change every three minutes on average. "Breaking" is the share of changes that break something, and not restore it.

| Result                                          | 10% breaking | 20% breaking | 50% breaking |
| ----------------------------------------------- | -----------: | -----------: | -----------: |
| Reachable node, delivered on the first try      |       99.35% |       99.04% |       98.79% |
| Reachable node, still failing after three retries |      0.03% |        0.04% |        0.04% |
| Update messages per link, per minute            |         0.17 |         0.30 |         0.46 |

In the last column, more than half of all pairs of nodes had no connection at all at any moment. Most first failures are a packet that finds a break and corrects the neighbor.

---

## Known Limits

* **Node IDs and distances are visible** to direct peers. Group membership is not.
* **Peers are trusted to route honestly.** A peer can claim a short route and then drop the traffic. It can also pretend to be a distant node, unless that node is in our list (see `NodeAdvertisement.md`). Operators remove such a peer.
* **Packets sent while a connection is down may be lost.** The sender is told if it asked to be. A retry normally succeeds if another route exists.

---

## Required Invariants

1. A node MUST change its routes only because of its own connections or a message from a direct peer.
2. A node MUST ignore any route that contains its own mark.
3. A node MUST tell each peer its best route that does not go through that peer.
4. A node MUST NOT accept a route to a node without that node's verified advertisement.
5. Only the node whose connection dropped waits `LOST_DELAY`. Others pass the loss on promptly.
6. Reconnecting replaces everything known about a peer.
