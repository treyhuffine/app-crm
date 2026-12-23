import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Ctx } from '../src/crm/domain/context.js';
import { ensureDerived } from '../src/crm/domain/reindex.js';
import { parseAddressList, unquoteName } from '../src/lib/sources.js';
import { advance, call, chat, createScope, fixture, job, owner, setup, teardown } from './helpers.js';
import { fakeHost, mail, OWNER, OWNER_WORK, type FakeAccount } from './fakes.js';

let ctx: Ctx | null = null;
beforeEach(async () => { ctx = await setup(); });
afterEach(() => { teardown(ctx); ctx = null; });

type Row = { id: string; name: string; emailDomain: string | null; lastContact: { at: string; kind: string; title: string | null } | null; contact: { emails: number; meetings: number; since: string | null } };
const list = async (input: Record<string, unknown> = {}, caller = owner()): Promise<Row[]> => (await call('list_people', { limit: 100, ...input }, caller)).items;
const names = (rows: Row[]) => rows.map((row) => row.name);
async function drain(caller: Parameters<typeof call>[2], max = 40) {
  for (let index = 0; index < max; index++) if (!(await call('run_background_step', {}, caller)).ran) return;
}
const event = (id: string, start: string, attendees: { email: string; displayName?: string }[], response?: string) => ({
  id, summary: `Event ${id}`, start, end: new Date(Date.parse(start) + 36e5).toISOString(),
  attendees: [{ email: OWNER, self: true, responseStatus: response ?? 'accepted' }, ...attendees],
});
/** Two mailboxes that both hold one message, a one-sided sender, and a person met but never written to. */
function world(): Record<string, FakeAccount> {
  return {
    personal: {
      email: OWNER,
      mail: [
        mail('a1', { from: OWNER, to: [`"'Carrington Junior'" <cj@studio-nine.example>`], subject: 'Plans', body: 'Shall we meet?', sent: true, date: '2026-09-01T15:00:00.000Z', messageId: '<a1@x>', threadId: 'ta' }),
        mail('a2', { from: `'Carrington Junior' <cj@studio-nine.example>`, to: [OWNER], subject: 'Re: Plans', body: 'Yes.', date: '2026-09-02T15:00:00.000Z', messageId: '<a2@x>', inReplyTo: '<a1@x>', threadId: 'ta' }),
        mail('b1', { from: OWNER, to: ['Busy Sender <busy@gmail.com>'], subject: 'Hi', body: 'Hello', sent: true, date: '2026-09-03T15:00:00.000Z', messageId: '<b1@x>', threadId: 'tb' }),
        ...Array.from({ length: 9 }, (_, index) => mail(`b-in-${index}`, { from: 'Busy Sender <busy@gmail.com>', to: [OWNER], subject: 'More', body: 'And another', date: `2026-09-1${index}T15:00:00.000Z`, messageId: `<bin${index}@x>`, threadId: 'tb' })),
      ],
      events: [
        event('past', '2026-10-01T15:00:00.000Z', [{ email: 'lee@orchard.example', displayName: "'Lee Park'" }]),
        event('declined', '2026-10-02T15:00:00.000Z', [{ email: 'lee@orchard.example', displayName: 'Lee Park' }], 'declined'),
        event('soon', '2026-10-15T16:00:00.000Z', [{ email: 'lee@orchard.example', displayName: 'Lee Park' }]),
      ],
    },
    work: {
      email: OWNER_WORK,
      mail: [
        // The reply also reached the work address: one message, two mailboxes.
        mail('w-a2', { from: `'Carrington Junior' <cj@studio-nine.example>`, to: [OWNER_WORK], subject: 'Re: Plans', body: 'Yes.', date: '2026-09-02T15:00:00.000Z', messageId: '<a2@x>', inReplyTo: '<a1@x>', threadId: 'wa' }),
        mail('w-a3', { from: OWNER_WORK, to: ['Carrington Junior <cj@studio-nine.example>'], subject: 'Contract', body: 'Attached.', sent: true, date: '2026-09-20T15:00:00.000Z', messageId: '<a3@x>', threadId: 'wb' }),
      ],
    },
  };
}
const GRANTS = [{ account: 'personal' }, { account: 'personal', binding: 'calendar' as const }, { account: 'work' }];

describe('names without the quotation marks a mail program adds', () => {
  it.each([
    ["'Carrington Junior'", 'Carrington Junior'], ['"\'Maya Chen\'"', 'Maya Chen'], ['\u201cPriya Shah\u201d', 'Priya Shah'], ["''Carrington Junior'", 'Carrington Junior'], ["'Maya Chen", 'Maya Chen'],
    ["O'Brien", "O'Brien"], ["'t Hooft", "'t Hooft"], ['Robert "Bob" Smith', 'Robert "Bob" Smith'], ['"Bob" Smith "Jr"', '"Bob" Smith "Jr"'], ["Chris'", "Chris'"], ["D'Angelo O'Neil", "D'Angelo O'Neil"], ['Maya Chen', 'Maya Chen'], [`'"Bob" Smith'`, '"Bob" Smith'], ["''", ''], ['', ''],
  ])('%s becomes %s', (input, expected) => expect(unquoteName(input)).toBe(expected));

  it('reads address lists the same way, and a name that only repeats the address is no name', () => {
    expect(parseAddressList(`"'Maya Chen'" <maya@x.example>, 'lee@x.example' <Lee@x.example>, O'Brien <ob@x.example>`).map((item) => item.name)).toEqual(['Maya Chen', null, "O'Brien"]);
  });

  it('cleans names saved before this once, and leaves a name the person typed alone', async () => {
    await drain(job(GRANTS, fakeHost(world()).capability));
    const [cj] = (await list()).filter((row) => row.name === 'Carrington Junior');
    const typed = (await call('save_person', { name: "'Quoted on purpose'" }, owner())).record;
    ctx!.db.run("UPDATE identity_observations SET observed_name = '''Carrington Junior''' WHERE observed_name = 'Carrington Junior'");
    ctx!.db.run("UPDATE persons SET display_name = '''Carrington Junior''', sort_name = '''carrington junior''', emails = 0, contact_score = 0 WHERE id = ?", cj!.id);
    ctx!.settings.set('derived_version', 0);
    expect(ensureDerived(ctx!)).toBeGreaterThan(0);
    const after = (await list()).find((row) => row.id === cj!.id)!;
    expect(after.name).toBe('Carrington Junior');
    expect(after.contact).toEqual(cj!.contact);
    expect(names(await list({ filters: { text: 'Carrington' } }))).toEqual(['Carrington Junior']);
    expect((await list()).find((row) => row.id === typed.id)!.name).toBe("'Quoted on purpose'");
    expect(ensureDerived(ctx!)).toBe(0);
  });
});

describe('how often you are in touch', () => {
  it('counts a message or meeting once across accounts, says when and about what, and shows the address where no company is known', async () => {
    await drain(job(GRANTS, fakeHost(world()).capability));
    const rows = await list();
    const cj = rows.find((row) => row.name === 'Carrington Junior')!, busy = rows.find((row) => row.name === 'Busy Sender')!, lee = rows.find((row) => row.name === 'Lee Park')!;
    expect(cj.contact).toEqual({ emails: 3, meetings: 0, since: '2026-09-01T15:00:00.000Z' });
    expect(cj.lastContact).toEqual({ at: '2026-09-20T15:00:00.000Z', kind: 'email', title: 'Contract' });
    expect(cj.emailDomain).toBe('studio-nine.example');
    expect(busy.contact.emails).toBe(10);
    expect(busy.emailDomain).toBeNull();
    // Neither a declined meeting nor one that hasn't started.
    expect(lee.contact).toEqual({ emails: 0, meetings: 1, since: '2026-10-01T15:00:00.000Z' });
    expect(lee.lastContact).toEqual({ at: '2026-10-01T15:00:00.000Z', kind: 'meeting', title: 'Event past' });
  });

  it('opens on the latest contact, and sorts by how often or by name on request', async () => {
    await call('save_person', { name: 'Never Written' }, owner());
    await drain(job(GRANTS, fakeHost(world()).capability));
    expect(names(await list())).toEqual(['Lee Park', 'Carrington Junior', 'Busy Sender', 'Never Written']);
    // Nine unanswered emails don't outrank a conversation: three count for each one sent.
    const most = names(await list({ sort: { key: 'most_contact', direction: 'desc' } }));
    expect(most.slice(-2)).toEqual(['Lee Park', 'Never Written']);
    expect(ctx!.db.all<{ display_name: string; contact_score: number }>('SELECT display_name, contact_score FROM persons WHERE display_name IN (?, ?) ORDER BY display_name', 'Busy Sender', 'Carrington Junior')).toEqual([{ display_name: 'Busy Sender', contact_score: 4 }, { display_name: 'Carrington Junior', contact_score: 3 }]);
    // Nobody to sort by comes last both ways round.
    expect(names(await list({ sort: { key: 'last_contact', direction: 'asc' } })).at(-1)).toBe('Never Written');
    expect(names(await list({ sort: { key: 'name', direction: 'asc' } }))).toEqual(['Busy Sender', 'Carrington Junior', 'Lee Park', 'Never Written']);
  });

  it('shows and sorts an assistant by the accounts it was given only', async () => {
    await drain(job(GRANTS, fakeHost(world()).capability));
    const scope = await createScope({ actorId: 'chat:c1', sources: ['account:work'], operations: ['read'] }, owner());
    const rows = await list({}, chat('c1', scope.scopeRef));
    expect(names(rows)).toEqual(['Carrington Junior']);
    expect(rows[0]!.contact).toEqual({ emails: 2, meetings: 0, since: '2026-09-02T15:00:00.000Z' });
    const personal = await createScope({ actorId: 'chat:c2', sources: ['account:personal'], operations: ['read'] }, owner());
    const seen = (await list({ sort: { key: 'last_contact', direction: 'desc' } }, chat('c2', personal.scopeRef)));
    // The newest message sits in the work account, so neither its date nor its subject shows here.
    expect(seen.find((row) => row.name === 'Carrington Junior')!.lastContact).toEqual({ at: '2026-09-02T15:00:00.000Z', kind: 'email', title: 'Re: Plans' });
    expect(names(seen)).toEqual(['Lee Park', 'Busy Sender', 'Carrington Junior']);
  });

  it('counts a meeting once it starts, though nothing new arrives', async () => {
    const scheduled = job(GRANTS, fakeHost(world()).capability);
    await drain(scheduled);
    advance(3 * 36e5);
    await call('run_background_step', {}, scheduled);
    const lee = (await list()).find((row) => row.name === 'Lee Park')!;
    expect(lee.contact.meetings).toBe(2);
    expect(lee.lastContact!.title).toBe('Event soon');
  });

  it('names the people known at a company', async () => {
    await drain(job(GRANTS, fakeHost(world()).capability));
    const organization = (await call('save_organization', { name: 'Studio Nine', website: 'studio-nine.example' }, owner())).record;
    const cj = (await list()).find((row) => row.name === 'Carrington Junior')!;
    await call('save_affiliation', { personId: cj.id, organizationId: organization.id, role: 'Founder' }, owner());
    const [row] = (await call('list_organizations', { limit: 10 }, owner())).items;
    expect(row.people).toEqual([{ id: cj.id, name: 'Carrington Junior' }]);
  });
});

describe('checking now, and how far the import has got', () => {
  it('reads what is new in every account that is not paused, and says when an update is already running', async () => {
    const accounts = world();
    const host = fakeHost(accounts);
    await drain(job(GRANTS, host.capability));
    const me = owner(['personal', 'work'], host.capability);
    accounts.personal!.mail.push(mail('new', { from: OWNER, to: ['New Friend <new@friend.example>'], subject: 'Hello', body: 'Nice to meet you', sent: true, date: '2026-10-15T14:59:00.000Z', messageId: '<new@x>', threadId: 'tn' }));
    accounts.personal!.history = [{ added: ['new'] }];
    expect(await call('check_now', {}, me)).toEqual({ checked: 4, accounts: 4, busy: false, failed: 0 });
    expect(names(await list())[0]).toBe('New Friend');
    await call('pause_source', { sourceAccount: 'work', paused: true }, me);
    expect(await call('check_now', {}, me)).toMatchObject({ accounts: 2 });
    ctx!.db.run("UPDATE app_jobs SET state = 'running', updated_at = ? WHERE kind = 'mail' AND source_key = 'account:personal'", ctx!.now().toISOString());
    expect(await call('check_now', {}, me)).toMatchObject({ busy: true, checked: 0 });
  });

  it('tries an account that stopped, and says it could not be read', async () => {
    const accounts = world(), revoked = new Set(['work']);
    await drain(job(GRANTS, fakeHost(accounts, { revoked }).capability));
    const me = { ...owner(['personal'], fakeHost(accounts, { revoked }).capability), accounts: [{ account: 'personal', binding: 'mail' as const }, { account: 'work', binding: 'mail' as const }] };
    expect(await call('check_now', {}, me)).toEqual({ checked: 1, accounts: 2, busy: false, failed: 1 });
    const again = { ...me, capability: fakeHost(accounts).capability };
    expect(await call('check_now', {}, again)).toMatchObject({ checked: 2, failed: 0 });
  });

  it('says the history is still coming in until every account is done, and only to the owner', async () => {
    const host = fakeHost(world(), { pageSize: 3 });
    const scheduled = job(GRANTS, host.capability), me = { ...owner([], host.capability), accounts: scheduled.accounts };
    const importing = async (caller = me) => (await call('open_view', { path: '/people', query: {} }, caller)).data.importing;
    expect(await importing()).toMatchObject({ total: 3, finished: 0, mailLeft: 2, calendarLeft: 1, mailBackTo: null });
    await call('run_background_step', {}, scheduled);
    expect((await importing())!.finished).toBeLessThan(3);
    for (let index = 0; index < 12; index++) await drain(scheduled);
    expect(await importing()).toBeNull();
  });

  it('answers the fictional preview without touching an account, and never says it is importing', async () => {
    const opened = await call('open_view', { path: '/people', query: {} }, fixture());
    expect(opened.data.importing).toBeNull();
    expect(await call('check_now', {}, fixture())).toMatchObject({ busy: false, failed: 0 });
    expect((await call('list_sources', {}, fixture())).accounts.every((item: { status: string }) => item.status !== 'reconnect')).toBe(true);
  });

  it('keeps how the owner sorted each list', async () => {
    await call('save_navigation', { peopleSort: { key: 'name', direction: 'asc' } }, owner());
    await call('save_navigation', { companies: 'shown' }, owner());
    const { navigation } = (await call('open_view', { path: '/people', query: {} }, owner())).data;
    expect(navigation).toMatchObject({ peopleSort: { key: 'name', direction: 'asc' }, companies: 'shown' });
  });
});
