'use strict'
/**
 * ============================================================================
 * 文件标识：server/db/migrations/076_purchase_reconciliations.cjs ｜ 采购对账快照
 * ============================================================================
 * 【职责】独立保存供应商账单与采购来源单的核对结果。
 */

const { hasColumn, hasIndex, tableExists } = require('./_helpers.cjs')

module.exports.name = '采购对账单与确认快照'
module.exports.up = (db) => db.exec(`
  CREATE TABLE IF NOT EXISTS purchase_reconciliations (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_no              TEXT NOT NULL UNIQUE,
    supplier_id         INTEGER NOT NULL REFERENCES suppliers(id),
    warehouse_id        INTEGER NOT NULL REFERENCES warehouses(id),
    period_start        TEXT NOT NULL,
    period_end          TEXT NOT NULL,
    match_mode          TEXT NOT NULL DEFAULT 'document' CHECK (match_mode IN ('document','daily')),
    supplier_reference  TEXT,
    remark              TEXT,
    status              TEXT NOT NULL CHECK (status IN ('draft','difference','confirmed')),
    revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    totals_json         TEXT NOT NULL,
    lines_json          TEXT NOT NULL,
    created_by          INTEGER,
    created_at          TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at          TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    confirmed_by        INTEGER,
    confirmed_at        TEXT,
    CHECK (period_start <= period_end),
    UNIQUE (supplier_id, warehouse_id, period_start, period_end)
  );
  CREATE INDEX IF NOT EXISTS idx_purchase_reconciliations_warehouse
    ON purchase_reconciliations (warehouse_id, id);
  CREATE INDEX IF NOT EXISTS idx_receipts_reconciliation
    ON purchase_receipts (supplier_id, warehouse_id, receipt_date);
  CREATE INDEX IF NOT EXISTS idx_returns_reconciliation
    ON purchase_returns (supplier_id, warehouse_id, return_date);
`)

module.exports.verify = (db) => tableExists(db, 'purchase_reconciliations') &&
  ['warehouse_id', 'match_mode', 'revision', 'lines_json', 'totals_json', 'confirmed_at'].every(column => hasColumn(db, 'purchase_reconciliations', column)) &&
  ['idx_purchase_reconciliations_warehouse', 'idx_receipts_reconciliation', 'idx_returns_reconciliation'].every(index => hasIndex(db, index))
