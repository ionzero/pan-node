# PAN Sealed Messages

## Purpose

Every directed message that travels between nodes is encrypted, so that only the destination node can read it. There is no unsealed option.

Sealing needs only the destination node's advertisement (see `NodeAdvertisement.md`). There is no handshake, no session and no reply.

Actors are not involved. The sender's node seals a message, and the destination node opens it. A message between two actors on the same node never leaves it and is not sealed.

---

## What It Protects

Sealing prevents **snooping by the nodes in between**. They see which node sent a packet and which node it is for. They do not see the payload or which actors are talking.

It does not:

* **Prove who sent the message.** The source node is in the clear and is not authenticated. An application that needs proof uses a Vouchsafe token as its payload.
* **Hide which nodes are talking.** The network needs both addresses to route, to report failures and to notice misuse.
* **Protect content from the two end nodes.** Actors that need that encrypt their own payloads.
* **Cover group messages.** They have no single recipient.

---

## Packet Layout

A sealed message uses packet type `0x82` and the standard routing envelope:

| Envelope field     | Value                                  |
| ------------------ | -------------------------------------- |
| From Node ID       | The sender's node                      |
| From Connection ID | `NULL_ID`                              |
| To Node ID         | The destination node                   |
| To Connection ID   | The `key_id` the message is sealed to  |
| Message ID         | The original message ID, unchanged     |
| TTL, Flags         | As the actor set them                  |

The payload, for the suite defined in 1.0:

| Offset | Size | Contents                                 |
| -----: | ---: | ---------------------------------------- |
|      0 |   32 | Ephemeral public key                     |
|     32 |    … | Ciphertext, including a 16-byte tag      |

The encrypted content:

| Offset | Size | Contents                       |
| -----: | ---: | ------------------------------ |
|      0 |   16 | Sending actor's connection ID  |
|     16 |   16 | Receiving actor's connection ID |
|     32 |    … | The actor's payload            |

Sealing adds **80 bytes** to a message.

An actor's payload may still be up to 16 KiB. The payload limit for this packet type is therefore 16 KiB plus 80 bytes.

---

## Suite

PAN 1.0 defines one suite, which every node MUST support:

```text
hpke-x25519-sha256-chacha20poly1305
```

This is HPKE (RFC 9180) in base mode, with DHKEM(X25519, HKDF-SHA256), HKDF-SHA256 and ChaCha20-Poly1305.

```text
info = "pan-sealed-v1"
aad  = From Node ID + To Node ID + key_id + Message ID + Flags
```

The `aad` is not sent. It ties the message to its envelope, so that a node on the way cannot change the source, destination, message ID or flags of a real message without the receiver noticing. TTL is left out because it changes at each hop.

The packet does not name the suite. The `key_id` identifies the key, and the receiver knows which suite each of its keys uses. A different suite may define a different payload layout.

---

## Sealing

```text
seal(packet):
    A = advertisement for packet.to.node_id
    K = first key in A.keys whose suite we support

    if there is no such key:
        undeliverable(packet, no_key)
        return

    encrypt the two connection IDs and the payload to K
    send as packet type 0x82
```

If the sender's node already knows that it has no route, it need not seal the message. A message is `undeliverable` with the reason `no_route` then.

Sealing and opening can take different amounts of time. A node MUST NOT let that change the order of messages from one actor to another.

---

## Opening

```text
open(sealed, ingress):
    if we do not have the private key for key_id:
        undeliverable(sealed, ingress, no_key)
        return

    if seenMessages contains (from.node_id, message_id):
        drop
        return

    decrypt, and drop the packet if that fails
    add (from.node_id, message_id) to seenMessages

    if the actor is connected:
        deliver as an ordinary directed message
    else:
        undeliverable(sealed, ingress, no_actor)
```

The actor receives a normal directed message, with the source node from the envelope and the source connection from the encrypted content.

A node MUST drop an unsealed directed packet (`0x01`) that arrives from a peer.

The seen-message cache stops duplicates and quick replays. An application that must never accept an old message twice should number its messages.

---

## What a Seal Does Not Do

A seal keeps the nodes **on the way** from reading a message. It is only as good as the key, and the key comes from an advertisement that others pass on. A node on the way that pretends to be the destination, with a key of its own, can read what is sealed to it. The destination's entry in the list of known nodes prevents that (see `NodeAdvertisement.md`).

The destination's own node opens the message, so it can always read it. An application that needs more than this encrypts for the other actor itself.

---

## Keys

Key rotation is described in `NodeAdvertisement.md`. The operator chooses how often keys change, and can force a change at any time.

A sender always has the destination's latest advertisement if it has a route, so messages sealed to an old key are rare. `KEY_GRACE` covers messages already on their way.

---

## Required Invariants

1. A directed message MUST NOT travel between nodes unsealed.
2. A node MUST support the 1.0 suite.
3. Actor connection IDs MUST NOT appear outside the encrypted content.
4. A node MUST use a new ephemeral key for every message.
5. A message whose envelope does not match its `aad` MUST be dropped.
