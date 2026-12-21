import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initStockboard, saveMemberStock, forceStockTotal, removeStockTotal, reportedStock } from './stockboard.js';

test('forcing totals preserves member reports and tracks subsequent updates', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initStockboard(db);
    saveMemberStock(db, 'guild', 'a', 'skeleton', 100);
    saveMemberStock(db, 'guild', 'b', 'skeleton', 150);
    forceStockTotal(db, 'guild', 'skeleton', 80, 'admin');
    assert.equal(reportedStock(db, 'guild').get('skeleton'), 80);
    assert.equal(db.prepare('SELECT quantity FROM stock_inventory WHERE user_id = ?').get('b').quantity, 150);
    saveMemberStock(db, 'guild', 'b', 'skeleton', 160);
    assert.equal(reportedStock(db, 'guild').get('skeleton'), 90);
    forceStockTotal(db, 'guild', 'skeleton', 0, 'admin');
    saveMemberStock(db, 'guild', 'a', 'skeleton', 0);
    assert.equal(reportedStock(db, 'guild').get('skeleton'), 0);
    saveMemberStock(db, 'guild', 'a', 'skeleton', 5);
    assert.equal(reportedStock(db, 'guild').get('skeleton'), 5);
    assert.throws(() => forceStockTotal(db, 'guild', 'skeleton', -1, 'admin'));
  } finally { db.close(); }
});

test('removing stock preserves reports, clamps to zero, and tracks later changes', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initStockboard(db);
    saveMemberStock(db, 'guild', 'a', 'skeleton', 100);
    saveMemberStock(db, 'guild', 'b', 'skeleton', 150);
    assert.deepEqual(removeStockTotal(db, 'guild', 'skeleton', 40, 'admin'), { removed: 40, remaining: 210 });
    assert.equal(reportedStock(db, 'guild').get('skeleton'), 210);
    saveMemberStock(db, 'guild', 'a', 'skeleton', 110);
    assert.equal(reportedStock(db, 'guild').get('skeleton'), 220);
    assert.deepEqual(removeStockTotal(db, 'guild', 'skeleton', 999, 'admin'), { removed: 220, remaining: 0 });
    assert.equal(db.prepare('SELECT quantity FROM stock_inventory WHERE user_id = ?').get('b').quantity, 150);
    assert.deepEqual(removeStockTotal(db, 'guild', 'skeleton', 1, 'admin'), { removed: 0, remaining: 0 });
    assert.throws(() => removeStockTotal(db, 'guild', 'skeleton', -1, 'admin'));
  } finally { db.close(); }
});
