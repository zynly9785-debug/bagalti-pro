import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearApplicationRecords,
  runInExistingTransaction,
  writePreferencesInTransaction,
} from './sqliteTransactionUtils.ts';

test('clears records using run so it does not start a nested transaction', async () => {
  const calls: string[] = [];
  const fakeDb = {
    run: async (statement: string, values: unknown[] = [], transaction = true) => {
      calls.push(`run:${statement}|${JSON.stringify(values)}|transaction=${transaction}`);
    },
    execute: async () => {
      calls.push('execute');
    },
  };
  await clearApplicationRecords(fakeDb);
  await runInExistingTransaction(fakeDb, 'INSERT INTO app_records VALUES(?,?,?,?)', ['product', 1, 'id', '{}']);
  assert.deepEqual(calls, [
    'run:DELETE FROM app_records;|[]|transaction=false',
    'run:INSERT INTO app_records VALUES(?,?,?,?)|["product",1,"id","{}"]|transaction=false',
  ]);
});

test('writePreferencesInTransaction deletes undefined keys and persists backup_retain_count=1000 safely', async () => {
  const executed: Array<{ sql: string; values: unknown[]; transaction: boolean | undefined }> = [];
  const fakeDb = {
    run: async (statement: string, values: unknown[] = [], transaction?: boolean) => {
      executed.push({ sql: statement, values, transaction });
    },
  };

  await writePreferencesInTransaction(fakeDb, {
    active_shift_id: undefined,
    backup_retain_count: 1000,
    cloud_backup_frequency: 'daily',
  });

  assert.deepEqual(executed, [
    {
      sql: 'DELETE FROM app_preferences WHERE key = ?',
      values: ['active_shift_id'],
      transaction: false,
    },
    {
      sql: 'INSERT INTO app_preferences(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',
      values: ['backup_retain_count', '1000'],
      transaction: false,
    },
    {
      sql: 'INSERT INTO app_preferences(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',
      values: ['cloud_backup_frequency', '"daily"'],
      transaction: false,
    },
  ]);
});
