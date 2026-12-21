import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initSpawnerTax, recordSpawnerTax, recoverSpawnerTax, taxBoardPanel } from './spawner-tax.js';

test('completed trusted and team trades enter the tax board exactly once', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE market_order_posts (
      id INTEGER PRIMARY KEY, guild_id TEXT, kind TEXT, status TEXT, quantity INTEGER,
      trade_staff_id TEXT, claimed_by TEXT, user_id TEXT
    )`);
    initSpawnerTax(db);
    const insert = db.prepare('INSERT INTO market_order_posts VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run(1, 'guild', 'trusted', 'fulfilled', 1000, 'staff1', null, 'customer');
    insert.run(2, 'guild', 'team', 'fulfilled', 64, null, 'staff2', 'customer');
    insert.run(3, 'guild', 'trusted', 'claimed', 1000, 'staff1', null, 'customer');
    insert.run(4, 'other', 'trusted', 'fulfilled', 1000, 'staff3', null, 'customer');
    insert.run(5, 'guild', 'trusted', 'fulfilled', 1000, 'customer', null, 'customer');
    assert.equal(recoverSpawnerTax(db, 'guild'), 2);
    assert.equal(recoverSpawnerTax(db, 'guild'), 0);
    assert.equal(recordSpawnerTax(db, db.prepare('SELECT * FROM market_order_posts WHERE id = 1').get()), false);
    assert.deepEqual(db.prepare('SELECT trade_id, amount FROM spawner_tax_entries ORDER BY trade_id').all()
      .map(row => [row.trade_id, row.amount]), [[1, 50000000], [2, 1600000]]);
    const panel = JSON.stringify(taxBoardPanel(db, 'guild'));
    assert.match(panel, /staff1/);
    assert.match(panel, /staff2/);
    assert.doesNotMatch(panel, /staff3/);
  } finally { db.close(); }
});
