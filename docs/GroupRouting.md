# PAN Group Routing: Tagged Interest

## Purpose

This is the first group routing plugin for PAN. It answers one question for the core: **which peer connections want group G?** See `Routing.md` for how the core uses the answer.

Goals:

* Send group messages only toward parts of the mesh that want them.
* Work in meshes with loops.
* Never reveal who is subscribed, how many are, or how far away they are.
* Send nothing when nothing changes.

---

## Core Idea

Each node keeps a table of which **direct peers** say they want each group. It is not a map of the network. A group's entry can never be larger than the number of connected peers.

It works like the node table in `NodeRouting.md`: peers exchange tables when they connect, and after that they send only changes.

The difference is what a peer says. For nodes, it gives a route. For groups, it gives only a random **tag**: "this tag wants group G."

A node with local members creates the tag, and peers pass it on. A tag is a random UUID that identifies nobody. Only the node that created it can recognize it.

* If a node's own tag comes back, it is hearing an echo of itself and ignores it.
* If any other tag arrives, someone in that direction wants the group.

### Why not use marks, as node routing does

A list of marks shows distance. For a node that is harmless. For a group, a short list would point to a member's node. A single tag says nothing about distance.

---

## What a Peer Learns

Each node gives each peer **one current tag per group**, however many it has heard. A peer learns that something in this direction wants the group, not how much.

A node that passes a tag on sends exactly what the tag's creator would send. The peer cannot tell which it is.

**Limits:**

* A node with only one peer is exposed to that peer. Everything it advertises must be its own.
* Several cooperating nodes can compare tags and arrival times. This design makes that harder, not impossible.
* Group IDs reach every node the interest reaches. A group ID is not a secret.

---

## State

```text
myTag:      Map<GroupID, Tag>               our tag, if we have local interest
heardFrom:  Map<GroupID, Map<Peer, Tag>>    what each peer currently tells us
toldTo:     Map<GroupID, Map<Peer, Tag>>    what we currently tell each peer
endedTags:  Set<Tag>                        tags known to be finished
```

A tag is **live** at this node if this node did not create it and it is not in `endedTags`.

Ended tags, including this node's own, are remembered for at least a day, with a limit on the total number.

---

## The Answer to the Core

```text
connectionsForGroup(G):
    return every peer P where heardFrom[G][P] is live
```

---

## Messages

All messages are between direct peers only.

| Message                       | Meaning                                                                |
| ----------------------------- | ---------------------------------------------------------------------- |
| `interest(group_id, tag)`     | "This tag wants the group." Replaces the last tag sent for that group. |
| `interest(group_id, NULL_ID)` | "I no longer lead to anyone in this group."                            |
| `ended(group_id, [tag...])`   | "These tags are finished." Each node passes this on once.              |

---

## Choosing What to Tell a Peer

```text
choose(G, P):
    if myTag[G] exists:
        return myTag[G]

    candidates = live tags in heardFrom[G] from peers other than P
    if none:
        return none

    if toldTo[G][P] is a candidate:
        return toldTo[G][P]

    return a candidate that differs from heardFrom[G][P], if there is one,
        otherwise any candidate
```

```text
update(G):
    for each connected peer P:
        tag = choose(G, P)

        if tag is none and we have told P a tag:
            withdraw after a random delay (see Leaving)
        else if tag != toldTo[G][P]:
            send interest(G, tag) to P immediately
            toldTo[G][P] = tag
```

### Replacing an echo

Two peers can end up telling each other the same tag. Neither learns anything from that, and it can hide another member.

```text
if toldTo[G][P] == heardFrom[G][P], and another candidate exists:
    wait a random UPDATE_DELAY
    if both are still true:
        send the other candidate to P
```

The delay MUST be random. If both peers switch immediately, they can keep swapping tags forever.

There is one exception. In a circle, a member hears its own tag from every side and ignores it. If someone new then joined, that member could not reach them until the delay was over. So a **new** tag replaces an echo at once:

```text
if tag was not heard from anyone in the last NEW_TAG_TIME:
    for each peer P where toldTo[G][P] == heardFrom[G][P]:
        if tag is a candidate for P:
            send interest(G, tag) to P immediately
```

A tag counts as new only once in that time, so this cannot go on forever either.

---

## Joining

```text
onLocalInterest(G):
    cancel any pending departure for G
    if myTag[G] does not exist:
        myTag[G] = new random tag
    update(G)
```

Interest is always advertised immediately.

---

## Leaving

Departures are handled locally first. The network is told later, after a random delay:

```text
onLocalInterestEnded(G):
    wait a random time between LEAVE_DELAY_MIN and LEAVE_DELAY_MAX

    if local interest returned during the wait:
        return

    add myTag[G] to endedTags
    send ended(G, [myTag[G]]) to every peer
    remove myTag[G]
    update(G)
```

The random delay hides the moment someone left and absorbs quick reconnects. The cost is a short period of extra delivery, which PAN prefers to lost messages.

The same delay applies when a node withdraws for any other reason. It checks again just before sending. If the peer has already been told that the tag ended, no withdrawal is needed.

### Why `ended` names the tag

In a loop, "I no longer want this" is not enough. The remaining nodes keep hearing the old tag from each other and keep vouching for it. Naming the tag lets every node drop it at once.

---

## Receiving

```text
onInterest(P, G, tag):
    if tag is NULL_ID:
        remove heardFrom[G][P]
    else:
        if tag is in endedTags:
            send ended(G, [tag]) to P
            remove heardFrom[G][P]
        else:
            heardFrom[G][P] = tag
            if tag is new, let it replace echoes (see Replacing an echo)

    update(G)
```

```text
onEnded(P, G, tags):
    new = tags not already in endedTags
    if new is empty:
        return

    add new to endedTags

    if new contains myTag[G]:
        myTag[G] = new random tag

    send ended(G, new) to every peer except P, immediately
    update(G)
```

---

## When a Peer Disappears

A node that crashes cannot end its own tags, so its peers do it.

```text
onPeerDisconnect(P):
    for each group G where P had told us a tag:
        remember that tag
        remove heardFrom[G][P] and toldTo[G][P]
        update(G)

        after LOST_DELAY, unless P is telling us the same tag again:
            add the tag to endedTags
            send ended(G, [tag]) to every peer
            update(G)
```

The tag's owner may still be connected some other way. If so, it hears that its tag has ended and simply creates a new one, as `onEnded` shows. Interest continues, and nobody learns whose tag it was: a new tag looks the same whatever caused it.

```text
onPeerConnect(P):
    clear anything known about P
    for each group G we have interest in:
        update(G)
```

---

## Settings

| Setting           | Default   | Notes                                                 |
| ----------------- | --------: | ----------------------------------------------------- |
| `LEAVE_DELAY_MIN` |      10 s |                                                       |
| `LEAVE_DELAY_MAX` |      60 s |                                                       |
| `UPDATE_DELAY`    | 5 to 30 s | Random                                                |
| `NEW_TAG_TIME`    |      60 s | How long a tag that was heard no longer counts as new |
| `LOST_DELAY`      |    1 hour | Until then, some messages may travel toward nobody    |

The core watches the connections (see `Routing.md`). Group routing sends no regular traffic of its own.

---

## Simulation Results

These figures come from a simulation of the design, before new tags replaced echoes at once. Random looped meshes of 4 to 15 nodes, with members constantly joining and leaving, connections dropping and nodes crashing. "Missed" is the share of samples in which a connected member could not be reached.

| Version                            |  Missed | Messages per link, per minute, per group |
| ---------------------------------- | ------: | ---------------------------------------: |
| Renewing every tag each minute     |  0.039% |                                      1.1 |
| Changes only, as described here    | 0.016% |                                    0.25 |

No stale interest remained after `LOST_DELAY`. The remaining misses are short gaps, up to about a minute, while a change settles.

These message counts reflect the constant changes in the simulation. A group whose membership is stable costs nothing.

These come from the code of `pan-node`, in networks of 4 to 15 nodes. In the first test, every node sent a message right after each of about 2,000 joins:

| New tags replace echoes | Joins after which someone could not reach the new member |
| ----------------------- | -------------------------------------------------------: |
| After the random delay  |                                                     3.9% |
| At once, as described   |                                                        0 |

In the second, connections, nodes and members kept changing, and none of about 46,000 expected deliveries was missed. Messages between nodes arrive instantly in both tests. On a real network, news also needs its travel time, and two changes within that time can still cause a gap of up to `UPDATE_DELAY`.

**In a circle, messages also cross nodes that have no members.** Such a node hears interest from both sides and cannot tell whether those members reach each other without it, so it stays a second way around. The copies are dropped where they meet.

---

## Required Invariants

1. A node MUST ignore its own tags when it hears them.
2. A node MUST create tags only while it has local interest.
3. A node MUST give each peer at most one current tag per group.
4. A node that hears its current tag has ended MUST replace it if it still has local interest.
5. New interest is advertised immediately, also where it has to replace an echo. Loss of interest is delayed by a random time.
6. `ended` is passed on once, immediately, and names the tags.
7. Messages MUST NOT carry a hop count, a member count or the ID of any node other than the peer sending it.
8. Reconnecting replaces what was known about a peer.
9. Brief extra delivery is preferred to lost messages.

---

## Summary

Each node knows only which direct peers want a group. Random tags let nodes tell real interest from their own echoes without identifying anyone. Named endings clear loops, and an owner whose tag was ended by mistake simply makes a new one.
