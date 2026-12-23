CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL);
ALTER TABLE persons ADD COLUMN emails INTEGER NOT NULL DEFAULT 0;


ALTER TABLE persons ADD COLUMN meetings INTEGER NOT NULL DEFAULT 0;


ALTER TABLE persons ADD COLUMN contact_score INTEGER NOT NULL DEFAULT 0;


ALTER TABLE persons ADD COLUMN first_contact_at TEXT;


ALTER TABLE persons ADD COLUMN last_contact_at TEXT;


ALTER TABLE person_sources ADD COLUMN emails INTEGER NOT NULL DEFAULT 0;


ALTER TABLE person_sources ADD COLUMN meetings INTEGER NOT NULL DEFAULT 0;


ALTER TABLE person_sources ADD COLUMN contact_score INTEGER NOT NULL DEFAULT 0;


ALTER TABLE person_sources ADD COLUMN first_contact_at TEXT;


ALTER TABLE person_sources ADD COLUMN last_contact_at TEXT;


CREATE INDEX persons_contact ON persons (merged_into, archived_at, last_contact_at, id);


CREATE INDEX persons_most_contact ON persons (merged_into, archived_at, contact_score, id);
INSERT INTO _migrations (id,checksum,applied_at) VALUES ('app-0006','e4564a535bedd1bc2463e85c85412a6deaa428001c096e27c57f7a19392d79e0',CURRENT_TIMESTAMP);
