#!/usr/bin/env node
/**
 * main.js
 *
 * Entry point and lifecycle manager for a PAN Node instance.
 *
 * This module loads the configuration, initializes all subsystems (peer server,
 * agent server, routers, registries, auth managers, etc.), and provides start
 * and stop functions for the node.
 *
 * If run directly from the command line, it starts the node using the config file.
 * Also handles graceful shutdown on SIGTERM.
 */
import fs from 'fs';
import path from 'path';
import JSON5 from 'json5';
import { fileURLToPath } from 'node:url';
import { initializeLogger, getLogger, log } from './utils/log.js';
import panCore from './panCore.js';

import nodeMessages from './utils/nodeMessages.js';
import nodeServer from './node/nodeServer.js';
import nodeRouter from './node/nodeRouter.js';
import switchPlane from './node/network/switchPlane.js';
import agentRouter from './agent/agentRouter.js';
import agentServer from './agent/agentServer.js';
import groupManager from './agent/groupManager.js';
import peerRegistry from './node/peerRegistry.js';
import agentRegistry from './agent/agentRegistry.js';
import specialAgentRegistry from './node/specialAgentRegistry.js';
import agentAuthManager from './local/agentAuthManager.js';

let nodeStarted = false;

// are we the main module being executed?
const isMain =
  process.argv[1] === fileURLToPath(import.meta.url);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load config from disk using JSON5 (allows comments and trailing commas)
/**
 * Reads and parses the configuration file from disk.
 * Returns the config object or exits the process if parsing fails.
 */
function loadConfigFromDisk() {
  const configFile = process.env.PAN_CONFIG || 'config.json5';
  const configPath = path.resolve(__dirname, configFile);

  try {
    const raw = fs.readFileSync(configPath, 'utf-8'); // Read file as UTF-8 text
    const parsed = JSON5.parse(raw); // Parse JSON5 into JS object
    log.info(`✅ Loaded config from ${configPath}`);
    return parsed;
  } catch (err) {
    log.error(`❌ Failed to read config file at ${configPath}:`, err);
    process.exit(1); // Exit if reading/parsing fails
  }
}

/**
 * Starts the PAN node. Loads config, initializes all subsystems,
 * and sets up global PAN object.
 * 
 * @param {Object|null} providedConfig - Optionally override config from file.
 */
async function startNode(providedConfig = null) {
  if (nodeStarted) {
    log.warn('⚠️ PAN Node already started.');
    return;
  }

  const config = providedConfig || loadConfigFromDisk();

  log.info('🧠 Starting PAN Node...');

  initializeLogger(config.logging); // Initialize logging with config settings

  // Initialize each subsystem with its respective config section
  log.info('🔧 Initializing peer registry...');
  panCore.setSubsystem('peerRegistry', await peerRegistry.initialize(config.peer_registry || {}));

  log.info('🔧 Initializing special agent registry...');
  panCore.setSubsystem('specialAgentRegistry', await specialAgentRegistry.initialize(config.special_agent_registry || {}));

  log.info('🔧 Initializing agent registry...');
  panCore.setSubsystem('agentRegistry', await agentRegistry.initialize(config.agent_registry));

  log.info('⤱  Initializing peer router...');
  panCore.setSubsystem('nodeRouter', await nodeRouter.initialize(config.peer_router));

  log.info('🌐 Initializing peer server...');
  panCore.setSubsystem('nodeServer', await nodeServer.initialize(config.peer_server));
  log.info('✅ Peer server ready');

  log.info('🔁 Initializing switch plane...');
  panCore.setSubsystem('switchPlane', await switchPlane.initialize(config.switch_plane || {}));

  log.info('🔒  Initializing agent auth manager...');
  panCore.setSubsystem('agentAuthManager', await agentAuthManager.initialize(config.agent_auth_manager || {}));

  log.info('⚙  Initializing agent router...');
  panCore.setSubsystem('agentRouter', await agentRouter.initialize(config.agent_router || {}));

  log.info('🔧 Initializing group manager...');
  panCore.setSubsystem('groupManager', await groupManager.initialize(config.group_manager));

  log.info('🌐 Initializing agent server...');
  panCore.setSubsystem('agentServer', await agentServer.initialize(config.agent_server));
  log.info('✅ Agent server ready');

  nodeStarted = true;

  // Make PAN globally available
  global.PAN = panCore;

  log.info('⭕ PAN Node fully online');
  return panCore;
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
    'switchPlane',
    'agentServer',
    'nodeRouter',
    'agentRouter',
    'groupManager',
    'agentRegistry',
    'agentAuthManager',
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

// If this file is run directly (not imported as module), start the node
if (isMain) {
  process.on('SIGTERM', function() {
    log.warn('⚠️  PAN Node shutting down...');
    stopNode().then(() => {
      log.info('❌ PAN Node shutdown complete');
    }).catch(e => {
      log.info('❌❌ PAN Node shutdown failed:', e);
    });
  });

  startNode().catch(err => {
    log.error('❌ PAN Node startup failed:', err);
    process.exit(1);
  });
}

// Expose control functions for testing or external use
export {
  startNode,
  stopNode
};
