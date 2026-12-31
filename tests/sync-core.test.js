const test = require('node:test');
const assert = require('node:assert');
const { diffCollection, applyPushed, applyChanges, changesBetween, mergeRemote } = require('../sync-core.js');

const milk = { id: 1, name: 'Milk', quantity: 1 };
const eggs = { id: 2, name: 'Eggs', quantity: 12 };
const rice = { id: 3, name: 'Rice', quantity: 2 };
const synced = (...records) => applyPushed({}, diffCollection({}, records));
const row = (record, position, extra = {}) => ({
    record_id: String(record.id ?? record), data: record, position, deleted: false, ...extra
});
const names = (list) => list.map(record => record.name);

test('create: records missing from the shadow', () => {
    assert.deepStrictEqual(diffCollection({}, [milk, eggs]).map(op => [op.type, op.id, op.position]), [
        ['create', '1', 0], ['create', '2', 1]
    ]);
});

test('update and delete', () => {
    const shadow = synced(milk, eggs);
    const ops = diffCollection(shadow, [{ ...milk, quantity: 3 }]);
    assert.deepStrictEqual(ops.map(op => [op.type, op.id]), [['update', '1'], ['delete', '2']]);
    assert.deepStrictEqual(diffCollection(applyPushed(shadow, ops), [{ ...milk, quantity: 3 }]), []);
});

test('reordered keys are not a change', () => {
    const shadow = { 1: { data: { quantity: 1, name: 'Milk', id: 1 }, position: 0 } };
    assert.deepStrictEqual(diffCollection(shadow, [milk]), []);
    assert.deepStrictEqual(mergeRemote(shadow, [milk], [row({ name: 'Milk', quantity: 1, id: 1 }, 0)]).changes, []);
});

test('string records (dismissed suggestions) use the string as their id', () => {
    const ops = diffCollection({}, ['fridge-a', 'fridge-b']);
    assert.deepStrictEqual(ops.map(op => op.id), ['fridge-a', 'fridge-b']);
});

test('records without an id are never synced', () => {
    assert.deepStrictEqual(diffCollection({}, [{ name: 'no id' }, null]), []);
});

test('order: new records sit between their neighbours', () => {
    const shadow = synced(milk, rice);
    const [op] = diffCollection(shadow, [milk, eggs, rice]);
    assert.strictEqual(op.position, 0.5);
    assert.strictEqual(diffCollection(shadow, [eggs, milk, rice])[0].position, -1);
    assert.strictEqual(diffCollection(shadow, [milk, rice, eggs])[0].position, 2);
});

test('order: remote records are inserted by position', () => {
    const merged = mergeRemote(synced(milk, rice), [milk, rice], [row(eggs, 0.5)]);
    assert.deepStrictEqual(names(merged.list), ['Milk', 'Eggs', 'Rice']);
    const fresh = mergeRemote({}, [], [row(rice, 2), row(milk, 0), row(eggs, 1)]);
    assert.deepStrictEqual(names(fresh.list), ['Milk', 'Eggs', 'Rice']);
});

test('remote edit and delete apply to unchanged local records', () => {
    const edited = { ...milk, quantity: 5 };
    const merged = mergeRemote(synced(milk, eggs), [milk, eggs], [row(edited, 0), row(eggs, 1, { deleted: true })]);
    assert.deepStrictEqual(merged.list, [edited]);
    assert.deepStrictEqual(diffCollection(merged.shadow, merged.list), []);
});

test('same record edited twice: the later push wins', () => {
    const mine = { ...milk, quantity: 2 };
    const theirs = { ...milk, quantity: 9 };
    const merged = mergeRemote(synced(milk), [mine], [row(theirs, 0)]);
    assert.deepStrictEqual(merged.list, [mine]);
    assert.deepStrictEqual(diffCollection(merged.shadow, merged.list).map(op => [op.type, op.data]), [['update', mine]]);
});

test('delete beats edit: a remote delete removes a locally edited record', () => {
    const merged = mergeRemote(synced(milk), [{ ...milk, quantity: 2 }], [row(milk, 0, { deleted: true })]);
    assert.deepStrictEqual(merged.list, []);
    assert.deepStrictEqual(diffCollection(merged.shadow, merged.list), []);
});

test('delete beats edit: a local delete survives a remote edit', () => {
    const merged = mergeRemote(synced(milk), [], [row({ ...milk, quantity: 9 }, 0)]);
    assert.deepStrictEqual(merged.list, []);
    assert.deepStrictEqual(diffCollection(merged.shadow, merged.list).map(op => op.type), ['delete']);
});

test('an old tombstone does not remove a record being re-created', () => {
    const merged = mergeRemote({}, [milk], [row(milk, 0, { deleted: true })]);
    assert.deepStrictEqual(merged.list, [milk]);
    assert.deepStrictEqual(diffCollection(merged.shadow, merged.list).map(op => op.type), ['create']);
});

test('without a shadow entry the server copy wins', () => {
    const theirs = { ...milk, quantity: 9 };
    assert.deepStrictEqual(mergeRemote({}, [milk], [row(theirs, 0)]).list, [theirs]);
});

test('applyChanges keeps the same array when nothing changes', () => {
    const list = [milk];
    assert.strictEqual(applyChanges(list, changesBetween([milk], [{ ...milk }])), list);
    assert.strictEqual(applyChanges(list, [{ type: 'remove', id: '99' }]), list);
});

test('applyChanges never brings back a removed record with an edit', () => {
    const changes = changesBetween([milk], [{ ...milk, quantity: 4 }]);
    assert.deepStrictEqual(applyChanges([], changes), []);
});

test('changesBetween replays another tab\'s edits on top of ours', () => {
    const theirs = changesBetween([milk, rice], [milk, eggs, { ...rice, quantity: 7 }]);
    const mine = [{ ...milk, quantity: 3 }, rice];
    assert.deepStrictEqual(applyChanges(mine, theirs), [{ ...milk, quantity: 3 }, eggs, { ...rice, quantity: 7 }]);
});
