-- Trainers who asked, on the public page, to hear when the trainer version is ready.
-- Written only by the trainer-interest function. There are no policies on purpose:
-- nobody can read or add rows through the app or the public key.
create table if not exists public.trainer_interest (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name       text not null check (char_length(name) between 1 and 100),
  email      text not null check (char_length(email) between 3 and 200),
  business   text check (char_length(business) <= 150),
  clients    text check (char_length(clients) <= 40),
  emailed    boolean not null default false
);

create unique index if not exists trainer_interest_email on public.trainer_interest (lower(email));
create index if not exists trainer_interest_created on public.trainer_interest (created_at desc);

alter table public.trainer_interest enable row level security;
revoke all on public.trainer_interest from anon, authenticated;
