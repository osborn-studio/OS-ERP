/*
 * 文件标识：server/cloud/checkpoint-chunks-schema.sql ｜ PostgreSQL 账套分块存储
 * 在原检查点的 ERP 专属 schema 运行。仅向私有 Node 运行身份授予 SELECT、INSERT。
 */

CREATE TABLE IF NOT EXISTS erp_checkpoint_cosmetic_chunks (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 262144),
  payload text NOT NULL CHECK (octet_length(payload) BETWEEN 4 AND 360000 AND mod(octet_length(payload), 4) = 0)
);

CREATE TABLE IF NOT EXISTS erp_checkpoint_food_chunks (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 262144),
  payload text NOT NULL CHECK (octet_length(payload) BETWEEN 4 AND 360000 AND mod(octet_length(payload), 4) = 0)
);

CREATE TABLE IF NOT EXISTS erp_checkpoint_apparel_chunks (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 262144),
  payload text NOT NULL CHECK (octet_length(payload) BETWEEN 4 AND 360000 AND mod(octet_length(payload), 4) = 0)
);

REVOKE ALL PRIVILEGES ON TABLE erp_checkpoint_cosmetic_chunks, erp_checkpoint_food_chunks, erp_checkpoint_apparel_chunks FROM PUBLIC;

CREATE OR REPLACE FUNCTION erp_checkpoint_chunk_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'ERP checkpoint chunks are immutable' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL PRIVILEGES ON FUNCTION erp_checkpoint_chunk_immutable() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL PRIVILEGES ON TABLE erp_checkpoint_cosmetic_chunks, erp_checkpoint_food_chunks, erp_checkpoint_apparel_chunks FROM anon;
    REVOKE ALL PRIVILEGES ON FUNCTION erp_checkpoint_chunk_immutable() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL PRIVILEGES ON TABLE erp_checkpoint_cosmetic_chunks, erp_checkpoint_food_chunks, erp_checkpoint_apparel_chunks FROM authenticated;
    REVOKE ALL PRIVILEGES ON FUNCTION erp_checkpoint_chunk_immutable() FROM authenticated;
  END IF;
END;
$$;

CREATE OR REPLACE TRIGGER erp_checkpoint_prevent_chunk_change BEFORE UPDATE OR DELETE ON erp_checkpoint_cosmetic_chunks
  FOR EACH ROW EXECUTE FUNCTION erp_checkpoint_chunk_immutable();
CREATE OR REPLACE TRIGGER erp_checkpoint_prevent_chunk_change BEFORE UPDATE OR DELETE ON erp_checkpoint_food_chunks
  FOR EACH ROW EXECUTE FUNCTION erp_checkpoint_chunk_immutable();
CREATE OR REPLACE TRIGGER erp_checkpoint_prevent_chunk_change BEFORE UPDATE OR DELETE ON erp_checkpoint_apparel_chunks
  FOR EACH ROW EXECUTE FUNCTION erp_checkpoint_chunk_immutable();
