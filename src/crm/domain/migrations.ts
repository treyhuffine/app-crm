/**
 * CRM's tables as App Builder migrations. Applied migration SQL is
 * immutable and checksum-checked by the kit: append a new one for any change.
 *
 * app-0001 to app-0003 are CRM's Ri migrations 1 to 3 (people_records,
 * briefing_scope_sources, personal_details_relations_profiles) with one
 * statement per chunk, as the kit runs them. app-0004 holds the tables Ri's
 * app kit used to create at startup (settings, the step queue, account
 * checkpoints, the mail index, write receipts) plus evidence text, which Ri
 * kept as files.
 *
 * From Ri: every table has an immutable `id` and `created_at` / `updated_at`.
 * Mutable records carry `revision`. Policy values (initial states, kinds,
 * defaults) come from the query layer, never from SQL defaults, so changing a
 * policy never needs a table rebuild. Source keys decide who may read a row:
 * `account:<address>` for anything imported from an account the hub lends,
 * `manual` or `collection:<id>` for the owner's collections, and
 * `import:<id>` for a file import.
 */
export const V1 = `CREATE TABLE app_revisions (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL
);
-- statement-breakpoint
CREATE TABLE collections (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  source_key TEXT NOT NULL UNIQUE, label TEXT NOT NULL, archived_at TEXT
);
-- statement-breakpoint
CREATE TABLE persons (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  collection TEXT NOT NULL, origin TEXT NOT NULL,
  name_override TEXT, display_name TEXT NOT NULL, sort_name TEXT NOT NULL, name_source TEXT, headline TEXT,
  pinned INTEGER NOT NULL, archived_at TEXT, keep_in_touch_days INTEGER,
  last_exchange_at TEXT, merged_into TEXT, merged_at TEXT
);
-- statement-breakpoint
CREATE INDEX persons_name ON persons (merged_into, archived_at, sort_name, id);
-- statement-breakpoint
CREATE INDEX persons_exchange ON persons (merged_into, archived_at, last_exchange_at, id);
-- statement-breakpoint
CREATE INDEX persons_added ON persons (merged_into, archived_at, created_at, id);
-- statement-breakpoint
CREATE INDEX persons_pinned ON persons (pinned, merged_into, archived_at);
-- statement-breakpoint
CREATE TABLE person_sources (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  person_id TEXT NOT NULL, source_key TEXT NOT NULL,
  name TEXT, sort_name TEXT, name_rank INTEGER, name_at TEXT, last_exchange_at TEXT, last_seen_at TEXT,
  UNIQUE (person_id, source_key)
);
-- statement-breakpoint
CREATE INDEX person_sources_source ON person_sources (source_key, person_id);
-- statement-breakpoint
CREATE TABLE organizations (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  collection TEXT NOT NULL, origin TEXT NOT NULL,
  name_override TEXT, display_name TEXT NOT NULL, sort_name TEXT NOT NULL, name_source TEXT,
  kind TEXT, website TEXT, state TEXT NOT NULL CHECK (state IN ('provisional','confirmed')),
  archived_at TEXT, last_activity_at TEXT, merged_into TEXT, merged_at TEXT
);
-- statement-breakpoint
CREATE INDEX organizations_name ON organizations (merged_into, archived_at, sort_name, id);
-- statement-breakpoint
CREATE INDEX organizations_activity ON organizations (merged_into, archived_at, last_activity_at, id);
-- statement-breakpoint
CREATE INDEX organizations_added ON organizations (merged_into, archived_at, created_at, id);
-- statement-breakpoint
CREATE TABLE organization_sources (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  organization_id TEXT NOT NULL, source_key TEXT NOT NULL,
  name TEXT, sort_name TEXT, name_rank INTEGER, name_at TEXT, last_seen_at TEXT,
  UNIQUE (organization_id, source_key)
);
-- statement-breakpoint
CREATE INDEX organization_sources_source ON organization_sources (source_key, organization_id);
-- statement-breakpoint
-- Domains are evidence for an organization, not exclusive keys: two organizations may share one.
CREATE TABLE organization_domains (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  organization_id TEXT NOT NULL, domain TEXT NOT NULL, source_key TEXT NOT NULL,
  confirmation TEXT NOT NULL CHECK (confirmation IN ('confirmed','observed')), evidence_id TEXT,
  UNIQUE (organization_id, domain, source_key)
);
-- statement-breakpoint
CREATE INDEX organization_domains_domain ON organization_domains (domain);
-- statement-breakpoint
-- One row per normalized identifier. Its owner is the decision, observations are evidence.
CREATE TABLE identity_keys (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('email','domain','phone','linkedin','website')),
  normalized TEXT NOT NULL,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('person','organization','none')), owner_id TEXT,
  shared INTEGER NOT NULL, decision TEXT NOT NULL CHECK (decision IN ('auto','user')),
  UNIQUE (kind, normalized)
);
-- statement-breakpoint
CREATE INDEX identity_keys_owner ON identity_keys (owner_kind, owner_id);
-- statement-breakpoint
CREATE TABLE identity_observations (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  key_id TEXT NOT NULL, source_key TEXT NOT NULL, value TEXT NOT NULL, observed_name TEXT,
  observed_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, evidence_id TEXT,
  confirmation TEXT NOT NULL CHECK (confirmation IN ('confirmed','observed')),
  UNIQUE (key_id, source_key)
);
-- statement-breakpoint
CREATE INDEX identity_observations_source ON identity_observations (source_key);
-- statement-breakpoint
CREATE TABLE affiliations (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  person_id TEXT NOT NULL, organization_id TEXT NOT NULL, role TEXT,
  valid_from TEXT, valid_to TEXT, observed_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('current','former','unknown')),
  confidence TEXT NOT NULL CHECK (confidence IN ('confirmed','observed','suggested')),
  source_key TEXT NOT NULL, origin TEXT NOT NULL, evidence_id TEXT,
  decision TEXT CHECK (decision IN ('confirmed','rejected')), decision_key TEXT
);
-- statement-breakpoint
CREATE INDEX affiliations_person ON affiliations (person_id, confidence);
-- statement-breakpoint
CREATE INDEX affiliations_org ON affiliations (organization_id, confidence);
-- statement-breakpoint
CREATE INDEX affiliations_source ON affiliations (source_key);
-- statement-breakpoint
CREATE INDEX affiliations_decision ON affiliations (decision_key);
-- statement-breakpoint
CREATE TABLE evidence (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  source_key TEXT NOT NULL, interaction_id TEXT, kind TEXT NOT NULL,
  blob_digest TEXT, excerpt TEXT, source_date TEXT, title TEXT, participants TEXT NOT NULL,
  link TEXT, source_revision TEXT, status TEXT NOT NULL CHECK (status IN ('available','unavailable','deleted'))
);
-- statement-breakpoint
CREATE INDEX evidence_interaction ON evidence (interaction_id);
-- statement-breakpoint
CREATE INDEX evidence_source ON evidence (source_key);
-- statement-breakpoint
CREATE TABLE interactions (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  source_key TEXT NOT NULL, provider TEXT NOT NULL, external_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('email','meeting')),
  occurred_at TEXT NOT NULL, ends_at TEXT, subject TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('sent','received','meeting')),
  thread_key TEXT, message_id_header TEXT,
  status TEXT NOT NULL CHECK (status IN ('active','cancelled','unavailable')),
  excluded_reason TEXT, included INTEGER NOT NULL, participant_count INTEGER NOT NULL,
  evidence_id TEXT, digest TEXT,
  attendance TEXT NOT NULL CHECK (attendance IN ('unknown','confirmed','not_attended')),
  owner_response TEXT, time_zone TEXT, recurring_key TEXT, link TEXT,
  UNIQUE (source_key, external_id)
);
-- statement-breakpoint
CREATE INDEX interactions_time ON interactions (occurred_at, id);
-- statement-breakpoint
CREATE INDEX interactions_thread ON interactions (source_key, thread_key, occurred_at);
-- statement-breakpoint
CREATE INDEX interactions_message_id ON interactions (message_id_header);
-- statement-breakpoint
CREATE INDEX interactions_excluded ON interactions (excluded_reason, included);
-- statement-breakpoint
CREATE TABLE interaction_participants (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  interaction_id TEXT NOT NULL, key_id TEXT NOT NULL, person_id TEXT,
  role TEXT NOT NULL, source_key TEXT NOT NULL, occurred_at TEXT NOT NULL,
  kind TEXT NOT NULL, direct INTEGER NOT NULL, active INTEGER NOT NULL,
  UNIQUE (interaction_id, key_id)
);
-- statement-breakpoint
CREATE INDEX participants_person ON interaction_participants (person_id, occurred_at);
-- statement-breakpoint
CREATE INDEX participants_person_source ON interaction_participants (person_id, source_key, direct, occurred_at);
-- statement-breakpoint
CREATE INDEX participants_key ON interaction_participants (key_id);
-- statement-breakpoint
CREATE INDEX participants_meetings ON interaction_participants (kind, active, occurred_at);
-- statement-breakpoint
CREATE TABLE interaction_links (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  interaction_id TEXT NOT NULL, target_kind TEXT NOT NULL CHECK (target_kind IN ('organization','opportunity')),
  target_id TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('linked','excluded')),
  origin TEXT NOT NULL CHECK (origin IN ('manual','rule')), rule_id TEXT NOT NULL,
  collection TEXT NOT NULL, source_key TEXT NOT NULL, occurred_at TEXT NOT NULL, thread_key TEXT,
  UNIQUE (interaction_id, target_kind, target_id, origin, rule_id)
);
-- statement-breakpoint
CREATE INDEX interaction_links_target ON interaction_links (target_kind, target_id, state, occurred_at);
-- statement-breakpoint
CREATE INDEX interaction_links_rule ON interaction_links (rule_id);
-- statement-breakpoint
CREATE TABLE attribution_rules (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  account_source TEXT NOT NULL, key_id TEXT NOT NULL, person_id TEXT, organization_id TEXT NOT NULL,
  effective_from TEXT, effective_to TEXT, state TEXT NOT NULL CHECK (state IN ('active','disabled')),
  collection TEXT NOT NULL, decided_by TEXT NOT NULL, pending INTEGER NOT NULL
);
-- statement-breakpoint
CREATE INDEX attribution_rules_key ON attribution_rules (key_id, state);
-- statement-breakpoint
CREATE TABLE previews (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  kind TEXT NOT NULL, expires_at TEXT NOT NULL, digest TEXT NOT NULL,
  payload TEXT NOT NULL, applied_at TEXT, result TEXT
);
-- statement-breakpoint
CREATE TABLE imports (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  source_key TEXT NOT NULL UNIQUE, preview_id TEXT NOT NULL UNIQUE, format TEXT NOT NULL,
  file_name TEXT NOT NULL, file_digest TEXT NOT NULL, label TEXT NOT NULL, counts TEXT NOT NULL,
  collection TEXT NOT NULL
);
-- statement-breakpoint
CREATE INDEX imports_digest ON imports (file_digest);
-- statement-breakpoint
CREATE TABLE import_rows (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  import_id TEXT NOT NULL, source_key TEXT NOT NULL, row_key TEXT NOT NULL, row_digest TEXT NOT NULL,
  name TEXT, org_name TEXT, person_id TEXT, organization_id TEXT, raw TEXT NOT NULL
);
-- statement-breakpoint
CREATE INDEX import_rows_key ON import_rows (row_key, row_digest);
-- statement-breakpoint
CREATE INDEX import_rows_source ON import_rows (source_key);
-- statement-breakpoint
CREATE INDEX import_rows_person ON import_rows (person_id);
-- statement-breakpoint
CREATE INDEX import_rows_org ON import_rows (organization_id);
-- statement-breakpoint
CREATE TABLE notes (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('person','organization','opportunity')),
  subject_id TEXT NOT NULL, title TEXT, body TEXT NOT NULL, collection TEXT NOT NULL, archived_at TEXT
);
-- statement-breakpoint
CREATE INDEX notes_subject ON notes (subject_kind, subject_id, updated_at);
-- statement-breakpoint
CREATE TABLE facts (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL, field TEXT NOT NULL, claim_key TEXT NOT NULL,
  value TEXT NOT NULL, detail TEXT, user_value TEXT, evidence_id TEXT, source_key TEXT NOT NULL, source_revision TEXT,
  passage TEXT, observed_at TEXT NOT NULL, effective_from TEXT, effective_to TEXT,
  extraction_version TEXT NOT NULL, origin TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('suggested','active','superseded','withdrawn','rejected')),
  decision_key TEXT NOT NULL, decided_at TEXT, decided_by TEXT, resolution TEXT, previous_decision TEXT
);
-- statement-breakpoint
CREATE INDEX facts_subject ON facts (subject_kind, subject_id, status);
-- statement-breakpoint
CREATE INDEX facts_status ON facts (status, observed_at);
-- statement-breakpoint
CREATE INDEX facts_decision ON facts (decision_key);
-- statement-breakpoint
CREATE INDEX facts_source ON facts (source_key);
-- statement-breakpoint
-- Durable user decisions keyed by source and claim. They outlive the records they judged.
CREATE TABLE decisions (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  decision_key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL,
  decision TEXT NOT NULL, extracted_value TEXT, user_value TEXT, fingerprint TEXT, actor TEXT NOT NULL, item_key TEXT
);
-- statement-breakpoint
CREATE INDEX decisions_subject ON decisions (subject_kind, subject_id, kind);
-- statement-breakpoint
CREATE INDEX decisions_item ON decisions (item_key);
-- statement-breakpoint
CREATE TABLE commitments (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  person_id TEXT, organization_id TEXT, opportunity_id TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('i_owe','waiting_on')),
  actor_label TEXT NOT NULL, recipient_label TEXT NOT NULL, action TEXT NOT NULL, due_date TEXT,
  extracted_action TEXT, extracted_due_date TEXT,
  evidence_id TEXT, interaction_id TEXT, source_key TEXT NOT NULL, passage TEXT,
  state TEXT NOT NULL CHECK (state IN ('suggested','accepted','dismissed','completed','withdrawn')),
  origin TEXT NOT NULL CHECK (origin IN ('extracted','manual')),
  snoozed_until TEXT, decision_key TEXT, extraction_version TEXT,
  completion_evidence_id TEXT, resolution TEXT, task_link_id TEXT, previous_decision TEXT, anchor TEXT
);
-- statement-breakpoint
CREATE INDEX commitments_state ON commitments (state, direction, due_date);
-- statement-breakpoint
CREATE INDEX commitments_person ON commitments (person_id, state);
-- statement-breakpoint
CREATE INDEX commitments_org ON commitments (organization_id, state);
-- statement-breakpoint
CREATE INDEX commitments_source ON commitments (source_key);
-- statement-breakpoint
CREATE INDEX commitments_decision ON commitments (decision_key);
-- statement-breakpoint
CREATE INDEX commitments_interaction ON commitments (interaction_id);
-- statement-breakpoint
CREATE TABLE commitment_history (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  commitment_id TEXT NOT NULL, from_state TEXT, to_state TEXT NOT NULL, actor TEXT NOT NULL,
  note TEXT, evidence_id TEXT
);
-- statement-breakpoint
CREATE INDEX commitment_history_commitment ON commitment_history (commitment_id, created_at);
-- statement-breakpoint
CREATE TABLE task_links (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('commitment','person','organization','opportunity')),
  subject_id TEXT NOT NULL, operation_id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, due_at TEXT,
  collection TEXT NOT NULL, task_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','linked','unavailable','failed')),
  task_status TEXT, last_error TEXT, last_checked_at TEXT
);
-- statement-breakpoint
CREATE INDEX task_links_subject ON task_links (subject_kind, subject_id);
-- statement-breakpoint
CREATE INDEX task_links_status ON task_links (status, due_at);
-- statement-breakpoint
CREATE TABLE lists (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  name TEXT NOT NULL, record_kind TEXT NOT NULL CHECK (record_kind IN ('person','organization')),
  collection TEXT NOT NULL, archived_at TEXT
);
-- statement-breakpoint
CREATE TABLE list_members (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  list_id TEXT NOT NULL, member_id TEXT NOT NULL, position INTEGER NOT NULL, added_by TEXT NOT NULL,
  UNIQUE (list_id, member_id)
);
-- statement-breakpoint
CREATE INDEX list_members_member ON list_members (member_id);
-- statement-breakpoint
CREATE INDEX list_members_order ON list_members (list_id, position);
-- statement-breakpoint
CREATE TABLE saved_views (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  label TEXT NOT NULL, record_kind TEXT NOT NULL CHECK (record_kind IN ('person','organization','opportunity')),
  filters TEXT NOT NULL, sort TEXT NOT NULL, columns TEXT NOT NULL, list_id TEXT, pipeline_id TEXT,
  navigation TEXT NOT NULL CHECK (navigation IN ('picker','pinned')), collection TEXT NOT NULL, archived_at TEXT
);
-- statement-breakpoint
CREATE TABLE pipelines (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  name TEXT NOT NULL, template TEXT NOT NULL, collection TEXT NOT NULL, archived_at TEXT
);
-- statement-breakpoint
CREATE TABLE pipeline_stages (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  pipeline_id TEXT NOT NULL, label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('open','succeeded','closed')), position INTEGER NOT NULL, archived_at TEXT
);
-- statement-breakpoint
CREATE INDEX pipeline_stages_order ON pipeline_stages (pipeline_id, archived_at, position);
-- statement-breakpoint
CREATE TABLE opportunities (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  title TEXT NOT NULL, pipeline_id TEXT NOT NULL, stage_id TEXT NOT NULL, organization_id TEXT,
  target_date TEXT, value_minor INTEGER, currency TEXT, next_action TEXT, next_action_date TEXT,
  task_link_id TEXT, collection TEXT NOT NULL, archived_at TEXT, closed_at TEXT,
  CHECK ((value_minor IS NULL) = (currency IS NULL))
);
-- statement-breakpoint
CREATE INDEX opportunities_stage ON opportunities (pipeline_id, stage_id, archived_at);
-- statement-breakpoint
CREATE INDEX opportunities_org ON opportunities (organization_id);
-- statement-breakpoint
CREATE TABLE opportunity_people (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  opportunity_id TEXT NOT NULL, person_id TEXT NOT NULL,
  UNIQUE (opportunity_id, person_id)
);
-- statement-breakpoint
CREATE INDEX opportunity_people_person ON opportunity_people (person_id);
-- statement-breakpoint
CREATE TABLE stage_changes (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  opportunity_id TEXT NOT NULL, from_pipeline_id TEXT, from_stage_id TEXT,
  to_pipeline_id TEXT NOT NULL, to_stage_id TEXT NOT NULL, actor TEXT NOT NULL,
  mutation_id TEXT NOT NULL, suggestion_id TEXT, evidence_id TEXT, reason TEXT
);
-- statement-breakpoint
CREATE INDEX stage_changes_opportunity ON stage_changes (opportunity_id, created_at);
-- statement-breakpoint
CREATE TABLE identity_reviews (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person','organization','alias','sender')),
  left_id TEXT NOT NULL, right_id TEXT, key_id TEXT, pair_key TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL, evidence TEXT NOT NULL, source_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','merged','kept_separate','accepted','rejected')),
  decided_at TEXT, decided_by TEXT, merge_id TEXT
);
-- statement-breakpoint
CREATE INDEX identity_reviews_state ON identity_reviews (state, created_at);
-- statement-breakpoint
CREATE TABLE merges (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person','organization')),
  survivor_id TEXT NOT NULL, merged_id TEXT NOT NULL, moves TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('applied','undone')), actor TEXT NOT NULL,
  undone_at TEXT, attributions TEXT
);
-- statement-breakpoint
CREATE INDEX merges_records ON merges (survivor_id, state);
-- statement-breakpoint
CREATE TABLE id_mappings (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  from_id TEXT NOT NULL, to_id TEXT NOT NULL, kind TEXT NOT NULL, merge_id TEXT NOT NULL, active INTEGER NOT NULL
);
-- statement-breakpoint
CREATE INDEX id_mappings_from ON id_mappings (from_id, active);
-- statement-breakpoint
CREATE TABLE exclusions (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sender','domain')), normalized TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('auto','excluded','included','suppressed')),
  reason TEXT NOT NULL, seen_count INTEGER NOT NULL, last_seen_at TEXT, source_key TEXT,
  UNIQUE (kind, normalized)
);
-- statement-breakpoint
CREATE INDEX exclusions_decision ON exclusions (decision, last_seen_at);
-- statement-breakpoint
CREATE TABLE briefings (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL, meeting_id TEXT NOT NULL,
  scope_fingerprint TEXT NOT NULL, evidence_key TEXT NOT NULL, evidence TEXT NOT NULL,
  content TEXT NOT NULL, generated_at TEXT NOT NULL, extraction_version TEXT NOT NULL,
  UNIQUE (subject_kind, subject_id, meeting_id, scope_fingerprint)
);
-- statement-breakpoint
CREATE INDEX briefings_subject ON briefings (subject_kind, subject_id);
-- statement-breakpoint
-- Bounded deferred work: extraction, briefings and attribution linking.
CREATE TABLE work_items (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('extract','briefing','attribute')),
  source_key TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('pending','done','failed','cancelled')),
  attempts INTEGER NOT NULL, priority TEXT NOT NULL, payload TEXT NOT NULL, last_error TEXT
);
-- statement-breakpoint
CREATE INDEX work_items_due ON work_items (kind, state, source_key, priority);
-- statement-breakpoint
CREATE TABLE search_rows (
  id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  ref_key TEXT NOT NULL UNIQUE, record_kind TEXT NOT NULL, record_id TEXT NOT NULL, source_key TEXT NOT NULL
);
-- statement-breakpoint
CREATE INDEX search_rows_record ON search_rows (record_kind, record_id);
-- statement-breakpoint
CREATE INDEX search_rows_source ON search_rows (source_key, record_kind);
-- statement-breakpoint
CREATE VIRTUAL TABLE search_fts USING fts5(text, tokenize='unicode61 remove_diacritics 2');`;
export const V2 = `ALTER TABLE briefings ADD COLUMN scope_sources TEXT;`;
export const V3 = `ALTER TABLE persons ADD COLUMN birthday_month INTEGER;
-- statement-breakpoint
ALTER TABLE persons ADD COLUMN birthday_day INTEGER;
-- statement-breakpoint
ALTER TABLE persons ADD COLUMN birthday_year INTEGER;
-- statement-breakpoint
ALTER TABLE persons ADD COLUMN location TEXT;
-- statement-breakpoint
ALTER TABLE persons ADD COLUMN how_met TEXT;
-- statement-breakpoint
ALTER TABLE persons ADD COLUMN my_read TEXT;
-- statement-breakpoint
CREATE INDEX persons_birthday ON persons (birthday_month, birthday_day) WHERE birthday_month IS NOT NULL;
-- statement-breakpoint
ALTER TABLE notes ADD COLUMN origin TEXT;
-- statement-breakpoint
ALTER TABLE notes ADD COLUMN origin_label TEXT;
-- statement-breakpoint
CREATE TABLE person_relations (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
  person_id TEXT NOT NULL, kind TEXT NOT NULL, related_person_id TEXT, related_name TEXT, note TEXT,
  collection TEXT NOT NULL, archived_at TEXT,
  CHECK ((related_person_id IS NULL) != (related_name IS NULL))
);
-- statement-breakpoint
CREATE INDEX person_relations_person ON person_relations (person_id, archived_at);
-- statement-breakpoint
CREATE INDEX person_relations_related ON person_relations (related_person_id, archived_at);
-- statement-breakpoint
CREATE TABLE profiles (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  subject_kind TEXT NOT NULL, subject_id TEXT NOT NULL, scope_sources TEXT,
  body TEXT NOT NULL, covered_through TEXT, evidence_count INTEGER NOT NULL,
  extraction_version TEXT NOT NULL, origin TEXT NOT NULL, generated_at TEXT NOT NULL
);
-- statement-breakpoint
CREATE INDEX profiles_subject ON profiles (subject_kind, subject_id, generated_at);`;
export const V4 = `CREATE TABLE app_settings (key TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, value TEXT NOT NULL);
-- statement-breakpoint
CREATE TABLE app_jobs (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  kind TEXT NOT NULL, source_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','running','paused','failed')),
  attempts INTEGER NOT NULL, next_eligible_at TEXT NOT NULL,
  last_run_at TEXT, last_success_at TEXT, last_error TEXT, idempotent INTEGER NOT NULL,
  UNIQUE (kind, source_key));
-- statement-breakpoint
CREATE INDEX app_jobs_due ON app_jobs (state, next_eligible_at);
-- statement-breakpoint
CREATE TABLE app_source_accounts (
  account TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mail','calendar')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, label TEXT, history_days INTEGER NOT NULL,
  checkpoint TEXT, calendars TEXT NOT NULL, paused INTEGER NOT NULL, status TEXT NOT NULL,
  last_error TEXT, last_success_at TEXT, PRIMARY KEY (account, kind));
-- statement-breakpoint
CREATE TABLE app_mail_messages (
  account TEXT NOT NULL, message_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  thread_id TEXT NOT NULL, outcome TEXT NOT NULL CHECK (outcome IN ('kept','skipped','removed')),
  received_at TEXT, digest TEXT, PRIMARY KEY (account, message_id));
-- statement-breakpoint
CREATE INDEX app_mail_messages_thread ON app_mail_messages (account, thread_id);
-- statement-breakpoint
CREATE TABLE app_invocations (id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, input_digest TEXT NOT NULL, result TEXT NOT NULL, authority TEXT);
-- statement-breakpoint
CREATE TABLE evidence_blobs (digest TEXT PRIMARY KEY, created_at TEXT NOT NULL, size INTEGER NOT NULL, bytes BLOB NOT NULL);`;

/**
 * CRM was People until 2026-12-01, and its job was `update_people`. The kit keeps a job's checkpoint
 * and runs by its name, so they move to `update_crm` and the sync goes on from where it was rather
 * than starting over. A fresh install has nothing to move.
 */
const V5 = `UPDATE job_state SET job = 'update_crm' WHERE job = 'update_people' AND NOT EXISTS (SELECT 1 FROM job_state WHERE job = 'update_crm');
-- statement-breakpoint
UPDATE job_runs SET job = 'update_crm' WHERE job = 'update_people';`;

/**
 * How often each person and the owner are in touch, since when and until when, kept with the
 * other values `refreshPerson` derives. The People list sorts and shows them. `ensureDerived`
 * fills them for records written before this.
 */
const CONTACT_COLUMNS = ['emails INTEGER NOT NULL DEFAULT 0', 'meetings INTEGER NOT NULL DEFAULT 0', 'contact_score INTEGER NOT NULL DEFAULT 0', 'first_contact_at TEXT', 'last_contact_at TEXT'];
const V6 = [
  ...['persons', 'person_sources'].flatMap((table) => CONTACT_COLUMNS.map((column) => `ALTER TABLE ${table} ADD COLUMN ${column};`)),
  'CREATE INDEX persons_contact ON persons (merged_into, archived_at, last_contact_at, id);',
  'CREATE INDEX persons_most_contact ON persons (merged_into, archived_at, contact_score, id);',
].join('\n-- statement-breakpoint\n');

/** In order. The kit applies these after its own migrations, at startup. */
export const CRM_MIGRATIONS = [
  { id: "app-0001", sql: V1 },
  { id: "app-0002", sql: V2 },
  { id: "app-0003", sql: V3 },
  { id: "app-0004", sql: V4 },
  { id: "app-0005", sql: V5 },
  { id: "app-0006", sql: V6 },
];
