-- Sync gigs from the Protokoll app (protokoll_app.booking_shows) into resresres.concerts.
--
-- Rules:
--   * Only shows in workspaces where andreasachermann@hotmail.de is a member.
--   * New shows (dated today or later) are inserted with status 'offen' and source 'protokoll'.
--   * act = workspace name; venue/location = booking venue name/city.
--   * Updates to a show (date, venue) are carried over; status is never touched.
--   * Deleting a show deletes the linked concert (FK on delete cascade), whatever its status.
--   * source = 'protokoll' concerts are excluded from the calendar subscription (app code).

alter table resresres.concerts
  add column if not exists source text not null default 'manual'
    check (source in ('manual', 'protokoll')),
  add column if not exists booking_show_id uuid unique
    references protokoll_app.booking_shows (id) on delete cascade;

create or replace function protokoll_app.sync_booking_show_to_concert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_act text;
  v_venue text;
  v_location text;
begin
  -- Only workspaces where Andreas is a member
  if not exists (
    select 1
    from protokoll_app.workspace_members m
    join protokoll_app.profiles p on p.id = m.user_id
    where m.workspace_id = new.workspace_id
      and lower(p.email) = 'andreasachermann@hotmail.de'
  ) then
    return new;
  end if;

  select w.name into v_act
  from protokoll_app.workspaces w
  where w.id = new.workspace_id;

  select coalesce(v.name, ''), coalesce(v.city, '') into v_venue, v_location
  from protokoll_app.booking_venues v
  where v.id = new.venue_id;

  v_venue := coalesce(v_venue, '');
  v_location := coalesce(v_location, '');

  if exists (select 1 from resresres.concerts c where c.booking_show_id = new.id) then
    update resresres.concerts
    set act = v_act,
        date = new.show_date,
        venue = v_venue,
        location = v_location
    where booking_show_id = new.id;
  elsif new.show_date >= current_date then
    insert into resresres.concerts
      (act, date, venue, location, comments, status, url, source, booking_show_id)
    values
      (v_act, new.show_date, v_venue, v_location, '', 'offen', '', 'protokoll', new.id);
  end if;

  return new;
end;
$$;

revoke all on function protokoll_app.sync_booking_show_to_concert() from public, anon, authenticated;

drop trigger if exists sync_booking_show_to_concert on protokoll_app.booking_shows;
create trigger sync_booking_show_to_concert
  after insert or update of show_date, venue_id, workspace_id
  on protokoll_app.booking_shows
  for each row
  execute function protokoll_app.sync_booking_show_to_concert();

-- One-time backfill: existing future shows
insert into resresres.concerts
  (act, date, venue, location, comments, status, url, source, booking_show_id)
select w.name, s.show_date, coalesce(v.name, ''), coalesce(v.city, ''), '', 'offen', '', 'protokoll', s.id
from protokoll_app.booking_shows s
join protokoll_app.workspaces w on w.id = s.workspace_id
left join protokoll_app.booking_venues v on v.id = s.venue_id
where s.show_date >= current_date
  and exists (
    select 1
    from protokoll_app.workspace_members m
    join protokoll_app.profiles p on p.id = m.user_id
    where m.workspace_id = s.workspace_id
      and lower(p.email) = 'andreasachermann@hotmail.de'
  )
on conflict (booking_show_id) do nothing;
