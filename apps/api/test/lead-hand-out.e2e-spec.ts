import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { startApp } from './helpers/app.js';
import { Client, makeClient } from './helpers/client.js';
import { createFixture, Fixture } from './helpers/fixtures.js';

let app: NestFastifyApplication;
let owner: pg.Client;
let fx: Fixture;
let api: Client;
const t: Record<string, string> = {};
let seq = 0;

beforeAll(async () => {
  owner = new pg.Client({ connectionString: process.env.MIGRATOR_DATABASE_URL });
  await owner.connect();
  fx = await createFixture(owner);
  app = await startApp({ LOGIN_IP_MAX_ATTEMPTS: '500' });
  api = makeClient(app, fx);
  t.sa = await api.signIn('super');
  t.admin = await api.signIn('admin', { office: true });
});

afterAll(async () => {
  await app?.close();
  await fx?.cleanup();
  await owner?.end();
});

const status = async (open: boolean) =>
  (
    await owner.query(
      `SELECT id FROM lead_statuses WHERE tenant_id = $1 AND is_open = $2 ORDER BY sort_order LIMIT 1`,
      [fx.tenantId, open],
    )
  ).rows[0].id as string;

/** A lead in the dump (held by the Super Admin), `age` minutes old: a larger age is an older lead. */
async function dumpLead(
  o: { open?: boolean; mode?: 'online' | 'regular'; age?: number; holder?: string } = {},
): Promise<string> {
  const n = ++seq;
  const { rows } = await owner.query(
    `INSERT INTO leads (tenant_id, lead_no, name, primary_phone, status_id, source_id, study_mode, assigned_to, assigned_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), now() - make_interval(mins => $9)) RETURNING id`,
    [
      fx.tenantId,
      9_500_000 + n,
      `Hand Out ${n}`,
      `9195${String(10_000_000 + n)}`,
      await status(o.open ?? true),
      fx.sourceId('Website'),
      o.mode ?? null,
      fx.user(o.holder ?? 'super').id,
      o.age ?? n,
    ],
  );
  return rows[0].id as string;
}

const holderOf = async (id: string) =>
  (await owner.query(`SELECT assigned_to FROM leads WHERE id = $1`, [id])).rows[0].assigned_to as
    string | null;
const emptyDump = () =>
  owner.query(
    `UPDATE leads SET assigned_to = NULL, assigned_at = NULL WHERE tenant_id = $1 AND assigned_to = $2`,
    [fx.tenantId, fx.user('super').id],
  );
const setAuto = (who: string, on: boolean) =>
  owner.query(`UPDATE users SET receives_auto_leads = $2 WHERE id = $1`, [fx.user(who).id, on]);

const preview = (token: string, body: Record<string, unknown> = {}) =>
  api.call('POST', '/leads/hand-out/preview', token, body);
const handOut = (token: string, body: Record<string, unknown> = {}) =>
  api.call('POST', '/leads/hand-out', token, body);
const summary = (token: string) => api.call('GET', '/leads/dump/summary', token);
const errorCode = (res: { json: () => { error?: { code?: string } } }) => res.json().error?.code;
type Person = { id: string; name: string; notReady: string | null; willGet: number };
const personNamed = (res: { json: () => { people: Person[] } }, name: string) =>
  res.json().people.find((p) => p.name === name);

beforeEach(emptyDump);

describe('who may hand out and see the dump', () => {
  it('is for the Super Admin only', async () => {
    await dumpLead();
    for (const token of [t.admin!]) {
      expect((await preview(token)).statusCode).toBe(403);
      expect((await handOut(token)).statusCode).toBe(403);
      expect((await summary(token)).statusCode).toBe(403);
    }
    expect((await summary(t.sa!)).statusCode).toBe(200);
  });

  it('refuses an amount that is not a whole number from 1 to 500', async () => {
    for (const perPerson of [0, -5, 501, 1.5, '100']) {
      expect((await handOut(t.sa!, { perPerson })).statusCode, String(perPerson)).toBe(400);
      expect((await preview(t.sa!, { perPerson })).statusCode, String(perPerson)).toBe(400);
    }
    expect((await handOut(t.sa!, { studyMode: 'hybrid' })).statusCode).toBe(400);
  });
});

describe('when no counsellor is working', () => {
  it('says so, hands nothing out, and leaves the leads where they are', async () => {
    const lead = await dumpLead();
    const pre = await preview(t.sa!, { perPerson: 2 });
    expect(pre.statusCode, pre.body).toBe(200);
    expect(pre.json()).toMatchObject({ willHandOut: 0, inDump: 1 });
    expect(personNamed(pre, 'lc1')).toMatchObject({ notReady: 'not_checked_in', willGet: 0 });
    const res = await handOut(t.sa!, { perPerson: 2 });
    expect(res.statusCode).toBe(409);
    expect(errorCode(res)).toBe('NO_ONE_AVAILABLE');
    expect(await holderOf(lead)).toBe(fx.user('super').id);
  });
});

describe('handing the dump out', () => {
  beforeAll(async () => {
    t.lc1 = await api.signIn('lc1', { office: true });
    t.lc2 = await api.signIn('lc2', { office: true });
  });
  afterEach(async () => {
    await setAuto('lc1', true);
    await setAuto('lc2', true);
  });

  it('shows who is ready, who is not and why, and how many each would get', async () => {
    await dumpLead();
    await dumpLead();
    await dumpLead();
    await dumpLead({ open: false });
    const res = await preview(t.sa!, { perPerson: 2 });
    expect(res.json()).toMatchObject({ perPerson: 2, inDump: 3, closedInDump: 1, willHandOut: 3 });
    expect(personNamed(res, 'lc1')).toMatchObject({ notReady: null, willGet: 2 });
    expect(personNamed(res, 'lc2')).toMatchObject({ notReady: null, willGet: 1 });
    expect(personNamed(res, 'lc3')).toMatchObject({ notReady: 'not_checked_in', willGet: 0 });
    expect(res.json().people.some((p: Person) => p.name === 'admin')).toBe(false); // counsellors only
  });

  it('gives each ready counsellor up to the amount, the oldest leads first, and leaves the rest in the dump', async () => {
    const oldest = await dumpLead({ age: 500 });
    const second = await dumpLead({ age: 400 });
    const third = await dumpLead({ age: 300 });
    const fourth = await dumpLead({ age: 200 });
    const newest = await dumpLead({ age: 100 });
    const closed = await dumpLead({ open: false, age: 600 });
    await owner.query(
      `INSERT INTO followups (tenant_id, lead_id, user_id, due_at) VALUES ($1, $2, $3, now() + interval '1 day')`,
      [fx.tenantId, oldest, fx.user('super').id],
    );

    const res = await handOut(t.sa!, { perPerson: 2 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ handedOut: 4, left: 1 });
    expect(res.json().to).toEqual([
      { id: fx.user('lc1').id, name: 'lc1', leads: 2 },
      { id: fx.user('lc2').id, name: 'lc2', leads: 2 },
    ]);
    // dealt in turn from the oldest: lc1 gets the 1st and 3rd, lc2 the 2nd and 4th
    expect(await holderOf(oldest)).toBe(fx.user('lc1').id);
    expect(await holderOf(second)).toBe(fx.user('lc2').id);
    expect(await holderOf(third)).toBe(fx.user('lc1').id);
    expect(await holderOf(fourth)).toBe(fx.user('lc2').id);
    expect(await holderOf(newest)).toBe(fx.user('super').id); // the rest waits in the dump
    expect(await holderOf(closed)).toBe(fx.user('super').id); // a closed lead is not work

    const line = (
      await owner.query(
        `SELECT old_value, new_value, remark FROM lead_activities WHERE tenant_id = $1 AND lead_id = $2 AND type = 'assignment' ORDER BY id DESC LIMIT 1`,
        [fx.tenantId, oldest],
      )
    ).rows[0];
    expect(line).toMatchObject({ old_value: 'super', new_value: 'lc1' });
    expect(line.remark).toMatch(/^Handed out from the lead dump by /);
    expect(
      (await owner.query(`SELECT user_id FROM followups WHERE lead_id = $1`, [oldest])).rows[0]
        .user_id,
    ).toBe(fx.user('lc1').id); // the open follow-up goes with the lead

    const told = (
      await owner.query(
        `SELECT payload FROM notifications WHERE tenant_id = $1 AND user_id = $2 AND payload->>'event' = 'leads_assigned' ORDER BY created_at DESC LIMIT 1`,
        [fx.tenantId, fx.user('lc1').id],
      )
    ).rows[0]?.payload as { count: number; by: string } | undefined;
    expect(told).toMatchObject({ count: 2 });
    const audit = await owner.query(
      `SELECT after FROM audit_logs WHERE tenant_id = $1 AND action = 'lead.hand_out' ORDER BY created_at DESC LIMIT 1`,
      [fx.tenantId],
    );
    expect(audit.rows[0].after).toMatchObject({ perPerson: 2, handedOut: 4, left: 1 });
  });

  it('gives the full amount again each time it is pressed, whatever a counsellor already holds', async () => {
    for (let i = 0; i < 8; i++) await dumpLead({ age: 1000 - i });
    const first = await handOut(t.sa!, { perPerson: 2 });
    expect(first.json()).toMatchObject({ handedOut: 4, left: 4 });
    const second = await handOut(t.sa!, { perPerson: 2 });
    expect(second.json()).toMatchObject({ handedOut: 4, left: 0 });
    const held = async (who: string) =>
      (
        await owner.query(
          `SELECT count(*)::int AS n FROM leads WHERE tenant_id = $1 AND assigned_to = $2 AND name LIKE 'Hand Out %'`,
          [fx.tenantId, fx.user(who).id],
        )
      ).rows[0].n as number;
    expect(await held('lc1')).toBeGreaterThanOrEqual(4);
    expect(await held('lc2')).toBeGreaterThanOrEqual(4);
  });

  it('shares what there is evenly when the dump is short, and says nothing is left', async () => {
    await dumpLead();
    await dumpLead();
    await dumpLead();
    const res = await handOut(t.sa!, { perPerson: 100 });
    expect(res.json()).toMatchObject({ handedOut: 3, left: 0 });
    expect(res.json().to.map((p: { leads: number }) => p.leads)).toEqual([2, 1]);
  });

  it('skips a counsellor who is off automatic leads, and one who was not chosen', async () => {
    await setAuto('lc2', false);
    await dumpLead();
    await dumpLead();
    const pre = await preview(t.sa!, { perPerson: 5 });
    expect(personNamed(pre, 'lc2')).toMatchObject({ notReady: 'auto_off', willGet: 0 });
    const res = await handOut(t.sa!, { perPerson: 5 });
    expect(res.json().to).toEqual([{ id: fx.user('lc1').id, name: 'lc1', leads: 2 }]);

    await setAuto('lc2', true);
    await dumpLead();
    const only = await handOut(t.sa!, { perPerson: 5, userIds: [fx.user('lc2').id] });
    expect(only.json().to).toEqual([{ id: fx.user('lc2').id, name: 'lc2', leads: 1 }]);
    const pre2 = await preview(t.sa!, { userIds: [fx.user('lc2').id] });
    expect(personNamed(pre2, 'lc1')).toMatchObject({ notReady: 'not_chosen' });
  });

  it('can hand out only online-course leads, or only regular ones', async () => {
    const on = await dumpLead({ mode: 'online' });
    const reg = await dumpLead({ mode: 'regular' });
    const none = await dumpLead();
    const res = await handOut(t.sa!, { perPerson: 10, studyMode: 'online' });
    expect(res.json()).toMatchObject({ handedOut: 1, left: 0 });
    expect(await holderOf(on)).not.toBe(fx.user('super').id);
    expect(await holderOf(reg)).toBe(fx.user('super').id);
    expect(await holderOf(none)).toBe(fx.user('super').id);
  });

  it('hands out nothing, and does not fail, when the dump is empty', async () => {
    const res = await handOut(t.sa!, { perPerson: 5 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ handedOut: 0, left: 0, to: [] });
  });

  it('does not touch a lead that is not in the dump', async () => {
    const mine = await dumpLead({ holder: 'lc1' });
    await dumpLead();
    await handOut(t.sa!, { perPerson: 5 });
    expect(await holderOf(mine)).toBe(fx.user('lc1').id);
  });
});

describe('the panel: what the dump holds and what moved', () => {
  beforeAll(async () => {
    t.lc1 = await api.signIn('lc1', { office: true });
    t.lc2 = await api.signIn('lc2', { office: true });
  });

  it('counts what is in the dump, open and closed, online and regular', async () => {
    await dumpLead({ mode: 'online' });
    await dumpLead({ mode: 'online' });
    await dumpLead({ mode: 'regular' });
    await dumpLead();
    await dumpLead({ open: false });
    const res = await summary(t.sa!);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().inDump).toEqual({
      total: 5,
      open: 4,
      closed: 1,
      openOnline: 2,
      openRegular: 1,
      openOther: 1,
      // Open and closed together: these add up to the total.
      online: 2,
      regular: 1,
      other: 2,
    });
  });

  it('adds up what was taken back and handed out, today and in all, and records each as one line', async () => {
    const before = (await summary(t.sa!)).json();

    // three leads held by counsellors are taken back, in the name of the Super Admin
    const held = [
      await dumpLead({ holder: 'lc1' }),
      await dumpLead({ holder: 'lc1' }),
      await dumpLead({ holder: 'lc2' }),
    ];
    // and one that nobody held
    const nobody = await dumpLead({ holder: 'lc3' });
    await owner.query(`UPDATE leads SET assigned_to = NULL, assigned_at = NULL WHERE id = $1`, [
      nobody,
    ]);
    held.push(nobody);
    const back = await api.call('POST', '/leads/take-back', t.sa!, { leadIds: held });
    expect(back.json()).toMatchObject({ moved: 4, unassigned: 1 });
    const out = await handOut(t.sa!, { perPerson: 1 });
    expect(out.json()).toMatchObject({ handedOut: 2 });

    const after = (await summary(t.sa!)).json();
    expect(after.takenBack.today - before.takenBack.today).toBe(4);
    expect(after.takenBack.allTime - before.takenBack.allTime).toBe(4);
    expect(after.handedOut.today - before.handedOut.today).toBe(2);
    expect(after.handedOut.allTime - before.handedOut.allTime).toBe(2);

    const [newest, next] = after.log;
    expect(newest).toMatchObject({ action: 'hand_out', actorName: 'super', leads: 2, runs: 1 });
    expect(newest.people.map((p: { name: string }) => p.name).sort()).toEqual(['lc1', 'lc2']);
    expect(next).toMatchObject({ action: 'take_back', actorName: 'super', leads: 4 });
    expect(next.people).toEqual(
      expect.arrayContaining([
        { name: 'lc1', leads: 2 },
        { name: 'lc2', leads: 1 },
        { name: 'Not assigned', leads: 1 },
      ]),
    );
    expect(newest.at >= next.at).toBe(true);
  });
});
