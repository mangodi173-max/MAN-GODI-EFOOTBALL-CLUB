create table if not exists public.player_accounts (
    id uuid primary key,
    full_name text not null,
    email text not null unique,
    phone_number text not null,
    contact text not null,
    efootball_name text not null,
    password_salt text not null,
    password_hash text not null,
    created_at timestamptz not null
);

create table if not exists public.payments (
    reference text primary key,
    event_id text not null,
    event_name text not null,
    payer_email text,
    payer_phone text,
    amount_minor integer not null,
    currency text not null,
    status text not null check (status in ('pending', 'success', 'failed')),
    message text not null default '',
    created_at timestamptz not null
);

create table if not exists public.win_submissions (
    id text primary key,
    reference text not null unique references public.payments(reference),
    event_id text not null,
    event_name text not null,
    mpesa_name text not null,
    mpesa_phone text not null,
    efootball_name text not null,
    screenshot_path text not null,
    screenshot_mime_type text not null check (screenshot_mime_type in ('image/png', 'image/jpeg', 'image/webp')),
    screenshot_size_bytes integer not null check (screenshot_size_bytes between 1 and 4194304),
    submitted_at timestamptz not null
);

create table if not exists public.match_rooms (
    id uuid primary key,
    mode text not null check (mode in ('duel', 'four_team', 'eight_team')),
    capacity integer not null check (capacity in (2, 4, 8)),
    created_at timestamptz not null
);

create table if not exists public.room_messages (
    id uuid primary key,
    room_id uuid not null references public.match_rooms(id) on delete cascade,
    user_id uuid not null references public.player_accounts(id),
    sender_name text not null,
    message text not null check (char_length(message) between 1 and 500),
    created_at timestamptz not null
);

create index if not exists room_messages_room_created_at_idx
    on public.room_messages (room_id, created_at);

alter table public.player_accounts enable row level security;
alter table public.payments enable row level security;
alter table public.win_submissions enable row level security;
alter table public.match_rooms enable row level security;
alter table public.room_messages enable row level security;

revoke all on table public.player_accounts from anon, authenticated;
revoke all on table public.payments from anon, authenticated;
revoke all on table public.win_submissions from anon, authenticated;
revoke all on table public.match_rooms from anon, authenticated;
revoke all on table public.room_messages from anon, authenticated;
grant all on table public.player_accounts to service_role;
grant all on table public.payments to service_role;
grant all on table public.win_submissions to service_role;
grant all on table public.match_rooms to service_role;
grant all on table public.room_messages to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
    'win-proofs',
    'win-proofs',
    false,
    4194304,
    array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update
set name = excluded.name,
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
