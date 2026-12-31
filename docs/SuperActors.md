# SuperActors

A SuperActor configures its node. It lets complex or experimental behavior, such as letting new nodes join a network or choosing routes, live outside the core.

**SuperActors ask. The core decides and acts.**

* A SuperActor sends commands to its own node, and never to another one.
* The control plane only configures. It never handles PAN packets on their way through the node.
* The operator's configuration is the master. No command overrides it.
* The node can decline any command, and a SuperActor MUST handle that.
* A node keeps passing packets when no SuperActor is connected.

This document defines how SuperActors connect, and how they exchange messages with their node and with each other. What those messages mean is not part of the PAN protocol. Each node implementation defines its own commands. Those of `pan-node` are in `NodeCommands.md`.

---

## Overview

| A SuperActor talks to          | With                                       | Allowed by                |
| ------------------------------ | ------------------------------------------ | ------------------------- |
| Its own node                   | The control message `control_plane`        | The purposes in the configuration |
| Other SuperActors              | The control group, `00000000-0000-0000-0000-000000000000` | Being a SuperActor |
| One SuperActor                 | A directed message                         | Being a SuperActor        |

Ordinary actors can neither see nor send any of this. The reverse holds too: a SuperActor cannot use ordinary groups. A program that needs both has to log in twice, once on each side. That should be avoided, because it lets strangers talk to something that can configure the node.

---

## Configuration

```js
superactors: {
  allowed: [
    { urn: 'urn:vouchsafe:nja…',    purposes: ['pan-node:peers:v1', 'pan-node:admit:v1'] },
    { urn: 'urn:vouchsafe:routes…', purposes: ['pan-node:routes:v1'] }
  ],
  // Messages from SuperActors on other nodes: 'none', 'peers' or 'network'
  accept_from_outside: 'none',
  // The highest TTL for what they send to the control group. 0: it never leaves
  // this node
  control_group_max_ttl: 0,
  // Without this, it is the unix socket superactor.sock, next to the identity
  // file for peers
  // listen: { socket_file: '/run/pan/superactor.sock' }
  // listen: { host: '127.0.0.1', port: 5296 }
}
```

* Access is granted only here. No command can change it.
* The operator can change the list while the node runs. A SuperActor that has lost a purpose is disconnected, and can come back with what it still has.
* If `allowed` is empty, the node does not listen for SuperActors at all.
* Each SuperActor should have an identity of its own. A lockout (see Violations) then affects only one of them.

---

## Connecting

SuperActors have their own listener, separate from actors and peers.

| Listener                 | Used when                                    |
| ------------------------ | -------------------------------------------- |
| Unix socket              | By default. Only the node's own user can open it |
| Port on `127.0.0.1`      | A port is configured                         |
| Port on another address  | That address is configured explicitly        |

The login is the one in `Handshake.md`, with these differences:

* The node uses its identity for peers.
* The login token has the purpose `pan-superactor-login`. No other listener accepts it, and this one accepts no other.
* Only identities in `allowed` are admitted. Credentials and vouches are not used.
* `auth.ok` contains `purposes`, all that are granted, and `control_group_max_ttl`.

On a unix socket there is no TLS. The caller treats the connection as verified, because only someone with access to the node's files can be at the other end.

A SuperActor gets a connection ID like any actor. Its address can change when it connects again. Its URN stays the same, so others recognize it by its URN and answer to its address. An address that belongs to a SuperActor can be resumed only on this listener.

---

## The Envelope

Every message of a SuperActor, and every answer from its node, is in the same envelope:

```json
{ "format": "vouchsafe", "body": "<token>" }
```

Whoever receives it opens the envelope first, and from then on works only with these fields:

| Field          | Value                                                       |
| -------------- | ----------------------------------------------------------- |
| `iss`          | Who made it: the URN of the SuperActor or of the node       |
| `aud`          | The URN of whoever it is for. Absent in the control group   |
| `purpose`      | What kind of message it is. See below                       |
| `iat`          | When it was made, in seconds, UTC                           |
| `jti`          | Its unique ID                                               |
| `reply_to`     | In an answer, the `jti` of the message that it answers      |
| `message_type` | In the control group, the message type of the packet        |
| `content`      | An object. Its form depends on the message                  |

**Only the part that opens the envelope may know about Vouchsafe.** Another `format` can then be added without changing anything else. A likely one is `plain`: the same fields without a signature, between a SuperActor and its own node, if signing costs too much. The operator would have to allow it for that SuperActor. The login has already proved who is connected, so `iss` must then be that identity.

A message to another SuperActor is always signed.

| Message                    | `purpose`                                     |
| -------------------------- | --------------------------------------------- |
| To the node, or from it    | A purpose from the configuration              |
| In the control group       | `pan-control-group`                           |
| To one SuperActor          | `pan-control-direct`                          |

So a message made for one use can never be passed off as another.

---

## Talking to the Node

```json
{ "msg_type": "control_plane", "format": "vouchsafe", "body": "<token>" }
```

The same control message carries commands, answers, and questions or news from the node.

A **purpose** is a permission. It names a set of commands and its version, such as `pan-node:peers:v1`, and uses the characters `a-z 0-9 _ : -`. A new version is a new purpose, and a node can support both.

### Checking a command

The node checks in this order, whatever the format:

1. The envelope is valid, was made by the connected SuperActor, and is for this node.
2. The configuration grants that purpose to this SuperActor. This does not count for a purpose that the node does not know.
3. `iat` is within 60 seconds of the node's clock, before or after.
4. The node knows the purpose.
5. It has not carried out a command with this `jti` before.
6. The content makes sense.

Failing one of the first two is a violation (see below). The others are errors.

The check of the time is PAN's own. It never decides whether a token is valid, only whether the node still acts on it. Vouchsafe evaluates tokens without regard to time.

The node remembers each `jti` for as long as its `iat` could still be accepted. Commands from one SuperActor are carried out one after the other, in the order in which they arrive.

### Answers

The `content` of an answer has a `status`:

| `status`   | Meaning                                          |
| ---------- | ------------------------------------------------ |
| `ok`       | Done. `result` depends on the command. Some commands get news later, in further answers |
| `declined` | Understood, but the node will not do it          |
| `error`    | It could not be carried out                      |

`declined` and `error` have a `reason`:

| Reason              | Status     | Meaning                                                |
| ------------------- | ---------- | ------------------------------------------------------ |
| `set_by_config`     | `declined` | It conflicts with the operator's configuration         |
| `limit_reached`     | `declined` | The node allows no more of these                       |
| `wrong_time`        | `error`    | `iat` is too far from the node's clock. The answer has `node_time` |
| `repeated`          | `error`    | A command with this `jti` was carried out already      |
| `unknown_purpose`   | `error`    | The node has no such purpose, or not this version      |
| `invalid_content`   | `error`    |                                                        |

None of these closes the connection.

---

## The Control Group

The group ID with all zeros is reserved for SuperActors. As a connection ID, all zeros already means "the node itself", and no name can ever produce it as a group ID.

A SuperActor uses it like an actor uses any group: it joins with the message types that it understands, and sends with the message type that fits. An activity can use as many message types as it needs. Message types are topics, not permissions, and every SuperActor can use all of them.

**The TTL decides how far a message goes:**

|  TTL | Who can hear it                      |
| ---: | ------------------------------------ |
|    0 | SuperActors on this node             |
|    1 | Also those on direct peers           |
| more | Those further away                   |

Libraries MUST use 0 unless the SuperActor asks for more. So nothing leaves the node by accident.

The operator limits this with `control_group_max_ttl`, which is 0 by default. The node lowers any higher TTL of its own SuperActors to it. For SuperActors on direct peers, it has to be 1. Messages from other nodes that only pass through are not affected, because one node would otherwise cut off all the ones behind it.

This is how SuperActors find each other, and how one can reach all neighbors with a single message. A routing SuperActor, for example, sends its announcement once, with a TTL of 1. Because each message is signed, it should put many routes into one.

Nobody has to answer a message in the group. The node itself sends nothing there: what it has to say goes only to SuperActors with the right purpose.

### Checking a message

The node does not read messages in the group. The library of the receiving SuperActor does, and drops a message unless:

* the envelope is valid, and its purpose is `pan-control-group`,
* its `message_type` is that of the packet,
* its `iat` is recent, and its `jti` was not seen before.

What counts as recent depends on how well the clocks of the nodes agree. The library lets the SuperActor choose, with 60 seconds as the default. Something that must never go backward, such as a route, should also have a sequence number of its own.

A signature shows **who** sent a message, and not whether to trust them. Every SuperActor needs its own rule for that, such as a list of URNs or a vouch.

---

## Talking to One SuperActor

SuperActors that have heard from each other can send directed messages to each other's addresses, like actors do. The envelope has the purpose `pan-control-direct`, and `aud` is the URN of the receiver. The receiving library checks it in the same way.

Directed messages are sealed between nodes. Group messages are not, so the nodes that carry them can read them. Anything confidential belongs in a directed message.

---

## Messages From Outside

`accept_from_outside` decides which messages from other nodes reach the SuperActors here. It applies to the control group and to directed messages alike.

| Setting          | SuperActors here can hear                              |
| ---------------- | ------------------------------------------------------ |
| `none` (default) | Only each other                                        |
| `peers`          | Also SuperActors on direct peers                       |
| `network`        | SuperActors on any node                                |

* With `peers`, a message must have arrived over the connection with the node that it names as its source. The node knows for certain who is at the other end of that connection.
* This includes answers. Two SuperActors on different nodes can only talk if both nodes allow it.
* With `none`, the node tells no peer that it is interested in the control group.
* Whatever the setting, the node still passes such messages on to other nodes.

---

## The `PRIVILEGED` Flag

Packet flag bit 2 marks every packet from a SuperActor. **The node sets it**, and not the SuperActor.

* A packet with the flag is delivered only to SuperActors.
* A packet without the flag is delivered only to ordinary actors.
* A group packet has the flag if, and only if, it is for the control group. A node drops any other from a peer.

If a directed message is for the wrong kind of receiver, the node treats it as if nobody had that address.

In a sealed message, the flags are part of what the seal protects, so no node on the way can remove this one.

The flag is a rule that nodes follow. A node that does not follow it can show a message to anyone, or claim that a SuperActor sent something. This is why messages are signed.

---

## Violations

| Who               | What                                                                          |
| ----------------- | ----------------------------------------------------------------------------- |
| A SuperActor      | Uses a purpose that it was not granted                                        |
| A SuperActor      | Sends its node an envelope that is not valid, not its own, or for another node |
| A SuperActor      | Joins or sends to an ordinary group                                           |
| An ordinary actor | Sends `control_plane`                                                         |
| An ordinary actor | Joins or sends to the control group                                           |
| An ordinary actor | Sends a packet with the `PRIVILEGED` flag                                     |

The node logs it, sends an `error` with `error_type` `violation`, and closes the connection at once.

A SuperActor is then locked out for 30 seconds. During that time its login fails with the reason `locked_out` and `retry_after` in seconds. Only the holder of its key can cause this. Ordinary actors are not locked out, because a new identity costs nothing.

Messages from other nodes are never a violation by anyone here. They are dropped.

---

## The Node's Clock

A SuperActor needs to know roughly what time it is for its node.

* The node's signed helo token contains `iat`, the node's time at that moment.
* Every ping response from a node contains `time`, that node's time in seconds, UTC.
* A `wrong_time` error contains `node_time`.

The SuperActor keeps the difference to its own clock and uses it for its messages. Every message from its node also shows the node's time, so it need not check whether those are recent. It MUST NOT set its own clock by it, because a node can claim any time. This also works for ordinary actors and for devices without a clock.

Handshakes do not use the time at all. Their freshness comes from nonces.

---

## Approving Logins

By default, the configuration alone decides who can log in. The operator can let the node ask a SuperActor about others, separately for actors and for peers.

1. Whoever the configuration admits gets in, without a question.
2. For anyone else, the node asks the connected SuperActors that have the purpose for this and have said that they are ready. The question contains the URN, for a peer also the node ID that it claims, and the credential and tokens from the login.
3. One yes is enough.
4. A no from all of them, no answer within `answer_timeout`, 5 seconds by default, or nobody to ask means that the login is refused.

An answer is for that one connection. Connections that exist already are not affected when the SuperActor goes away.

The node does not evaluate the credentials of a peer itself. What they mean is between the peer and the SuperActor.

---

## What a SuperActor Leaves Behind

* What it configured stays in effect when it disconnects, until it is changed or the node restarts. It is not written to the configuration.
* If the operator changes the configuration while the node runs, that wins too. The limits go back to those in the files, and nodes that were added stay.
* After a node restarts, SuperActors connect again and configure it again. Their own logins depend only on the configuration, so this always works.

---

## The First Purposes

`pan-node` starts with these. They are described in `NodeCommands.md`.

| Purpose              | For                                                           |
| -------------------- | ------------------------------------------------------------- |
| `pan-node:peers:v1`  | Which nodes may connect, which to connect to, and who is connected |
| `pan-node:admit:v1`  | Questions about logins, and the answers                       |
| `pan-node:limits:v1` | Limits and timeouts                                           |

Later: `pan-node:status:v1` for monitoring, with totals and never packets, and `pan-node:routes:v1` for asking the core to change its routing table.

---

## Example: A Node Joins

Node A runs a network join manager and accepts messages from `peers`. Node C wants to join the network, and does not know where it belongs. Its operator has put A into its `connect_to`, together with a credential for this network.

1. **C connects to A's peer port** and logs in with the credential. A does not know C.
2. A asks its join manager, which looks at the credential and says yes. C is now a peer of A.
3. C's SuperActor sends to the control group with a TTL of 1: "I am new here, and this is what I can offer." The join manager hears it and answers with a directed message.
4. The join manager decides that C belongs next to node D. It asks D's manager, which it knows already, and that one tells D to accept C.
5. The join manager sends C's SuperActor the address, node ID and URN of D, and that one tells C to connect to it.

Every node was configured only by its own SuperActor. No ordinary actor took part, and the peer handshake proved who C is.
