// node/nodeMessages.js
const handlers = new Map();
import { log } from '../utils/log.js';
import { attachDispatcher } from '@ionzero/dispatcher';

// nodeMessages is just a simple dispatcher for relaying between components of the pan-node
//
export const nodeMessages = {};

attachDispatcher(nodeMessages);

export default nodeMessages;
