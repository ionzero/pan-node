# PAN Node Advertisement

## Purpose

A node advertisement is a signed statement by a node: **this is who I am, and this is how to send me something only I can read.**

It is a Vouchsafe attestation. Anyone can verify it without contacting the node, a server or a certificate authority.

The advertisement is separate from routing. A routing plugin carries it, but does not define it, so changing plugins does not change who a node is, or the encryption. In 1.0, nodes pass it to their peers along with their routes (see `NodeRouting.md`).

---

## Node IDs

A node ID is a random UUID that the operator puts in the node's configuration. It is part of the address of every actor on the node, and other nodes use it to find the way. **It never changes**, not even when the node gets new keys.

An ID proves nothing by itself. A node proves who it is with a Vouchsafe identity, and every node decides for itself which URNs it believes for an ID:

* An operator lists the nodes that they know, each with its ID and one or more URNs. An ID and a URN that belong together are a **pairing**.
* **For a node in the list, only those URNs are ever believed**, whether it is connected directly or far away.
* A direct peer MUST be in the list, with the right URN. The only exception is a peer that a SuperActor let in (see `SuperActors.md`). As long as it is connected, the URN that it logged in with is its pairing.
* About other nodes, which it only hears of, the operator chooses:

| `only_known_nodes` | A distant node that is not in the list                         |
| ------------------ | -------------------------------------------------------------- |
| `false` (default)  | Its advertisement is taken at face value                       |
| `true`             | Does not exist: no route to it is used, or passed on to others |

**Face value means that any node on the way could pretend to be a distant one.** It would then receive the messages for that node, and could read them. This is a decision about how much to trust the network. Nodes that matter can be put in the list, even if they never connect directly.

The list says only who the nodes are, and where they can be reached. Which of them a node connects to, and which it accepts, is a setting of its own. So all nodes of an operator can share one list, and a node ignores its own entry. Entries for nodes that never connect directly are normal.

### Changing the key of a node

1. The operators of its peers, and all others who have it in their lists, add the new URN next to the old one.
2. The node starts to use the new identity. Its ID and all addresses stay the same.
3. The others remove the old URN.

A node logs it when a distant node that is not in its list has another URN than before. That can be right, but it can also be someone else.

### Two nodes with one ID

That is a mistake, most likely a copied configuration. Messages then go to one or the other. A node that hears of its own ID with another URN MUST NOT accept it, and SHOULD tell its operator.

---

## Contents

Alongside the standard Vouchsafe fields, the token carries:

| Claim         | Required | Description                                      |
| ------------- | -------- | ------------------------------------------------ |
| `purpose`     | yes      | `pan-node-advertisement`                         |
| `adv_version` | yes      | Version of this format. `1` for this document    |
| `node_id`     | yes      | The node's ID, as above                          |
| `sequence`    | yes      | Goes up with every new advertisement, such as a key change |
| `keys`        | yes      | Encryption keys the node accepts, preferred first |

Each entry in `keys`:

| Field    | Description                                          |
| -------- | ---------------------------------------------------- |
| `suite`  | Name of the complete encryption scheme               |
| `key_id` | Random UUID identifying this key                     |
| `public` | The public key, base64url encoded, in the suite's format |

Example:

```json
{
  "purpose": "pan-node-advertisement",
  "adv_version": 1,
  "node_id": "…",
  "sequence": 48213,
  "keys": [
    { "suite": "hpke-x25519-sha256-chacha20poly1305", "key_id": "…", "public": "…" }
  ]
}
```

---

## Versioning

Two things can change independently: the advertisement format and the encryption schemes.

### Encryption suites

A `suite` names everything both ends must agree on: key type, key agreement, key derivation and cipher. Individual algorithms are never negotiated separately.

* A node MAY offer several suites at once. During a transition it offers the old and the new.
* A sender uses the first entry in `keys` whose suite it supports.
* A sender MUST ignore entries with an unknown suite. They are not an error.
* Every sealed message names the `key_id` it used. The receiver knows which suite that key belongs to, so it never guesses.
* Every node MUST offer the suite defined for PAN 1.0 in `SealedMessages.md`, until a later version of PAN retires it.

This lets nodes using different schemes share a network. Because the whole list is signed, a relay cannot remove the stronger option to force a weaker one.

If a sender supports none of the offered suites, it cannot send directed messages to that node. Nothing is ever sent unsealed instead.

### Advertisement format

* New optional claims can be added without changing `adv_version`. Receivers MUST ignore claims they do not know.
* `adv_version` changes only when an older receiver would misunderstand the token.
* `purpose`, `node_id` and `sequence` keep their meaning in every version. A receiver that does not support a version can still verify the advertisement, route to the node and pass the advertisement on. It MUST ignore everything else in the token, including `keys`.

---

## Time

PAN nodes may have no correct clock, so advertisements do not depend on one.

* `nbf` and `exp` MUST be absent. Vouchsafe adds `nbf` by default, so it has to be set to null when the token is created.
* `iat` MUST NOT be used to decide whether an advertisement is valid.
* The highest `sequence` is the newest advertisement.

A node MUST save its sequence number, also when its identity changes, and MUST NOT reuse a lower one after a restart. Saving a number somewhat ahead of the current one avoids writing to disk each time.

If the saved number is lost, a node SHOULD go on from the current time in seconds. That is higher than any number it can have used, unless its clock was once wrong. The clock is only for this case, and never lowers the number.

---

## Verification

A receiver accepts an advertisement only if:

1. The Vouchsafe token is valid.
2. `purpose` is `pan-node-advertisement`.
3. `node_id` is a valid ID, and not that of the receiver itself.
4. `sequence` is higher than that of the advertisement it has for this node ID.

It **believes** the advertisement if the issuer's URN is one of those that the node may have (see "Node IDs"). One that it does not believe has no effect. It never replaces one that is believed, and is replaced by it whatever the numbers are. The list can change at any time, so a node MAY keep such an advertisement in case it is believed later.

None of this shows that the node is trustworthy.

---

## Key Rotation

A node replaces its encryption keys regularly, giving each a new `key_id`. It keeps an old private key for `KEY_GRACE` after it stops advertising it, then deletes it. After that, recorded messages sealed to that key cannot be read, even if the node is later compromised.

| Setting        | Default | Notes                                              |
| -------------- | ------: | -------------------------------------------------- |
| `KEY_LIFETIME` |  1 hour | How long a key is advertised                       |
| `KEY_GRACE`    |   5 min | Must be longer than a new advertisement takes to cross the network |

These settings belong to the operator, and each node may use its own.

The operator can also force a rotation at any time. The reference node does this on `SIGHUP`, and then also reads its configuration and its certificate again. The new key is advertised immediately.

How the keys are used is described in `SealedMessages.md`.
