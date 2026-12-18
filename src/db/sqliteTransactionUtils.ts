type SqliteRunner = {
  run: (statement: string, values?: unknown[], transaction?: boolean) => Promise<unknown>;
};

/** Run a statement inside the caller's open transaction without starting a nested transaction. */
export async function runInExistingTransaction(db: SqliteRunner, statement: string, values: unknown[] = []): Promise<void> {
  await db.run(statement, values, false);
}

export async function clearApplicationRecords(db: SqliteRunner): Promise<void> {
  await runInExistingTransaction(db, 'DELETE FROM app_records;');
}

/**
 * Writes preference entries inside an active SQLite transaction.
 * Keys explicitly set to `undefined` are deleted from `app_preferences` instead
 * of passing NULL into the `value_json TEXT NOT NULL` column.
 */
export async function writePreferencesInTransaction(
  db: SqliteRunner,
  prefs: Record<string, unknown>,
): Promise<void> {
  for (const [key, value] of Object.entries(prefs)) {
    if (value === undefined) {
      await runInExistingTransaction(db, 'DELETE FROM app_preferences WHERE key = ?', [key]);
      continue;
    }
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      await runInExistingTransaction(db, 'DELETE FROM app_preferences WHERE key = ?', [key]);
      continue;
    }
    await runInExistingTransaction(
      db,
      'INSERT INTO app_preferences(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',
      [key, serialized],
    );
  }
}
