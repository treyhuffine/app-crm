import { AppError } from '../../lib/contract.js';
import { accountSource, redact, type AccessScope, type JobRecord } from '../../lib/data.js';
import type { AppInvocation } from '../../lib/contract.js';
import {
  HEADERS_ONLY, calendarSyncStep, gmailSyncStep, newCalendarCheckpoint, type CalendarCheckpoint, type MailCheckpoint, type MailHeaders,
} from '../../lib/sources.js';
import { z } from 'zod/v3';
import { iso, type Ctx } from './context.js';
import { AI_RUN_NOW_KEY, aiWindow, aiWorkWaiting, type AiWindow } from './ai.js';
import { extractionSetting } from './coverage.js';
import { applyRulesToInteraction, linkRuleBatch } from './attribution.js';
import { countStartedMeetings } from './contact.js';
import { generateOneBriefing, hasRunnableBriefing, scheduleUpcomingBriefings } from './briefings.js';
import { generateOneProfile, hasRunnableProfile, scheduleKeyProfiles } from './profiles.js';
import { isBlocked, senderDecision } from './exclusions.js';
import { enqueueExtraction, extractOne, ownerAddresses, rememberOwnerAddress } from './extraction.js';
import { ingestEvent, ingestMail, markUnavailable } from './interactions.js';
import { refreshOrganization } from './organizations.js';
import { refreshPerson } from './people.js';
import { touch } from './scope.js';

/** Policy values for sources live here, not in SQL defaults. */
export const DEFAULT_HISTORY_DAYS = 90;
/**
 * Calendar history reaches further back than mail by default: meetings are
 * the strongest sign of a relationship and cheap to read (one page holds many
 * events, no bodies). A year is the deepest choice the shared history picker
 * offers.
 */
export const CALENDAR_HISTORY_DAYS = 365;
export const historyDefault = (kind: 'mail' | 'calendar') => (kind === 'calendar' ? CALENDAR_HISTORY_DAYS : DEFAULT_HISTORY_DAYS);
export const HISTORY_CHOICES = [30, 90, 365] as const;
export const CALENDAR_FUTURE_DAYS = 120;
export const STEP_BUDGET_MS = 20_000;
export const IDLE_MS = 4 * 60_000;
export const MAIL_QUERY = 'in:sent OR (to:me -category:promotions -category:social -category:forums)';
const BULK_LABELS = new Set(['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS', 'SPAM', 'TRASH', 'DRAFT']);

export type JobKind = 'mail' | 'calendar' | 'enrich' | 'briefing' | 'attribute';
const JOB_KINDS: JobKind[] = ['mail', 'calendar', 'enrich', 'briefing', 'attribute'];

/**
 * Older history: once an account's window is in, CRM keeps reading back to the start of the
 * mailbox and calendar. Mail before the window is read from its headers alone (who, when and the
 * subject), enough for who you've written to, how often and when, without storing old bodies.
 * On unless the owner turns it off for that account.
 */
const olderKey = (account: string, kind: 'mail' | 'calendar') => `source.older.${kind}:${account}`;
export function olderHistory(ctx: Ctx, account: string, kind: 'mail' | 'calendar') {
  return ctx.settings.get(olderKey(account, kind), z.boolean(), true);
}
export function setOlderHistory(ctx: Ctx, account: string, kind: 'mail' | 'calendar', on: boolean) {
  ctx.settings.set(olderKey(account, kind), on);
}
type Access = NonNullable<AppInvocation['access']>;

/** Remember setup for a granted account the first time it is seen. Choices are the owner's. */
export function ensureAccountSetup(ctx: Ctx, account: string, kind: 'mail' | 'calendar') {
  return ctx.accounts.get(account, kind) ?? ctx.accounts.setup({ account, kind, historyDays: historyDefault(kind), calendars: kind === 'calendar' ? ['primary'] : [] });
}

function kindFor(binding: string): 'mail' | 'calendar' | null {
  return binding === 'mail' ? 'mail' : binding === 'calendar' ? 'calendar' : null;
}

/** When what Ri lends CRM (its tools, and the accounts behind them) last changed. Set by the hub refresh. */
export const LEND_CHANGED_KEY = 'hub.lendChangedAt';
/** How often a stopped account is tried again when nothing CRM can see has changed. */
export const REFUSED_RECHECK_MS = 30 * 60_000;

/**
 * Ri refused an account: its access was revoked, or a tool CRM needs wasn't ticked. That
 * stops its job rather than retrying on the usual backoff. It runs again once what Ri lends
 * has changed since, which covers a newly ticked tool and the link to Ri coming back. A
 * sign-in renewed inside Ri looks the same from here, so it also runs every half hour.
 * An account that stopped on errors (eight failed tries in a row) gets the same half-hourly
 * try, so a cause fixed outside CRM, such as an updated Ri, never leaves it stopped for good.
 */
function worthAnotherTry(ctx: Ctx, job: JobRecord) {
  const failedAt = Date.parse(job.updatedAt);
  const lendChanged = Date.parse(ctx.settings.get(LEND_CHANGED_KEY, z.string(), ''));
  return lendChanged > failedAt || ctx.now().getTime() - failedAt >= REFUSED_RECHECK_MS;
}

/** Ensure one job per automatic account and kind, plus enrichment, briefing and linking jobs with pending work. */
export function ensureJobs(ctx: Ctx, accounts: Access['accounts'], options: { automaticOnly: boolean }) {
  for (const grant of accounts) {
    const kind = kindFor(grant.binding);
    if (!kind || (options.automaticOnly && !grant.automatic)) continue;
    const setup = ensureAccountSetup(ctx, grant.account, kind);
    const source = accountSource(grant.account);
    const job = ctx.jobs.ensure(kind, source, { idempotent: true });
    if (setup.paused) { if (job.state !== 'paused') ctx.jobs.pause(source); }
    else if (job.state === 'failed' && worthAnotherTry(ctx, job)) ctx.jobs.retry(job.id);
  }
  for (const row of ctx.db.all<{ kind: string; source_key: string }>("SELECT DISTINCT kind, source_key FROM work_items WHERE state = 'pending' AND kind IN ('extract','attribute','briefing') LIMIT 100")) {
    // Profiles share the briefing lane and its queue kind.
    const kind = row.kind === 'extract' ? 'enrich' : row.kind;
    if (kind !== 'attribute' && extractionSetting(ctx).status !== 'on') continue;
    const job = ctx.jobs.ensure(kind, row.source_key, { idempotent: true });
    if (job.state === 'pending' && job.nextEligibleAt > iso(ctx)) ctx.jobs.wake(job.id);
  }
}

export interface StepSummary { ran: { kind: string; source: string } | null; more: boolean; summary: string }

/**
 * One bounded background step. Recovers interrupted jobs, picks the fairest
 * due job among the caller's sources (kinds alternate and the source that ran
 * longest ago goes first), runs exactly one unit and records the outcome.
 */
export async function backgroundStep(ctx: Ctx, invocation: AppInvocation, options: { scope: AccessScope; sources: ReadonlySet<string>; accounts: Access['accounts']; automaticOnly: boolean; kinds?: JobKind[]; only?: string }): Promise<StepSummary> {
  ctx.jobs.recover();
  countStartedMeetings(ctx, refreshPerson);
  ensureJobs(ctx, options.accounts, { automaticOnly: options.automaticOnly });
  // Outside the AI window only what can't wait for the night runs: briefings due before it ends
  // and profiles the person asked for. Extraction waits. "Run now" holds until the queue is empty.
  const ai = aiWindow(ctx);
  if (ai.reason === 'run_now' && !aiWorkWaiting(ctx)) ctx.settings.remove(AI_RUN_NOW_KEY);
  const before = ai.open ? null : ai.cutoff;
  // Briefings and profiles share one queue. A runner reaches it only when an item inside its own scope is waiting.
  const allowed = new Set([...options.sources, ...(hasRunnableBriefing(ctx, options.scope, before) || hasRunnableProfile(ctx, options.scope, !ai.open) ? ['briefings'] : [])]);
  const kinds = ai.open ? options.kinds : (options.kinds ?? JOB_KINDS).filter((kind) => kind !== 'enrich');
  if (options.only) { const job = ctx.jobs.list().find((item) => item.sourceKey === options.only && item.state === 'pending'); if (job) ctx.jobs.wake(job.id); }
  const job = options.only
    ? ctx.jobs.list().filter((item) => item.sourceKey === options.only && item.state === 'pending' && (!kinds || kinds.includes(item.kind as JobKind))).sort((a, b) => (a.lastRunAt ?? '').localeCompare(b.lastRunAt ?? ''))[0] ?? null
    : ctx.jobs.next(iso(ctx), { sources: allowed, kinds });
  if (!job) return { ran: null, more: false, summary: 'Nothing is due' };
  ctx.jobs.claim(job.id);
  try {
    const outcome = await runJob(ctx, invocation, job, options.accounts, options.scope, ai);
    ctx.jobs.finish(job.id, { more: outcome.more, idleMs: IDLE_MS, now: ctx.now() });
    return { ran: { kind: job.kind, source: job.sourceKey }, more: outcome.more, summary: outcome.summary };
  } catch (error) {
    const code = (error as AppError)?.code;
    const account = job.sourceKey.startsWith('account:') ? job.sourceKey.slice(8) : null;
    if (account && (job.kind === 'mail' || job.kind === 'calendar')) {
      ctx.db.tx(() => {
        ctx.accounts.failed(account, job.kind as 'mail' | 'calendar', code === 'revoked' || code === 'forbidden' ? 'reconnect' : 'error', code === 'revoked' ? 'Reconnect this account in Ri to resume updates' : code === 'forbidden' ? (redact(error) || 'Ri no longer allows CRM to read this account') : redact(error));
        touch(ctx, job.sourceKey);
      });
    }
    ctx.jobs.fail(job.id, error, { retryable: code !== 'revoked' && code !== 'forbidden', now: ctx.now() });
    return { ran: { kind: job.kind, source: job.sourceKey }, more: false, summary: code === 'revoked' ? 'Reconnect needed' : 'The step failed and will retry later' };
  }
}

/** How long the person waits on "Check now". What's left runs with the next update, within five minutes. */
export const CHECK_NOW_MS = 25_000;
export interface CheckNow { checked: number; accounts: number; busy: boolean; failed: number }
/**
 * Look for new mail and calendar changes in every account now, rather than at the next update.
 * An account with more to read alternates new items with history, so it gets a second step once
 * every account has had one.
 */
export async function checkNow(ctx: Ctx, invocation: AppInvocation, options: { scope: AccessScope; accounts: Access['accounts'] }): Promise<CheckNow> {
  const targets = options.accounts.flatMap((grant) => {
    const kind = kindFor(grant.binding);
    return kind && !ensureAccountSetup(ctx, grant.account, kind).paused ? [{ kind, source: accountSource(grant.account) }] : [];
  });
  const result: CheckNow = { checked: 0, accounts: targets.length, busy: false, failed: 0 };
  // The five-minute update is running: it's already looking. One that a restart cut off doesn't count.
  if (ctx.jobs.list().some((job) => job.state === 'running' && ctx.now().getTime() - Date.parse(job.updatedAt) < 60_000)) return { ...result, busy: true };
  const until = Date.now() + CHECK_NOW_MS;
  const step = async (target: (typeof targets)[number]) => {
    const stopped = ctx.jobs.find(target.kind, target.source);
    if (stopped?.state === 'failed') ctx.jobs.retry(stopped.id);
    const outcome = await backgroundStep(ctx, invocation, { ...options, sources: new Set([target.source]), automaticOnly: false, kinds: [target.kind], only: target.source });
    const failed = !!outcome.ran && !['ready', 'importing'].includes(ctx.accounts.get(target.source.slice(8), target.kind)?.status ?? '');
    return { ran: !!outcome.ran, more: outcome.more, failed };
  };
  const again: typeof targets = [];
  for (const target of targets) {
    if (Date.now() > until) break;
    const outcome = await step(target);
    if (outcome.failed) result.failed++;
    else if (outcome.ran) result.checked++;
    if (outcome.more) again.push(target);
  }
  for (const target of again) if (Date.now() < until) await step(target);
  return result;
}

async function runJob(ctx: Ctx, invocation: AppInvocation, job: JobRecord, accounts: Access['accounts'], scope: AccessScope, ai: AiWindow): Promise<{ more: boolean; summary: string }> {
  const deadline = Math.min(Date.now() + STEP_BUDGET_MS, invocation.deadline - 5_000);
  switch (job.kind) {
    case 'mail': return mailStep(ctx, invocation, job.sourceKey.slice(8), accounts, deadline, scope);
    case 'calendar': return calendarStep(ctx, invocation, job.sourceKey.slice(8), accounts, scope);
    case 'enrich': return extractOne(ctx, invocation, new Set([job.sourceKey]), scope);
    case 'briefing': {
      // A meeting briefing is time-bound, so it goes first. A profile runs when no briefing is waiting.
      const before = ai.open ? null : ai.cutoff;
      const briefing = await generateOneBriefing(ctx, invocation, scope, before);
      if (briefing.processed || briefing.summary !== 'No briefings waiting') return { more: briefing.more || hasRunnableProfile(ctx, scope, !ai.open), summary: briefing.summary };
      const profile = await generateOneProfile(ctx, invocation, scope, !ai.open);
      return { more: profile.more, summary: profile.summary };
    }
    case 'attribute': {
      const item = ctx.db.get<{ id: string; payload: string }>("SELECT id, payload FROM work_items WHERE kind = 'attribute' AND state = 'pending' AND source_key = ? ORDER BY priority LIMIT 1", job.sourceKey);
      if (!item) return { more: false, summary: 'No company links waiting' };
      const { ruleId } = JSON.parse(item.payload) as { ruleId: string };
      return ctx.db.tx(() => {
        const result = linkRuleBatch(ctx, ruleId);
        if (!result.more) ctx.db.run("UPDATE work_items SET state = 'done', updated_at = ? WHERE id = ?", iso(ctx), item.id);
        return { more: result.more, summary: `Linked ${result.linked} conversation${result.linked === 1 ? '' : 's'} to a company` };
      });
    }
    default: return { more: false, summary: 'Unknown step' };
  }
}

function binding(accounts: Access['accounts'], account: string, kind: 'mail' | 'calendar') {
  const grant = accounts.find((item) => item.account === account && kindFor(item.binding) === kind);
  if (!grant) throw new AppError('forbidden', 'This account is no longer granted to CRM');
  return grant.binding;
}

/**
 * A step reads first and stores after. In Ri the step held a write
 * transaction open while it waited on the network. On App Builder the kit
 * writes to the same database file from its own connection (sessions, job
 * runs), so CRM's writes are collected while it reads and then applied,
 * with the checkpoint, in one short synchronous transaction. An interrupted
 * step stores nothing and resumes from the last committed page.
 */
async function mailStep(ctx: Ctx, invocation: AppInvocation, account: string, accounts: Access['accounts'], deadline: number, scope: AccessScope) {
  const setup = ensureAccountSetup(ctx, account, 'mail');
  const source = accountSource(account);
  const persons = new Set<string>(), organizations = new Set<string>();
  let extracted = 0;
  const owner = new Set(ownerAddresses(ctx));
  const checkpoint = setup.checkpoint as MailCheckpoint | null;
  if (checkpoint?.emailAddress) owner.add(checkpoint.emailAddress.toLowerCase());
  const writes: (() => void)[] = [];
  const pending = new Set<string>();
  const result = await gmailSyncStep({
    invocation, account, binding: binding(accounts, account, 'mail'), checkpoint, windowDays: setup.historyDays, query: MAIL_QUERY, deadline,
    now: () => ctx.now(), older: olderHistory(ctx, account, 'mail'),
    seen: (id, fully) => pending.has(id) || ctx.mailIndex.seen(account, id, fully),
    relevant: (headers: MailHeaders) => {
      if (headers.labelIds.some((label) => BULK_LABELS.has(label))) return false;
      if (headers.labelIds.includes('SENT')) return true;
      return !(headers.from && isBlocked(senderDecision(ctx, headers.from.normalized)));
    },
    ingest: (message) => {
      pending.add(message.id);
      writes.push(() => {
        if (message.sent && message.from) { rememberOwnerAddress(ctx, message.from.address); owner.add(message.from.normalized.toLowerCase()); }
        const outcome = ingestMail(ctx, source, message, owner);
        for (const person of outcome.persons) persons.add(person);
        if (outcome.interactionId && outcome.outcome === 'kept') {
          for (const org of applyRulesToInteraction(ctx, outcome.interactionId)) organizations.add(org);
          if (outcome.extract && enqueueExtraction(ctx, outcome.interactionId, source, message.digest, message.receivedAt)) extracted++;
        }
        ctx.mailIndex.record(account, message.id, message.threadId, outcome.outcome, { receivedAt: message.receivedAt, digest: message.digest });
      });
    },
    // Older mail, from its headers alone: people and timelines, never extraction.
    ingestHeaders: (message) => {
      pending.add(message.id);
      writes.push(() => {
        if (message.sent && message.from) { rememberOwnerAddress(ctx, message.from.address); owner.add(message.from.normalized.toLowerCase()); }
        const outcome = ingestMail(ctx, source, message, owner, { older: true });
        for (const person of outcome.persons) persons.add(person);
        if (outcome.interactionId && outcome.outcome === 'kept') for (const org of applyRulesToInteraction(ctx, outcome.interactionId)) organizations.add(org);
        ctx.mailIndex.record(account, message.id, message.threadId, outcome.outcome, { receivedAt: message.receivedAt, digest: message.digest });
      });
    },
    skip: (id, threadId, headersOnly) => { pending.add(id); writes.push(() => ctx.mailIndex.record(account, id, threadId, 'skipped', headersOnly ? { digest: HEADERS_ONLY } : {})); },
    removed: (id) => writes.push(() => {
      for (const person of markUnavailable(ctx, source, id)) persons.add(person);
      ctx.mailIndex.record(account, id, id, 'removed');
    }),
  });
  return ctx.db.tx(() => {
    for (const write of writes) write();
    if (result.checkpoint.emailAddress) rememberOwnerAddress(ctx, result.checkpoint.emailAddress);
    ctx.accounts.commit(account, 'mail', result.checkpoint, result.checkpoint.backfill.complete ? 'ready' : 'importing', result.checkpoint.emailAddress);
    for (const person of persons) refreshPerson(ctx, person);
    for (const org of organizations) refreshOrganization(ctx, org);
    scheduleUpcomingBriefings(ctx, scope);
    scheduleKeyProfiles(ctx, scope);
    touch(ctx, source);
    const parts = [result.lane === 'profile' ? 'Found the mailbox position' : result.lane === 'older' ? `Read ${result.read} older message${result.read === 1 ? '' : 's'} by their headers` : `Read ${result.read} message${result.read === 1 ? '' : 's'}`, result.skipped ? `left out ${result.skipped}` : '', result.removed ? `${result.removed} no longer available` : '', result.unreadable ? `set aside ${result.unreadable} Ri couldn't read` : '', extracted ? `${extracted} queued for extraction` : ''].filter(Boolean);
    return { more: result.more, summary: parts.join(', ') };
  });
}

const calendarMapSchema = z.record(z.string(), z.unknown());
async function calendarStep(ctx: Ctx, invocation: AppInvocation, account: string, accounts: Access['accounts'], scope: AccessScope) {
  const setup = ensureAccountSetup(ctx, account, 'calendar');
  const source = accountSource(account);
  const map: Record<string, CalendarCheckpoint> = calendarMapSchema.safeParse(setup.checkpoint).success && setup.checkpoint ? { ...(setup.checkpoint as Record<string, CalendarCheckpoint>) } : {};
  const calendars = setup.calendars.length ? setup.calendars : ['primary'];
  for (const id of Object.keys(map)) if (!calendars.includes(id)) delete map[id];
  // Rotate: an unfinished calendar first, then the one updated longest ago.
  const calendarId = [...calendars].sort((a, b) => {
    const left = map[a], right = map[b];
    const rank = (checkpoint?: CalendarCheckpoint) => (!checkpoint ? 0 : checkpoint.pageToken || !checkpoint.completedAt ? 1 : 2);
    return rank(left) - rank(right) || (left?.lastSuccessAt ?? '').localeCompare(right?.lastSuccessAt ?? '');
  })[0];
  const persons = new Set<string>();
  const checkpoint = map[calendarId] ?? newCalendarCheckpoint(calendarId, setup.historyDays, CALENDAR_FUTURE_DAYS, ctx.now());
  const writes: (() => void)[] = [];
  const result = await calendarSyncStep({
    invocation, account, binding: binding(accounts, account, 'calendar'), checkpoint, now: () => ctx.now(), older: olderHistory(ctx, account, 'calendar'),
    ingest: (event) => { writes.push(() => { for (const person of ingestEvent(ctx, source, calendarId, event, checkpoint.timeZone).persons) persons.add(person); }); },
  });
  return ctx.db.tx(() => {
    for (const write of writes) write();
    map[calendarId] = result.checkpoint;
    const complete = calendars.every((id) => map[id]?.completedAt && !map[id]?.pageToken);
    ctx.accounts.commit(account, 'calendar', map, complete ? 'ready' : 'importing');
    for (const person of persons) refreshPerson(ctx, person);
    scheduleUpcomingBriefings(ctx, scope);
    scheduleKeyProfiles(ctx, scope);
    touch(ctx, source);
    return { more: result.more || !complete, summary: `Checked ${result.events} calendar event${result.events === 1 ? '' : 's'}${result.cancelled ? `, ${result.cancelled} canceled` : ''}` };
  });
}
