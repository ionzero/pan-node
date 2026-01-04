// panApp.js
import peerStatus from './peer/peerStatus.js';

const pan = {};

export function getNodeId() {
    return peerStatus.getNodeId();
}

export function setSubsystem(name, instance) {
  //console.log('setting ', name, instance);
  pan[name] = instance;
}

export function use(name) {
  return pan[name];
}

export function getAll() {
  return pan;
}

export default {
  setSubsystem,
  use,
  getAll,
  getNodeId,
};
