// certificate.js
//
// The TLS certificate of this node, for actors and for other nodes.
//
// It only encrypts the connection. It does not have to come from a certificate
// authority, because the node names the certificate's fingerprint in its helo
// token, which is signed with its Vouchsafe identity. Whoever connects can
// check that instead. A self-signed certificate is therefore just as safe,
// except for browsers, which refuse it.

import fs from 'fs';
import { createHash, createPrivateKey, X509Certificate } from 'crypto';
import selfsigned from 'selfsigned';
import { log } from './utils/log.js';

// How often to look whether the certificate file was renewed.
const CHECK_INTERVAL_MS = 60 * 1000;

// Nobody uses the end date of a generated certificate, because the fingerprint
// is what counts. It is far away so that a wrong clock does not matter.
const GENERATED_CERTIFICATE_END = new Date('2126-01-01');

/** Returns the SHA-256 hash of a certificate, as Handshake.md describes. */
function getFingerprint(pem) {
    // The file may hold a whole chain. This reads the first certificate, which
    // is the one of the node.
    const certificate = new X509Certificate(pem);
    return createHash('sha256').update(certificate.raw).digest('hex');
}

function readCertificate(config) {
    const cert = fs.readFileSync(config.cert_file, 'utf-8');
    const key = fs.readFileSync(config.key_file, 'utf-8');

    // While a certificate is being renewed, one of the files can be new and the
    // other one still old.
    const certificate = new X509Certificate(cert);
    if (!certificate.checkPrivateKey(createPrivateKey(key))) {
        throw new Error('the certificate and the key do not belong together');
    }
    return { cert, key, fingerprint: getFingerprint(cert) };
}

async function generateCertificate(urn) {
    // The name is for people who inspect the certificate. A URN is too long for
    // the subject, so it is an alternative name of the type URI.
    const URI = 6;
    const generated = await selfsigned.generate([{ name: 'commonName', value: 'PAN node' }], {
        keyType: 'ec',
        curve: 'P-256',
        algorithm: 'sha256',
        notAfterDate: GENERATED_CERTIFICATE_END,
        extensions: [{ name: 'subjectAltName', altNames: [{ type: URI, value: urn }] }]
    });
    return { cert: generated.cert, key: generated.private, fingerprint: getFingerprint(generated.cert) };
}

/**
 * Loads the operator's certificate, or generates one.
 *
 * @param {object} config - The `tls` section.
 * @param {string} urn - This node's URN.
 */
export async function initialize(config = {}, urn) {
    const isEnabled = config.enabled ?? true;
    const hasFiles = Boolean(config.cert_file);

    // A proxy in front of the node has a certificate of its own, and that is
    // the one that callers see.
    const proxyFingerprints = [];
    for (const file of config.proxy_cert_files ?? []) {
        proxyFingerprints.push(getFingerprint(fs.readFileSync(file, 'utf-8')));
    }

    const servers = [];
    let current = null;
    let previousFingerprint = null;

    if (isEnabled) {
        current = hasFiles ? readCertificate(config) : await generateCertificate(urn);
        log.info(`[tls] Using ${hasFiles ? config.cert_file : 'a new self-signed certificate'}`);
    } else {
        log.warn('[tls] Off. Connections to this node are not encrypted');
    }

    /** Reads the certificate files again. Open connections are not affected. */
    function reload() {
        if (!isEnabled || !hasFiles) {
            return;
        }

        let renewed;
        try {
            renewed = readCertificate(config);
        } catch (error) {
            log.error(`[tls] Keeping the old certificate, cannot use the new one: ${error.message}`);
            return;
        }
        if (renewed.fingerprint === current.fingerprint) {
            return;
        }

        previousFingerprint = current.fingerprint;
        current = renewed;
        for (const server of servers) {
            server.setSecureContext({ cert: current.cert, key: current.key });
        }
        log.info('[tls] Using the renewed certificate');
    }

    const watchedFiles = isEnabled && hasFiles ? [config.cert_file, config.key_file] : [];
    for (const file of watchedFiles) {
        fs.watchFile(file, { interval: CHECK_INTERVAL_MS, persistent: false }, reload);
    }

    return {
        isEnabled,
        hostnames: config.hostnames ?? [],
        reload,

        getServerOptions: () => ({ cert: current.cert, key: current.key }),

        /** Lets this server use a renewed certificate too. */
        addServer: (server) => servers.push(server),

        /**
         * Returns the fingerprints for the helo token. The previous one is
         * included for callers that connected just before a renewal.
         */
        getFingerprints: () => {
            const fingerprints = [current?.fingerprint, previousFingerprint, ...proxyFingerprints];
            return fingerprints.filter(Boolean);
        },

        shutdown: async () => {
            for (const file of watchedFiles) {
                fs.unwatchFile(file, reload);
            }
        }
    };
}

export default {
    initialize
};
