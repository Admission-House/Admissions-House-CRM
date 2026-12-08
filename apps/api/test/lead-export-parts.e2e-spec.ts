import { parse } from 'csv-parse/sync';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { startApp } from './helpers/app.js';
import { Client, makeClient } from './helpers/client.js';
import { createFixture, Fixture } from './helpers/fixtures.js';

// Three leads to a file, so that parts can be tested without filing 20,000 leads.
vi.mock('../src/leads/lead-export.js', async (original) => ({
  ...(await original<typeof import('../src/leads/lead-export.js')>()),
  MAX_EXPORT_ROWS: 3,
}));

let app: NestFastifyApplication;
let owner: pg.Client;
let fx: Fixture;
let api: Client;
let sa: string;

beforeAll(async () => {
  owner = new pg.Client({ connectionString: process.env.MIGRATOR_DATABASE_URL });
  await owner.connect();
  fx = await createFixture(owner);
  app = await startApp({ LOGIN_IP_MAX_ATTEMPTS: '500' });
  api = makeClient(app, fx);
  sa = await api.signIn('super');
  for (let i = 1; i <= 7; i++) {
    const res = await api.call('POST', '/leads', sa, {
      name: `Parts Student ${'ABCDEFG'[i - 1]}`,
      phone: `9${700_100_000 + i}`,
      sourceId: fx.sourceId('Website'),
    });
    expect(res.statusCode, res.body).toBe(201);
  }
});

afterAll(async () => {
  await app?.close();
  await fx?.cleanup();
  await owner?.end();
});

const namesOf = (body: string) =>
  (parse(body, { bom: true, columns: true }) as Record<string, string>[]).map((r) => r.Name!);

describe('exporting more leads than one file holds', () => {
  it('gives every lead exactly once, in numbered files', async () => {
    const names: string[] = [];
    const files: string[] = [];
    let after: string | undefined;
    let part = 0;
    do {
      part += 1;
      const res = await api.call(
        'GET',
        `/leads/export?part=${part}${after ? `&after=${after}` : ''}`,
        sa,
      );
      expect(res.statusCode, res.body).toBe(200);
      names.push(...namesOf(res.body!));
      files.push(String(res.headers['content-disposition']));
      after = res.headers['x-next-after'] as string | undefined;
    } while (after && part < 10);

    expect(part).toBe(3);
    expect(files.map((f) => /part-(\d)\.csv/.exec(f)?.[1])).toEqual(['1', '2', '3']);
    expect(names).toEqual([...'GFEDCBA'].map((l) => `Parts Student ${l}`));
  });

  it('refuses, rather than cutting the list short, when parts are not asked for', async () => {
    const res = await api.call('GET', '/leads/export', sa);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('EXPORT_TOO_LARGE');
  });

  it('is one file with the plain name when everything fits', async () => {
    const res = await api.call('GET', '/leads/export?part=1&q=Student%20A', sa);
    expect(res.headers['x-next-after']).toBeUndefined();
    expect(res.headers['content-disposition']).toMatch(/leads-\d{4}-\d{2}-\d{2}\.csv"$/);
  });
});
