-- The trainer form can also carry branding: app name, colors, a website and a logo.
-- The logo files are private; the admin page shows them through short-lived links.
alter table public.trainer_interest
  add column if not exists app_name    text check (char_length(app_name) <= 40),
  add column if not exists main_color  text check (main_color ~ '^#[0-9a-f]{6}$'),
  add column if not exists accent_color text check (accent_color ~ '^#[0-9a-f]{6}$'),
  add column if not exists website     text check (char_length(website) <= 200),
  add column if not exists logo_path   text check (char_length(logo_path) <= 100);

-- Someone may come back and send their logo later, so an address can appear twice
drop index if exists public.trainer_interest_email;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('trainer-logos', 'trainer-logos', false, 1048576, array['image/png', 'image/jpeg'])
on conflict (id) do nothing;
