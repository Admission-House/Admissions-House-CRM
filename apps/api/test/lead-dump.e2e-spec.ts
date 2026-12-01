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
  t.lc1 = await api.signIn('lc1', { office: true });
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

/** Puts a lead straight into the database, held by `holder` (nobody when null). */
async function giveLead(
  holder: string | null,
  o: { open?: boolean; mode?: 'online' | 'regular' } = {},
): Promise<string> {
  const n = ++seq;
  const { rows } = await owner.query(
    `INSERT INTO leads (tenant_id, lead_no, name, primary_phone, status_id, source_id, study_mode, assigned_to, assigned_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $8::uuid IS NULL THEN NULL ELSE now() END) RETURNING id`,
    [
      fx.tenantId,
      9_300_000 + n,
      `Dump Lead ${n}`,
      `9198${String(10_000_000 + n)}`,
      await status(o.open ?? true),
      fx.sourceId('Website'),
      o.mode ?? null,
      holder ? fx.user(holder).id : null,
    ],
  );
  return rows[0].id as string;
}

const holders = async (ids: string[]) =>
  (await owner.query(`SELECT id, assigned_to FROM leads WHERE id = ANY($1::uuid[])`, [ids]))
    .rows as { id: string; assigned_to: string | null }[];
const holderOf = async (id: string) => (await holders([id]))[0]!.assigned_to;
const preview = (token: string, body: Record<string, unknown>) =>
  api.call('POST', '/leads/take-back/preview', token, body);
const takeBack = (token: string, body: Record<string, unknown>) =>
  api.call('POST', '/leads/take-back', token, body);
const errorCode = (res: { json: () => { error?: { code?: string } } }) => res.json().error?.code;

describe('who may take leads back', () => {
  it('is for the Super Admin only: an Admin or a counsellor is refused, and nothing moves', async () => {
    const lead = await giveLead('lc1');
    for (const token of [t.admin!, t.lc1!]) {
      expect((await preview(token, { leadIds: [lead] })).statusCode).toBe(403);
      expect((await takeBack(token, { leadIds: [lead] })).statusCode).toBe(403);
    }
    expect(await holderOf(lead)).toBe(fx.user('lc1').id);
  });

  it('wants either the ticked leads or the list filters, not neither and not both', async () => {
    const lead = await giveLead('lc1');
    expect((await takeBack(t.sa!, {})).statusCode).toBe(400);
    expect((await takeBack(t.sa!, { leadIds: [lead], filter: {} })).statusCode).toBe(400);
    expect((await takeBack(t.sa!, { leadIds: ['not-an-id'] })).statusCode).toBe(400);
    expect((await takeBack(t.sa!, { leadIds: [] })).statusCode).toBe(400);
    expect(await holderOf(lead)).toBe(fx.user('lc1').id);
  });
});

describe('taking back ticked leads', () => {
  it('says what would happen first, and changes nothing', async () => {
    const [a, b] = [await giveLead('lc1'), await giveLead('lc2')];
    const c = await giveLead(null);
    const res = await preview(t.sa!, { leadIds: [a, b, c] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ total: 3, unassigned: 1, alreadyYours: 0 });
    expect(res.json().from).toEqual(
      expect.arrayContaining([
        { id: fx.user('lc1').id, name: 'lc1', leads: 1 },
        { id: fx.user('lc2').id, name: 'lc2', leads: 1 },
      ]),
    );
    expect(await holderOf(a)).toBe(fx.user('lc1').id);
    expect(await holderOf(c)).toBeNull();
  });

  it("puts them in the Super Admin's name, keeps their history, tells the counsellors, and is recorded", async () => {
    const [a, b] = [await giveLead('lc1'), await giveLead('lc1')];
    const c = await giveLead('lc2');
    const res = await takeBack(t.sa!, { leadIds: [a, b, c] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ moved: 3, remaining: 0, unassigned: 0 });
    expect(res.json().from).toEqual(
      expect.arrayContaining([
        { id: fx.user('lc1').id, name: 'lc1', leads: 2 },
        { id: fx.user('lc2').id, name: 'lc2', leads: 1 },
      ]),
    );
    for (const id of [a, b, c]) expect(await holderOf(id)).toBe(fx.user('super').id);

    // nothing is deleted and the move is written in the lead's own history, from whom to whom
    const line = (
      await owner.query(
        `SELECT old_value, new_value, remark FROM lead_activities
         WHERE tenant_id = $1 AND lead_id = $2 AND type = 'assignment' ORDER BY id DESC LIMIT 1`,
        [fx.tenantId, a],
      )
    ).rows[0];
    expect(line).toMatchObject({ old_value: 'lc1', new_value: 'super' });
    expect(line.remark).toMatch(/^Taken back by /);
    expect(
      (
        await owner.query(
          `SELECT count(*)::int AS n FROM leads WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
          [[a, b, c]],
        )
      ).rows[0].n,
    ).toBe(3);

    // each counsellor hears once how many were taken, the Super Admin who did it hears nothing
    const told = async (who: string) =>
      (
        await owner.query(
          `SELECT payload FROM notifications WHERE tenant_id = $1 AND user_id = $2 AND payload->>'event' = 'leads_taken_back' ORDER BY created_at DESC`,
          [fx.tenantId, fx.user(who).id],
        )
      ).rows.map((r) => r.payload as { count: number; by: string });
    expect((await told('lc1'))[0]).toMatchObject({ count: 2 });
    expect((await told('lc2'))[0]).toMatchObject({ count: 1 });
    expect(await told('super')).toEqual([]);

    const audit = await owner.query(
      `SELECT after FROM audit_logs WHERE tenant_id = $1 AND action = 'lead.take_back' ORDER BY created_at DESC LIMIT 1`,
      [fx.tenantId],
    );
    expect(audit.rows[0].after).toMatchObject({ moved: 3, remaining: 0 });
  });

  it('moves nothing the second time: what is already in the dump is not taken again', async () => {
    const a = await giveLead('lc1');
    await takeBack(t.sa!, { leadIds: [a] });
    const again = await takeBack(t.sa!, { leadIds: [a] });
    expect(again.json()).toMatchObject({ moved: 0, remaining: 0 });
    const pre = await preview(t.sa!, { leadIds: [a] });
    expect(pre.json()).toMatchObject({ total: 0, alreadyYours: 1 });
  });

  it('keeps the follow-up of a lead: the open ones go with it', async () => {
    const a = await giveLead('lc1');
    await owner.query(
      `INSERT INTO followups (tenant_id, lead_id, user_id, due_at) VALUES ($1, $2, $3, now() + interval '1 day')`,
      [fx.tenantId, a, fx.user('lc1').id],
    );
    await takeBack(t.sa!, { leadIds: [a] });
    const f = await owner.query(`SELECT user_id FROM followups WHERE lead_id = $1`, [a]);
    expect(f.rows[0].user_id).toBe(fx.user('super').id);
  });
});

describe('taking back by the filters of the list', () => {
  it('takes only the leads that match, from the person asked, and leaves the rest', async () => {
    const online = [
      await giveLead('lc2', { mode: 'online' }),
      await giveLead('lc2', { mode: 'online' }),
    ];
    const regular = await giveLead('lc2', { mode: 'regular' });
    const closed = await giveLead('lc2', { mode: 'online', open: false });
    const elsewhere = await giveLead('lc1', { mode: 'online' });
    const filter = { assignedTo: fx.user('lc2').id, studyMode: 'online', queue: 'open' };

    const pre = await preview(t.sa!, { filter });
    expect(pre.statusCode, pre.body).toBe(200);
    expect(pre.json().from).toEqual([
      { id: fx.user('lc2').id, name: 'lc2', leads: expect.any(Number) },
    ]);
    const expected = pre.json().total as number;
    expect(expected).toBeGreaterThanOrEqual(2);

    const res = await takeBack(t.sa!, { filter });
    expect(res.json()).toMatchObject({ moved: expected, remaining: 0 });
    for (const id of online) expect(await holderOf(id)).toBe(fx.user('super').id);
    expect(await holderOf(regular)).toBe(fx.user('lc2').id); // another kind of course
    expect(await holderOf(closed)).toBe(fx.user('lc2').id); // closed, and the filter says open
    expect(await holderOf(elsewhere)).toBe(fx.user('lc1').id); // another person
  });

  it("shows what was taken in the dump list and its count, and not as anyone else's", async () => {
    const a = await giveLead('lc1');
    const b = await giveLead('lc1');
    await takeBack(t.sa!, { leadIds: [a] });
    const list = await api.call('GET', '/leads?assignedTo=dump&limit=100', t.sa!);
    expect(list.statusCode, list.body).toBe(200);
    const ids = list.json().items.map((l: { id: string }) => l.id);
    expect(ids).toContain(a);
    expect(ids).not.toContain(b);
    const q = (await api.call('GET', '/leads/queues', t.sa!)).json();
    expect(q.dump).toBeGreaterThanOrEqual(1);
    // the dump is not part of the queue totals twice
    expect(q.total).toBe(
      Object.values(q.queues as Record<string, number>).reduce((n, x) => n + x, 0),
    );
  });

  it('works through a very large number in turns, and says how many are left', async () => {
    // 2,100 leads held by one person, put in with one statement
    const holder = fx.user('mobile').id;
    await owner.query(
      `INSERT INTO leads (tenant_id, lead_no, name, primary_phone, status_id, source_id, assigned_to, assigned_at)
       SELECT $1, 9400000 + g, 'Bulk Dump ' || g, '9197' || lpad((1000000 + g)::text, 8, '0'), $2, $3, $4, now()
       FROM generate_series(1, 2100) g`,
      [fx.tenantId, await status(true), fx.sourceId('Website'), holder],
    );
    const filter = { assignedTo: holder };
    const pre = await preview(t.sa!, { filter });
    expect(pre.json().total).toBeGreaterThanOrEqual(2100);

    const first = await takeBack(t.sa!, { filter });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().moved).toBe(2000);
    expect(first.json().remaining).toBeGreaterThanOrEqual(100);

    let remaining = first.json().remaining as number;
    let guard = 0;
    while (remaining > 0 && guard++ < 10) {
      const next = await takeBack(t.sa!, { filter });
      expect(next.statusCode, next.body).toBe(200);
      remaining = next.json().remaining;
    }
    expect(remaining).toBe(0);
    const left = await owner.query(
      `SELECT count(*)::int AS n FROM leads WHERE tenant_id = $1 AND assigned_to = $2 AND deleted_at IS NULL`,
      [fx.tenantId, holder],
    );
    expect(left.rows[0].n).toBe(0);
    // one notification per run to the person who held them, not one per lead
    const notes = await owner.query(
      `SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1 AND user_id = $2 AND payload->>'event' = 'leads_taken_back'`,
      [fx.tenantId, holder],
    );
    expect(notes.rows[0].n).toBeLessThan(10);
  });
});

describe('the filter cannot reach further than the person may see', () => {
  it("does not take back a lead that does not exist or is another company's", async () => {
    const res = await takeBack(t.sa!, { leadIds: ['00000000-0000-4000-8000-000000000001'] });
    expect(res.json()).toMatchObject({ moved: 0, remaining: 0 });
    expect(errorCode(res)).toBeUndefined();
  });
});
