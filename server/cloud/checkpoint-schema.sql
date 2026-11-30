/*
 * 文件标识：server/cloud/checkpoint-schema.sql ｜ PostgreSQL 专属账套检查点
 * 所有语句在目标平台分配的 ERP 专属 schema 下执行。由平台管理员为私有
 * Node 运行角色单独授予 schema 的 USAGE、检查点表的 SELECT / INSERT / UPDATE
 * 和配置表的 SELECT。公开 API 角色无权读写。
 */

CREATE TABLE IF NOT EXISTS erp_cloud_full_config (
  id smallint PRIMARY KEY CHECK (id = 1),
  jwt_secret text NOT NULL CHECK (jwt_secret ~ '^[0-9a-f]{64}$')
);

REVOKE ALL PRIVILEGES ON TABLE erp_cloud_full_config FROM PUBLIC;

CREATE OR REPLACE FUNCTION erp_checkpoint_check_generation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.generation <> '1' THEN
      RAISE EXCEPTION 'invalid ERP checkpoint generation' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.generation::numeric <> OLD.generation::numeric + 1 THEN
    RAISE EXCEPTION 'invalid ERP checkpoint generation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL PRIVILEGES ON FUNCTION erp_checkpoint_check_generation() FROM PUBLIC;

-- generation uses canonical decimal text to stay exact across REST JSON clients.
CREATE TABLE IF NOT EXISTS erp_checkpoint_cosmetic (
  id smallint PRIMARY KEY CHECK (id = 1),
  account_set text NOT NULL CHECK (account_set = 'cosmetic'),
  generation text NOT NULL CHECK (generation ~ '^[1-9][0-9]{0,18}$' AND generation::numeric <= 9223372036854775807),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  payload text NOT NULL CHECK (octet_length(payload) BETWEEN 4 AND 16777216 AND mod(octet_length(payload), 4) = 0)
);

CREATE TABLE IF NOT EXISTS erp_checkpoint_food (
  id smallint PRIMARY KEY CHECK (id = 1),
  account_set text NOT NULL CHECK (account_set = 'food'),
  generation text NOT NULL CHECK (generation ~ '^[1-9][0-9]{0,18}$' AND generation::numeric <= 9223372036854775807),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  payload text NOT NULL CHECK (octet_length(payload) BETWEEN 4 AND 16777216 AND mod(octet_length(payload), 4) = 0)
);

CREATE TABLE IF NOT EXISTS erp_checkpoint_apparel (
  id smallint PRIMARY KEY CHECK (id = 1),
  account_set text NOT NULL CHECK (account_set = 'apparel'),
  generation text NOT NULL CHECK (generation ~ '^[1-9][0-9]{0,18}$' AND generation::numeric <= 9223372036854775807),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  payload text NOT NULL CHECK (octet_length(payload) BETWEEN 4 AND 16777216 AND mod(octet_length(payload), 4) = 0)
);

REVOKE ALL PRIVILEGES ON TABLE erp_checkpoint_cosmetic, erp_checkpoint_food, erp_checkpoint_apparel FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL PRIVILEGES ON TABLE erp_cloud_full_config, erp_checkpoint_cosmetic, erp_checkpoint_food, erp_checkpoint_apparel FROM anon;
    REVOKE ALL PRIVILEGES ON FUNCTION erp_checkpoint_check_generation() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL PRIVILEGES ON TABLE erp_cloud_full_config, erp_checkpoint_cosmetic, erp_checkpoint_food, erp_checkpoint_apparel FROM authenticated;
    REVOKE ALL PRIVILEGES ON FUNCTION erp_checkpoint_check_generation() FROM authenticated;
  END IF;
END;
$$;

CREATE OR REPLACE TRIGGER erp_checkpoint_generation BEFORE INSERT OR UPDATE ON erp_checkpoint_cosmetic
  FOR EACH ROW EXECUTE FUNCTION erp_checkpoint_check_generation();
CREATE OR REPLACE TRIGGER erp_checkpoint_generation BEFORE INSERT OR UPDATE ON erp_checkpoint_food
  FOR EACH ROW EXECUTE FUNCTION erp_checkpoint_check_generation();
CREATE OR REPLACE TRIGGER erp_checkpoint_generation BEFORE INSERT OR UPDATE ON erp_checkpoint_apparel
  FOR EACH ROW EXECUTE FUNCTION erp_checkpoint_check_generation();

-- Populate the secret only after default browser-role grants have been revoked.
INSERT INTO erp_cloud_full_config (id, jwt_secret)
VALUES (1, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
ON CONFLICT (id) DO NOTHING;
