# PAN Node Advertisement

## Purpose

A node advertisement is a signed statement by a node: **this is who I am, and this is how to send me something only I can read.**

It is a Vouchsafe attestation. Anyone can verify it without contacting the node, a server or a certificate authority.

The advertisement is separate from routing. A routing plugin carries it, but does not define it, so changing plugins does not change node identity or encryption. In 1.0, nodes pass it to their peers along with their routes (see `NodeRouting.md`).

---

## Node IDs

A node's ID is derived from its Vouchsafe URN:

```text
node_id = UUIDv5(PAN_ROOT_ID, urn)
PAN_ROOT_ID = 219dd24f-63c4-5e35-b886-da1b21ecc0e0
```

The full URN is used, label included. Anyone holding the advertisement can check that the ID belongs to its signer, so no node can claim another's ID.

A node with a new identity has a new ID. This should be rare, because operators approve peers by URN.

### Changing identity

A node can change identity gradually, with no protocol support:

1. It runs both identities and advertises both node IDs.
2. New actors connect under the new ID.
3. Existing actors keep the old ID until they leave.
4. The node retires the old identity.

The old identity can vouch for the new one, so that peers know the change is genuine.

---

## Contents

Alongside the standard Vouchsafe fields, the token carries:

| Claim         | Required | Description                                      |
| ------------- | -------- | ------------------------------------------------ |
| `purpose`     | yes      | `pan-node-advertisement`                         |
| `adv_version` | yes      | Version of this format. `1` for this document    |
| `node_id`     | yes      | Derived from the URN, as above                   |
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

A node MUST save its sequence number together with its identity, and MUST NOT reuse a lower one after a restart. Saving a number somewhat ahead of the current one avoids writing to disk each time.

If the saved number is lost, a node SHOULD go on from the current time in seconds. That is higher than any number it can have used, unless its clock was once wrong. The clock is only for this case, and never lowers the number.

---

## Verification

A receiver accepts an advertisement only if:

1. The Vouchsafe token is valid.
2. `purpose` is `pan-node-advertisement`.
3. `node_id` matches the ID derived from the issuer's URN.
4. `sequence` is higher than any it has seen from that node.

Verification shows that the node is who it says. It does not show that the node is trustworthy.

---

## Key Rotation

A node replaces its encryption keys regularly, giving each a new `key_id`. It keeps an old private key for `KEY_GRACE` after it stops advertising it, then deletes it. After that, recorded messages sealed to that key cannot be read, even if the node is later compromised.

| Setting        | Default | Notes                                              |
| -------------- | ------: | -------------------------------------------------- |
| `KEY_LIFETIME` |  1 hour | How long a key is advertised                       |
| `KEY_GRACE`    |   5 min | Must be longer than a new advertisement takes to cross the network |

These settings belong to the operator, and each node may use its own.

The operator can also force a rotation at any time. The reference node does this on `SIGHUP`, and then also loads a renewed certificate, but does not read its configuration again. The new key is advertised immediately.

How the keys are used is described in `SealedMessages.md`.
