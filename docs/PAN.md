# PAN for Developers

PAN, the Peer Application Network, is a different way to build networked applications. For decades that has meant a client and a server. In PAN there is no application server: programs find each other and talk as equals.

It lets you build what you want without the baggage: peer-to-peer applications, or any other kind, without learning network protocols, partition algorithms or blockchains. Build your application well, and it works in a tent in the Sahara as well as in a cafe in New York.

You write an **actor**: a program that connects to a PAN **node**, joins **groups**, and sends and receives messages. The node passes messages along. Everything your application *does* happens in actors.

```js
const room = actor.join_group('lobby', {
    'chat': ({ message }) => show(message.payload)
});

room.send('chat', 'Hello, everyone');
```

If you can use `element.on('click', fn)`, you can write an actor.

> **Status:** this describes PAN 1.0, which is still being built. [What works today](#what-works-today) lists the gaps.

---

## Why PAN Exists

PAN exists to give ordinary developers three things:

* **Resilience.** Nothing in the middle has to survive for your application to keep working. Nodes can be replaced, actors can run in several places, and a network that is cut in two keeps working on both sides.
* **Simplicity.** You join groups, send messages and handle the ones you receive. A junior developer can build something real with that.
* **Sovereignty.** You decide where your application runs, which nodes it uses and who it trusts. You need nobody's permission.

**You choose how much of each you want.** A weekend project can be one actor on a laptop, using someone else's node. If it matters more, run several copies of that actor in different places. If it has to be entirely yours, run the nodes too. The application's code is much the same in every case.

This is possible because an application in PAN is not a thing running on a server. It is an **agreement**: which groups to use, which types of message to send, and what they mean. Any program that follows the agreement takes part, wherever it runs and whoever wrote it.

That has some welcome side effects. Anyone can add a bot, a bridge or a better client without being given an API. And an application can carry on after its publisher has moved on, because the people using it can run it themselves.

---

## Isn't a Node Just Another Server?

Yes and no. A node is a program that listens for connections, so in that sense it is a server. But think of it as a **Wi-Fi access point**: necessary, but not important.

Your laptop needs an access point. It does not need any particular one. You connect at home, at work or in a cafe, and everything still works, because nothing of yours lives in the access point.

A PAN node is the same. It passes messages along and knows nothing about your application. It holds none of your application's data, runs none of its code, and can be swapped for another.

An application server is the opposite. It *is* the application. When it goes, so does everything else.

---

## What Disappears

The best way to see what PAN changes is to look at what you no longer need.

### Servers

There is no application server to host, patch, scale or pay for, and no virtual machine with a public address. If your application needs something that is always on, that is an actor too. You can run every actor your application needs from your basement.

You don't have to learn serverless functions, Kubernetes or cloud operations either. You can use them, because an actor runs anywhere a program runs. You just don't need them to start, or to grow.

### Inbound connections

Actors connect out to a node. Nodes listen, and nothing else does. There are no firewall holes, port forwarding or public addresses to arrange. If a machine can reach a node, it can run any part of your application.

### Most of your attack surface

Your application has no open port, so there is nothing to scan, and nobody can connect to it and try to break in. An attacker cannot ride a bug in your web server to a shell, because you have no web server.

All that reaches an actor is messages, of the types it asked for or sent to it directly. It discards what it does not understand. What is left to defend is small and in one place: **the code that reads a payload.** Treat payloads as untrusted input. Never pass one to a shell, a database query or `eval` unchecked.

Nodes do listen, so their operators have to keep them secure. But someone who breaks into a node has broken into a message relay, not into your application or the machines its actors run on.

### Permission

You don't register a domain name, buy a certificate, open a cloud account or get approved by a store. Build the application and connect to a node, or run your own.

### Lock-in, and being locked out

Group names do not belong to a node, so your users can move and keep using the same ones.

* If a node is blocked or treats you badly, use another.
* If every node you know is blocked, start one.
* If the internet is blocked, run a node on a Raspberry Pi that is its own Wi-Fi access point, or on a phone. Everyone in range has a working network.

A node or a connection can be blocked. The application can't, because there is no one place to block it. A new node reaches the people who connect to it, and everyone else once its operator links it to other nodes.

### The middleman in trust

Usually, someone in the middle tells you who to trust: a certificate authority, a login provider, or the application's own server. With [Vouchsafe](https://getvouchsafe.org), identities are cryptographic keys that people make for themselves. Anyone can check them, even offline.

People can also vouch for each other, with signatures anyone can verify. Who to believe is decided by you, on your own machine.

---

## How It Fits Together

```text
 actor ──┐                                   ┌── actor
 actor ──┤── node ───── node ───── node ─────┤
 actor ──┘                │                  └── actor
                        actor
```

| Term             | What it is                                                                     |
| ---------------- | ------------------------------------------------------------------------------ |
| **Actor**        | Your program. A chat client, a sensor, a bot, a service. All actors are equal   |
| **Node**         | Passes messages between actors, and to other nodes. Barely more than a network switch |
| **Network**      | Nodes whose operators have chosen to connect them. There can be many separate networks |
| **Group**        | A named place to send messages. Everyone who joined it can receive them        |
| **Message type** | What kind of message it is, such as `chat`. Actors receive only the types they ask for |
| **Payload**      | Your data. Up to 16 KiB of bytes, which PAN never looks at                      |

There are two ways to send:

* **Group message:** to everyone in a group who asked for that message type.
* **Direct message:** to one actor, using the address from a message it sent you.

That is the whole model. Presence, history, search, file transfer and permissions are not in PAN. You build the ones you need from these two.

PAN is a protocol, not a particular program or transport. Today's node and library use WebSockets because they work nearly everywhere, but your application should not depend on it.

---

## A Complete Application

This is a working group chat. There is no server part to write.

```js
// chat.mjs
import readline from 'node:readline';
import PanActor from '@ionzero/pan-actor';
import { Identity } from 'vouchsafe';

// Every copy of this application uses the same app ID. Make your own once,
// with crypto.randomUUID(), and never change it.
const APP_ID = '6f1c2f0e-3a55-4c1e-9d0b-52f6a1c7e8d4';

// The node we expect to reach. Its operator can tell you its URN.
const NODE_URL = process.env.NODE_URL;
const NODE_URN = process.env.NODE_URN;

const nickname = process.argv[2] ?? 'anonymous';

const actor = new PanActor({ url: NODE_URL, app_id: APP_ID });

// A new identity each time. A real application would save and reuse it.
const identity = await Identity.create('chat-user');

await actor.login({
    identity,
    trust: (node) => node.urn === NODE_URN && node.verified
});

const room = actor.join_group('lobby', { 'chat': showMessage });

const keyboard = readline.createInterface({ input: process.stdin });
keyboard.on('line', (text) => {
    room.send('chat', { nickname, text });
});

function showMessage({ message }) {
    const chat = readJson(message.payload);

    // Anyone can send anything to a group, so check before using it.
    if (typeof chat?.text !== 'string') {
        return;
    }
    console.log(`${chat.nickname}: ${chat.text}`);
}

/** Returns the decoded JSON, or null if the bytes are not JSON. */
function readJson(bytes) {
    try {
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return null;
    }
}
```

Four things to notice:

1. **You decide which node to trust.** The node proves who it is before your actor says anything about itself. `trust` receives the result, and nothing continues until it says yes. `verified` means that the connection really ends at that node, with nobody in between. It works like an SSH host key: build the URN into your application, remember it from last time, or ask the user.
2. **Names are yours.** `lobby` and `chat` are turned into IDs using your app ID, so another application's `lobby` is a different group. Everyone with the same app ID and names gets the same IDs, without asking anybody.
3. **Payloads arrive as bytes.** `send` turns an object or string into JSON for you, and sends bytes unchanged. The receiver always gets bytes, because nothing says that they were JSON.
4. **You don't receive your own group messages.**

---

## Building Blocks

These use `actor`, `room` and `readJson` from above.

### Reply to one actor

Every message has a `from` address. Send to it directly:

```js
function greet({ message }) {
    actor.send_direct(message.from, { text: 'Welcome!' });
}

actor.on('direct_message', (message) => {
    const content = readJson(message.payload);
    console.log('Just for me:', content);
});
```

An address belongs to a connection, not to a person. It can change when an actor reconnects, so use it to reply, not to remember someone.

To hear when the network cannot deliver a direct message, ask for it:

```js
actor.on('undeliverable', ({ message_id, reason }) => {
    console.log(`Message ${message_id} did not arrive: ${reason}`);
});

actor.send_direct(address, { text: 'Are you there?' }, { notify_on_fail: true });
```

Hearing nothing does not mean that it arrived. Only an answer from the other actor shows that.

Your node keeps messages for your actor when it is slow, or loses its connection for a few seconds. If there are too many, or it takes too long, the oldest are dropped, and you hear how many:

```js
actor.on('messages_dropped', ({ count }) => {
    console.log(`We missed ${count} messages`);
});
```

### Ask the group, get direct answers

This is how you find a service without a directory. Ask the group, and whoever can help answers you directly.

```js
// The actor that offers a service
actor.join_group('weather', {
    'question': ({ message }) => {
        const question = readJson(message.payload);

        if (question?.city === 'Denver') {
            actor.send_direct(message.from, {
                question_id: question.id,
                temperature: 21
            });
        }
    }
});
```

```js
// The actor that needs it. It joins without handlers, because the answers
// do not come through the group.
const weather = actor.join_group('weather');
const question_id = crypto.randomUUID();

actor.on('direct_message', (message) => {
    const answer = readJson(message.payload);

    if (answer?.question_id === question_id) {
        console.log(`It is ${answer.temperature} degrees`);
    }
});

weather.send('question', { id: question_id, city: 'Denver' });
```

You can run three weather actors on three machines, or replace one while the others work. The asking side does not change. It may get no answer or several, so set a time limit and decide which one to use.

### Only send

You must join a group before you can send to it. A sensor that never listens joins with no handlers, as above, and receives nothing. Joining does not limit what you send: a member can send any message type.

### When the connection is lost

Laptops sleep and phones change networks. After `login()`, an actor that loses its connection comes back by itself and joins its groups again. Your handlers keep working, and you don't have to do anything.

Messages that others send in the meantime are lost, and so are yours: `send` returns `null` instead of a message ID. If your application should catch up or tell the user, listen for these events:

```js
actor.on('disconnected', ({ will_reconnect }) => {
    console.log(will_reconnect ? 'Connection lost, trying again' : 'Disconnected');
});

actor.on('reconnected', ({ address_changed }) => {
    if (address_changed) {
        // Anyone who sends to us directly needs to know the new address.
        room.send('hello-again', {});
    }
});
```

### Prove who sent something

`from` tells you where to reply. It does **not** prove who wrote the message. When that matters, make the payload a Vouchsafe token, signed by the sender's identity:

```js
// Sending
const token = await identity.attest({
    purpose: 'chat-message',
    group: room.get_id(),
    text: 'It is really me'
});
room.send('signed-chat', { token });
```

```js
// Receiving
import { validateVouchToken } from 'vouchsafe';

async function showSignedMessage({ group, message }) {
    const content = readJson(message.payload);

    try {
        const claims = await validateVouchToken(content.token);

        // Without these checks, someone could copy a token that was meant
        // for something else, or for another group.
        if (claims.purpose === 'chat-message' && claims.group === group.get_id()) {
            console.log(`${claims.iss} wrote: ${claims.text}`);
        }
    } catch {
        // Not a valid token. Ignore it.
    }
}
```

`claims.iss` is the sender's URN. It contains a hash of their public key, so you can check it offline and need no account system. Anyone who sees a token can send the same one again. If a repeat would do harm, remember each token's `jti` and ignore those you have seen.

### Trusting a node

In the example above, the application knows the URN of its node. That gets in the way if there are many nodes, or if they change their keys. The operator can then vouch for them. Each node shows that to your actor when it connects, and you check whether it comes from an operator you trust:

```js
import { validateTrustChain, validateVouchToken } from 'vouchsafe';

// Whom we trust, and what for. You and the operator agree on the purpose.
const PURPOSE = 'example-chat-node';
const trustedIssuers = { [OPERATOR_URN]: [PURPOSE] };

async function trust(node) {
    if (!node.verified || !node.credential) {
        return false;
    }
    // The credential has to be the node's own, and not copied from another one.
    const claims = await validateVouchToken(node.credential);
    if (claims.iss !== node.urn) {
        return false;
    }
    const result = await validateTrustChain(node.tokens, node.credential, trustedIssuers, [PURPOSE]);
    return result.valid;
}
```

---

## What PAN Promises, and What It Doesn't

PAN does its best to deliver, like UDP. That keeps it small, and lets each application pay only for what it needs.

| You might expect              | What happens                                       | If you need it                                       |
| ----------------------------- | -------------------------------------------------- | ---------------------------------------------------- |
| Guaranteed delivery           | Messages can be lost                               | Have the receiver confirm, and send again            |
| To know that it failed        | Silence, by default                                | Set `notify_on_fail` on a direct message. No notice doesn't mean it arrived |
| Messages in order             | Usually, but not promised                          | Number them                                          |
| Messages kept while you're away | Nothing is stored                                | Run an actor that keeps history, and ask it          |
| A list of who is in a group   | Not available, on purpose                          | Have actors announce themselves                      |
| Large files                   | 16 KiB per message, and nodes limit how fast you send | Send pieces, or a link                            |

### Privacy

PAN tries to reveal as little as possible while still delivering messages. It is not an anonymity network like Tor. This is who can see what:

| Who                               | Direct messages                           | Group messages                              |
| --------------------------------- | ----------------------------------------- | ------------------------------------------- |
| **Your own node**                 | Everything                                | Everything, and which groups you join        |
| **The receiver's node**           | Everything                                | Everything                                   |
| **Nodes in between**              | Which two nodes, not which actors or what* | The message, and the address it came from   |
| **A neighbor of your node**       | The same as nodes in between              | That your node wants a group, not whether the member is yours or further away |

\* Unless one of them pretends to be the receiver's node. Your node can only notice that if its operator has the real one in the list of known nodes (see `NodeAdvertisement.md`).

So:

* **To hide content from nodes, encrypt it in your payload.** Two actors can do that with keys they exchange. A group can have a member that gives newcomers a shared key.
* **A group name is not a password.** Anyone who knows your app ID can work out the ID of any name they guess, and join.
* **Treat a node like Wi-Fi that belongs to someone else.** It is fine to use, but its owner can see what you send in the clear. Encrypt what matters, or run your own.

---

## How It Compares

**A client and a server.** You write, host, secure and pay for the server, and it can enforce rules for everyone. With PAN there is none of that, but no single place decides what is true. Actors have to check what they receive.

**A message broker, such as MQTT or NATS.** The programming model is close, and if you have used one you will feel at home. A broker is usually part of one organization's system. PAN nodes belong to different people, any of them will do, and names do not depend on whose node you use.

**A peer-to-peer library, such as libp2p.** There, your application is itself a peer, and deals with discovery, connections and firewalls. A PAN actor makes one outgoing connection to a node and leaves the rest to it.

### When not to use PAN

* You need one authoritative copy of the data, such as bank balances or ticket sales. You can put an actor in charge of it, but then everyone depends on that actor.
* You need to stream video or move large files. Use PAN to arrange it, and send the data another way.
* You need to hide who is talking to whom from a determined observer.

---

## Designing an Application

An application is an agreement, so write the agreement down. This is the chat above:

```text
App ID:  6f1c2f0e-3a55-4c1e-9d0b-52f6a1c7e8d4

Group "lobby"
    "chat"    { nickname, text }    Someone said something
```

Anyone can write a compatible client from that. Some advice:

* **Give each kind of message its own type.** Actors then receive only what they handle.
* **Check everything you receive.** A group is open to anyone who knows its name, and you don't control what they run.
* **Ignore what you don't understand,** instead of failing. This lets a new version add fields and message types without breaking the old one.
* **To make an incompatible change, use a new message type,** such as `chat-2`. Old and new clients can share the group.
* **Expect actors to come and go.** Don't build on one always being there.
* **Put services in actors.** History, moderation and search can each be a separate program, run by whoever cares about it.

### Growing

You scale a PAN application by how you write its actors, not by adding infrastructure around them. Actors only make outgoing connections, so adding capacity means starting another one, on any machine.

* **Split the work by group.** Use a group for each room, city or customer instead of one for everything. Each actor then receives only its own share.
* **Let several actors offer the same service.** The one asking uses the first good answer. If one stops, the others are already there.
* **Make repeats harmless.** Then you can add actors, or send a message again, without worrying about doing something twice.
* **Keep the busy groups focused.** A group message goes to everyone who asked for its type, so that is where growth costs the most.

---

## What Works Today

PAN 1.0 is not finished. Every example here works, on one node or on two nodes that are connected to each other. These parts are designed, but not working yet:

* The actor library in browsers. A page loaded over HTTPS can only connect to a node that has a certificate the browser accepts

The package is currently named `pan-actor`, without `@ionzero/`.

Until these are done, don't rely on PAN to protect anything important.

---

## Where to Go Next

| If you want to…                         | Read                                       |
| --------------------------------------- | ------------------------------------------ |
| Write an actor in another language      | `packet_structure.md`, `Handshake.md`, `ControlMessages.md` |
| Know how messages find their way        | `Routing.md`, `GroupRouting.md`, `NodeRouting.md` |
| Know what sealing does and doesn't hide | `SealedMessages.md`                        |

The node is licensed under AGPL-3.0 and the libraries under LGPL-2.1, so changes to them stay open. The specifications are MIT: anyone may write their own implementation.
