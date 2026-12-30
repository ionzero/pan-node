import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import selfsigned from 'selfsigned';
import { TestNode, makeConfig } from './helpers/testNode.js';
import { TestActor } from './helpers/testActor.js';

describe('Certificate', function() {
    this.timeout(15000);

    let node;
    let actor;

    beforeEach(async () => {
        node = new TestNode(await makeConfig());
        actor = new TestActor();
    });

    afterEach(async () => {
        actor.close();
        await node.cleanUp();
    });

    async function writeCertificate() {
        const pems = await selfsigned.generate(null, { keyType: 'ec' });
        const files = {
            cert_file: path.join(node.directory, 'cert.pem'),
            key_file: path.join(node.directory, 'key.pem')
        };
        fs.writeFileSync(files.cert_file, pems.cert);
        fs.writeFileSync(files.key_file, pems.private);
        return files;
    }

    it('is on by default, and the node names the certificate that it uses', async () => {
        node.config.tls = { enabled: true };
        await node.start();
        const { certificateFingerprints } = await actor.helo(node.actorUrl);
        assert.match(actor.certificateFingerprint, /^[0-9a-f]{64}$/);
        assert.deepEqual(certificateFingerprints, [actor.certificateFingerprint]);
    });

    it('names no certificate without TLS', async () => {
        await node.start();
        const { certificateFingerprints } = await actor.helo(node.actorUrl);
        assert.deepEqual(certificateFingerprints, []);
    });

    it('is renewed without a restart, and without closing connections', async () => {
        node.config.tls = { enabled: true, ...await writeCertificate() };
        await node.start();
        await actor.login(node.actorUrl);
        const oldFingerprint = actor.certificateFingerprint;

        await writeCertificate();
        node.process.kill('SIGHUP');
        await node.waitForOutput(/Using the renewed certificate/);

        const later = new TestActor();
        const { certificateFingerprints } = await later.helo(node.actorUrl);
        assert.notEqual(later.certificateFingerprint, oldFingerprint);
        // The old one is still named, for whoever connected just before.
        assert.deepEqual(certificateFingerprints, [later.certificateFingerprint, oldFingerprint]);
        assert.equal(actor.isClosed, false);
        later.close();
    });

    it('stays the same when the renewed files cannot be used', async () => {
        const files = await writeCertificate();
        node.config.tls = { enabled: true, ...files };
        await node.start();
        await actor.helo(node.actorUrl);

        const other = await selfsigned.generate(null, { keyType: 'ec' });
        fs.writeFileSync(files.cert_file, other.cert);
        node.process.kill('SIGHUP');
        await node.waitForOutput(/Keeping the old certificate/);

        const later = new TestActor();
        await later.helo(node.actorUrl);
        assert.equal(later.certificateFingerprint, actor.certificateFingerprint);
        later.close();
    });

    it('stops the node at startup when the files do not belong together', async () => {
        const files = await writeCertificate();
        const other = await selfsigned.generate(null, { keyType: 'ec' });
        fs.writeFileSync(files.cert_file, other.cert);
        node.config.tls = { enabled: true, ...files };
        await node.start();
        assert.equal(node.exitCode, 1);
        assert.match(node.output, /do not belong together/);
    });
});
