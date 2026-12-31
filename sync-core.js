// Pure sync logic: no DOM, storage or network, so it can be tested with `node --test`.
//
// A "list" is a collection as the app stores it. A "shadow" is the last synced copy of that
// collection, as { [recordId]: { data, position } }. Local edits are whatever differs between them.
(function (root) {
    const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

    // Most records are objects with an id. Dismissed grocery suggestions are plain strings.
    const recordId = (record) => {
        if (record == null) return null;
        if (typeof record !== 'object') return String(record);
        return record.id == null || record.id === '' ? null : String(record.id);
    };

    // The database reorders object keys, so equality must ignore key order.
    const canonical = (value) => JSON.stringify(value, (key, v) => (
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
            : v
    ));
    const same = (a, b) => canonical(a) === canonical(b);

    // Records that can be synced: those with an id, first occurrence only.
    const identified = (list) => {
        const byId = new Map();
        list.forEach(record => {
            const id = recordId(record);
            if (id != null && !byId.has(id)) byId.set(id, record);
        });
        return byId;
    };

    // New records get a position between their neighbours so every device sees the same order.
    const newPositions = (shadow, ids) => {
        const positions = new Map();
        const known = ids.map(id => (has(shadow, id) ? shadow[id].position : null));
        for (let start = 0; start < ids.length;) {
            if (known[start] != null) {
                start += 1;
                continue;
            }
            let end = start;
            while (end < ids.length && known[end] == null) end += 1;
            const prev = start > 0 ? known[start - 1] : null;
            const next = end < ids.length ? known[end] : null;
            const count = end - start;
            for (let k = 0; k < count; k++) {
                let position = k;
                if (prev != null && next != null) position = prev + (next - prev) * (k + 1) / (count + 1);
                else if (prev != null) position = prev + k + 1;
                else if (next != null) position = next - (count - k);
                positions.set(ids[start + k], position);
            }
            start = end;
        }
        return positions;
    };

    // What has to be sent to the server to make it match the local list.
    const diffCollection = (shadow, list) => {
        const local = identified(list);
        const positions = newPositions(shadow, [...local.keys()]);
        const ops = [];
        local.forEach((data, id) => {
            if (!has(shadow, id)) {
                ops.push({ type: 'create', id, data, position: positions.get(id) });
            } else if (!same(shadow[id].data, data)) {
                ops.push({ type: 'update', id, data, position: shadow[id].position });
            }
        });
        Object.keys(shadow).forEach(id => {
            if (!local.has(id)) ops.push({ type: 'delete', id });
        });
        return ops;
    };

    // The shadow after the server has accepted `ops`.
    const applyPushed = (shadow, ops) => {
        const next = { ...shadow };
        ops.forEach(op => {
            if (op.type === 'delete') delete next[op.id];
            else next[op.id] = { data: op.data, position: op.position };
        });
        return next;
    };

    // Applies changes made elsewhere. Returns the same array when nothing changes.
    // An upsert with insert: false never brings back a record that was removed here.
    const applyChanges = (list, changes) => {
        let next = list;
        changes.forEach(change => {
            const index = next.findIndex(record => recordId(record) === change.id);
            if (change.type === 'remove') {
                if (index !== -1) next = next.filter(record => recordId(record) !== change.id);
            } else if (index !== -1) {
                if (!same(next[index], change.record)) {
                    next = next.slice();
                    next[index] = change.record;
                }
            } else if (change.insert) {
                const following = new Set(change.before);
                let at = next.findIndex(record => following.has(recordId(record)));
                if (at === -1) at = next.length;
                next = [...next.slice(0, at), change.record, ...next.slice(at)];
            }
        });
        return next;
    };

    // The changes that turn `from` into `to`.
    const changesBetween = (from, to) => {
        const base = {};
        [...identified(from)].forEach(([id, data], position) => { base[id] = { data, position }; });
        const toIds = [...identified(to).keys()];
        return diffCollection(base, to).map(op => (
            op.type === 'delete'
                ? { type: 'remove', id: op.id }
                : {
                    type: 'upsert',
                    id: op.id,
                    record: op.data,
                    insert: op.type === 'create',
                    before: toIds.slice(toIds.indexOf(op.id) + 1)
                }
        ));
    };

    // Folds server rows ({ record_id, data, position, deleted }) into the local list and shadow.
    const mergeRemote = (shadow, list, rows) => {
        const nextShadow = { ...shadow };
        let nextList = list;
        const changes = [];
        const apply = (change) => {
            changes.push(change);
            nextList = applyChanges(nextList, [change]);
        };

        rows.forEach(row => {
            const id = row.record_id;
            const base = has(nextShadow, id) ? nextShadow[id] : null;
            const local = nextList.find(record => recordId(record) === id);

            if (row.deleted) {
                // Delete beats edit. Without a shadow entry, a local record is a new one
                // waiting to be pushed (for example from a backup import), so it stays.
                if (!base) return;
                delete nextShadow[id];
                if (local !== undefined) apply({ type: 'remove', id });
                return;
            }

            nextShadow[id] = { data: row.data, position: row.position };
            if (base) {
                if (same(base.data, row.data)) return; // nothing new from the server
                // Changed here as well since the last sync: keep ours, the later push wins.
                if (local === undefined || !same(local, base.data)) return;
            }
            if (local !== undefined) {
                if (!same(local, row.data)) apply({ type: 'upsert', id, record: row.data, insert: false, before: [] });
                return;
            }
            const before = nextList.map(recordId).filter(otherId => {
                if (otherId == null || !has(nextShadow, otherId)) return false;
                const position = nextShadow[otherId].position;
                return position > row.position || (position === row.position && otherId > id);
            });
            apply({ type: 'upsert', id, record: row.data, insert: true, before });
        });

        return { shadow: nextShadow, list: nextList, changes };
    };

    const api = { recordId, same, diffCollection, applyPushed, applyChanges, changesBetween, mergeRemote };
    root.FBSyncCore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
