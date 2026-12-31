-- FridgeBuddy household sync. Run in the Supabase SQL editor. Safe to run again.

create table if not exists public.households (
    id uuid primary key default gen_random_uuid(),
    name text not null check (char_length(name) between 1 and 80),
    created_at timestamptz not null default now()
);

-- One household per user.
create table if not exists public.household_members (
    household_id uuid not null references public.households (id) on delete cascade,
    user_id uuid not null unique references auth.users (id) on delete cascade,
    joined_at timestamptz not null default now(),
    primary key (household_id, user_id)
);

create table if not exists public.household_invites (
    code text primary key,
    household_id uuid not null references public.households (id) on delete cascade,
    expires_at timestamptz not null default now() + interval '7 days',
    used_at timestamptz
);

-- Every synced collection lives here; the app joins the data in the browser.
create table if not exists public.records (
    household_id uuid not null references public.households (id) on delete cascade,
    collection text not null check (collection in (
        'catalog', 'items', 'recipes', 'meals', 'expenses',
        'groceryList', 'dismissedGroceryList', 'customExpenseCategories'
    )),
    record_id text not null check (char_length(record_id) between 1 and 200),
    data jsonb not null check (octet_length(data::text) <= 100000),
    position double precision not null default 0,
    deleted boolean not null default false,
    updated_at timestamptz not null default now(),
    primary key (household_id, collection, record_id)
);

create index if not exists records_changed_idx on public.records (household_id, updated_at);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at := clock_timestamp();
    return new;
end;
$$;

drop trigger if exists records_touch on public.records;
create trigger records_touch
    before insert or update on public.records
    for each row execute function public.touch_updated_at();

-- security definer so the policy on household_members does not query itself.
create or replace function public.is_household_member(hid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from public.household_members
        where household_id = hid and user_id = auth.uid()
    );
$$;

alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.household_invites enable row level security;
alter table public.records enable row level security;

drop policy if exists households_read on public.households;
create policy households_read on public.households
    for select to authenticated using (public.is_household_member(id));

drop policy if exists members_read on public.household_members;
create policy members_read on public.household_members
    for select to authenticated using (public.is_household_member(household_id));

drop policy if exists invites_read on public.household_invites;
create policy invites_read on public.household_invites
    for select to authenticated using (public.is_household_member(household_id));

drop policy if exists records_read on public.records;
create policy records_read on public.records
    for select to authenticated using (public.is_household_member(household_id));

drop policy if exists records_insert on public.records;
create policy records_insert on public.records
    for insert to authenticated with check (public.is_household_member(household_id));

drop policy if exists records_update on public.records;
create policy records_update on public.records
    for update to authenticated
    using (public.is_household_member(household_id))
    with check (public.is_household_member(household_id));

-- Signed-out visitors get nothing. Rows are never hard-deleted by clients, and
-- households and memberships only change through the functions below.
revoke all on public.households, public.household_members, public.household_invites, public.records
    from anon, authenticated;
grant select on public.households, public.household_members, public.household_invites to authenticated;
grant select, insert, update on public.records to authenticated;

create or replace function public.create_household(household_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    new_id uuid;
begin
    if auth.uid() is null then
        raise exception 'Sign in first';
    end if;
    if exists (select 1 from public.household_members where user_id = auth.uid()) then
        raise exception 'You already belong to a household';
    end if;
    insert into public.households (name) values (trim(household_name)) returning id into new_id;
    insert into public.household_members (household_id, user_id) values (new_id, auth.uid());
    return new_id;
end;
$$;

create or replace function public.create_invite()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    hid uuid;
    new_code text;
begin
    select household_id into hid from public.household_members where user_id = auth.uid();
    if hid is null then
        raise exception 'You do not belong to a household';
    end if;
    -- The first 10 hex characters of a v4 UUID are all random.
    new_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    insert into public.household_invites (code, household_id) values (new_code, hid);
    return new_code;
end;
$$;

create or replace function public.join_household(invite_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    hid uuid;
begin
    if auth.uid() is null then
        raise exception 'Sign in first';
    end if;
    if exists (select 1 from public.household_members where user_id = auth.uid()) then
        raise exception 'You already belong to a household';
    end if;
    -- One statement, so a code can only be used once.
    update public.household_invites
        set used_at = now()
        where code = upper(trim(invite_code)) and used_at is null and expires_at > now()
        returning household_id into hid;
    if hid is null then
        raise exception 'That invite code is invalid, used or expired';
    end if;
    insert into public.household_members (household_id, user_id) values (hid, auth.uid());
    return hid;
end;
$$;

-- The household and its data are kept, even when the last member leaves.
create or replace function public.leave_household()
returns void
language sql
security definer
set search_path = ''
as $$
    delete from public.household_members where user_id = auth.uid();
$$;

-- Runs as the caller, so the policies on records apply.
-- changes: [{ type: create|update|delete, collection, id, data, position }]
create or replace function public.push_changes(household uuid, changes jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
    change jsonb;
begin
    -- Without this, updates by a non-member would match no rows and look successful.
    if not public.is_household_member(household) then
        raise exception 'You are not a member of this household';
    end if;

    for change in select * from jsonb_array_elements(changes) loop
        if change ->> 'type' = 'create' then
            -- Only a create brings a deleted record back.
            insert into public.records (household_id, collection, record_id, data, position)
            values (
                household, change ->> 'collection', change ->> 'id',
                change -> 'data', (change ->> 'position')::double precision
            )
            on conflict (household_id, collection, record_id)
            do update set data = excluded.data, position = excluded.position, deleted = false;
        elsif change ->> 'type' = 'update' then
            -- Delete beats edit.
            update public.records
            set data = change -> 'data', position = (change ->> 'position')::double precision
            where household_id = household and collection = change ->> 'collection'
                and record_id = change ->> 'id' and not deleted;
        elsif change ->> 'type' = 'delete' then
            update public.records
            set deleted = true
            where household_id = household and collection = change ->> 'collection'
                and record_id = change ->> 'id';
        else
            raise exception 'Unknown change type: %', change ->> 'type';
        end if;
    end loop;
end;
$$;

revoke execute on function
    public.is_household_member(uuid),
    public.create_household(text),
    public.create_invite(),
    public.join_household(text),
    public.leave_household(),
    public.push_changes(uuid, jsonb)
    from public, anon;
grant execute on function
    public.is_household_member(uuid),
    public.create_household(text),
    public.create_invite(),
    public.join_household(text),
    public.leave_household(),
    public.push_changes(uuid, jsonb)
    to authenticated;

-- Realtime notifications for records.
do $$
begin
    if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'records'
    ) then
        alter publication supabase_realtime add table public.records;
    end if;
end;
$$;
