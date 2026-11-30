/*
 * 文件标识：server/cloud/schema.sql ｜ 云端采购对账只读模型
 * 【职责】初始化账套、登录账号和已保存对账快照。用当前选定的迁移 schema。
 * 由迁移执行者在选定 schema 中一次性执行。本文件不包含样本数据、服务角色或写入接口。
 */

CREATE TABLE erp_cloud_account_sets (
  code text PRIMARY KEY CHECK (code IN ('cosmetic', 'food')),
  name text NOT NULL CHECK (btrim(name) <> ''),
  enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE erp_cloud_users (
  account_set text NOT NULL REFERENCES erp_cloud_account_sets (code),
  username text NOT NULL CHECK (btrim(username) <> ''),
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  role text NOT NULL CHECK (role IN ('admin', 'purchase', 'finance', 'scm')),
  password_hash text NOT NULL CHECK (btrim(password_hash) <> ''),
  auth_version integer NOT NULL DEFAULT 1 CHECK (auth_version >= 1),
  active boolean NOT NULL DEFAULT false,
  PRIMARY KEY (account_set, username)
);

CREATE TABLE erp_cloud_reconciliations (
  account_set text NOT NULL REFERENCES erp_cloud_account_sets (code),
  id bigint NOT NULL CHECK (id BETWEEN 1 AND 9007199254740991),
  doc_no text NOT NULL CHECK (btrim(doc_no) <> ''),
  supplier_name text NOT NULL CHECK (btrim(supplier_name) <> ''),
  warehouse_name text NOT NULL CHECK (btrim(warehouse_name) <> ''),
  match_mode text NOT NULL CHECK (match_mode IN ('daily', 'document')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'difference', 'confirmed')),
  revision integer NOT NULL CHECK (revision > 0),
  totals jsonb NOT NULL CHECK (jsonb_typeof(totals) = 'object'),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  PRIMARY KEY (account_set, id),
  UNIQUE (account_set, doc_no),
  CHECK (period_start <= period_end)
);

CREATE INDEX erp_cloud_reconciliations_by_status
  ON erp_cloud_reconciliations (account_set, status, id DESC);

REVOKE ALL PRIVILEGES ON TABLE
  erp_cloud_account_sets, erp_cloud_users, erp_cloud_reconciliations
  FROM PUBLIC;

DO $$
DECLARE
  api_role name;
BEGIN
  FOR api_role IN
    SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE %I.erp_cloud_account_sets, %I.erp_cloud_users, %I.erp_cloud_reconciliations FROM %I',
      current_schema(), current_schema(), current_schema(), api_role
    );
  END LOOP;
END;
$$;
