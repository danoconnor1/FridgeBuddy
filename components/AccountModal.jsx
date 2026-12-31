const ACCOUNT_SYNC_LABELS = {
    idle: 'Waiting to sync',
    syncing: 'Syncing…',
    synced: 'Up to date',
    offline: 'Offline. Changes are saved here and will sync later.',
    error: 'Sync failed. It will retry.'
};

const REPLACE_WARNING = 'The fridge, grocery store, recipes, meals, expenses and grocery list on this device will be replaced by the household\'s. A backup file downloads first.';

function AccountModal({ account, onClose }) {
    const { useState } = React;
    const [householdName, setHouseholdName] = useState('Home');
    const [joinCode, setJoinCode] = useState('');
    const sync = window.FBSync;
    const { status, household, busy } = account;

    const textStyle = { fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 0.75rem 0' };
    const primary = (label, onClick, disabled = false) => (
        <button type="button" className="meals-add-btn" onClick={onClick} disabled={busy || disabled}>
            {label}
        </button>
    );
    const secondary = (label, onClick, disabled = busy) => (
        <button
            type="button"
            className="meals-clear-btn"
            style={{ padding: '8px 12px', fontSize: '12px', borderRadius: 'var(--radius)' }}
            onClick={onClick}
            disabled={disabled}
        >
            {label}
        </button>
    );

    const confirmLeave = () => {
        if (window.confirm(`Leave ${household.name}? This device keeps its copy of the data but stops syncing.`)) {
            sync.leaveHousehold();
        }
    };
    const confirmJoin = () => {
        if (window.confirm(REPLACE_WARNING)) sync.joinHousehold(joinCode);
    };
    const confirmUseHere = () => {
        if (window.confirm(REPLACE_WARNING)) sync.useHouseholdHere();
    };

    return (
        <div className="fb-modal-overlay" onClick={onClose}>
            <div className="fb-modal-card" style={{ maxWidth: '420px' }} role="dialog" aria-label="Account and household" onClick={(e) => e.stopPropagation()}>
                <h3 className="fb-modal-title">Household sync</h3>

                {account.email && <p style={textStyle}>Signed in as {account.email}</p>}
                {account.notice && <p style={textStyle}>{account.notice}</p>}

                {status === 'unavailable' && (
                    <p style={textStyle}>Sync could not load. Your fridge still works on this device; reload when you are online.</p>
                )}

                {status === 'loading' && <p style={textStyle}>Checking your account…</p>}

                {status === 'signed-out' && (
                    <React.Fragment>
                        <p style={textStyle}>
                            {window.FBStorage.isLinked()
                                ? 'Sign in to resume syncing. Changes made meanwhile are kept on this device.'
                                : 'Sign in to share one fridge across devices and people. Signed out, everything stays on this device.'}
                        </p>
                        {primary('Sign in with Google', sync.signIn)}
                    </React.Fragment>
                )}

                {status === 'no-household' && (
                    <React.Fragment>
                        <p style={textStyle}><strong>Start a household.</strong> This device's fridge becomes the shared one.</p>
                        <input
                            type="text"
                            value={householdName}
                            maxLength={80}
                            onChange={(e) => setHouseholdName(e.target.value)}
                            aria-label="Household name"
                        />
                        {primary('Create household', () => sync.createHousehold(householdName))}

                        <p style={{ ...textStyle, marginTop: '1.25rem' }}><strong>Or join one</strong> with an invite code. {REPLACE_WARNING}</p>
                        <input
                            type="text"
                            value={joinCode}
                            autoCapitalize="characters"
                            autoComplete="off"
                            onChange={(e) => setJoinCode(e.target.value)}
                            placeholder="Invite code"
                            aria-label="Invite code"
                        />
                        {primary('Join household', confirmJoin, !joinCode.trim())}
                    </React.Fragment>
                )}

                {status === 'not-linked' && (
                    <React.Fragment>
                        <p style={textStyle}>You belong to <strong>{household.name}</strong>. {REPLACE_WARNING}</p>
                        {primary(`Use ${household.name} on this device`, confirmUseHere)}
                        {secondary('Leave household', confirmLeave)}
                    </React.Fragment>
                )}

                {status === 'linked' && (
                    <React.Fragment>
                        <p style={textStyle}>
                            Sharing <strong>{household.name}</strong>.<br />
                            <span role="status">{ACCOUNT_SYNC_LABELS[account.sync]}</span>
                            {account.lastSyncedAt && (
                                <React.Fragment><br />Last synced {new Date(account.lastSyncedAt).toLocaleTimeString()}</React.Fragment>
                            )}
                        </p>
                        {primary('Sync now', sync.syncNow, account.sync === 'syncing')}

                        {account.inviteCode && (
                            <p style={{ ...textStyle, marginTop: '0.75rem' }}>
                                Invite code: <strong data-testid="invite-code" style={{ userSelect: 'all', letterSpacing: '0.08em' }}>{account.inviteCode}</strong>
                                <br />Works once, for 7 days.
                            </p>
                        )}
                        {primary('Invite someone', sync.createInvite)}
                        {secondary('Leave household', confirmLeave)}
                    </React.Fragment>
                )}

                {account.error && <p className="meals-inline-error" role="alert">{account.error}</p>}

                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginTop: '1rem' }}>
                    {account.email ? secondary('Sign out', sync.signOut) : <span />}
                    {secondary('Close', onClose, false)}
                </div>
            </div>
        </div>
    );
}

// Header button that shows sync status and opens the modal. Hidden until sync is configured.
function AccountButton() {
    const { useState, useEffect, useRef } = React;
    const [account, setAccount] = useState(window.FBSync.getSnapshot());
    const [open, setOpen] = useState(false);
    const returningFromSignIn = useRef(null);
    if (returningFromSignIn.current === null) {
        returningFromSignIn.current = window.FBStorage.takeSignInPending();
    }

    useEffect(() => window.FBSync.subscribe(setAccount), []);

    // After the redirect back from Google, reopen so the user can continue.
    useEffect(() => {
        if (returningFromSignIn.current && ['no-household', 'not-linked', 'linked'].includes(account.status)) {
            returningFromSignIn.current = false;
            setOpen(true);
        }
    }, [account.status]);

    if (!account.enabled) return null;

    let icon = 'ti-user-circle';
    let label = 'Account and household';
    if (account.status === 'linked') {
        icon = { syncing: 'ti-refresh', offline: 'ti-cloud-off', error: 'ti-alert-circle' }[account.sync] || 'ti-cloud-check';
        label = `Household sync: ${ACCOUNT_SYNC_LABELS[account.sync]}`;
    }

    return (
        <React.Fragment>
            <button type="button" className="theme-toggle-btn account-btn" onClick={() => setOpen(true)} aria-label={label} title={label}>
                <i className={`ti ${icon}`} aria-hidden="true" />
            </button>
            {open && ReactDOM.createPortal(
                <AccountModal account={account} onClose={() => setOpen(false)} />,
                document.body
            )}
        </React.Fragment>
    );
}

window.FBComponents = window.FBComponents || {};
window.FBComponents.AccountButton = AccountButton;
