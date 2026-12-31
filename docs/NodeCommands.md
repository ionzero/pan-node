# Node Commands

The commands that SuperActors can give `pan-node`. How they are carried and checked is in `SuperActors.md`.

These are not part of the PAN protocol. Another node implementation can have others, or adopt these under the same names.

In every command, `content` has a `command` and its parameters. An answer has a `status` and, if it is `ok`, a `result`.

---

## `pan-node:peers:v1`: Connections to Other Nodes

| `command` | Parameters                          | Effect                                                  |
| --------- | ----------------------------------- | ------------------------------------------------------- |
| `accept`  | `node_id`, `urns`, `seconds`        | Lets this node connect to us                            |
| `connect` | `node_id`, `urns`, `url`, `credential`, `tokens` | Connects to this node, and keeps trying    |
| `remove`  | `node_id`                           | Undoes both, and closes the connection                  |
| `list`    |                                     | Returns `peers`                                         |
| `watch`   |                                     | Like `list`, and then reports every change              |

* `urns` is a list with every URN that this node may have, usually one. From then on, the node believes nothing else about this node ID.
* `seconds` limits how long a node may log in. A connection that exists by then stays open. Without it, there is no limit.
* `credential` and `tokens` are optional. They are shown to the other node, which may ask a SuperActor of its own whether to admit us.
* `connect` answers at once, before there is a connection. Use `watch` to learn when there is one.
* `remove` also closes the connection of a node that was let in by an answer to a login question.

### What the configuration says stays

* Asking for what is in the configuration already is `ok`, and changes nothing.
* `connect` with another `url`, a URN that the configuration does not have for this node, and `remove` are `declined` with the reason `set_by_config`.
* SuperActors can add up to `max_added_peers` nodes, 1000 by default. After that, the reason is `limit_reached`.

Everything they add is forgotten when the node stops.

### `peers`

A list of all nodes that are known or connected:

```json
{
  "node_id": "…",
  "urns": ["urn:vouchsafe:…"],
  "urn": "urn:vouchsafe:…",
  "connected": true,
  "direction": "outbound",
  "accept": false,
  "expires_in": 30,
  "url": "wss://node.example.org:5874",
  "in_config": false
}
```

* `urn` and `direction` are there only while it is connected. `urn` is the one that it logged in with. `outbound` means that we dialed it.
* `accept` says whether it may connect to us, and `expires_in` for how many more seconds, if that is limited.
* `url` is there only if we dial it.

### News

After `watch`, for each change:

```json
{ "status": "ok", "event": "connected", "peer": { "urn": "…", "node_id": "…", "direction": "inbound" } }
```

`event` is `connected` or `disconnected`. It comes as a further answer to the `watch` command, so `reply_to` is the `jti` of that one. It ends with the connection of the SuperActor.

---

## `pan-node:admit:v1`: Who May Log In

The node asks only about identities that its configuration does not admit, and only if the configuration says that it should ask:

* `ask_superactor: true` in `actors.json5` is for actors.
* `ask_superactor: true` in `peer_server`, in `config.json5`, is for nodes.

| `command` | Parameters                      | Effect                                              |
| --------- | ------------------------------- | --------------------------------------------------- |
| `ready`   | `logins`: `actor`, `peer`, both or none | From now on, the node asks us about these   |
| `allow`   | `reply_to` is the question      | Lets this one in                                    |
| `refuse`  | `reply_to` is the question      | Does not                                            |

### The question

```json
{
  "question": "login",
  "kind": "peer",
  "node_id": "…",
  "urn": "urn:vouchsafe:…",
  "credential": "<token>",
  "tokens": ["<token>"]
}
```

* The node has checked that the caller really is `urn`.
* `node_id` is there only for a peer. It is what the caller **claims** to be. The node does not ask if it knows that this ID belongs to another URN.
* It has **not** checked `credential` and `tokens`. They are whatever the caller sent, and may be missing.
* Several SuperActors can be ready. Each gets the question, and one yes is enough.
* An answer has to come within `answer_timeout`, 5 seconds by default. After that, or if everyone refused or left, the login is refused.
* `result` has `counted`. It is `false` if the answer came too late, or was not needed any more.

A yes is for that one login. When the same caller connects again, the node asks again. To let a node in for longer, use `accept`.

---

## `pan-node:limits:v1`: Limits and Timeouts

For reacting while something is going on, such as messages that pile up.

| `command` | Parameters | Effect                                                             |
| --------- | ---------- | ------------------------------------------------------------------ |
| `list`    |            | Returns `limits`                                                   |
| `set`     | `limits`   | Changes these limits. If one is not possible, none of them changes |
| `reset`   | `names`    | Goes back to the configuration, for these limits or for all        |

```json
{ "command": "set", "limits": { "actor_server.max_queue_bytes": 100000, "routing.restart_window": 0 } }
```

* A name is the section and the setting in `config.json5`, with a dot in between.
* Only numbers that limit something can be changed. Everything about who may do what stays with the operator, and so do the ports, `routing.max_ttl`, and all that needs a restart.
* A new limit counts from the next time that the node needs it, and no connection is closed. A queue that is now too long gets shorter with the next message.
* Changes end when the node restarts, or when the operator lets it read its configuration again.

Every answer has `limits`, a list of all of them:

```json
{ "name": "actor_server.max_queue_bytes", "value": 100000, "in_config": 1048576 }
```

`in_config` is the value in the configuration, or the default. If a change should stay, the operator has to write it there.
