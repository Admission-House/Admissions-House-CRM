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
const id: Record<string, string> = {};
let seq = 0;

async function lead(key: string, note: string | null, holder = 'lc1') {
  const n = ++seq;
  const { rows } = await owner.query(
    `INSERT INTO leads (tenant_id, lead_no, name, primary_phone, status_id, source_id, interest_note, assigned_to, assigned_at)
     VALUES ($1, $2, $3, $4,
       (SELECT id FROM lead_statuses WHERE tenant_id = $1 AND is_open ORDER BY sort_order LIMIT 1),
       $5, $6, $7, now()) RETURNING id`,
    [
      fx.tenantId,
      9_400_000 + n,
      `Filter Lead ${key}`,
      `9197${String(10_000_000 + n)}`,
      fx.sourceId('Website'),
      note,
      fx.user(holder).id,
    ],
  );
  id[key] = rows[0].id as string;
}

beforeAll(async () => {
  owner = new pg.Client({ connectionString: process.env.MIGRATOR_DATABASE_URL });
  await owner.connect();
  fx = await createFixture(owner);
  app = await startApp({ LOGIN_IP_MAX_ATTEMPTS: '500' });
  api = makeClient(app, fx);
  t.sa = await api.signIn('super');
  t.lc1 = await api.signIn('lc1', { office: true });
  await lead('a', 'MCA | City: Bulandshahr');
  await lead('b', 'mca | City: North East Delhi');
  await lead('c', 'MBA | City: Bulandshahr ');
  await lead('d', 'BCA, Evening | City: Agra', 'lc2');
  await lead('e', null);
});

afterAll(async () => {
  await app?.close();
  await fx?.cleanup();
  await owner?.end();
});

const list = async (query: string, token = t.sa!) => {
  const res = await api.call('GET', `/leads?${query}`, token);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().items as { id: string }[]).map((l) => l.id).sort();
};
const ids = (...keys: string[]) => keys.map((k) => id[k]!).sort();
const e = encodeURIComponent;

describe('course and region filters', () => {
  it('matches the name the column shows, whatever its capitals', async () => {
    expect(await list('course=MCA')).toEqual(ids('a', 'b'));
    expect(await list('region=bulandshahr')).toEqual(ids('a', 'c'));
  });

  it('takes several names, and both filters together', async () => {
    expect(await list(`course=${e('MCA|MBA')}`)).toEqual(ids('a', 'b', 'c'));
    expect(await list(`course=${e('MCA|MBA')}&region=Bulandshahr`)).toEqual(ids('a', 'c'));
    expect(await list(`course=${e('BCA, Evening')}`)).toEqual(ids('d'));
  });

  it('is exact: part of a name matches nothing', async () => {
    expect(await list('course=MC')).toEqual([]);
  });

  it('holds with a column sort', async () => {
    expect(await list('course=MCA&orderBy=region&dir=desc')).toEqual(ids('a', 'b'));
  });

  it('offers each name once, searchable, and only from leads the person may see', async () => {
    const values = async (query: string, token: string) =>
      (await api.call('GET', `/leads/filter-values?${query}`, token)).json().items as string[];
    expect((await values('field=course', t.sa!)).map((v) => v.toLowerCase())).toEqual([
      'bca, evening',
      'mba',
      'mca',
    ]);
    expect(await values('field=region&q=buland', t.sa!)).toEqual(['Bulandshahr']);
    expect(await values('field=region', t.lc1!)).not.toContain('Agra');
    expect((await api.call('GET', '/leads/filter-values?field=email', t.sa!)).statusCode).toBe(400);
  });

  it('is in the export', async () => {
    const res = await api.call('GET', '/leads/export?course=MBA', t.sa!);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).toContain('Filter Lead c');
    expect(res.body).not.toContain('Filter Lead a');
  });

  it('limits a take-back to the filtered leads', async () => {
    const res = await api.call('POST', '/leads/take-back/preview', t.sa!, {
      filter: { course: 'MCA' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().total).toBe(2);
  });
});
