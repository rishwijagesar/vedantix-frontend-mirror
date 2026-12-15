-- Meta Lead Ads en WhatsApp-opvolging.
-- Leads uit Meta-formulieren komen binnen via de edge function meta-lead-webhook en worden per
-- Facebook-pagina (en optioneel per formulier) gerouteerd: naar de eigen Vedantix-pipeline
-- (via contact_enquiries -> sales_leads) of naar de leads van een klant (client_leads).
-- WhatsApp-berichten (uitgaand sjabloon, statussen, antwoorden) worden gelogd in whatsapp_messages.
-- Additief en herhaalbaar. Er wordt niets verstuurd door deze migratie.

create table if not exists public.meta_lead_routes (
  id uuid primary key default gen_random_uuid(),
  page_id text not null check (page_id ~ '^[0-9]{3,30}$'),
  form_id text check (form_id is null or form_id ~ '^[0-9]{3,30}$'),
  target text not null check (target in ('VEDANTIX','CLIENT')),
  site_slug text references public.site_auth_sites(slug) on delete cascade,
  label text not null default 'Meta-leadformulier' check (length(btrim(label)) between 1 and 120),
  whatsapp_followup boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((target = 'CLIENT') = (site_slug is not null))
);
create unique index if not exists meta_lead_routes_page_form_once
  on public.meta_lead_routes(page_id, coalesce(form_id, ''));

create table if not exists public.meta_lead_events (
  id uuid primary key default gen_random_uuid(),
  leadgen_id text not null unique check (leadgen_id ~ '^[0-9]{3,40}$'),
  page_id text,
  form_id text,
  ad_id text,
  status text not null default 'RECEIVED'
    check (status in ('RECEIVED','STORED','UNROUTED','FAILED')),
  target text check (target is null or target in ('VEDANTIX','CLIENT')),
  site_slug text,
  client_lead_id uuid references public.client_leads(id) on delete set null,
  sales_lead_id uuid references public.sales_leads(id) on delete set null,
  error text check (error is null or length(error) <= 500),
  attempts integer not null default 1,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists meta_lead_events_created_idx on public.meta_lead_events(created_at desc);

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('OUT','IN')),
  wa_message_id text unique check (wa_message_id is null or length(wa_message_id) <= 200),
  phone text not null check (phone ~ '^[0-9]{8,15}$'),
  template_name text check (template_name is null or length(template_name) <= 120),
  body text check (body is null or length(body) <= 4096),
  status text not null default 'QUEUED'
    check (status in ('QUEUED','SENT','DELIVERED','READ','FAILED','RECEIVED')),
  error text check (error is null or length(error) <= 500),
  client_lead_id uuid references public.client_leads(id) on delete set null,
  sales_lead_id uuid references public.sales_leads(id) on delete set null,
  site_slug text references public.site_auth_sites(slug) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists whatsapp_messages_phone_idx on public.whatsapp_messages(phone, created_at desc);
create index if not exists whatsapp_messages_client_lead_idx on public.whatsapp_messages(client_lead_id, created_at desc);
create index if not exists whatsapp_messages_sales_lead_idx on public.whatsapp_messages(sales_lead_id, created_at desc);

alter table public.meta_lead_routes enable row level security;
alter table public.meta_lead_events enable row level security;
alter table public.whatsapp_messages enable row level security;

revoke all on public.meta_lead_routes, public.meta_lead_events, public.whatsapp_messages from public, anon, authenticated;
grant select, insert, update, delete on public.meta_lead_routes to authenticated;
grant select on public.meta_lead_events, public.whatsapp_messages to authenticated;
grant all on public.meta_lead_routes, public.meta_lead_events, public.whatsapp_messages to service_role;

drop policy if exists meta_lead_routes_admin on public.meta_lead_routes;
create policy meta_lead_routes_admin on public.meta_lead_routes for all to authenticated
  using ((select public.is_site_platform_admin()))
  with check ((select public.is_site_platform_admin()));
drop policy if exists meta_lead_events_admin_read on public.meta_lead_events;
create policy meta_lead_events_admin_read on public.meta_lead_events for select to authenticated
  using ((select public.is_site_platform_admin()));
-- Klanten zien de WhatsApp-berichten van hun eigen leads; het platformbeheer ziet alles.
drop policy if exists whatsapp_messages_read on public.whatsapp_messages;
create policy whatsapp_messages_read on public.whatsapp_messages for select to authenticated
  using ((select public.is_site_platform_admin())
         or (site_slug is not null and (select public.can_manage_site(site_slug))));

create or replace function public.meta_lead_routes_touch() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
revoke all on function public.meta_lead_routes_touch() from public, anon, authenticated;
drop trigger if exists meta_lead_routes_touch on public.meta_lead_routes;
create trigger meta_lead_routes_touch before update on public.meta_lead_routes
  for each row execute function public.meta_lead_routes_touch();

-- Route opzoeken: een formulierspecifieke route gaat voor een paginabrede route.
create or replace function public.meta_resolve_lead_route(p_page_id text, p_form_id text)
returns table(target text, site_slug text, whatsapp_followup boolean, label text)
language sql stable security definer set search_path = '' as $$
  select r.target, r.site_slug, r.whatsapp_followup, r.label
  from public.meta_lead_routes r
  where r.active and r.page_id = p_page_id and (r.form_id is null or r.form_id = p_form_id)
    and (r.site_slug is null or exists (select 1 from public.site_auth_sites s where s.slug = r.site_slug and s.active))
  order by (r.form_id is not null) desc
  limit 1
$$;

-- Eén keer claimen per leadgen_id. Geeft false als dit lead-ID al is opgeslagen.
create or replace function public.meta_claim_lead_event(p_leadgen_id text, p_page_id text, p_form_id text, p_ad_id text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare existing public.meta_lead_events%rowtype;
begin
  insert into public.meta_lead_events(leadgen_id, page_id, form_id, ad_id)
  values (p_leadgen_id, p_page_id, p_form_id, p_ad_id)
  on conflict (leadgen_id) do nothing;
  if found then return true; end if;
  select * into existing from public.meta_lead_events where leadgen_id = p_leadgen_id for update;
  if existing.status = 'STORED' then return false; end if;
  update public.meta_lead_events set attempts = attempts + 1, status = 'RECEIVED', error = null where id = existing.id;
  return true;
end $$;

create or replace function public.meta_finish_lead_event(
  p_leadgen_id text, p_status text, p_target text, p_site_slug text,
  p_client_lead_id uuid, p_sales_lead_id uuid, p_error text)
returns void
language sql security definer set search_path = '' as $$
  update public.meta_lead_events
     set status = p_status, target = p_target, site_slug = p_site_slug,
         client_lead_id = p_client_lead_id, sales_lead_id = p_sales_lead_id,
         error = left(p_error, 500), processed_at = now()
   where leadgen_id = p_leadgen_id
$$;

-- Vedantix-route: via de bestaande contactaanvraag-flow (klant + lead + e-mailmelding).
create or replace function public.meta_store_vedantix_lead(p_lead jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare enquiry_id uuid; v_email text := lower(btrim(coalesce(p_lead->>'email', ''))); lead_uuid uuid;
begin
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then raise exception 'Meta-lead zonder geldig e-mailadres'; end if;
  insert into public.contact_enquiries(name, company_name, email, phone, help_type, message, source_path)
  values (
    left(coalesce(nullif(btrim(p_lead->>'name'), ''), v_email), 120),
    nullif(left(btrim(coalesce(p_lead->>'company_name', '')), 160), ''),
    v_email,
    nullif(left(coalesce(p_lead->>'phone', ''), 40), ''),
    left('Meta-advertentie' || coalesce(' — ' || nullif(p_lead->>'campaign', ''), ''), 120),
    left(coalesce(nullif(p_lead->>'message', ''), 'Aanvraag via Meta-leadformulier.'), 4000),
    left('meta:' || coalesce(p_lead->>'form_id', 'onbekend'), 200))
  returning id into enquiry_id;
  select l.id into lead_uuid from public.sales_leads l
    join public.customers c on c.id = l.customer_id
   where lower(c.email) = v_email and l.stage not in ('WON','LOST')
   order by l.created_at desc limit 1;
  return lead_uuid;
end $$;

-- Klantroute: rechtstreeks in client_leads, ontdubbeld op het Meta lead-ID.
create or replace function public.meta_store_client_lead(p_site_slug text, p_lead jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare lead_uuid uuid; v_ref text := p_lead->>'source_ref';
  v_email text := nullif(lower(btrim(coalesce(p_lead->>'email', ''))), '');
begin
  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then v_email := null; end if;
  insert into public.client_leads(site_slug, source, source_ref, campaign, name, email, phone, company_name,
    city, postal_code, interest, message, answers, consent_contact)
  values (p_site_slug, 'META', v_ref,
    nullif(left(coalesce(p_lead->>'campaign', ''), 200), ''),
    nullif(left(btrim(coalesce(p_lead->>'name', '')), 160), ''),
    v_email,
    nullif(left(coalesce(p_lead->>'phone', ''), 40), ''),
    nullif(left(btrim(coalesce(p_lead->>'company_name', '')), 160), ''),
    nullif(left(btrim(coalesce(p_lead->>'city', '')), 120), ''),
    nullif(left(btrim(coalesce(p_lead->>'postal_code', '')), 12), ''),
    nullif(left(btrim(coalesce(p_lead->>'interest', '')), 200), ''),
    nullif(left(coalesce(p_lead->>'message', ''), 4000), ''),
    case when jsonb_typeof(p_lead->'answers') = 'object' then p_lead->'answers' else '{}'::jsonb end,
    coalesce((p_lead->>'consent_contact')::boolean, false))
  on conflict (site_slug, source, source_ref) where source_ref is not null do nothing
  returning id into lead_uuid;
  if lead_uuid is null then
    select id into lead_uuid from public.client_leads
     where site_slug = p_site_slug and source = 'META' and source_ref = v_ref;
  end if;
  return lead_uuid;
end $$;

-- Een inkomend WhatsApp-bericht koppelen aan de meest recente lead met hetzelfde nummer.
create or replace function public.whatsapp_find_lead(p_phone text)
returns table(client_lead_id uuid, site_slug text, sales_lead_id uuid)
language sql stable security definer set search_path = '' as $$
  with recent as (
    select m.client_lead_id, m.site_slug, m.sales_lead_id
    from public.whatsapp_messages m
    where m.phone = p_phone and (m.client_lead_id is not null or m.sales_lead_id is not null)
    order by m.created_at desc limit 1
  )
  select * from recent
$$;

-- Activiteit vastleggen bij de juiste lead (WhatsApp-uitkomst of -antwoord).
create or replace function public.whatsapp_log_activity(p_client_lead_id uuid, p_sales_lead_id uuid, p_body text, p_metadata jsonb)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_client_lead_id is not null then
    insert into public.client_lead_activities(lead_id, activity_type, body, metadata)
    values (p_client_lead_id, 'NOTE', left(p_body, 4000), coalesce(p_metadata, '{}'::jsonb) || '{"channel":"whatsapp"}');
  end if;
  if p_sales_lead_id is not null then
    insert into public.sales_lead_activities(lead_id, activity_type, body, metadata)
    values (p_sales_lead_id, 'NOTE', left(p_body, 4000), coalesce(p_metadata, '{}'::jsonb) || '{"channel":"whatsapp"}');
  end if;
end $$;

-- Statusupdates kunnen in willekeurige volgorde binnenkomen; een status gaat nooit terug.
create or replace function public.whatsapp_update_status(p_wa_message_id text, p_status text, p_error text)
returns void
language sql security definer set search_path = '' as $$
  update public.whatsapp_messages m
     set status = p_status, error = coalesce(left(p_error, 500), m.error), updated_at = now()
   where m.wa_message_id = p_wa_message_id and m.direction = 'OUT'
     and p_status in ('SENT','DELIVERED','READ','FAILED')
     and (p_status = 'FAILED' or
          array_position(array['QUEUED','SENT','DELIVERED','READ'], p_status)
            > coalesce(array_position(array['QUEUED','SENT','DELIVERED','READ'], m.status), 0))
$$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'public.meta_resolve_lead_route(text,text)',
    'public.meta_claim_lead_event(text,text,text,text)',
    'public.meta_finish_lead_event(text,text,text,text,uuid,uuid,text)',
    'public.meta_store_vedantix_lead(jsonb)',
    'public.meta_store_client_lead(text,jsonb)',
    'public.whatsapp_find_lead(text)',
    'public.whatsapp_log_activity(uuid,uuid,text,jsonb)',
    'public.whatsapp_update_status(text,text,text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;
