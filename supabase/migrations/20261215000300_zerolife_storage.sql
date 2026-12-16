-- =============================================================================
-- ZeroLife — private file storage
-- Migration: 20261215000300_zerolife_storage.sql
--
-- Contract: docs/CONTRACTS.md §1 "Storage".
--   * Private bucket `zerolife-private` (5 MB per object; jpeg/png/webp/heic/pdf).
--   * Object path `<user_id>/<attachment id>`.
--   * Signed-in users may only read/write/delete objects inside their own folder.
--   * anon gets no policy at all (=> no access). Reads use short-lived signed URLs.
--
-- NON-DESTRUCTIVE and re-runnable: the bucket insert does nothing if it already
-- exists (its settings are then left untouched); policies are created only when
-- missing.
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'zerolife-private',
  'zerolife-private',
  false,
  5242880,  -- 5 MB
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
)
on conflict (id) do nothing;

do $$
begin
  if not exists (select 1 from pg_catalog.pg_policies
                 where schemaname = 'storage' and tablename = 'objects'
                   and policyname = 'zerolife_private_owner_select') then
    create policy zerolife_private_owner_select on storage.objects
      for select to authenticated
      using (bucket_id = 'zerolife-private'
             and (storage.foldername(name))[1] = (select auth.uid())::text);
  end if;

  if not exists (select 1 from pg_catalog.pg_policies
                 where schemaname = 'storage' and tablename = 'objects'
                   and policyname = 'zerolife_private_owner_insert') then
    create policy zerolife_private_owner_insert on storage.objects
      for insert to authenticated
      with check (bucket_id = 'zerolife-private'
                  and (storage.foldername(name))[1] = (select auth.uid())::text);
  end if;

  if not exists (select 1 from pg_catalog.pg_policies
                 where schemaname = 'storage' and tablename = 'objects'
                   and policyname = 'zerolife_private_owner_update') then
    create policy zerolife_private_owner_update on storage.objects
      for update to authenticated
      using (bucket_id = 'zerolife-private'
             and (storage.foldername(name))[1] = (select auth.uid())::text)
      with check (bucket_id = 'zerolife-private'
                  and (storage.foldername(name))[1] = (select auth.uid())::text);
  end if;

  if not exists (select 1 from pg_catalog.pg_policies
                 where schemaname = 'storage' and tablename = 'objects'
                   and policyname = 'zerolife_private_owner_delete') then
    create policy zerolife_private_owner_delete on storage.objects
      for delete to authenticated
      using (bucket_id = 'zerolife-private'
             and (storage.foldername(name))[1] = (select auth.uid())::text);
  end if;
end $$;
