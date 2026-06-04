/**
 * nodeRouter.js
 *
 * Handles node ID assignment and persistence for a PAN node.
 *
 * - On startup, loads or generates a node ID.
 * - Optionally persists the ID to disk to ensure stability across restarts.
 * - Allows updates to the node ID under specific conditions.
 */

import { v4 as uuidv4, v5 as uuidv5, validate as isUuid } from 'uuid';
import fs from 'fs';
import path from 'path';
import panCore from '../panCore.js';
import nodeStatus from './nodeStatus.js';
import { log } from '../utils/log.js';

const PAN_ROOT_ID = '219dd24f-63c4-5e35-b886-da1b21ecc0e0';

const setNodeId = nodeStatus.getNodeIdSetter();

let nodeId = null;
let persistPath = null;
let didGenerate = false;

/**
 * Persists the current node ID to the configured file path.
 * Ensures the ID is a valid UUID before writing.
 */
function persistNodeId() {
    if (!nodeId || !isUuid(nodeId) || !persistPath) {
        return;
    }

    try {
        fs.writeFileSync(persistPath, nodeId, 'utf8');
        log.info(`[nodeRouter] Node ID persisted to ${persistPath}`);
    } catch (err) {
        log.error(`[nodeRouter] Failed to persist node ID to ${persistPath}:`, err);
    }
}

/**
 * Initializes the node router subsystem.
 * Loads or generates the node ID and returns API functions.
 *
 * @param {object} config - Configuration options for persistence and ID generation.
 * @returns {object} API functions (getNodeId, maybeChangeNodeId, shutdown, etc.)
 */
export async function initialize(config = {}) {
    persistPath = path.resolve(config.persist_path || 'persisted_node_id.txt');

    const crashOnCorrupt = config.crash_on_corrupt === true;

    if (persistPath && fs.existsSync(persistPath)) {
        try {
            const persisted = fs.readFileSync(persistPath, 'utf8').trim();

            if (isUuid(persisted)) {
                nodeId = persisted;
                log.info(`[nodeRouter] Loaded persisted node ID: ${nodeId}`);
            } else {
                const msg = `[nodeRouter] Invalid node ID in persist file at ${persistPath}`;

                if (crashOnCorrupt) {
                    log.error(`${msg} — refusing to start.`);
                    process.exit(1);
                } else {
                    log.warn(`${msg}, regenerating.`);
                }
            }
        } catch (err) {
            if (crashOnCorrupt) {
                log.error(`[nodeRouter] Failed to read persist file at ${persistPath}, refusing to start.`, err);
                process.exit(1);
            } else {
                log.warn('[nodeRouter] Could not read persist file, regenerating node ID.', err);
            }
        }
    }

    if (!nodeId) {
        if (config.node_identifier) {
            nodeId = uuidv5(config.node_identifier, PAN_ROOT_ID);
            log.info(`[nodeRouter] Generated node ID from identifier: ${nodeId}`);
        } else {
            nodeId = uuidv4();
            didGenerate = true;
            log.warn(`[nodeRouter] No identifier provided. Generated random node ID: ${nodeId}`);
        }
    }

    if (didGenerate && persistPath) {
        persistNodeId();
    }

    setNodeId(nodeId);

    return {
        getNodeId: () => nodeId,

        maybeChangeNodeId: (newId) => {
            if (isUuid(newId)) {
                nodeId = newId;
                panCore.setSubsystem('nodeId', newId);
                persistNodeId();
                log.warn(`[nodeRouter] Node ID changed to: ${newId}`);
            } else {
                log.error(`[nodeRouter] Attempted to set invalid node ID: ${newId}`);
            }
        },

        shutdown: async () => {
            if (isUuid(nodeId)) {
                persistNodeId();
            }

            log.info('[nodeRouter] Shutdown complete');
        }
    };
}

export default {
    initialize
};
