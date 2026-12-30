# Node Commands

The commands that SuperActors can give `pan-node`. How they are carried and checked is in `SuperActors.md`.

These are not part of the PAN protocol. Another node implementation can have others, or adopt these under the same names.

In every command, `content` has a `command` and its parameters. An answer has a `status` and, if it is `ok`, a `result`.

---

## `pan-node:peers:v1`: Connections to Other Nodes

| `command` | Parameters                          | Effect                                                  |
| --------- | ----------------------------------- | ------------------------------------------------------- |
| `accept`  | `urn`, `seconds`                    | Lets this node connect to us                            |
| `connect` | `urn`, `url`, `credential`, `tokens` | Connects to this node, and keeps trying                |
| `remove`  | `urn`                               | Undoes both, and closes the connection                  |
| `list`    |                                     | Returns `peers`                                         |
| `watch`   |                                     | Like `list`, and then reports every change              |

* `seconds` limits how long a node may log in. A connection that exists by then stays open. Without it, there is no limit.
* `credential` and `tokens` are optional. They are shown to the other node, which may ask a SuperActor of its own whether to admit us.
* `connect` answers at once, before there is a connection. Use `watch` to learn when there is one.
* `remove` also closes the connection of a node that was let in by an answer to a login question.

### What the configuration says stays

* Asking for what is in the configuration already is `ok`, and changes nothing.
* `connect` with another `url`, and `remove`, are `declined` with the reason `set_by_config`.
* SuperActors can add up to `max_added_peers` nodes, 1000 by default. After that, the reason is `limit_reached`.

Everything they add is forgotten when the node stops.

### `peers`

A list of all nodes that are allowed to connect, that we connect to, or that are connected:

```json
{
  "urn": "urn:vouchsafe:…",
  "node_id": "…",
  "connected": true,
  "direction": "outbound",
  "accept": false,
  "expires_in": 30,
  "url": "wss://node.example.org:5874",
  "in_config": false
}
```

* `direction` is there only while it is connected. `outbound` means that we dialed it.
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

```js
actor_auth_manager: {
  order: ['local', 'ask'],
  methods: {
    local: { type: 'local', trusted_actors_config_file: 'trusted_actors.json' },
    ask: { type: 'superactor' }
  }
},
peer_server: { peering: { ask_superactor: true } }
```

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
  "urn": "urn:vouchsafe:…",
  "credential": "<token>",
  "tokens": ["<token>"]
}
```

* The node has checked that the caller really is `urn`.
* It has **not** checked `credential` and `tokens`. They are whatever the caller sent, and may be missing.
* Several SuperActors can be ready. Each gets the question, and one yes is enough.
* An answer has to come within `answer_timeout`, 5 seconds by default. After that, or if everyone refused or left, the login is refused.
* `result` has `counted`. It is `false` if the answer came too late, or was not needed any more.

A yes is for that one login. When the same caller connects again, the node asks again. To let a node in for longer, use `accept`.
