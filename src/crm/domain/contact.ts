import { z } from 'zod/v3';
import type { AccessScope } from '../../lib/data.js';
import { iso, type Ctx } from './context.js';
import { sourceFilter, touch } from './scope.js';

/**
 * How often the owner and a person are in touch. Contact is an email sent straight to them or
 * by them to the owner (not a copy), or a small meeting that has started and the owner didn't
 * decline. `refreshPerson` stores it per source and, for the owner, across sources.
 */
export interface Contact { emails: number; meetings: number; score: number; first: string | null; last: string | null }
export const NO_CONTACT: Contact = { emails: 0, meetings: 0, score: 0, first: null, last: null };

const IS_CONTACT = `ip.active = 1 AND ((ip.kind = 'email' AND ip.direct = 1) OR (ip.kind = 'meeting' AND (i.owner_response IS NULL OR i.owner_response != 'declined')))`;

type Row = { source_key: string; sent: number; received: number; meetings: number; first: string | null; last: string | null };
/**
 * What "most in touch" orders by. Mail counts when it goes both ways, so someone who writes
 * every day and rarely gets an answer doesn't lead the list: at most three received for each sent.
 */
const toContact = (row: Omit<Row, 'source_key'>): Contact => ({
  emails: row.sent + row.received, meetings: row.meetings, score: row.sent + Math.min(row.received, row.sent * 3) + row.meetings, first: row.first, last: row.last,
});

/** One person's contact by source, and across sources with each message and meeting counted once. */
export function countContact(ctx: Ctx, personId: string): { bySource: Map<string, Contact>; all: Contact } {
  const counts = (email: string, meeting: string) => `
    COUNT(DISTINCT CASE WHEN ip.kind = 'email' AND i.direction = 'sent' THEN ${email} END) AS sent,
    COUNT(DISTINCT CASE WHEN ip.kind = 'email' AND i.direction != 'sent' THEN ${email} END) AS received,
    COUNT(DISTINCT CASE WHEN ip.kind = 'meeting' THEN ${meeting} END) AS meetings,
    MIN(ip.occurred_at) AS first, MAX(ip.occurred_at) AS last`;
  const from = `FROM interaction_participants ip JOIN interactions i ON i.id = ip.interaction_id WHERE ip.person_id = ? AND ip.occurred_at <= ? AND ${IS_CONTACT}`;
  const now = iso(ctx);
  const rows = ctx.db.all<Row>(`SELECT ip.source_key, ${counts('ip.interaction_id', 'ip.interaction_id')} ${from} GROUP BY ip.source_key`, personId, now);
  const bySource = new Map(rows.map((row) => [row.source_key, toContact(row)]));
  if (rows.length < 2) return { bySource, all: rows.length ? toContact(rows[0]!) : NO_CONTACT };
  // The same message or meeting can sit in several of the owner's accounts.
  const all = ctx.db.get<Omit<Row, 'source_key'>>(`SELECT ${counts('COALESCE(i.message_id_header, i.id)', 'ip.occurred_at')} ${from}`, personId, now)!;
  return { bySource, all: toContact(all) };
}

/** Contact counts one caller may see. A narrower caller gets the sum of its own sources. */
export function contactFor(ctx: Ctx, scope: AccessScope, person: { id: string; emails: number; meetings: number; first_contact_at: string | null }): { emails: number; meetings: number; since: string | null } {
  if (scope.kind === 'owner') return { emails: person.emails, meetings: person.meetings, since: person.first_contact_at };
  const filter = sourceFilter(scope, 'source_key');
  return ctx.db.get<{ emails: number; meetings: number; since: string | null }>(
    `SELECT COALESCE(SUM(emails), 0) AS emails, COALESCE(SUM(meetings), 0) AS meetings, MIN(first_contact_at) AS since FROM person_sources WHERE person_id = ? AND ${filter.sql}`, person.id, ...filter.params)!;
}

/** The latest email or meeting with a person, and what it was about, from sources this caller may see. */
export function latestContact(ctx: Ctx, scope: AccessScope, personId: string, now: string): { at: string; kind: 'email' | 'meeting'; title: string | null } | null {
  const filter = sourceFilter(scope, 'ip.source_key');
  const row = ctx.db.get<{ at: string; kind: 'email' | 'meeting'; subject: string | null }>(
    `SELECT ip.occurred_at AS at, ip.kind, i.subject FROM interaction_participants ip JOIN interactions i ON i.id = ip.interaction_id
     WHERE ip.person_id = ? AND ip.occurred_at <= ? AND ${IS_CONTACT} AND ${filter.sql} ORDER BY ip.occurred_at DESC LIMIT 1`, personId, now, ...filter.params);
  return row ? { at: row.at, kind: row.kind, title: row.subject?.trim().slice(0, 300) || null } : null;
}

const COUNTED_TO = 'contact.countedTo';
/** Everyone's contact is right as of now. */
export const startCounting = (ctx: Ctx) => ctx.settings.set(COUNTED_TO, iso(ctx));
/**
 * A meeting becomes contact when it starts, and nothing new arrives then to refresh the people
 * in it. Each update refreshes those whose meetings have started since the last one.
 */
export function countStartedMeetings(ctx: Ctx, refreshPerson: (ctx: Ctx, id: string) => void): number {
  const now = iso(ctx);
  const from = ctx.settings.get(COUNTED_TO, z.string(), '');
  if (!from) { startCounting(ctx); return 0; }
  if (Date.parse(now) - Date.parse(from) < 4 * 60_000) return 0;
  return ctx.db.tx(() => {
    const rows = ctx.db.all<{ person_id: string; source_key: string }>(
      "SELECT DISTINCT person_id, source_key FROM interaction_participants WHERE kind = 'meeting' AND active = 1 AND occurred_at > ? AND occurred_at <= ? AND person_id IS NOT NULL", from, now);
    for (const id of new Set(rows.map((row) => row.person_id))) refreshPerson(ctx, id);
    if (rows.length) touch(ctx, ...rows.map((row) => row.source_key));
    startCounting(ctx);
    return rows.length;
  });
}
