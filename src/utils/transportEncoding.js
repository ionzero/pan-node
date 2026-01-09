// this module handles transport encoding.  IE from websocket wire to useful structure.
/*
 * PAN Transport Encoding
 *
 * Supports:
 *  - v0x01.0x00 binary routing envelope
 *  - v0x7B JSON agent encoding
 *
 * This module is environment-neutral (Node + browser).
 */
import { NULL_ID, MAX_PAYLOAD_SIZE } from './constants.js';
import { validateMessageFromAgent, validateMessageToAgent } from './validators.js';

const FRAME_PREFIX_LENGTH = 6;

const ROUTING_ENVELOPE_SIZE = 88;

const MAJOR_BINARY = 0x01;
const MINOR_BINARY = 0x00;
const MAJOR_JSON = 0x7B;
const MINOR_JSON = 0x00;

const PACKET_TYPES = {
    'control': 0x00,
    'directed': 0x01,
    'broadcast': 0x02,
    0x00: 'control',
    0x01: 'directed',
    0x02: 'broadcast'
};

/* ------------------------------------------------------------------ *
 * UUID helpers
 * ------------------------------------------------------------------ */

/**
 * Convert UUID string to 16-byte Uint8Array
 */
export function uuidToBytes(uuid) {
    if (!uuid) throw new Error("UUID required");

    const hex = uuid.replace(/-/g, "");
    if (hex.length !== 32) {
        throw new Error("Invalid UUID format");
    }

    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
        out[i] = parseInt(hex.substr(i * 2, 2), 16);
    }
    return out;
}

/**
 * Convert 16-byte Uint8Array to UUID string
 */
export function bytesToUuid(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) {
        throw new Error("Expected 16-byte Uint8Array");
    }

    const hex = Array.from(bytes)
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");

    return (
        hex.slice(0, 8) + "-" +
        hex.slice(8, 12) + "-" +
        hex.slice(12, 16) + "-" +
        hex.slice(16, 20) + "-" +
        hex.slice(20)
    );
}

/* ------------------------------------------------------------------ *
 * Public API
 * ------------------------------------------------------------------ */

export function encodePacket(packet, options = {}) {
    const major = packet.version?.major;

    if (major === MAJOR_BINARY) {
        return encodeV1Packet(packet);
    }

    if (major === MAJOR_JSON) {
        return encodeV7BPacket(packet);
    }

    throw new Error(`Unsupported packet version: ${major}`);
}

export function decodePacket(buffer) {
    const bytes = toUint8Array(buffer);
    const major = bytes[0];

    if (major === MAJOR_BINARY) {
        return decodeV1Packet(bytes);
    }

    if (major === MAJOR_JSON) {
        return decodeV7BPacket(bytes);
    }

    throw new Error(`Unsupported packet version byte: ${major}`);
}

/* ------------------------------------------------------------------ *
 * v0x01.0x00 Binary Encoding
 * ------------------------------------------------------------------ */

/**
 * Encode v0x01.0x00 packet
 */
function encodeV1Packet(pkt) {
    if (!(pkt.payload instanceof Uint8Array)) {
        throw new Error("v0x01 payload must be Uint8Array");
    }

    if (pkt.payload.length > MAX_PAYLOAD_SIZE) {
        throw new Error("Payload exceeds 60 KiB limit");
    }

    const totalLength = ROUTING_ENVELOPE_SIZE + pkt.payload.length;
    const buffer = new Uint8Array(totalLength);
    const view = new DataView(buffer.buffer);

    buffer[0] = MAJOR_BINARY;
    buffer[1] = pkt.version.minor ?? 0;
    buffer[2] = pkt.spread ?? 0;
    buffer[3] = pkt.ttl ?? 0;
    buffer[4] = pkt.packet_type;
    buffer[5] = pkt.flags ?? 0;

    view.setUint16(6, totalLength, false); // network byte order

    buffer.set(uuidToBytes(pkt.from.node_id), 8);
    buffer.set(uuidToBytes(pkt.from.conn_id), 24);
    buffer.set(uuidToBytes(pkt.to.id), 40);
    buffer.set(uuidToBytes(pkt.to.sub_id), 56);
    buffer.set(uuidToBytes(pkt.message_id), 72);

    buffer.set(pkt.payload, ROUTING_ENVELOPE_SIZE);

    return buffer;
}

/**
 * Decode v0x01.0x00 packet
 */
function decodeV1Packet(bytes) {
    if (bytes.length < ROUTING_ENVELOPE_SIZE) {
        throw new Error("Packet too small");
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const packetLength = view.getUint16(6, false);

    if (packetLength !== bytes.length) {
        throw new Error("Packet length mismatch");
    }

    const payload = bytes.slice(ROUTING_ENVELOPE_SIZE);

    const new_pkt = {
        version: { major: MAJOR_BINARY, minor: bytes[1] },
        spread: bytes[2],
        ttl: bytes[3],
        packet_type: bytes[4],
        flags: bytes[5],
        from: {
            node_id: bytesToUuid(bytes.slice(8, 24)),
            conn_id: bytesToUuid(bytes.slice(24, 40))
        },
        to: {
            id: bytesToUuid(bytes.slice(40, 56)),
            sub_id: bytesToUuid(bytes.slice(56, 72))
        },
        message_id: bytesToUuid(bytes.slice(72, 88)),
        payload
    };
}

/* ------------------------------------------------------------------ *
 * v0x7B JSON Encoding
 * ------------------------------------------------------------------ */

/**
 * Encode v0x7B JSON packet
 */
function encodeV7BPacket(pkt) {
    const new_pkt = {
        version: {
            major: MAJOR_JSON,
            minor: MINOR_JSON
        },
        spread: pkt.spread ?? 0,
        ttl: pkt.ttl,
        packet_type: pkt.packet_type,
        flags: pkt.flags ?? 0,
        from: pkt.from,
        to: pkt.to
    };
    if (typeof pkt.packet_type == 'number') {
        new_pkt.packet_type = PACKET_TYPES[pkt.packet_type];
    }
    if (!validateMessageToAgent(new_pkt)) {
        throw new Error('Invalid message To Agent');
    }
    // if we are given an encoded_payload that is a string, we assume it's already encoded.
    // if we are given a payload that is a Uint8Array, we encode it as base64 in encoded_payload
    // if we are given a payload that is something else, we json stringify it and base64 the result
    if (typeof pkt.encoded_payload == 'string') {
        new_pkt.encoded_payload = pkt.encoded_payload;
    } else if (pkt.payload instanceof Uint8Array) {
        new_pkt.encoded_payload = Buffer.from(pkt.encoded_payload).toString('base64');
    } else if (typeof pkt.payload != 'undefined') {
        new_pkt.encoded_payload = Buffer.from(JSON.stringify(pkt.payload)).toString('base64');
    } else {
        new_pkt.encoded_payload = '';
    }

    return new_pkt;
}

/* Example 0x7b packet

{ 
    "version": {
      "major": 123,
      "minor": 0
    },
    "spread": 0,
    "ttl": 8,
    "packet_type": 'broadcast',
    "flags": 0
    "from": {
      "node_id": "00000000-0000-0000-0000-000000000000",
      "conn_id": "00000000-0000-0000-0000-000000000000",
    },
    "to": {
      "node_id": "uuid",
      "conn_id": "uuid"
    },
    "to": {
      "group_id": "00000000-0000-0000-0000-000000000000"
      "message_type": "00000000-0000-0000-0000-000000000000"
    },
    "payload": {},
    "encoded_payload": "<base64 string>"
}
*/


/**
 * Decode v0x7B JSON packet
 */
function decodeV7BPacket(bytes) {
    const text = new TextDecoder().decode(bytes);
    const pkt = JSON.parse(text);
    console.warn('pkt', pkt);
    const new_pkt = {
        version: {
            major: MAJOR_JSON,
            minor: MINOR_JSON
        },
        msg_id: pkt.msg_id,
        spread: pkt.spread ?? 0,
        ttl: pkt.ttl,
        packet_type: pkt.packet_type,
        flags: pkt.flags ?? 0,
        from: pkt.from,
        to: pkt.to
    };
    if (typeof pkt.packet_type == 'number') {
        new_pkt.packet_type = TYPE_OF_PACKET[pkt.packet_type];
    }
    console.warn('parsed pkt', new_pkt);
    if (!validateMessageFromAgent(new_pkt)) {
        throw new Error('Invalid message from Agent');
    }
    // we only ever provide the encoded payload. We don't look
    // at it at all unless it's a control message, and we'll
    // decode it at that point.
    if (typeof pkt.encoded_payload == 'string') {
        new_pkt.encoded_payload = pkt.encoded_payload;
    } else {
        new_pkt.encoded_payload = '';
    }
}

/* ------------------------------------------------------------------ *
 * Utilities
 * ------------------------------------------------------------------ */

function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    throw new Error("Expected Uint8Array or ArrayBuffer");
}

