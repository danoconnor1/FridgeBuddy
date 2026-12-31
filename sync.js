// Household sync with Supabase: sign-in, household actions, and keeping the local cache
// and the server's records in step.
(function () {
    const PAGE_SIZE = 1000;
    const PUSH_BATCH = 500;
    const CURSOR_OVERLAP_MS = 60000;
    const SAVE_DELAY_MS = 1500;
    const POKE_DELAY_MS = 500;
    const RETRY_DELAY_MS = 30000;

    const storage = window.FBStorage;
    const core = window.FBSyncCore;
    const config = window.FB_SUPABASE || {};
    const enabled = Boolean(config.url && config.anonKey);

    let client = null;
    let started = false;
    let userId = null;
    let generation = 0; // bumped whenever the user or household changes, to abandon stale work
    let channel = null;
    let timer = null;
    let inFlight = null;
    let rerun = false;

    let snapshot = {
        enabled,
        status: 'loading', // unavailable | signed-out | loading | no-household | not-linked | linked
        sync: 'idle', // idle | syncing | synced | offline | error
        email: null,
        household: null,
        inviteCode: '',
        lastSyncedAt: null,
        error: '',
        notice: '',
        busy: false
    };
    const listeners = new Set();
    const update = (patch) => {
        snapshot = { ...snapshot, ...patch };
        listeners.forEach(listener => listener(snapshot));
    };

    const check = ({ data, error }) => {
        if (error) throw new Error(error.message);
        return data;
    };

    const fetchMembership = async () => check(await client
        .from('household_members')
        .select('household_id, households(name)')
        .eq('user_id', userId)
        .maybeSingle());

    const toHousehold = (membership) => ({
        id: membership.household_id,
        name: membership.households?.name || 'your household'
    });

    const fetchRows = async (householdId, since) => {
        const rows = [];
        for (let from = 0; ; from += PAGE_SIZE) {
            let query = client
                .from('records')
                .select('collection, record_id, data, position, deleted, updated_at')
                .eq('household_id', householdId);
            if (since) query = query.gt('updated_at', since);
            // Ordered by primary key, so rows edited while paging cannot move and be skipped.
            const page = check(await query
                .order('collection')
                .order('record_id')
                .range(from, from + PAGE_SIZE - 1));
            rows.push(...page);
            if (page.length < PAGE_SIZE) return rows;
        }
    };

    const latest = (rows, cursor) => rows.reduce(
        (newest, row) => (!newest || Date.parse(row.updated_at) > Date.parse(newest) ? row.updated_at : newest),
        cursor
    );

    const stopRealtime = () => {
        if (channel) client.removeChannel(channel);
        channel = null;
    };

    const stop = () => {
        generation += 1;
        clearTimeout(timer);
        stopRealtime();
    };

    const schedule = (delay) => {
        if (snapshot.status !== 'linked') return;
        clearTimeout(timer);
        timer = setTimeout(() => syncNow(), delay);
    };

    const startRealtime = (householdId) => {
        stopRealtime();
        channel = client
            .channel(`records:${householdId}`)
            .on('postgres_changes',
                { event: '*', schema: 'public', table: 'records', filter: `household_id=eq.${householdId}` },
                () => schedule(POKE_DELAY_MS))
            // Also sync on every (re)subscribe, to catch anything missed while disconnected.
            .subscribe(status => { if (status === 'SUBSCRIBED') schedule(POKE_DELAY_MS); });
    };

    const becomeLinked = (meta) => {
        update({ status: 'linked', household: { id: meta.householdId, name: meta.name }, notice: '' });
        startRealtime(meta.householdId);
    };

    const pull = async (meta, isStale) => {
        // Reading first resets the sync history of any unreadable list.
        storage.COLLECTIONS.forEach(collection => storage.read(collection));
        const cursor = storage.getCursor();
        const since = cursor ? new Date(Date.parse(cursor) - CURSOR_OVERLAP_MS).toISOString() : null;
        const rows = await fetchRows(meta.householdId, since);
        if (isStale()) return;

        // No awaits below: each list and its shadow change together.
        storage.COLLECTIONS.forEach(collection => {
            const mine = rows.filter(row => row.collection === collection);
            if (!mine.length) return;
            const merged = core.mergeRemote(storage.getShadow(collection), storage.read(collection) || [], mine);
            // List before shadow: the other order could read as "deleted here" after a crash.
            storage.writeRemote(collection, merged.list, merged.changes);
            storage.setShadow(collection, merged.shadow);
        });
        const newest = latest(rows, cursor);
        if (newest) storage.setCursor(newest);
    };

    const pendingChanges = () => storage.COLLECTIONS.flatMap(collection => {
        const list = storage.read(collection);
        if (!list) return []; // never treat a missing list as deletions
        return core.diffCollection(storage.getShadow(collection), list)
            .map(op => ({ ...op, collection }));
    });

    const push = async (meta, isStale) => {
        const changes = pendingChanges();
        for (let start = 0; start < changes.length; start += PUSH_BATCH) {
            const batch = changes.slice(start, start + PUSH_BATCH);
            check(await client.rpc('push_changes', { household: meta.householdId, changes: batch }));
            if (isStale()) return;
            storage.COLLECTIONS.forEach(collection => {
                const sent = batch.filter(change => change.collection === collection);
                if (sent.length) storage.setShadow(collection, core.applyPushed(storage.getShadow(collection), sent));
            });
        }
    };

    const unlink = (membership) => {
        stop();
        storage.clearSync();
        update({
            status: membership ? 'not-linked' : 'no-household',
            household: membership ? toHousehold(membership) : null,
            sync: 'idle',
            notice: 'This device is no longer linked to that household. Its data is still here.'
        });
    };

    const runSync = async () => {
        const meta = storage.getMeta();
        if (!meta || snapshot.status !== 'linked') return;
        const startedAt = generation;
        const isStale = () => startedAt !== generation || storage.getMeta()?.householdId !== meta.householdId;
        if (!navigator.onLine) {
            update({ sync: 'offline' });
            return;
        }
        update({ sync: 'syncing' });
        try {
            const { data: { session } } = await client.auth.getSession();
            // Never sync without the right user: the server would answer with nothing.
            if (session?.user.id !== meta.userId) throw new Error('Sign in again to resume syncing.');
            const membership = await fetchMembership();
            if (isStale()) return;
            if (membership?.household_id !== meta.householdId) {
                unlink(membership);
                return;
            }
            // Always pull before pushing, so a delete made elsewhere wins over an edit here.
            await pull(meta, isStale);
            if (isStale()) return;
            await push(meta, isStale);
            if (isStale()) return;
            update({ sync: 'synced', error: '', lastSyncedAt: new Date().toISOString() });
        } catch (error) {
            if (isStale()) return;
            update(navigator.onLine ? { sync: 'error', error: error.message } : { sync: 'offline' });
            schedule(RETRY_DELAY_MS);
        }
    };

    // One sync at a time, across tabs too where the browser supports it.
    const withLock = (task) => (
        navigator.locks ? navigator.locks.request('fridgebuddy-sync', task) : task()
    );

    const syncNow = () => {
        if (inFlight) {
            rerun = true;
            return inFlight;
        }
        inFlight = withLock(runSync).finally(() => {
            inFlight = null;
            if (rerun) {
                rerun = false;
                return syncNow();
            }
        });
        return inFlight;
    };

    // Works out where this device stands for the signed-in user.
    const evaluate = async () => {
        const startedAt = generation;
        const meta = storage.getMeta();
        let membership;
        try {
            membership = await fetchMembership();
        } catch (error) {
            if (startedAt !== generation) return;
            // Offline: a device that is already linked carries on and syncs later.
            if (meta?.userId === userId) {
                becomeLinked(meta);
                update({ sync: 'offline' });
            } else {
                update({ status: 'loading', error: error.message });
            }
            return;
        }
        if (startedAt !== generation) return;

        const stillLinked = meta && meta.userId === userId && meta.householdId === membership?.household_id;
        if (meta && !stillLinked) storage.clearSync();

        if (stillLinked) {
            becomeLinked(meta);
            syncNow();
        } else {
            update({
                status: membership ? 'not-linked' : 'no-household',
                household: membership ? toHousehold(membership) : null,
                sync: 'idle'
            });
        }
    };

    const handleSession = (session) => {
        const nextUserId = session?.user.id || null;
        if (nextUserId === userId && snapshot.status !== 'loading') return; // token refresh
        stop();
        userId = nextUserId;
        if (!session) {
            update({ status: 'signed-out', email: null, household: null, inviteCode: '', sync: 'idle' });
            return;
        }
        update({ status: 'loading', email: session.user.email, error: '' });
        evaluate();
    };

    // Runs a button's action, showing progress and any error.
    const act = async (task) => {
        if (snapshot.busy) return;
        update({ busy: true, error: '', notice: '' });
        try {
            await task();
        } catch (error) {
            update({ error: error.message });
        } finally {
            update({ busy: false });
        }
    };

    const buildBackup = () => {
        const list = (collection) => storage.read(collection) || [];
        return window.FB.buildFridgeExportBundle({
            catalog: list('catalog'),
            items: list('items'),
            recipes: list('recipes'),
            meals: list('meals'),
            expenses: list('expenses'),
            groceryList: list('groceryList'),
            dismissedGroceryListIds: list('dismissedGroceryList'),
            customExpenseCategories: list('customExpenseCategories'),
            theme: storage.loadPref('theme')
        });
    };

    // Replaces this device's data with the household's, after saving a backup. Reloads.
    const adoptHousehold = async () => {
        const membership = await fetchMembership();
        if (!membership) throw new Error('You do not belong to a household.');
        const household = toHousehold(membership);
        const rows = await fetchRows(household.id, null);

        const backup = buildBackup();
        storage.saveBackup(JSON.stringify(backup));
        window.FB.downloadFridgeExportBundle(backup);

        const data = {};
        const shadows = {};
        storage.COLLECTIONS.forEach(collection => {
            const merged = core.mergeRemote({}, [], rows.filter(row => row.collection === collection));
            data[collection] = merged.list;
            shadows[collection] = merged.shadow;
        });
        stop();
        storage.replaceWithHousehold({
            data,
            shadows,
            cursor: latest(rows, null),
            meta: { householdId: household.id, userId, name: household.name }
        });
        window.location.reload();
    };

    const start = () => {
        if (started || !enabled) return;
        started = true;
        if (!window.supabase) {
            update({ status: 'unavailable' });
            return;
        }
        const redirected = new URLSearchParams(window.location.search || window.location.hash.slice(1));
        if (redirected.get('error_description')) update({ error: redirected.get('error_description') });

        client = window.supabase.createClient(config.url, config.anonKey, { auth: { flowType: 'pkce' } });
        // Supabase calls must not be made inside this callback, hence the timeout.
        client.auth.onAuthStateChange((event, session) => setTimeout(() => handleSession(session), 0));

        storage.onLocalChange(() => schedule(SAVE_DELAY_MS));
        storage.onMetaChange(() => window.location.reload());
        window.addEventListener('online', () => {
            if (snapshot.status === 'loading' && userId) evaluate();
            else schedule(0);
        });
        window.addEventListener('offline', () => {
            if (snapshot.status === 'linked') update({ sync: 'offline' });
        });
        window.addEventListener('focus', () => schedule(0));
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') schedule(0);
        });
    };

    window.FBSync = {
        start,
        syncNow,
        getSnapshot: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            listener(snapshot);
            return () => listeners.delete(listener);
        },

        signIn: () => act(async () => {
            storage.setSignInPending();
            check(await client.auth.signInWithOAuth({
                provider: 'google',
                options: { redirectTo: window.location.origin + window.location.pathname }
            }));
        }),

        signOut: () => act(async () => {
            if (snapshot.status === 'linked') {
                await syncNow();
                const unsynced = pendingChanges().length;
                if (unsynced > 0 && !window.confirm(
                    `${unsynced} change(s) on this device have not synced and will not reach your household. Sign out anyway?`
                )) return;
            }
            stop();
            storage.clearSync();
            check(await client.auth.signOut({ scope: 'local' }));
        }),

        createHousehold: (name) => act(async () => {
            const householdName = name.trim() || 'Home';
            const householdId = check(await client.rpc('create_household', { household_name: householdName }));
            const meta = { householdId, userId, name: householdName };
            // No shadow yet, so the first sync uploads everything on this device.
            storage.link(meta);
            becomeLinked(meta);
            await syncNow();
        }),

        createInvite: () => act(async () => {
            update({ inviteCode: check(await client.rpc('create_invite')) });
        }),

        joinHousehold: (code) => act(async () => {
            check(await client.rpc('join_household', { invite_code: code }));
            const membership = await fetchMembership();
            // If the download below fails, the user can retry from here.
            update({ status: 'not-linked', household: toHousehold(membership) });
            await adoptHousehold();
        }),

        useHouseholdHere: () => act(adoptHousehold),

        leaveHousehold: () => act(async () => {
            if (snapshot.status === 'linked') await syncNow();
            check(await client.rpc('leave_household'));
            stop();
            storage.clearSync();
            update({ status: 'no-household', household: null, inviteCode: '', sync: 'idle' });
        })
    };
})();
