import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('optional BSE operator index keeps exact aliases, cursor order and new writes', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create table public.announcements (id text primary key, data jsonb);
      insert into public.announcements
        select lpad(i::text,6,'0'), jsonb_build_object('symbol', 'OTHER', 'companyName', 'Other Ltd')
        from generate_series(1,12000) i;
      insert into public.announcements values
        ('a','{"symbol":"BSE"}'), ('b','{"companyName":"BSE Limited"}'),
        ('c','{"companyName":"BSE Ltd"}'), ('d','{"companyName":"BSE Ltd Holdings"}');
      analyze public.announcements;
    `);
    const query = `select * from public.announcements where (
      data->>'symbol'='BSE' or data->>'companyName'='BSE Limited' or data->>'companyName'='BSE Ltd'
    )`;
    const first = query + ' order by id limit 500';
    const before = await db.query(first);
    const sql = readFileSync('supabase/manual/20261215_bse_operator_lookup.sql','utf8');
    await db.exec(sql);
    await db.exec(sql);
    const after = await db.query(first);
    assert.deepEqual(before.rows, after.rows);
    assert.deepEqual(after.rows.map((r: any) => r.id), ['a', 'b', 'c']);
    const plan = await db.query('explain ' + first);
    assert.match(JSON.stringify(plan.rows), /announcements_bse_operator_id_idx/);
    await db.exec(`insert into public.announcements values ('e','{"symbol":"BSE"}'),('f','{"symbol":"NSE"}')`);
    const page = await db.query<{id: string}>(query + " and id > 'b' order by id limit 500");
    assert.deepEqual(page.rows.map(r => r.id), ['c', 'e']);
  } finally {
    await db.close();
  }
});
