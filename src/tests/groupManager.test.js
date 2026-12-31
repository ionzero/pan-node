// When the node as a whole wants a group. Joining and leaving themselves are
// tested on a running node.

import assert from 'node:assert/strict';
import { DEFAULTS } from '../defaults.js';
import groupManager from '../actor/groupManager.js';

describe('Interest in a group', () => {
    let manager;
    let news;

    beforeEach(async () => {
        news = [];
        manager = await groupManager.initialize({ ...DEFAULTS.group_manager, max_message_types: 2 }, {
            onInterestStarted: (group) => news.push(`${group} started`),
            onInterestEnded: (group) => news.push(`${group} ended`)
        });
    });

    it('starts with the first actor and ends with the last', () => {
        manager.joinGroup('alice', 'g', ['chat']);
        manager.joinGroup('bob', 'g', ['chat']);
        manager.leaveGroup('alice', 'g');
        assert.deepEqual(news, ['g started']);
        manager.leaveGroup('bob', 'g');
        assert.deepEqual(news, ['g started', 'g ended']);
    });

    it('does not start for an actor that only sends', () => {
        manager.joinGroup('sensor', 'g', []);
        manager.leaveGroup('sensor', 'g');
        assert.deepEqual(news, []);
    });

    it('ends when the last receiver only sends from now on', () => {
        manager.joinGroup('alice', 'g', ['chat']);
        manager.joinGroup('alice', 'g', ['other']);
        manager.joinGroup('alice', 'g', []);
        assert.deepEqual(news, ['g started', 'g ended']);
    });

    it('ends for every group of an actor that is gone', () => {
        manager.joinGroup('alice', 'g', ['chat']);
        manager.joinGroup('alice', 'h', ['chat']);
        manager.removeActorFromAllGroups('alice');
        assert.deepEqual(news.sort(), ['g ended', 'g started', 'h ended', 'h started']);
    });

    it('does not change when a join is refused, or nobody was there', () => {
        assert.throws(() => manager.joinGroup('alice', 'g', ['a', 'b', 'c']));
        manager.leaveGroup('alice', 'g');
        assert.deepEqual(news, []);
    });
});
