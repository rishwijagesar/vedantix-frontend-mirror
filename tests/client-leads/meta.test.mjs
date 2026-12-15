import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const db = new PGlite({ extensions: { pgcrypto } });
const read = (name) => readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const admin = '10000000-0000-4000-8000-000000000001';
const owner = '20000000-0000-4000-8000-000000000002';
const foreign = '30000000-0000-4000-8000-000000000004';

async function as(user, fn) {
  await db.exec(`set role authenticated; select set_config('test.uid', '${user}', false);`);
  try { return await fn(); } finally { await db.exec("reset role; select set_config('test.uid', '', false);"); }
}
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

before(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema extensions; create schema auth;
    create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth, extensions to authenticated, service_role, anon;
    create table public.site_auth_platform_admins(user_id uuid primary key, active boolean not null default true);
    create table public.site_auth_sites(slug text primary key, name text, origin text, active boolean);
    create table public.site_auth_memberships(site_slug text, user_id uuid, active boolean default true, primary key(site_slug,user_id));
    grant select on public.site_auth_platform_admins, public.site_auth_sites, public.site_auth_memberships to authenticated;
    create function public.is_site_platform_admin() returns boolean language sql stable set search_path = '' as $$
      select exists (select 1 from public.site_auth_platform_admins where user_id = (select auth.uid()) and active) $$;
    create function public.can_manage_site(p_site_slug text) returns boolean language sql stable set search_path = '' as $$
      select exists (select 1 from public.site_auth_sites s where s.slug = p_site_slug and s.active
        and ((select public.is_site_platform_admin()) or exists (select 1 from public.site_auth_memberships m
          where m.site_slug = s.slug and m.user_id = (select auth.uid()) and m.active))) $$;
    -- Minimale versie van de bestaande Vedantix-salesflow.
    create table public.customers(id uuid primary key default gen_random_uuid(), company_name text, contact_name text, email text, phone text, status text, notes text, created_at timestamptz default now(), updated_at timestamptz default now());
    create table public.sales_leads(id uuid primary key default gen_random_uuid(), customer_id uuid references public.customers(id), source text, stage text default 'NEW', created_at timestamptz default now(), updated_at timestamptz default now());
    create table public.sales_lead_activities(id uuid primary key default gen_random_uuid(), lead_id uuid references public.sales_leads(id), activity_type text, body text, metadata jsonb default '{}', created_by uuid, created_at timestamptz default now());
    create table public.contact_enquiries(id uuid primary key default gen_random_uuid(), created_at timestamptz default now(), name text not null, company_name text, email text not null, phone text, help_type text, message text not null, source_path text, status text default 'NEW');
    create function public.contact_after() returns trigger language plpgsql as $$
      declare c uuid; begin
        select id into c from public.customers where lower(email) = lower(new.email) limit 1;
        if c is null then insert into public.customers(company_name, contact_name, email, phone, status) values (coalesce(new.company_name,new.name), new.name, lower(new.email), new.phone, 'LEAD') returning id into c; end if;
        if not exists (select 1 from public.sales_leads where customer_id = c and stage not in ('WON','LOST')) then insert into public.sales_leads(customer_id, source) values (c, 'CONTACT'); end if;
        return new; end $$;
    create trigger contact_after after insert on public.contact_enquiries for each row execute function public.contact_after();
    insert into public.site_auth_sites values ('naturehealing','Nature Healing','https://naturehealing.nl',true), ('sobrinas','Sobrinas','https://s.test',true);`);
  await db.query("insert into auth.users values ($1,'admin@x.test'),($2,'owner@x.test'),($3,'foreign@x.test')", [admin, owner, foreign]);
  await db.query('insert into public.site_auth_platform_admins values ($1,true)', [admin]);
  await db.query("insert into public.site_auth_memberships values ('naturehealing',$1,true),('sobrinas',$2,true)", [owner, foreign]);
  await db.exec(await read('20261214160000_client_leads.sql'));
  const meta = await read('20261215040000_meta_whatsapp.sql');
  await db.exec(meta);
  await db.exec(meta);
});
after(() => db.close());

test('service functions are not callable from the browser', async () => {
  for (const fn of ['meta_store_client_lead(text,jsonb)', 'meta_store_vedantix_lead(jsonb)', 'meta_claim_lead_event(text,text,text,text)', 'whatsapp_log_activity(uuid,uuid,text,jsonb)']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_function_privilege($1,'public.${fn}','EXECUTE') ok`, [role])).ok, false, `${role} ${fn}`);
    }
  }
});

test('only platform admin manages routes; form route beats page route', async () => {
  await as(owner, async () => {
    await assert.rejects(db.query("insert into public.meta_lead_routes(page_id,target) values ('111','VEDANTIX')"), /row-level security/);
  });
  await as(admin, async () => {
    await db.query("insert into public.meta_lead_routes(page_id,target,whatsapp_followup) values ('111','VEDANTIX',true)");
    await db.query("insert into public.meta_lead_routes(page_id,form_id,target,site_slug) values ('111','999','CLIENT','naturehealing')");
    await assert.rejects(db.query("insert into public.meta_lead_routes(page_id,target,site_slug) values ('222','VEDANTIX','naturehealing')"), /check/);
  });
  assert.deepEqual(await one("select target, site_slug, whatsapp_followup from public.meta_resolve_lead_route('111','999')"), { target: 'CLIENT', site_slug: 'naturehealing', whatsapp_followup: false });
  assert.deepEqual(await one("select target, site_slug from public.meta_resolve_lead_route('111','555')"), { target: 'VEDANTIX', site_slug: null });
  assert.equal((await db.query("select * from public.meta_resolve_lead_route('333',null)")).rows.length, 0);
});

test('lead events are claimed once and client leads dedupe on the Meta lead ID', async () => {
  assert.equal((await one("select public.meta_claim_lead_event('7001','111','999','42') ok")).ok, true);
  const lead = { source_ref: '7001', name: 'Rishwi', email: 'R@X.NL', phone: '31612345678', consent_contact: true, answers: { Behandeling: 'Massage' } };
  const id1 = (await one("select public.meta_store_client_lead('naturehealing',$1) id", [lead])).id;
  const id2 = (await one("select public.meta_store_client_lead('naturehealing',$1) id", [lead])).id;
  assert.equal(id1, id2);
  const row = await one('select source, email, consent_contact from public.client_leads where id=$1', [id1]);
  assert.deepEqual(row, { source: 'META', email: 'r@x.nl', consent_contact: true });
  await db.query("select public.meta_finish_lead_event('7001','STORED','CLIENT','naturehealing',$1,null,null)", [id1]);
  assert.equal((await one("select public.meta_claim_lead_event('7001','111','999','42') ok")).ok, false);
  assert.equal((await one("select public.meta_claim_lead_event('7002','111','999','42') ok")).ok, true);
  await db.query("select public.meta_finish_lead_event('7002','FAILED',null,null,null,null,'tijdelijke fout')");
  assert.equal((await one("select public.meta_claim_lead_event('7002','111','999','42') ok")).ok, true);
  assert.equal((await one("select attempts from public.meta_lead_events where leadgen_id='7002'")).attempts, 2);
});

test('Vedantix route goes through contact enquiries and returns the sales lead', async () => {
  const id = (await one("select public.meta_store_vedantix_lead($1) id", [{ name: 'Piet', email: 'piet@bedrijf.nl', phone: '0612', campaign: 'Bedrijfsscan', form_id: '555' }])).id;
  assert.ok(id);
  const enquiry = await one("select help_type, source_path from public.contact_enquiries where email='piet@bedrijf.nl'");
  assert.deepEqual(enquiry, { help_type: 'Meta-advertentie — Bedrijfsscan', source_path: 'meta:555' });
  await assert.rejects(db.query("select public.meta_store_vedantix_lead($1)", [{ name: 'Geen mail' }]), /e-mailadres/);
});

test('WhatsApp messages are visible per site and activities land on the lead', async () => {
  const clientLead = (await one("select id from public.client_leads where source_ref='7001'")).id;
  await db.query("insert into public.whatsapp_messages(direction, wa_message_id, phone, status, client_lead_id, site_slug, template_name) values ('OUT','wamid.1','31612345678','SENT',$1,'naturehealing','lead_opvolging')", [clientLead]);
  await db.query("select public.whatsapp_update_status('wamid.1','READ',null)");
  await db.query("select public.whatsapp_update_status('wamid.1','DELIVERED',null)");
  assert.equal((await one("select status from public.whatsapp_messages where wa_message_id='wamid.1'")).status, 'READ');
  await db.query("select public.whatsapp_log_activity($1,null,'WhatsApp-antwoord: ja graag','{}')", [clientLead]);
  const found = await one("select client_lead_id, site_slug from public.whatsapp_find_lead('31612345678')");
  assert.deepEqual(found, { client_lead_id: clientLead, site_slug: 'naturehealing' });
  await as(owner, async () => {
    assert.equal((await db.query('select * from public.whatsapp_messages')).rows.length, 1);
    const acts = (await db.query("select metadata from public.client_lead_activities where lead_id=$1 and activity_type='NOTE'", [clientLead])).rows;
    assert.equal(acts[0].metadata.channel, 'whatsapp');
  });
  await as(foreign, async () => {
    assert.equal((await db.query('select * from public.whatsapp_messages')).rows.length, 0);
  });
});
