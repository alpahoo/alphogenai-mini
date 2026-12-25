-- Corrective migration: keep the shared `references` bucket image-only.
update storage.buckets
set file_size_limit = 10485760,
    allowed_mime_types = array['image/jpeg','image/png','image/webp']
where id = 'references';

-- Model Jutsu inputs are isolated from customer references. The application
-- uses the service role after the admin guard; browser roles are denied.
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values (
  'modeljutsu-inputs', 'modeljutsu-inputs', false, 62914560,
  array['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm']
)
on conflict (id) do update set
  public = false,
  file_size_limit = 62914560,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists modeljutsu_inputs_no_browser on storage.objects;
create policy modeljutsu_inputs_no_browser on storage.objects as restrictive
  for all to anon, authenticated
  using (bucket_id <> 'modeljutsu-inputs')
  with check (bucket_id <> 'modeljutsu-inputs');
