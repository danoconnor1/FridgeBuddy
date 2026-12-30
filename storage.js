(function () {
    // Household data: will be shared across devices and members once sync exists.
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

    const keyFor = (keys, name) => {
        const key = keys[name];
        if (!key) throw new Error(`Unknown storage key: ${name}`);
        return key;
    };

    // Reads are synchronous on purpose: a remote backend should keep localStorage as its
    // offline cache and hydrate it, so the app can always render from local data first.
    window.FBStorage = {
        COLLECTIONS: Object.keys(COLLECTION_KEYS),

        load(collection) {
            const saved = localStorage.getItem(keyFor(COLLECTION_KEYS, collection));
            if (saved == null) return null;
            try {
                return JSON.parse(saved);
            } catch {
                return null;
            }
        },

        save(collection, value) {
            localStorage.setItem(keyFor(COLLECTION_KEYS, collection), JSON.stringify(value));
        },

        loadPref(name) {
            return localStorage.getItem(keyFor(PREF_KEYS, name));
        },

        savePref(name, value) {
            localStorage.setItem(keyFor(PREF_KEYS, name), value);
        }
    };
})();
