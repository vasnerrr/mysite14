import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { openDatabase, seedDemo, weekOf } from '../db.mjs';
import { createCrm } from '../crm.mjs';

const monday = Date.parse('2026-11-30T10:00:00Z');
const password = 'SientDemo!2026';
const clientInput = (name, contact) => ({ name, contact, channel: 'telegram', title: 'Сайт ' + name, notes: 'Каталог', next_contact: '2026-12-07' });
const expectStatus = (status, fn) => assert.throws(fn, { status });

function fixture(t) {
  const db = openDatabase({ filename: ':memory:' });
  seedDemo(db, monday);
  let now = monday;
  const crm = createCrm(db, () => now);
  const account = name => crm.login({ login: name, password }).user;
  const [leader, other, anna, ilya] = ['founder', 'founder2', 'anna', 'ilya'].map(account);
  t.after(() => db.close());
  return { crm, leader, other, anna, ilya, advance: time => { now = Date.parse(time); } };
}

test('weekly rates carry forward and transferred deals survive return, reassignment and later week changes', t => {
  const { crm, leader, other, anna, ilya, advance } = fixture(t);
  assert.equal(weekOf(Date.parse('2026-12-06T21:00:00Z')), '2026-12-07');
  advance('2026-12-07T10:00:00Z');
  const contact = crm.addClient(anna, clientInput('Тест', '@grow_test'));
  const id = contact.deals[0].id;
  const first = crm.changeDeal(anna, id, { status: 'handoff', note: 'Согласны на демо' });
  assert.equal(first.deals[0].rate_bp, 1000);
  assert.equal(first.deals[0].rate_week, '2026-12-07');
  crm.setRate(leader, anna.id, { rate: '17.5' });
  crm.changeDeal(other, id, { status: 'returned', note: 'Уточните срок' });
  crm.reassign(leader, contact.id, { owner_id: ilya.id });
  expectStatus(404, () => crm.details(anna, contact.id));
  const again = crm.changeDeal(ilya, id, { status: 'handoff', note: 'Уточнили срок' });
  assert.equal(again.deals[0].rate_bp, undefined);
  const accepted = crm.changeDeal(leader, id, { status: 'accepted' });
  assert.equal(accepted.deals[0].manager_id, anna.id);
  assert.equal(accepted.deals[0].rate_bp, 1000);
  assert.equal(accepted.deals[0].leader_id, leader.id);
  assert.equal(crm.changeDeal(other, id, { status: 'accepted' }).deals[0].leader_id, leader.id);

  crm.changeDeal(other, id, { status: 'working' });
  crm.changeDeal(other, id, { status: 'won', price: '100000.50' });
  crm.confirmPayment(other, id, {});
  assert.equal(crm.finance(anna).deals.find(row => row.id === id).commission_cents, 1000005);
  assert.ok(!crm.finance(ilya).deals.some(row => row.id === id));

  const repeat = crm.addDeal(ilya, contact.id, { title: 'Повторный заказ' });
  advance('2026-12-14T10:00:00Z');
  const repeatId = repeat.deals[0].id;
  crm.changeDeal(ilya, repeatId, { status: 'handoff', note: 'Другой сайт, тот же клиент' });
  const result = crm.details(leader, contact.id).deals;
  assert.equal(result[0].manager_id, ilya.id);
  assert.equal(result[0].rate_week, '2026-12-14');
  assert.equal(result[0].rate_bp, 1200);
  assert.equal(result[1].rate_bp, 1000);

  const fresh = crm.addClient(anna, clientInput('Новая сделка', 'https://t.me/newest_test'));
  crm.reassign(leader, fresh.id, { owner_id: ilya.id });
  const freshHandoff = crm.changeDeal(ilya, fresh.deals[0].id, { status: 'handoff', note: 'Хочет сайт' });
  assert.equal(freshHandoff.deals[0].rate_bp, 1200);
  expectStatus(409, () => crm.addClient(anna, clientInput('Дубль', '@newest_test')));
});

test('payment adjustments, payout ownership and reservation preserve the transfer history', t => {
  const { crm, leader, other, anna } = fixture(t);
  const contact = crm.addClient(anna, clientInput('Магазин', '@shop_payment_test'));
  const id = contact.deals[0].id;
  crm.changeDeal(anna, id, { status: 'handoff', note: 'Согласовали сделку' });
  crm.changeDeal(leader, id, { status: 'accepted' });
  crm.changeDeal(leader, id, { status: 'won', price: '20000.00' });
  assert.equal(crm.finance(anna).deals.find(row => row.id === id), undefined);
  expectStatus(403, () => crm.confirmPayment(anna, id, {}));
  crm.confirmPayment(leader, id, { date: '2026-11-30' });
  expectStatus(409, () => crm.confirmPayment(other, id, {}));
  crm.correctPayment(leader, id, { amount: '15000', note: 'Частичный возврат' });
  const findDeal = () => crm.finance(leader).deals.find(row => row.id === id);
  assert.equal(findDeal().available_cents, 150000);
  const payout = crm.startPayout(leader, { manager_id: anna.id });
  assert.equal(findDeal().available_cents, 0);
  expectStatus(409, () => crm.startPayout(other, { manager_id: anna.id }));
  expectStatus(403, () => crm.finishPayout(other, payout.id, { action: 'paid' }));
  expectStatus(409, () => crm.correctPayment(leader, id, { amount: '10000', note: 'Ещё возврат' }));
  crm.finishPayout(leader, payout.id, { action: 'cancelled', note: 'Уточнить сумму' });
  assert.equal(findDeal().available_cents, 150000);
  const final = crm.startPayout(other, { manager_id: anna.id });
  crm.finishPayout(other, final.id, { action: 'paid', note: 'Перевод выполнен' });
  expectStatus(409, () => crm.finishPayout(other, final.id, { action: 'paid' }));
  crm.correctPayment(leader, id, { amount: '10000', note: 'Ещё возврат' });
  assert.equal(findDeal().transferred_cents, 150000);
  assert.equal(findDeal().adjustment_cents, -50000);
  assert.equal(findDeal().available_cents, 0);
  assert.ok(crm.details(leader, contact.id).history.some(row => row.type === 'payout_paid'));
  assert.ok(crm.notifications(anna).some(row => row.text.includes('Проведена выплата')));
  expectStatus(409, () => crm.startPayout(leader, { manager_id: anna.id }));
});

test('follow-ups, archive, invitation, session revocation and team reports', t => {
  const { crm, leader, anna } = fixture(t);
  const contact = crm.addClient(anna, clientInput('Ресторан', '@restaurant_report_test'));
  const id = contact.deals[0].id;
  crm.changeDeal(anna, id, { status: 'talking' });
  crm.changeDeal(anna, id, { status: 'no_reply' });
  assert.ok(crm.overview(anna, {}).follow_ups.some(row => row.id === contact.id));
  crm.archive(anna, contact.id, true);
  assert.ok(!crm.overview(anna, {}).follow_ups.some(row => row.id === contact.id));
  crm.archive(anna, contact.id, false);
  crm.changeDeal(anna, id, { status: 'rejected', reason: 'Дорого' });
  assert.ok(crm.overview(leader, {}).reasons.some(row => row.reason === 'Дорого'));
  assert.ok(crm.overview(leader, { manager: anna.id }).managers.every(person => person.id === anna.id));
  assert.equal(crm.overview(anna, { manager: '2' }).managers, undefined);
  const made = crm.addManager(leader, { name: 'Стас', login: 'stas.test', rate: '9.25' });
  const session = crm.login({ login: made.login, password: made.password });
  assert.equal(session.user.must_change, true);
  crm.changePassword(session.user, { current: made.password, password: 'NewCRMtest!24' }, session.token);
  assert.equal(crm.userForToken(session.token).must_change, false);
  crm.changeManager(leader, made.id, { action: 'deactivate' });
  assert.equal(crm.userForToken(session.token), null);
  expectStatus(401, () => crm.login({ login: made.login, password: 'NewCRMtest!24' }));
});

test('status choices agree with permissions and payment state in the list and card', t => {
  const { crm, leader, other, anna } = fixture(t);
  const client = crm.addClient(anna, clientInput('Статусы', '@status_transitions_test'));
  const id = client.deals[0].id;
  const row = user => crm.listClients(user).find(item => item.id === client.id);
  assert.deepEqual(row(anna).next_statuses, ['talking', 'no_reply', 'rejected', 'handoff']);
  crm.changeDeal(anna, id, { status: 'handoff', from_status: 'sent', note: 'Готовы обсудить сайт' });
  assert.deepEqual(row(anna).next_statuses, []);
  const stages = ['sent', 'talking', 'no_reply', 'rejected', 'handoff', 'returned', 'accepted', 'working', 'won', 'cancelled'];
  assert.deepEqual(row(leader).next_statuses, stages.filter(stage => stage !== 'handoff'));
  expectStatus(403, () => crm.changeDeal(anna, id, { status: 'accepted', from_status: 'handoff' }));
  crm.changeDeal(leader, id, { status: 'accepted', from_status: 'handoff' });
  expectStatus(409, () => crm.changeDeal(other, id, { status: 'accepted', from_status: 'handoff' }));
  crm.changeDeal(leader, id, { status: 'won', price: '50000' });
  assert.deepEqual(crm.details(leader, client.id).deals[0].next_statuses, stages.filter(stage => stage !== 'won'));
  const restored = crm.changeDeal(leader, id, { status: 'working', from_status: 'won' }).deals[0];
  assert.equal(restored.price_cents, null);
  assert.equal(restored.rate_bp, 1000);
  crm.changeDeal(leader, id, { status: 'won', price: '60000' });
  crm.confirmPayment(leader, id, {});
  assert.deepEqual(row(leader).next_statuses, []);
  expectStatus(409, () => crm.changeDeal(leader, id, { status: 'working', from_status: 'won' }));
});

test('unpaid rejected, cancelled and archived deals reopen without changing their original rate', t => {
  const { crm, leader, other, anna, advance } = fixture(t);
  const client = crm.addClient(anna, clientInput('Статус из архива', '@archived_status_test'));
  const id = client.deals[0].id;
  crm.changeDeal(anna, id, { status: 'rejected', reason: 'Отложили' });
  const archived = crm.archive(anna, client.id, true);
  assert.ok(archived.deals[0].next_statuses.includes('talking'));
  const reopened = crm.changeDeal(anna, id, { status: 'talking', from_status: 'rejected' });
  assert.equal(reopened.archived, 0);
  assert.equal(reopened.deals[0].close_reason, null);

  const direct = crm.changeDeal(leader, id, { status: 'working', from_status: 'talking' });
  assert.equal(direct.deals[0].leader_id, leader.id);
  assert.equal(direct.deals[0].rate_bp, 1000);
  assert.equal(direct.deals[0].rate_week, '2026-11-30');
  assert.ok(direct.history.some(entry => entry.type === 'handoff'));
  const cancelled = crm.changeDeal(leader, id, { status: 'cancelled', reason: 'Отложили' });
  assert.ok(cancelled.deals[0].next_statuses.includes('won'));
  expectStatus(403, () => crm.changeDeal(anna, id, { status: 'talking' }));
  crm.archive(leader, client.id, true);

  advance('2026-12-07T10:00:00Z');
  crm.setRate(other, anna.id, { rate: '20' });
  const won = crm.changeDeal(other, id, { status: 'won', from_status: 'cancelled', price: '35000' });
  assert.equal(won.archived, 0);
  assert.equal(won.deals[0].rate_bp, 1000);
  assert.equal(won.deals[0].rate_week, '2026-11-30');
  assert.equal(won.deals[0].price_cents, 3500000);
  crm.confirmPayment(leader, id, {});
  crm.correctPayment(leader, id, { amount: '0', note: 'Полный возврат' });
  expectStatus(409, () => crm.changeDeal(leader, id, { status: 'talking' }));
});

test('personal message drafts can only be read, changed or deleted by their manager', t => {
  const { crm, leader, anna, ilya } = fixture(t);
  const input = { title: 'Заготовка ответа', body: 'Здравствуйте!\n\nМогу предложить два варианта.' };
  assert.deepEqual(crm.listTemplates(anna), []);
  expectStatus(400, () => crm.addTemplate(anna, { ...input, body: '  ' }));
  const { id } = crm.addTemplate(anna, input);
  const draft = crm.listTemplates(anna)[0];
  assert.equal(draft.title, input.title);
  assert.equal(draft.body, input.body);
  assert.deepEqual(crm.listTemplates(ilya), []);
  expectStatus(403, () => crm.listTemplates(leader));
  expectStatus(404, () => crm.updateTemplate(ilya, id, { ...input, title: 'Изменение' }));
  expectStatus(404, () => crm.deleteTemplate(ilya, id));
  crm.updateTemplate(anna, id, { ...input, title: 'После демо' });
  assert.equal(crm.listTemplates(anna)[0].title, 'После демо');
  crm.deleteTemplate(anna, id);
  assert.deepEqual(crm.listTemplates(anna), []);
});

test('HTTP entry points protect the team and other manager data', async () => {
  const db = openDatabase({ filename: ':memory:' });
  const server = createApp({ db, demo: true, clock: () => monday });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, { session, input, origin } = {}) => fetch(base + path, {
    method: input ? 'POST' : 'GET',
    headers: { ...(session ? { Cookie: session } : {}), ...(input ? { 'Content-Type': 'application/json' } : {}),
      ...(origin ? { Origin: origin } : {}) },
    body: input ? JSON.stringify(input) : undefined,
  });
  try {
    const html = await request('/');
    assert.equal(html.status, 200);
    assert.match(await html.text(), /SIENT CRM/);
    assert.equal((await request('/app.js')).status, 200);
    assert.equal((await request('/api/clients')).status, 401);
    assert.equal((await request('/api/login', { origin: 'https://unrelated.example', input: { login: 'anna', password } })).status, 403);
    const login = await request('/api/login', { input: { login: 'anna', password } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    const session = cookie.split(';', 1)[0];
    const rows = await (await request('/api/clients', { session })).json();
    assert.ok(rows.length > 0);
    assert.ok(rows.every(row => row.owner_id === undefined && row.owner_name === undefined));
    const someoneElses = db.prepare("SELECT c.id FROM clients c JOIN users u ON u.id = c.owner_id WHERE u.login = 'ilya'").get().id;
    assert.equal((await request('/api/clients/' + someoneElses, { session })).status, 404);
    assert.equal((await request('/api/team', { session })).status, 403);
    assert.equal((await request('/api/payouts', { session, input: { manager_id: 4 } })).status, 403);
    const own = await (await request('/api/overview?manager=4', { session })).json();
    assert.equal(own.managers, undefined);
    assert.equal(own.rate.rate_bp, 1000);
    const boss = await request('/api/login', { input: { login: 'founder', password } });
    const bossSession = boss.headers.get('set-cookie').split(';', 1)[0];
    assert.equal((await request('/api/templates', { session: bossSession })).status, 403);
    const created = await request('/api/templates', { session, input: { title: 'Приветствие', body: 'Здравствуйте!' } });
    assert.equal(created.status, 201);
    const { id: draftId } = await created.json();
    const drafts = await (await request('/api/templates', { session })).json();
    assert.equal(drafts.find(row => row.id === draftId).body, 'Здравствуйте!');
    const edited = await request('/api/templates/' + draftId + '/edit', {
      session, input: { title: 'Продолжение', body: 'Возвращаюсь к вопросу.' },
    });
    assert.equal(edited.status, 200);
    assert.equal((await request('/api/templates/' + draftId + '/delete', { session, input: {} })).status, 200);
    const pending = rows.find(row => row.status === 'handoff');
    const change = (session, input) => request('/api/deals/' + pending.deal_id + '/status', { session, input });
    assert.equal((await change(session, { status: 'cancelled', reason: 'Отложили' })).status, 403);
    assert.equal((await change(bossSession, { status: 'cancelled', from_status: 'handoff', reason: 'Отложили' })).status, 200);
    const reopen = await change(bossSession, { status: 'working', from_status: 'cancelled' });
    assert.equal(reopen.status, 200);
    assert.equal((await reopen.json()).deals[0].status, 'working');
    assert.equal((await request('/api/logout', { session, input: {} })).status, 200);
    assert.equal((await request('/api/me', { session })).status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

