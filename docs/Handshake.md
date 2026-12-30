# PAN Handshake

## Purpose

The handshake lets two parties prove who they are before they exchange anything else. The same three steps are used when:

* an **actor** connects to a node, and
* a **node** connects to another node.

The side that connects is the **caller**. The side that accepts is the **node**.

The node always identifies itself first. The caller reveals nothing until it has decided to continue.

```text
Caller                                   Node
  | 1. helo { nonce }                      |
  |--------------------------------------->|
  | 2. helo { helo_token }                 |
  |<---------------------------------------|
  |   caller verifies, then decides        |
  | 3. auth { token, ... }                 |
  |--------------------------------------->|
  | 4. auth.ok { ... }  or  auth.failed    |
  |<---------------------------------------|
```

---

## Rules for All Tokens

Every token is a Vouchsafe attestation.

* `exp` MUST be absent, and so must `nbf`. Vouchsafe adds `nbf` by default, so it has to be set to null when the token is created. A node may have no correct clock.
* `iat` MUST NOT be used to accept or reject a token in the handshake. In the helo token, it tells the caller what time it is for the node.
* Freshness comes from nonces only.
* A nonce is a random UUID, never used again.
* The issuer's identity is always taken from the verified token, never from another field.

| Purpose          | Used for                                      |
| ---------------- | --------------------------------------------- |
| `pan-helo`       | A node identifying itself                     |
| `pan-login`      | An actor logging in                           |
| `pan-peer-login` | A node logging in to another node             |
| `pan-superactor-login` | A SuperActor logging in (see `SuperActors.md`) |
| `actor-connect`  | Admission: this identity may connect as an actor |
| `node-connect`   | Admission: this identity may connect as a node   |

A token MUST NOT be accepted for a purpose other than its own.

---

## Step 1: Helo

```json
{ "msg_type": "helo", "nonce": "<caller nonce>" }
```

It contains nothing else. The caller MUST NOT send anything that identifies it.

---

## Step 2: The Node Identifies Itself

```json
{ "msg_type": "helo", "helo_token": "<token>" }
```

| Claim             | Required | Description                                                  |
| ----------------- | -------- | ------------------------------------------------------------ |
| `purpose`         | yes      | `pan-helo`                                                   |
| `nonce`           | yes      | The caller's nonce                                           |
| `node_nonce`      | yes      | A new nonce from the node                                    |
| `node_id`         | yes      | The node's ID, derived from its URN (see `NodeAdvertisement.md`) |
| `cert_sha256`     | with TLS | List of certificate fingerprints, see below                  |
| `hostnames`       | no       | Hostnames the operator says this node serves                 |
| `server_name`     | no       | Name to show to people                                       |
| `welcome_message` | no       | Message to show to people                                    |

A **fingerprint** is the SHA-256 hash of the certificate in DER form, as 64 lowercase hex digits. It is a list so that an old and a new certificate can both be named during a renewal, or the certificate of a proxy.

`hostnames` and any proxy certificate come from the operator's configuration, never from the incoming request.

### What the caller checks

1. The token is valid and its purpose is `pan-helo`.
2. `nonce` is the one it sent.
3. `node_id` matches the ID derived from the issuer's URN.
4. The link:

| Result         | When                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------ |
| **Verified**   | The connection's certificate is in `cert_sha256`                                                 |
| **Verified**   | The TLS library or browser accepted a CA-issued certificate for the host, and `hostnames` lists that host |
| **Unverified** | Anything else, including every connection without TLS                                            |

If 1, 2 or 3 fails, the caller disconnects.

A caller that accepts a self-signed certificate MUST check the fingerprint. On an unverified link, someone may be in between.

### Deciding to trust the node

Verification shows which node answered. Whether to trust it is a separate decision, as with an SSH host key.

* **For an actor,** the app decides. It is given the full URN, whether the link was verified, and the node's name and message. It may know the URN already, remember it from before, or ask the user.
* **For a node,** the URN MUST be the one that the operator gave for this address, and the link SHOULD be verified.

---

## Step 3: The Caller Logs In

```json
{
  "msg_type": "auth",
  "token": "<login token>",
  "credential": "<token>",
  "tokens": ["<token>"],
  "resume": "<connection ID>"
}
```

Only `token` is required.

### The login token

It proves that the caller holds its key right now, and it works only once, at this node.

| Claim     | Description                                          |
| --------- | ---------------------------------------------------- |
| `purpose` | `pan-login` for an actor, `pan-peer-login` for a node |
| `nonce`   | The node's `node_nonce`                              |
| `aud`     | The node's URN                                       |

### The credential

A node may admit only certain identities. Its operator can list them directly, or trust someone else to vouch for them.

A Vouchsafe vouch covers one specific token. A login token is new every time, so nobody can vouch for it in advance. Vouched callers therefore also send a **credential**:

* `credential` is a reusable attestation by the caller, with the purpose `actor-connect` or `node-connect`.
* `tokens` holds the vouches that connect it to someone the operator trusts, and any revocations.

A credential is not secret and proves nothing by itself. Someone who copies it cannot use it, because they cannot make the login token that goes with it.

### Resuming

An actor that lost its connection can send its previous connection ID in `resume`. The node gives it back if the identity is the same and the reconnect time has not run out. Otherwise the actor gets a new one. This is not an error.

The old connection may still look open to the node, because an actor usually notices a broken connection first. The node then closes the old one and gives the ID to the new one.

Nodes do not use `resume`.

---

## Step 4: The Node Decides

The node checks, in this order:

1. The login token is valid, and has the right `purpose`, `nonce` and `aud`. The nonce is now used up, whatever the result.
2. The caller is admitted, by the first of these that applies:
    * The operator allows anyone to connect. This applies to actors only.
    * The issuer of the login token is on the operator's list for the admission purpose.
    * For actors, `credential` was issued by the **same URN** as the login token, and its trust chain leads to someone on the operator's list for that purpose.

If the operator's list cannot be read, nobody is admitted through it.

### Success

To an actor:

```json
{ "msg_type": "auth.ok", "node_id": "…", "conn_id": "…", "resumed": false }
```

From now on the actor uses these IDs in every packet.

### Failure

```json
{ "msg_type": "auth.failed", "reason": "not_admitted", "message": "…" }
```

| Reason          | Meaning                                        |
| --------------- | ---------------------------------------------- |
| `invalid_token` | The login token was not valid for this login   |
| `not_admitted`  | This identity may not connect here             |
| `unavailable`   | The node cannot accept a connection now        |
| `locked_out`    | Only for SuperActors. `retry_after` says how many seconds are left |

The node then closes the connection. The reason does not say more, so that it does not help someone who is guessing.

---

## Node to Node

Nodes use the same steps, with these additions.

* Messages are node control packets (type `0x80`), in the binary format.
* The source node ID in each packet MUST match the ID derived from the sender's URN once that is known.
* The operator has two lists: the nodes to connect to, and the nodes that may connect. Being in one does not mean being in the other.
* A node is admitted if its own URN is on the second list. The node does not evaluate a `credential` itself, because an agreement with one operator is not an agreement with everyone that operator vouches for. It can pass the credential on to a SuperActor, which decides (see `SuperActors.md`).
* A node MUST NOT record anything about a peer, or change anything about an existing peer, until step 4 has succeeded.

### Agreeing on routing

The caller lists the routing protocols it supports, most preferred first, in `auth`:

```json
"routing": { "node": ["<protocol ID>"], "group": ["<protocol ID>"] }
```

The node answers with the first of each that it also supports, or null:

```json
{ "msg_type": "auth.ok", "routing": { "node": "<protocol ID>", "group": null } }
```

Protocol IDs are listed in `WireFormats.md`.

### Two connections between the same nodes

Two nodes may dial each other at the same moment, or a node may reconnect before its peer has noticed that the old connection is gone.

* **Both connections dialed by the same node:** keep the newer one.
* **Dialed by different nodes:** keep the one dialed by the node with the lower node ID.

---

## Time Limits

| Setting         | Default | Notes                                                       |
| --------------- | ------: | ----------------------------------------------------------- |
| Helo timeout    |     3 s | From connecting to step 1                                   |
| Actor login     |   120 s | From step 2 to step 3. An app may be asking its user a question |
| Peer login      |    10 s | From step 2 to step 3                                       |

A node MUST limit the number of connections that have not logged in, and the size of messages it accepts from them.

If a user takes longer than the limit, the app connects again and continues without asking, provided the URN is the same.

---

## What the Handshake Does Not Do

* It does not encrypt the connection. TLS does.
* It does not prove an actor's identity to other actors. They can use Vouchsafe in their own messages.
* It does not protect a connection without TLS from someone in between.

---

## Required Invariants

1. The node identifies itself before the caller does.
2. A login token is accepted once, by the node it names, on the connection its nonce was sent on.
3. A connection logs in at most once. Any further `auth` is an error.
4. Until login succeeds, every message other than `helo` and `auth` closes the connection.
5. A credential is accepted only from the identity that issued it.
6. A failure to check something is a refusal.
