(function () {
    // Household data: shared across devices and members when linked to a household.
    const COLLECTION_KEYS = {
        catalog: 'fridgeCatalog',
        items: 'fridgeItems',
        recipes: 'fridgeRecipes',
        meals: 'fridgeMeals',
        expenses: 'fridgeExpenses',
        groceryList: 'fridgeGroceryList',
        dismissedGroceryList: 'fridgeDismissedGroceryList',
        customExpenseCategories: 'fridgeCustomExpenseCategories'
    };

    // Per-device preferences: never synced.
    const PREF_KEYS = {
        activeTab: 'fridgeActiveTab',
        theme: 'fridgeTheme'
    };

    // Sync bookkeeping for this device.
    const META_KEY = 'fridgeSync:meta';
    const CURSOR_KEY = 'fridgeSync:cursor';
    const BACKUP_KEY = 'fridgeSync:preJoinBackup';
    const SIGN_IN_KEY = 'fridgeSync:signInPending';
    const shadowKey = (collection) => `fridgeSync:shadow:${collection}`;
    const corruptKey = (collection) => `fridgeSync:corrupt:${collection}`;

    const keyFor = (keys, name) => {
        const key = keys[name];
        if (!key) throw new Error(`Unknown storage key: ${name}`);
        return key;
    };
    const collectionForKey = (key) => (
        Object.keys(COLLECTION_KEYS).find(name => COLLECTION_KEYS[name] === key)
    );

    const parseJson = (raw) => {
        if (raw == null) return null;
        try {
            return JSON.parse(raw);
        } catch {
            return null;
        }
    };
    const parseList = (raw) => {
        const value = parseJson(raw);
        return Array.isArray(value) ? value : null;
    };

    // Per collection, the text this tab's in-memory state was built from.
    const base = {};
    const listeners = new Map();
    const localChangeListeners = new Set();
    const metaListeners = new Set();

    const listen = (set, listener) => {
        set.add(listener);
        return () => set.delete(listener);
    };
    const notify = (collection, changes) => {
        (listeners.get(collection) || []).forEach(listener => listener(changes));
    };

    // Returns the cached list, or null when there is none. A list that is unreadable or has
    // vanished must never look like "everything was deleted", so its sync history is dropped
    // and the household copy is downloaded again.
    const read = (collection) => {
        const raw = localStorage.getItem(keyFor(COLLECTION_KEYS, collection));
        const list = parseList(raw);
        if (list === null && (raw != null || localStorage.getItem(shadowKey(collection)) != null)) {
            if (raw != null) localStorage.setItem(corruptKey(collection), raw);
            localStorage.removeItem(shadowKey(collection));
            localStorage.removeItem(CURSOR_KEY);
        }
        return list;
    };

    const clearSync = () => {
        // Meta first: with it gone, nothing is pushed while the rest is being removed.
        localStorage.removeItem(META_KEY);
        localStorage.removeItem(CURSOR_KEY);
        Object.keys(COLLECTION_KEYS).forEach(name => localStorage.removeItem(shadowKey(name)));
    };

    window.addEventListener('storage', (event) => {
        if (event.key === META_KEY) {
            metaListeners.forEach(listener => listener());
            return;
        }
        const collection = collectionForKey(event.key);
        if (!collection) return;
        // Another tab wrote: replay its edits on this tab's state.
        const next = parseList(event.newValue);
        if (!next) return;
        const changes = window.FBSyncCore.changesBetween(parseList(event.oldValue) || [], next);
        if (changes.length) notify(collection, changes);
    });

    // Reads are synchronous on purpose: localStorage is the offline cache, so the app
    // always renders from local data and syncs in the background.
    window.FBStorage = {
        COLLECTIONS: Object.keys(COLLECTION_KEYS),

        load(collection) {
            const list = read(collection);
            if (!(collection in base)) {
                base[collection] = localStorage.getItem(COLLECTION_KEYS[collection]);
            }
            return list;
        },

        save(collection, value) {
            const key = keyFor(COLLECTION_KEYS, collection);
            const json = JSON.stringify(value);
            const current = localStorage.getItem(key);
            let next = json;
            // Something else (another tab or a sync) wrote since this tab's state was built:
            // add only this tab's edits on top, so its older copy does not undo theirs.
            if (current != null && collection in base && current !== base[collection]) {
                const onto = parseList(current);
                if (onto) {
                    const { applyChanges, changesBetween } = window.FBSyncCore;
                    next = JSON.stringify(applyChanges(onto, changesBetween(parseList(base[collection]) || [], value)));
                }
            }
            base[collection] = json;
            if (next !== current) {
                localStorage.setItem(key, next);
                localChangeListeners.forEach(listener => listener());
            }
        },

        loadPref(name) {
            return localStorage.getItem(keyFor(PREF_KEYS, name));
        },

        savePref(name, value) {
            localStorage.setItem(keyFor(PREF_KEYS, name), value);
        },

        // Called with changes made elsewhere: by a sync or by another tab.
        subscribe(collection, listener) {
            keyFor(COLLECTION_KEYS, collection);
            if (!listeners.has(collection)) listeners.set(collection, new Set());
            return listen(listeners.get(collection), listener);
        },

        onLocalChange: (listener) => listen(localChangeListeners, listener),
        // Another tab linked or unlinked this device.
        onMetaChange: (listener) => listen(metaListeners, listener),

        // --- used by sync.js ---

        read,

        writeRemote(collection, list, changes) {
            localStorage.setItem(keyFor(COLLECTION_KEYS, collection), JSON.stringify(list));
            notify(collection, changes);
        },

        getMeta: () => parseJson(localStorage.getItem(META_KEY)),
        isLinked: () => parseJson(localStorage.getItem(META_KEY)) != null,
        getShadow: (collection) => parseJson(localStorage.getItem(shadowKey(collection))) || {},
        setShadow(collection, shadow) {
            localStorage.setItem(shadowKey(collection), JSON.stringify(shadow));
        },
        getCursor: () => localStorage.getItem(CURSOR_KEY),
        setCursor(cursor) {
            localStorage.setItem(CURSOR_KEY, cursor);
        },
        clearSync,

        // Link this device to a household that receives its data (the creator).
        link(meta) {
            clearSync();
            localStorage.setItem(META_KEY, JSON.stringify(meta));
        },

        // Link this device to a household whose data replaces its own (a joiner).
        replaceWithHousehold({ data, shadows, cursor, meta }) {
            clearSync();
            Object.keys(COLLECTION_KEYS).forEach(name => {
                localStorage.setItem(COLLECTION_KEYS[name], JSON.stringify(data[name]));
                localStorage.setItem(shadowKey(name), JSON.stringify(shadows[name]));
            });
            if (cursor) localStorage.setItem(CURSOR_KEY, cursor);
            // Last, so sync only starts once the replacement is complete.
            localStorage.setItem(META_KEY, JSON.stringify(meta));
        },

        saveBackup(text) {
            localStorage.setItem(BACKUP_KEY, text);
        },

        // Remembers, across the redirect to Google, that a sign-in was started.
        setSignInPending() {
            sessionStorage.setItem(SIGN_IN_KEY, '1');
        },
        takeSignInPending() {
            const pending = sessionStorage.getItem(SIGN_IN_KEY) === '1';
            sessionStorage.removeItem(SIGN_IN_KEY);
            return pending;
        }
    };
})();
