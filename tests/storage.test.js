const test = require('node:test');
const assert = require('node:assert');

const meta = { householdId: 'h1', userId: 'u1', name: 'Home' };
const milk = { id: 1, name: 'Milk' };
const eggs = { id: 2, name: 'Eggs' };
const rice = { id: 3, name: 'Rice' };

// Loads a fresh storage.js, as a newly opened tab would, over an in-memory localStorage.
const openTab = (values = new Map()) => {
    global.window = { addEventListener() {} };
    global.localStorage = {
        getItem: (key) => (values.has(key) ? values.get(key) : null),
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key)
    };
    ['../sync-core.js', '../storage.js'].forEach(file => {
        delete require.cache[require.resolve(file)];
        require(file);
    });
    return { storage: global.window.FBStorage, values };
};

const linkedTab = () => {
    const tab = openTab();
    tab.storage.link(meta);
    tab.storage.save('items', [milk, eggs]);
    tab.storage.setShadow('items', { 1: { data: milk, position: 0 }, 2: { data: eggs, position: 1 } });
    tab.storage.setCursor('2026-01-01T00:00:00Z');
    return tab;
};

for (const [label, raw] of [['unreadable', '{not json'], ['not a list', '{"a":1}']]) {
    test(`a list that is ${label} is kept aside and its sync history dropped`, () => {
        const { storage, values } = linkedTab();
        values.set('fridgeItems', raw);

        assert.strictEqual(storage.read('items'), null);
        assert.strictEqual(values.get('fridgeSync:corrupt:items'), raw);
        assert.deepStrictEqual(storage.getShadow('items'), {});
        assert.strictEqual(storage.getCursor(), null);
        assert.strictEqual(storage.isLinked(), true);
    });
}

test('a list that vanished drops its sync history too', () => {
    const { storage, values } = linkedTab();
    values.delete('fridgeItems');

    assert.strictEqual(storage.read('items'), null);
    assert.deepStrictEqual(storage.getShadow('items'), {});
    assert.strictEqual(storage.getCursor(), null);
});

test('a list that was never saved leaves the cursor alone', () => {
    const { storage } = linkedTab();

    assert.strictEqual(storage.read('recipes'), null);
    assert.strictEqual(storage.getCursor(), '2026-01-01T00:00:00Z');
});

test('saving from a tab with an older copy does not undo newer changes', () => {
    const { storage, values } = openTab(new Map([['fridgeItems', JSON.stringify([milk])]]));
    const mine = storage.load('items');
    values.set('fridgeItems', JSON.stringify([milk, eggs])); // another tab adds eggs

    storage.save('items', [...mine, rice]);

    assert.deepStrictEqual(storage.read('items').map(item => item.name).sort(), ['Eggs', 'Milk', 'Rice']);
});

test('saving an unchanged list does not count as a local change', () => {
    const { storage } = openTab();
    let changes = 0;
    storage.onLocalChange(() => { changes += 1; });

    storage.save('items', [milk]);
    storage.save('items', [milk]);

    assert.strictEqual(changes, 1);
});

test('unlinking removes sync bookkeeping and keeps the data', () => {
    const { storage } = linkedTab();
    storage.clearSync();

    assert.strictEqual(storage.isLinked(), false);
    assert.deepStrictEqual(storage.getShadow('items'), {});
    assert.strictEqual(storage.getCursor(), null);
    assert.deepStrictEqual(storage.read('items'), [milk, eggs]);
});
