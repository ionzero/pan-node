// peerSession.js
//
// One connection with another node, from the moment it opens until it closes.
// Either side may have dialed it.
//
// Nothing is recorded about the peer until it has logged in. Until then,
// anything it says about itself is only a claim.

import {
    KeepAlive,
    NULL_ID,
    PACKET_TYPES,
    PAN_ENCODING_BINARY,
    PURPOSES,
    decodeJsonPayload,
    decodePacket,
    encodePacket
} from '@ionzero/pan-util';
import panCore from '../panCore.js';
import { IncomingHandshake } from '../handshake/incomingHandshake.js';
import { OutgoingHandshake } from '../handshake/outgoingHandshake.js';
import { MessageLimits } from '../utils/messageLimits.js';
import { log } from '../utils/log.js';
import { getUnixTime } from '../utils/time.js';
import WsPeerLink from './network/links/wsPeerLink.js';

// In a binary packet, this byte is the packet type.
const TYPE_OFFSET = 6;

// Messages for this node itself.
const OWN_TYPES = [PACKET_TYPES.node_control, PACKET_TYPES.routing];

export class PeerSession {
    /**
     * @param {WebSocket} ws
     * @param {object} config - The settings of the peer server.
     */
    constructor(ws, config) {
        this.ws = ws;
        this.config = config;
        this.limits = new MessageLimits(config.spam_protection);
        this.isDropping = false;
        this.handshake = null;
        // The peer, once it has logged in.
        this.link = null;

        this.keepAlive = new KeepAlive({
            get pingInterval() { return config.ping_interval * 1000; },
            get timeout() { return config.silence_timeout * 1000; },
            sendPing: () => this.sendControl('ping_request', {}),
            onSilent: () => {
                log.warn(`[node] ${this.name} does not answer any more`);
                // Not close(), which waits for the other side to agree.
                ws.terminate();
            }
        });

        ws.on('message', (data) => this.handleData(data));

        // Broken frames and network failures arrive here, including a peer that
        // cannot be reached. Node.js ends the whole process when nobody listens
        // for an 'error' event. A 'close' event always follows.
        ws.on('error', (error) => {
            log.warn(`[node] Connection error with ${this.name}: ${error.message}`);
        });

        ws.on('close', () => {
            this.handshake?.stop();
            this.keepAlive.stop();
            if (this.link) {
                panCore.use('peerRegistry').removePeer(this.link);
            }
        });
    }

    /** What to call this peer in the log. */
    get name() {
        return this.link?.remoteUrn ?? this.ws.url ?? 'a node that has not logged in';
    }

    /**
     * Waits for the other node to log in. For a connection that it dialed.
     *
     * @param {(nodeId: string, urn: string, login: object) => Promise<boolean>} isAdmitted
     */
    acceptLogin(isAdmitted) {
        this.handshake = new IncomingHandshake({
            node: panCore.use('identity'),
            identity: panCore.use('identity').peerSide,
            certificate: panCore.use('certificate'),
            loginPurpose: PURPOSES.PEER_LOGIN,
            heloTimeout: this.config.connect_timeout,
            loginTimeout: this.config.auth_timeout,
            send: (msgType, content) => this.sendControl(msgType, content),
            close: () => this.ws.close(),
            // Which node it says to be is in the address of its packets. Whether
            // that node may have this URN is up to the list of peers.
            isAdmitted: async (urn, login) => isAdmitted(this.claimedNodeId, urn, login),
            onLogin: (urn, login) => {
                const protocols = panCore.use('routing').chooseFrom(login.routing);
                const isAdded = this.addLink('inbound', this.claimedNodeId, urn, protocols);
                if (!isAdded) {
                    const message = 'There is a connection between these nodes already';
                    return { refusal: { reason: 'unavailable', message } };
                }
                return { reply: { routing: protocols } };
            },
            onDone: () => this.startLink()
        });
    }

    /**
     * Logs in to the other node. For a connection that this node dialed.
     *
     * @param {object} peer - The node that should be there: its `nodeId` and the
     *   `urns` that it may have, and maybe a `credential` and `tokens` to show it.
     * @param {object|null} link - See OutgoingHandshake.
     */
    logIn({ nodeId, urns, credential, tokens }, link) {
        this.handshake = new OutgoingHandshake({
            identity: panCore.use('identity').peerSide,
            expected: { nodeId, urns },
            link,
            routing: panCore.use('routing').getOffer(),
            credential,
            tokens,
            timeout: this.config.connect_timeout + this.config.auth_timeout,
            send: (msgType, content) => this.sendControl(msgType, content),
            close: () => this.ws.close(),
            onLogin: (urn, { routing: protocols }) => {
                if (this.addLink('outbound', nodeId, urn, protocols ?? { node: null, group: null })) {
                    this.startLink();
                } else {
                    this.ws.close();
                }
            }
        });
    }

    /** Returns false if there is a better link to this peer already. */
    addLink(role, nodeId, urn, protocols) {
        const link = new WsPeerLink({
            ws: this.ws,
            role,
            remoteUrn: urn,
            protocols,
            remoteNodeId: nodeId,
            limits: this.config,
            budget: panCore.use('queueBudget')
        });
        if (!panCore.use('peerRegistry').addPeer(link)) {
            return false;
        }
        this.link = link;
        return true;
    }

    /** From here on, messages can go to this peer. */
    startLink() {
        this.keepAlive.start();
        panCore.use('routing').peerConnected(this.link);
    }

    handleData(data) {
        // More messages can arrive after this side has decided to close.
        if (this.ws.readyState !== this.ws.OPEN) {
            return;
        }
        this.keepAlive.heard();

        // A peer over its limit loses messages, but keeps its connection.
        // Closing it would cut off everyone behind it. Messages for this node
        // itself are never lost, because the two nodes would then disagree on
        // the routes that they told each other.
        const isForThisNode = OWN_TYPES.includes(data[TYPE_OFFSET]);
        if (!isForThisNode && !this.limits.allowMessage()) {
            if (!this.isDropping) {
                log.warn(`[node] Dropping messages from ${this.name}: over the speed limit`);
                this.isDropping = true;
            }
            return;
        }
        this.isDropping = false;

        // The first byte tells the format. Actors may use JSON, but nodes not.
        if (data[0] !== PAN_ENCODING_BINARY.major) {
            this.closeWithWarning('it does not use the binary packet format');
            return;
        }

        let packet;
        try {
            packet = decodePacket(data);
            if (packet.type === 'node_control') {
                packet.payload = decodeJsonPayload(packet);
            }
        } catch (error) {
            if (error.code === 'unknown_type') {
                // Probably from a newer version of PAN. That is not a mistake.
                return;
            }
            this.closeWithWarning(`it sent an invalid packet (${error.message})`);
            return;
        }

        if (this.link) {
            this.handlePacket(packet);
        } else {
            // Before the login there is nothing but control messages. The
            // handshake closes the connection for anything it does not expect.
            this.claimedNodeId = packet.from.node_id;
            const message = packet.type === 'node_control' ? packet.payload : null;
            this.handshake.handleMessage(message);
        }
    }

    /** Handles a packet from a peer that has logged in. */
    handlePacket(packet) {
        const { link } = this;
        const forwarder = panCore.use('forwarder');

        switch (packet.type) {
            case 'broadcast':
                forwarder.handleGroupPacket(packet, { link });
                break;
            case 'sealed':
                forwarder.handleSealedPacket(packet, { link });
                break;
            case 'failure_notice':
            case 'ping_request':
            case 'ping_response':
                forwarder.handleNodePacket(packet, { link });
                break;
            case 'direct':
                // Between nodes, these are always sealed. Accepting one would let
                // a node on the way pass on its own instead.
                log.warn(`[node] Dropping a message from ${this.name} that is not sealed`);
                break;
            case 'node_control':
            case 'routing':
                this.handleOwnPacket(packet);
                break;
            case 'control':
                this.closeWithWarning('it sent a message that only actors send');
                break;
        }
    }

    /** Handles a packet that is for this node itself. */
    handleOwnPacket(packet) {
        // These never cross a node, so they can only come from the peer.
        if (packet.from.node_id !== this.link.remoteNodeId) {
            this.closeWithWarning('it used the address of another node');
            return;
        }

        if (packet.type === 'routing') {
            this.handleRoutingMessage(packet);
            return;
        }

        switch (packet.payload?.msg_type) {
            case 'ping_request':
                this.sendControl('ping_response', { in_reply_to: packet.msg_id, time: getUnixTime() });
                break;
            case 'disconnect':
                this.ws.close();
                break;
            case 'helo':
            case 'auth':
                this.closeWithWarning('it tried to log in twice');
                break;
        }
        // Other messages may come from a newer version, and are ignored. A
        // ping_response has done its work by arriving.
    }

    async handleRoutingMessage(packet) {
        try {
            await panCore.use('routing').handleRoutingMessage(this.link, packet.payload);
        } catch (error) {
            // Messages that were waiting behind the invalid one fail too.
            if (this.ws.readyState === this.ws.OPEN) {
                this.closeWithWarning(`it sent an invalid routing message (${error.message})`);
            }
        }
    }

    closeWithWarning(reason) {
        log.warn(`[node] Closing the connection with ${this.name}: ${reason}`);
        // The other side may take a while to agree. Messages should not wait for
        // that before they take another way.
        if (this.link) {
            panCore.use('peerRegistry').removePeer(this.link);
        }
        this.ws.close();
    }

    sendControl(msgType, content) {
        // The caller of a handshake sends its helo without saying who it is.
        const isAnonymous = msgType === 'helo' && !content.helo_token;

        const bytes = encodePacket({
            version: PAN_ENCODING_BINARY,
            type: 'node_control',
            ttl: 1,
            from: { node_id: isAnonymous ? NULL_ID : panCore.getNodeId(), conn_id: NULL_ID },
            to: { node_id: NULL_ID, conn_id: NULL_ID },
            payload: { ...content, msg_type: msgType }
        });
        if (this.link) {
            this.link.sendUrgent(bytes);
        } else {
            this.ws.send(bytes);
        }
    }
}
