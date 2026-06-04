// nodeStatus.js
// Tracks this node's current operational status within the PAN network.

const status = {
    isClusterhead: false,
    isGateway: false,
    clusterheadActorId: null,
    gatewayActorId: null,
};

/**
 * Set this node's assigned node_id.
 * @param {string} nodeId
 */
const NODE_ID_SYMBOL = Symbol('nodeId');
let nodeSetterGiven = false;

export function getNodeId() {
    return status[NODE_ID_SYMBOL];
}

export function getNodeIdSetter() {
    if (nodeSetterGiven) throw new Error('Access Denied to NodeID Setter');
    nodeSetterGiven = true;

    return function setNodeId(value) {
        status[NODE_ID_SYMBOL] = value;
    };
}

/**
 * Set whether this node is acting as a clusterhead.
 * @param {boolean} value
 */
export function setClusterhead(value) {
    status.isClusterhead = value;
}

/**
 * Set whether this node is acting as a gateway between clusters.
 * @param {boolean} value
 */
export function setGateway(value) {
    status.isGateway = value;
}

/**
 * Set the actor ID handling clusterhead duties.
 * @param {string} actorId
 */
export function setClusterheadActor(actorId) {
    status.clusterheadActorId = actorId;
}

/**
 * Get the entire current status object (shallow copy).
 */
export function getStatus() {
    return { ...status };
}

export default {
    setClusterhead,
    setGateway,
    setClusterheadActor,
    getStatus,
    getNodeId,
    getNodeIdSetter
};
