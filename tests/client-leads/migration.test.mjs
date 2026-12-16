import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const db = new PGlite({ extensions: { pgcrypto } });
const migration = await readFile(new URL('../../supabase/migrations/20261214160000_client_leads.sql', import.meta.url), 'utf8');
const admin = '10000000-0000-4000-8000-000000000001';
const owner = '20000000-0000-4000-8000-000000000002';
const colleague = '20000000-0000-4000-8000-000000000003';
const foreign = '30000000-0000-4000-8000-000000000004';

async function as(user, fn) {
  await db.exec(`set role authenticated; select set_config('test.uid', '${user}', false);`);
  try { return await fn(); } finally { await db.exec("reset role; select set_config('test.uid', '', false);"); }
}
const intake = async (key, lead) => (await db.query('select public.client_lead_intake($1,$2) r', [key, lead])).rows[0].r;

before(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema extensions; create schema auth;
    create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth, extensions to authenticated, service_role, anon;
    grant execute on function auth.uid() to public;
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
    insert into public.site_auth_sites values ('naturehealing','Nature Healing','https://naturehealing.nl',true),
      ('voorbeeldsalon','Voorbeeldsalon','https://voorbeeldsalon.example.test',true);`);
  await db.query("insert into auth.users values ($1,'admin@x.test'),($2,'owner@x.test'),($3,'colleague@x.test'),($4,'foreign@x.test')", [admin, owner, colleague, foreign]);
  await db.query('insert into public.site_auth_platform_admins values ($1,true)', [admin]);
  await db.query("insert into public.site_auth_memberships values ('naturehealing',$1,true),('naturehealing',$2,true),('voorbeeldsalon',$3,true)", [owner, colleague, foreign]);
  await db.exec(migration);
});
after(() => db.close());

test('migration is re-runnable and intake is unavailable to browsers', async () => {
  await db.exec(migration);
  for (const role of ['anon', 'authenticated']) {
    const r = (await db.query("select has_function_privilege($1,'public.client_lead_intake(text,jsonb)','EXECUTE') ok", [role])).rows[0];
    assert.equal(r.ok, false);
  }
  await as(owner, async () => {
    await assert.rejects(db.query('select * from client_leads_private.intake_keys'), /permission denied/);
  });
});

test('only platform admin creates keys; intake stores lead for the key\'s site only', async () => {
  await as(owner, async () => {
    await assert.rejects(db.query("select public.create_client_lead_intake_key('naturehealing','Website')"), /Geen toegang/);
  });
  const created = await as(admin, async () => (await db.query("select public.create_client_lead_intake_key('naturehealing','Website') r")).rows[0].r);
  assert.match(created.key, /^vlk_[0-9a-f]{48}$/);
  const stored = (await db.query('select key_hash from client_leads_private.intake_keys')).rows;
  assert.ok(stored.every(row => row.key_hash !== created.key));

  assert.deepEqual(await intake('vlk_wrongwrongwrongwrongwrong', { name: 'X', email: 'x@x.nl' }), { error: 'unauthorized' });
  const ok = await intake(created.key, { source: 'META', source_ref: 'fb-1', name: 'Rishwi', email: ' RISHWI@Example.NL ', phone: '06 1234 5678<script>', interest: 'Warmtepomp', site_slug: 'voorbeeldsalon', consent_contact: true });
  assert.equal(ok.ok, true);
  const lead = (await db.query('select * from public.client_leads where lead_number=$1', [ok.lead_number])).rows[0];
  assert.equal(lead.site_slug, 'naturehealing');
  assert.equal(lead.email, 'rishwi@example.nl');
  assert.equal(lead.phone, '06 1234 5678');
  assert.equal(lead.stage, 'NEW');
  const dup = await intake(created.key, { source: 'META', source_ref: 'fb-1', name: 'Rishwi' });
  assert.equal(dup.duplicate, true);
  assert.equal((await db.query("select count(*)::int n from public.client_leads where source_ref='fb-1'")).rows[0].n, 1);
  assert.equal((await db.query("select count(*)::int n from public.client_lead_activities where lead_id=$1 and activity_type='CREATED'", [lead.id])).rows[0].n, 1);

  await as(admin, () => db.query('select public.revoke_client_lead_intake_key($1)', [created.id]));
  assert.deepEqual(await intake(created.key, { name: 'Y' }), { error: 'unauthorized' });
});

test('members see and update only their own site; protected columns stay fixed', async () => {
  const key = await as(admin, async () => (await db.query("select public.create_client_lead_intake_key('voorbeeldsalon') r")).rows[0].r.key);
  await intake(key, { name: 'Voorbeeldsalon lead', email: 's@x.nl' });

  await as(owner, async () => {
    const rows = (await db.query('select site_slug from public.client_leads')).rows;
    assert.ok(rows.length > 0 && rows.every(r => r.site_slug === 'naturehealing'));
    const res = await db.query("update public.client_leads set stage='LOST' where site_slug='voorbeeldsalon'");
    assert.equal(res.affectedRows, 0);
    await assert.rejects(db.query("update public.client_leads set site_slug='voorbeeldsalon'"), /permission denied/);
    await assert.rejects(db.query("insert into public.client_leads(site_slug,name,source) values ('voorbeeldsalon','x','MANUAL')"), /row-level security/);
    await assert.rejects(db.query("insert into public.client_leads(site_slug,name,source) values ('naturehealing','x','META')"), /row-level security/);
    assert.equal((await db.query('delete from public.client_leads')).affectedRows, 0);
    await assert.rejects(db.query("update public.client_leads set won_at=now()"), /permission denied/);
  });
  await as(foreign, async () => {
    const rows = (await db.query('select site_slug from public.client_leads')).rows;
    assert.ok(rows.every(r => r.site_slug === 'voorbeeldsalon'));
  });
});

test('pipeline changes are logged by the database with actor and timestamps', async () => {
  await as(owner, async () => {
    const lead = (await db.query("insert into public.client_leads(site_slug,name,phone) values ('naturehealing','Bel mij','0612345678') returning id, source, created_by")).rows[0];
    assert.equal(lead.source, 'MANUAL');
    assert.equal(lead.created_by, owner);
    await db.query("update public.client_leads set stage='APPOINTMENT', quote_amount_excl_vat=9850, assigned_to=$2, next_action_at=now()+interval '1 day', next_action_note='Terugbellen' where id=$1", [lead.id, colleague]);
    const row = (await db.query('select stage, last_contacted_at, won_at from public.client_leads where id=$1', [lead.id])).rows[0];
    assert.equal(row.stage, 'APPOINTMENT');
    assert.ok(row.last_contacted_at);
    await db.query("update public.client_leads set stage='WON' where id=$1", [lead.id]);
    assert.ok((await db.query('select won_at from public.client_leads where id=$1', [lead.id])).rows[0].won_at);
    await assert.rejects(db.query('update public.client_leads set assigned_to=$2 where id=$1', [lead.id, foreign]), /geen toegang/);
    await db.query("insert into public.client_lead_activities(lead_id, activity_type, body, created_by) values ($1,'NOTE','Klant belt terug',$2)", [lead.id, foreign]);
    await assert.rejects(db.query("insert into public.client_lead_activities(lead_id, activity_type) values ($1,'WON')", [lead.id]), /row-level security|violates check/);
    const acts = (await db.query('select activity_type, created_by from public.client_lead_activities where lead_id=$1 order by created_at, activity_type', [lead.id])).rows;
    const types = acts.map(a => a.activity_type);
    for (const t of ['CREATED', 'STAGE_CHANGED', 'QUOTE_SET', 'ASSIGNED', 'NEXT_ACTION', 'NOTE']) assert.ok(types.includes(t), t);
    assert.ok(acts.every(a => a.created_by === owner));
    const members = (await db.query("select email from public.client_lead_site_members('naturehealing')")).rows.map(r => r.email);
    assert.deepEqual(members, ['colleague@x.test', 'owner@x.test']);
    assert.equal((await db.query("select count(*)::int n from public.client_lead_site_members('voorbeeldsalon')")).rows[0].n, 0);
  });
});

test('intake throttles per site per hour', async () => {
  const key = await as(admin, async () => (await db.query("select public.create_client_lead_intake_key('naturehealing','Throttle') r")).rows[0].r.key);
  await db.query("insert into client_leads_private.intake_limits values ('naturehealing', date_trunc('hour', now()), 500) on conflict (site_slug, window_started) do update set attempts = 500");
  assert.deepEqual(await intake(key, { name: 'Z' }), { error: 'limited' });
});
