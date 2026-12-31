#!/usr/bin/env node
/**
 * main.js
 *
 * Entry point and lifecycle manager for a PAN Node instance.
 *
 * This module loads the configuration, initializes all subsystems (peer server,
 * actor server, routers, registries, auth managers, etc.), and provides start
 * and stop functions for the node.
 *
 * If run directly from the command line, it starts the node using the config file.
 * Also handles graceful shutdown on SIGTERM and SIGINT (Ctrl-C).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { CONTROL_GROUP_ID } from '@ionzero/pan-util';
import { loadConfig, prepareConfig, ConfigError } from './config.js';
import { initializeLogger, log, setLogLevel } from './utils/log.js';
import panCore from './panCore.js';
import { LiveConfig } from './LiveConfig.js';
import nodeIdentity from './nodeIdentity.js';
import certificate from './certificate.js';
import { Advertisements } from './advertisement/Advertisements.js';

import nodeServer from './node/nodeServer.js';
import { createForwarder, createRoutingHost } from './routing/index.js';
import { createPingPermission } from './actor/remotePings.js';
import actorRouter from './actor/actorRouter.js';
import actorServer from './actor/actorServer.js';
import groupManager from './actor/groupManager.js';
import peerRegistry from './node/peerRegistry.js';
import actorRegistry from './actor/actorRegistry.js';
import actorAuthManager from './local/actorAuthManager.js';
import { AdmitCommands } from './superactor/AdmitCommands.js';
import { ControlPlane } from './superactor/ControlPlane.js';
import { LimitCommands } from './superactor/LimitCommands.js';
import { PeerCommands } from './superactor/PeerCommands.js';
import { SuperActorAccess } from './superactor/SuperActorAccess.js';
import superActorServer from './superactor/superActorServer.js';
import { QueueBudget } from './utils/QueueBudget.js';

let nodeStarted = false;
let liveConfig = null;

/**
 * Starts the PAN node. Loads config, initializes all subsystems,
 * and sets up global PAN object.
 * 
 * @param {Object|null} providedConfig - Use these settings instead of those in
 *   config.json5. File names in them are relative to the current directory.
 */
async function startNode(providedConfig = null) {
  if (nodeStarted) {
    log.warn('⚠️ PAN Node already started.');
    return;
  }

  liveConfig = new LiveConfig(providedConfig
    ? prepareConfig(providedConfig, process.cwd())
    : loadConfig());
  // Every part gets its own section of this, and keeps it (see defaults.js).
  const config = liveConfig.current;

  log.info('🧠 Starting PAN Node...');

  initializeLogger(config.logging); // Initialize logging with config settings

  const identity = await nodeIdentity.initialize(config.identity);
  panCore.setSubsystem('identity', identity);
  log.info(`🪪  This node has the node ID ${identity.nodeId}`);
  log.info(`   Other nodes know it as ${identity.peerSide.urn}`);
  log.info(`   Actors know it as ${identity.actorSide.urn}`);

  panCore.setSubsystem('certificate', await certificate.initialize(config.tls, identity.actorSide.urn));

  panCore.setSubsystem('queueBudget', new QueueBudget(config.queues));

  // Initialize each subsystem with its respective config section
  log.info('🔧 Initializing registries...');
  panCore.setSubsystem('peerRegistry', await peerRegistry.initialize());
  panCore.setSubsystem('actorRegistry', await actorRegistry.initialize());

  log.info('🔁 Initializing routing...');
  const stateDirectory = path.dirname(config.identity.peer_identity_file);
  // It belongs to the node ID, and has to go on when the identity changes.
  const sequenceFile = config.identity.sequence_file
    ?? path.join(stateDirectory, `${identity.nodeId}.sequence`);
  const advertisements = await Advertisements.create(identity, sequenceFile, config.node_keys);
  panCore.setSubsystem('advertisements', advertisements);

  const routing = createRoutingHost(config.routing);
  panCore.setSubsystem('routing', routing);
  advertisements.onOwnChange = () => routing.ownAdvertisementChanged();
  // If SuperActors here do not listen to other nodes, those need not send
  // anything, and need not even know that there are any.
  const acceptFromOutside = config.superactors.accept_from_outside;
  const isWantedFromOutside = (groupId) => groupId !== CONTROL_GROUP_ID || acceptFromOutside !== 'none';
  panCore.setSubsystem('groupManager', await groupManager.initialize(config.group_manager, {
    onInterestStarted: (groupId) => {
      if (isWantedFromOutside(groupId)) {
        routing.localInterestStarted(groupId);
      }
    },
    onInterestEnded: (groupId) => {
      if (isWantedFromOutside(groupId)) {
        routing.localInterestEnded(groupId);
      }
    }
  }));
  const mayPingRemotely = createPingPermission(config.actors);
  panCore.setSubsystem('forwarder', createForwarder(config.routing, { mayPingRemotely, acceptFromOutside }));

  log.info('🔒  Initializing actor auth manager...');
  panCore.setSubsystem('actorAuthManager', await actorAuthManager.initialize(config.actors));

  log.info('⚙  Initializing actor router...');
  panCore.setSubsystem('actorRouter', await actorRouter.initialize());

  const access = new SuperActorAccess(config.superactors.allowed);
  const controlPlane = createControlPlane(identity.peerSide, access);

  // The servers come last. As soon as they listen, messages can arrive, and
  // everything above has to be ready for them.
  log.info('🌐 Initializing peer server...');
  panCore.setSubsystem('nodeServer', await nodeServer.initialize(config.peer_server, {
    peers: config.peers,
    routingConfig: config.routing
  }));
  const { peerList } = panCore.use('nodeServer');
  advertisements.mayBelieve = (nodeId, urn) => peerList.mayBelieve(nodeId, urn);
  log.info('✅ Peer server ready');

  log.info('🌐 Initializing actor server...');
  panCore.setSubsystem('actorServer', await actorServer.initialize(config.actor_server));
  log.info('✅ Actor server ready');

  panCore.setSubsystem('superActorServer', await superActorServer.initialize(config.superactors, {
    defaultSocketFile: path.join(stateDirectory, 'superactor.sock'),
    access,
    controlPlane
  }));

  nodeStarted = true;

  // Make PAN globally available
  global.PAN = panCore;

  log.info('⭕ PAN Node fully online');
  return panCore;
}

/** Prepares everything that carries out the commands of SuperActors. */
function createControlPlane(identity, access) {
  const { superactors } = liveConfig.current;
  const controlPlane = new ControlPlane({ identity, access });
  const admitCommands = new AdmitCommands({ controlPlane, config: superactors });
  panCore.setSubsystem('admitCommands', admitCommands);
  controlPlane.addHandler(admitCommands);
  controlPlane.addHandler(new PeerCommands());
  controlPlane.addHandler(new LimitCommands(liveConfig));

  // Not a mistake for certain. It may be meant for a newer version of the node.
  for (const { urn, purposes } of superactors.allowed) {
    const unknown = purposes.filter((purpose) => !controlPlane.hasPurpose(purpose));
    if (unknown.length > 0) {
      log.warn(`[superactor] This node does not know these purposes of ${urn}: ${unknown.join(', ')}`);
    }
  }
  return controlPlane;
}

/**
 * Reads the configuration files again, and uses what has changed. Nobody loses a
 * connection because of that, except whom the operator has removed from a list.
 *
 * If there is a mistake in the files, nothing changes at all.
 */
function reloadConfig() {
  let result;
  try {
    result = liveConfig.reload(loadConfig());
  } catch (err) {
    log.error(`❌ Keeping the current settings. ${err.message}`);
    return;
  }

  // Most parts look up their settings when they need them. These have to act.
  setLogLevel(liveConfig.current.logging.log_level);
  panCore.use('nodeServer').peerList.update();
  panCore.use('superActorServer').updateAccess();

  const { changed, waiting } = result;
  log.info(`🔄 Read the configuration again. Changed: ${changed.join(', ') || 'nothing'}`);
  if (waiting.length > 0) {
    log.warn(`⚠️  These changes need a restart: ${waiting.join(', ')}`);
  }
}

/**
 * Stops the PAN node and shuts down subsystems cleanly.
 */
async function stopNode() {
  if (!nodeStarted) {
    log.warn('⚠️ PAN Node not running.');
    return;
  }

  log.info('🛑 Stopping PAN Node...');

  const shutdowns = [];

  // List of subsystems that support shutdown
  const subsystems = [
    'nodeServer',
    'peerRegistry',
    'routing',
    'advertisements',
    'actorServer',
    'superActorServer',
    'actorRouter',
    'groupManager',
    'actorRegistry',
    'actorAuthManager',
    'certificate',
  ];

  // Call shutdown on each subsystem that provides it
  subsystems.forEach((name) => {
    const sub = panCore.use(name);
    if (sub && typeof sub.shutdown === 'function') {
      log.info(`🚦 Stopping ${name}...`);
      shutdowns.push(sub.shutdown().catch((err) => {
        log.error(`❌ Error shutting down ${name}:`, err);
      }));
    }
  });

  await Promise.all(shutdowns); // Wait for all shutdowns to complete

  nodeStarted = false;
  log.info('⛔ PAN Node stopped.');
}

/**
 * True if this file was started as a program, and not imported by another one.
 *
 * npm installs the `pan-node` command as a symbolic link to this file. The
 * command line then holds the path of the link, while import.meta.url holds the
 * path of the real file, so the link has to be followed before comparing them.
 */
function isRunAsProgram() {
  const startedFile = process.argv[1];
  if (!startedFile) {
    return false;
  }
  return fs.realpathSync(startedFile) === fileURLToPath(import.meta.url);
}

let stopRequested = false;

async function stopProgram(signal) {
  // A second Ctrl-C means that someone does not want to wait.
  if (stopRequested) {
    process.exit(1);
  }
  stopRequested = true;

  log.warn(`⚠️  Received ${signal}, PAN Node shutting down...`);
  await stopNode();
  process.exit(0);
}

async function runProgram() {
  process.on('SIGTERM', stopProgram);
  process.on('SIGINT', stopProgram);

  // Reads all files again: the configuration, and the certificate if there is a
  // new one. It also replaces the encryption key of this node.
  process.on('SIGHUP', () => {
    if (!nodeStarted) {
      return;
    }
    reloadConfig();
    panCore.use('certificate').reload();
    panCore.use('advertisements').replaceKey();
  });

  try {
    await startNode();
  } catch (err) {
    // The message of a ConfigError says what to fix. For anything else, the
    // stack trace helps to find the cause.
    const details = err instanceof ConfigError ? err.message : err.stack;
    log.error(`❌ PAN Node startup failed: ${details}`);
    process.exit(1);
  }
}

if (isRunAsProgram()) {
  runProgram();
}

// Expose control functions for testing or external use
export {
  startNode,
  stopNode
};
