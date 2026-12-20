-- Mirrors food_log carbs into the user's Nightscout as Carb Correction
-- treatments via the nightscout-carbs Edge Function. Applied to production
-- as migration "nightscout_carbs_mirror_trigger".
--
-- Needs profiles.diabetes_ns_url and diabetes_ns_secret (or diabetes_ns_token)
-- set in Settings; without a secret or token Nightscout returns 401 and
-- nothing is written.

create or replace function public.nightscout_carbs_mirror()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  prof record;
  body jsonb;
  row_id uuid;
begin
  row_id := coalesce(new.id, old.id);
  select diabetes_ns_url, diabetes_ns_token, diabetes_ns_secret, diabetes_enabled
    into prof
    from profiles
    where id = coalesce(new.user_id, old.user_id);
  if not found or prof.diabetes_ns_url is null or prof.diabetes_enabled = false then
    return coalesce(new, old);
  end if;

  -- Edits to carbs or time are sent as a delete of the old mirror, then an add.
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and (old.carbs_g is distinct from new.carbs_g or old.logged_at is distinct from new.logged_at)) then
    body := jsonb_build_object('action', 'delete', 'url', prof.diabetes_ns_url, 'token', prof.diabetes_ns_token,
      'secret', prof.diabetes_ns_secret, 'foodLogId', old.id);
    perform net.http_post(
      url := 'https://nxawnkpzjixishcerxcv.supabase.co/functions/v1/nightscout-carbs',
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := body);
  end if;

  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and (old.carbs_g is distinct from new.carbs_g or old.logged_at is distinct from new.logged_at)) then
    if coalesce(new.carbs_g, 0) > 0 then
      body := jsonb_build_object('action', 'add', 'url', prof.diabetes_ns_url, 'token', prof.diabetes_ns_token,
        'secret', prof.diabetes_ns_secret, 'foodLogId', new.id, 'carbs', new.carbs_g,
        'createdAt', to_char(new.logged_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
      perform net.http_post(
        url := 'https://nxawnkpzjixishcerxcv.supabase.co/functions/v1/nightscout-carbs',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := body);
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists food_log_nightscout_carbs on public.food_log;
create trigger food_log_nightscout_carbs
  after insert or update of carbs_g, logged_at or delete on public.food_log
  for each row execute function public.nightscout_carbs_mirror();
