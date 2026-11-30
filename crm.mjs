import { randomBytes, createHash } from 'node:crypto';
import { inTransaction, insertUser, passwordHash, passwordMatches, today, weekOf } from './db.mjs';

export class CrmError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (status, message) => { throw new CrmError(status, message); };
const channels = ['telegram', 'whatsapp', 'max', 'other'];
const prospectStatuses = ['sent', 'talking', 'no_reply', 'rejected'];
const leaderWorkStatuses = ['accepted', 'working', 'won'];
const allStatuses = [...prospectStatuses, 'handoff', 'returned', ...leaderWorkStatuses, 'cancelled'];
const closedStatuses = ['rejected', 'won', 'cancelled'];
const archivableUnpaidStatuses = ['no_reply', 'rejected', 'cancelled'];
const reasons = ['Дорого', 'Отложили', 'Есть подрядчик', 'Не актуально', 'Другое'];
const sessionAge = 7 * 24 * 60 * 60 * 1000;
const hashToken = token => createHash('sha256').update(token).digest('hex');

function field(value, label, max, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
    fail(400, label + ' · укажите от ' + (required ? 1 : 0) + ' до ' + max + ' символов.');
  }
  return value.trim();
}

function date(value, required = false) {
  if (!value && !required) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, 'Укажите корректную дату.');
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) fail(400, 'Укажите корректную дату.');
  return value;
}

function decimal(value, label, maximum, minimum = 0) {
  const text = String(value ?? '').trim().replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) fail(400, label + ' · укажите число с точностью до двух знаков.');
  const scaled = Math.round(Number(text) * 100);
  if (scaled > maximum || scaled < minimum) fail(400, label + ' · значение вне допустимого диапазона.');
  return scaled;
}

function choices(value, list, label) {
  if (!list.includes(value)) fail(400, label);
  return value;
}

function contactKey(channel, value) {
  const normalized = value.normalize('NFKC').toLowerCase().trim();
  const waNumber = normalized.match(/^(?:https?:\/\/)?wa\.me\/(\d+)(?:[/?#]|$)/)?.[1];
  if (waNumber || /^\+?[\d\s().-]+$/.test(normalized)) {
    const digits = (waNumber || normalized).replace(/\D/g, '');
    if (digits.length < 5 || digits.length > 15) fail(400, 'Проверьте номер телефона.');
    return 'tel:' + digits.replace(/^8(?=\d{10}$)/, '7');
  }
  const telegram = normalized.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/@?([a-z\d_]+)(?:[/?#]|$)/)?.[1];
  if (telegram) return 'telegram:@' + telegram;
  if (/^@?[a-z\d_.-]+$/.test(normalized)) return channel + ':@' + normalized.replace(/^@/, '');
  return channel + ':' + normalized.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

function clientFields(input) {
  const name = field(input.name, 'Имя клиента', 120, true);
  const channel = choices(input.channel, channels, 'Выберите канал связи.');
  const contact = field(input.contact, 'Контакт', 300, true);
  return [name, channel, contact, contactKey(channel, contact),
    field(input.notes, 'Пожелания клиента', 5000), date(input.next_contact)];
}

function requireLeader(user) {
  if (user.role !== 'leader') fail(403, 'Доступно руководителям.');
}

function requireManager(user) {
  if (user.role !== 'manager') fail(403, 'Личные шаблоны доступны менеджерам.');
}

function templateFields(input) {
  return [field(input.title, 'Название черновика', 120, true), field(input.body, 'Текст сообщения', 4000, true)];
}

function commission(deal) {
  return Math.round((deal.paid_cents * (deal.rate_bp ?? 0)) / 10000);
}

function nextStatuses(role, status, paidAt) {
  if (paidAt !== null) return [];
  if (role === 'leader') return allStatuses.filter(stage => stage !== status);
  if (!prospectStatuses.includes(status) && status !== 'returned') return [];
  return [...prospectStatuses, 'handoff'].filter(stage => stage !== status);
}

export function createCrm(db, clock = Date.now) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const transaction = fn => inTransaction(db, fn);
  const publicUser = person => ({
    id: person.id, name: person.name, login: person.login, role: person.role, must_change: !!person.must_change,
  });

  function event(user, type, { client, deal, manager, note = '', leaderOnly = false } = {}) {
    run(`INSERT INTO events(client_id, deal_id, actor_id, manager_id, type, note, leader_only, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, client ?? null, deal ?? null, user.id, manager ?? null,
    type, note, Number(leaderOnly), clock());
  }

  function notify(userId, clientId, message) {
    if (!userId) return;
    run('INSERT INTO notifications(user_id, client_id, text, created_at) VALUES (?, ?, ?, ?)',
      userId, clientId, message, clock());
  }

  function activeManager(id) {
    const person = one("SELECT * FROM users WHERE id = ? AND role = 'manager' AND active = 1", id);
    if (!person) fail(400, 'Выберите активного менеджера.');
    return person;
  }

  function manager(id) {
    const person = one("SELECT * FROM users WHERE id = ? AND role = 'manager'", id);
    if (!person) fail(404, 'Менеджер не найден.');
    return person;
  }

  function rate(id, week = weekOf(clock())) {
    return one(`SELECT week, rate_bp FROM rates WHERE manager_id = ? AND week <= ?
      ORDER BY week DESC LIMIT 1`, id, week) ?? null;
  }

  function getClient(user, id) {
    const client = one(`SELECT c.*, u.name AS owner_name FROM clients c
      JOIN users u ON u.id = c.owner_id WHERE c.id = ?`, id);
    if (!client || (user.role === 'manager' && user.id !== client.owner_id)) fail(404, 'Клиент не найден.');
    return client;
  }

  function getDeal(user, id) {
    const deal = one('SELECT * FROM deals WHERE id = ?', id);
    if (!deal) fail(404, 'Заказ не найден.');
    const client = getClient(user, deal.client_id);
    return { deal, client };
  }

  function updateDeal(id, clientId, sql, ...args) {
    const now = clock();
    run('UPDATE deals SET ' + sql + ', updated_at = ? WHERE id = ?', ...args, now, id);
    run('UPDATE clients SET updated_at = ? WHERE id = ?', now, clientId);
  }

  function snapshot(user, deal, isCurrent) {
    const leader = user.role === 'leader';
    const canSeeAmounts = leader || deal.manager_id === user.id;
    const { manager_id, manager_name, leader_id, leader_name, rate_bp, rate_week, price_cents, paid_cents, paid_at, ...summary } = deal;
    return {
      ...summary, leader_name, next_statuses: isCurrent ? nextStatuses(user.role, deal.status, paid_at) : [],
      ...(leader ? { manager_id, manager_name, leader_id } : {}),
      ...(canSeeAmounts ? { rate_bp, rate_week, price_cents, paid_cents, paid_at, commission_cents: commission(deal) } : {}),
    };
  }

  function listClients(user) {
    const leader = user.role === 'leader';
    const rows = all(`SELECT c.id, c.name, c.channel, c.contact, c.next_contact, c.archived, c.updated_at,
        u.name AS owner_name, c.owner_id, d.id AS deal_id, d.title, d.status, d.transferred_at, d.paid_at, d.paid_cents,
        d.price_cents, d.manager_id,
        CASE WHEN d.status = 'handoff' THEN coalesce((SELECT max(e.created_at) FROM events e
          WHERE e.deal_id = d.id AND e.type IN ('handoff', 'handoff_again')), d.transferred_at) END AS queue_since
      FROM clients c JOIN users u ON u.id = c.owner_id
      JOIN deals d ON d.id = (SELECT id FROM deals WHERE client_id = c.id ORDER BY id DESC LIMIT 1)
      WHERE (? OR c.owner_id = ?)
      ORDER BY c.updated_at DESC, c.id DESC`, Number(leader), user.id);
    return rows.map(({ owner_name, owner_id, manager_id, paid_at, paid_cents, price_cents, ...row }) => ({
      ...row,
      next_statuses: nextStatuses(user.role, row.status, paid_at),
      ...(leader ? { owner_name, owner_id } : {}),
      ...(leader || manager_id === user.id ? { paid_at, paid_cents, price_cents } : {}),
    }));
  }

  function details(user, id) {
    const { contact_key, owner_id, owner_name, ...client } = getClient(user, id);
    const lead = user.role === 'leader';
    const deals = all(`SELECT d.*, m.name AS manager_name, l.name AS leader_name
      FROM deals d LEFT JOIN users m ON m.id = d.manager_id LEFT JOIN users l ON l.id = d.leader_id
      WHERE d.client_id = ? ORDER BY d.id DESC`, id);
    const history = all(`SELECT e.id, e.deal_id, e.type, e.note, e.created_at,
        CASE WHEN ? OR u.role = 'leader' OR u.id = ? THEN u.name ELSE 'Менеджер' END AS actor
      FROM events e JOIN users u ON u.id = e.actor_id
      WHERE e.client_id = ? AND (? OR e.leader_only = 0)
      ORDER BY e.id DESC`, Number(lead), user.id, id, Number(lead));
    return {
      ...client, ...(lead ? { owner_id, owner_name } : {}),
      deals: deals.map((deal, index) => snapshot(user, deal, index === 0)), history,
    };
  }

  function createDeal(user, client, title) {
    const now = clock();
    const id = run(`INSERT INTO deals (client_id, title, status, created_at, updated_at)
      VALUES (?, ?, 'sent', ?, ?)`, client.id, title, now, now).lastInsertRowid;
    event(user, 'sent', { client: client.id, deal: id, manager: client.owner_id });
    return id;
  }

  function checkDuplicate(key, id = 0) {
    if (one('SELECT 1 FROM clients WHERE contact_key = ? AND id <> ?', key, id)) {
      fail(409, 'Этот контакт уже есть в базе.');
    }
  }

  function addClient(user, input) {
    const fields = clientFields(input);
    const title = field(input.title, 'Название заказа', 140) || 'Сайт';
    return transaction(() => {
      const owner = user.role === 'leader' ? activeManager(Number(input.owner_id)).id : user.id;
      checkDuplicate(fields[3]);
      const now = clock();
      const id = run(`INSERT INTO clients (name, channel, contact, contact_key, notes, next_contact, owner_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...fields, owner, now, now).lastInsertRowid;
      createDeal(user, { id, owner_id: owner }, title);
      return details(user, id);
    });
  }

  function updateClient(user, id, input) {
    const fields = clientFields(input);
    return transaction(() => {
      getClient(user, id);
      checkDuplicate(fields[3], id);
      run(`UPDATE clients SET name = ?, channel = ?, contact = ?, contact_key = ?, notes = ?,
        next_contact = ?, updated_at = ? WHERE id = ?`, ...fields, clock(), id);
      event(user, 'client_edit', { client: id });
      return details(user, id);
    });
  }

  function reassign(user, id, input) {
    requireLeader(user);
    return transaction(() => {
      const client = getClient(user, id);
      const owner = activeManager(Number(input.owner_id));
      if (owner.id === client.owner_id) return details(user, id);
      run('UPDATE clients SET owner_id = ?, updated_at = ? WHERE id = ?', owner.id, clock(), id);
      event(user, 'reassign', { client: id, note: client.owner_name + ' → ' + owner.name, leaderOnly: true });
      notify(owner.id, id, 'Вам назначен клиент · ' + client.name);
      return details(user, id);
    });
  }

  function archive(user, id, archived) {
    return transaction(() => {
      getClient(user, id);
      const latest = one('SELECT status, paid_at FROM deals WHERE client_id = ? ORDER BY id DESC LIMIT 1', id);
      const unfinished = latest.status === 'won' ? !latest.paid_at :
        !archivableUnpaidStatuses.includes(latest.status);
      if (archived && unfinished) fail(409, 'В архив можно перенести закрытую карточку или клиента со статусом «Нет ответа».');
      run('UPDATE clients SET archived = ?, updated_at = ? WHERE id = ?', Number(archived), clock(), id);
      event(user, archived ? 'archive' : 'restore', { client: id });
      return details(user, id);
    });
  }

  function addDeal(user, id, input) {
    const title = field(input.title, 'Название заказа', 140, true);
    return transaction(() => {
      const client = getClient(user, id);
      const latest = one('SELECT status, paid_at FROM deals WHERE client_id = ? ORDER BY id DESC LIMIT 1', id);
      if (client.archived || !closedStatuses.includes(latest.status) || (latest.status === 'won' && !latest.paid_at)) {
        fail(409, 'Верните клиента из архива и завершите предыдущую сделку.');
      }
      createDeal(user, client, title);
      run('UPDATE clients SET updated_at = ? WHERE id = ?', clock(), id);
      return details(user, id);
    });
  }

  function changeDeal(user, id, input) {
    return transaction(() => {
      const { deal, client } = getDeal(user, id);
      const context = { client: client.id, deal: id, manager: deal.manager_id ?? client.owner_id };
      const status = choices(input.status, allStatuses, 'Выберите статус заказа.');
      if (input.from_status != null && input.from_status !== deal.status) fail(409, 'Статус уже изменился. Обновите карточку.');
      if (status === deal.status) return details(user, client.id);
      if (deal.paid_at !== null) fail(409, 'Оплата подтверждена. Статус заказа зафиксирован.');
      if (one('SELECT 1 FROM deals WHERE client_id = ? AND id > ? LIMIT 1', client.id, id)) {
        fail(409, 'Статус клиента меняется в текущем заказе.');
      }
      if (!nextStatuses(user.role, deal.status, deal.paid_at).includes(status)) requireLeader(user);

      const ownedByLeader = leaderWorkStatuses.includes(status);
      const firstTransfer = deal.transferred_at === null && (status === 'handoff' || ownedByLeader);
      const transferAt = firstTransfer ? clock() : deal.transferred_at;
      const transferWeek = firstTransfer ? weekOf(transferAt) : deal.rate_week;
      const transferRate = firstTransfer ? rate(client.owner_id, transferWeek)?.rate_bp : deal.rate_bp;
      if (firstTransfer && transferRate == null) fail(409, 'Руководителю нужно задать первую ставку этого менеджера.');

      const handoffNote = status === 'handoff' ? field(input.note, 'Комментарий при передаче', 2500, true) : deal.handoff_note;
      const returnNote = status === 'returned' ? field(input.note, 'Комментарий для менеджера', 2500, true) : '';
      const reason = status === 'rejected' || status === 'cancelled' ?
        choices(input.reason, reasons, 'Выберите причину закрытия.') : null;
      const price = status === 'won' ? decimal(input.price, 'Сумма заказа', 99999999900, 1) : null;
      const leaderId = ownedByLeader ? (status === 'accepted' ? user.id : deal.leader_id ?? user.id) :
        (reason ? deal.leader_id : null);

      updateDeal(id, client.id, `status = ?, leader_id = ?, handoff_note = ?, return_note = ?, close_reason = ?, price_cents = ?,
        manager_id = ?, transferred_at = ?, rate_week = ?, rate_bp = ?`,
      status, leaderId, handoffNote, returnNote, reason, price,
      firstTransfer ? client.owner_id : deal.manager_id, transferAt, transferWeek, transferRate);
      if (client.archived && !archivableUnpaidStatuses.includes(status)) {
        run('UPDATE clients SET archived = 0 WHERE id = ?', client.id);
        event(user, 'restore', context);
      }
      if (firstTransfer && ownedByLeader) event(user, 'handoff', { ...context, note: 'Руководитель взял клиента в работу' });
      const eventType = status === 'handoff' && !firstTransfer ? 'handoff_again' : status;
      const note = status === 'handoff' ? handoffNote : returnNote || reason || '';
      event(user, eventType, { ...context, note });

      if (status === 'handoff') {
        for (const recipient of all("SELECT id FROM users WHERE role = 'leader' AND active = 1")) {
          notify(recipient.id, client.id, 'Новый клиент на принятие · ' + client.name);
        }
      } else if (status === 'accepted' || (ownedByLeader && !deal.leader_id)) {
        notify(client.owner_id, client.id, 'Клиент принят руководством · ' + client.name);
      } else if (status === 'returned') {
        notify(client.owner_id, client.id, 'Карточка возвращена на уточнение · ' + client.name);
      }
      return details(user, client.id);
    });
  }

  function confirmPayment(user, id, input) {
    requireLeader(user);
    return transaction(() => {
      const { deal, client } = getDeal(user, id);
      if (deal.status !== 'won' || deal.paid_at) fail(409, 'Полную оплату можно подтвердить один раз для успешного заказа.');
      const paidOn = date(input.date) ?? today(clock());
      if (paidOn > today(clock())) fail(400, 'Укажите дату оплаты сегодня или раньше.');
      const paymentTime = new Date(paidOn + 'T00:00:00+03:00').valueOf();
      updateDeal(id, client.id, 'paid_cents = price_cents, paid_at = ?', paymentTime);
      event(user, 'payment', { client: client.id, deal: id, manager: deal.manager_id, note: paidOn });
      if (deal.rate_bp > 0) {
        const link = client.owner_id === deal.manager_id ? client.id : null;
        notify(deal.manager_id, link, 'Начислен процент · ' + client.name);
      }
      return details(user, client.id);
    });
  }

  function correctPayment(user, id, input) {
    requireLeader(user);
    const note = field(input.note, 'Причина корректировки', 2000, true);
    return transaction(() => {
      const { deal, client } = getDeal(user, id);
      if (!deal.paid_at) fail(409, 'Сначала подтвердите оплату.');
      const amount = decimal(input.amount, 'Оставшаяся оплата', deal.price_cents);
      if (amount === deal.paid_cents) fail(400, 'Укажите новую сумму оплаты.');
      if (one(`SELECT 1 FROM payout_items i JOIN payouts p ON p.id = i.payout_id
        WHERE i.deal_id = ? AND p.status = 'processing'`, id)) {
        fail(409, 'Сначала отмените или проведите выплату, которая сейчас в работе.');
      }
      updateDeal(id, client.id, 'paid_cents = ?', amount);
      const paid = (deal.paid_cents / 100).toFixed(2) + ' → ' + (amount / 100).toFixed(2) + ' ₽';
      event(user, 'payment_adjusted', { client: client.id, deal: id, manager: deal.manager_id, note: paid + ' · ' + note, leaderOnly: true });
      return details(user, client.id);
    });
  }

  function finance(user) {
    const leader = user.role === 'leader';
    const deals = all(`SELECT d.id, d.title, d.client_id, c.name AS client_name, c.owner_id,
        d.manager_id, u.name AS manager_name, d.rate_bp, d.rate_week, d.price_cents, d.paid_cents, d.paid_at,
        paid.amount_cents AS transferred_cents, paid.paid_at AS payout_date, paid.payout_id,
        reserved.payout_id AS processing_id
      FROM deals d JOIN users u ON u.id = d.manager_id JOIN clients c ON c.id = d.client_id
      LEFT JOIN (
        SELECT i.deal_id, i.amount_cents, p.paid_at, p.id AS payout_id
        FROM payout_items i JOIN payouts p ON p.id = i.payout_id WHERE p.status = 'paid'
      ) paid ON paid.deal_id = d.id
      LEFT JOIN (
        SELECT i.deal_id, p.id AS payout_id
        FROM payout_items i JOIN payouts p ON p.id = i.payout_id WHERE p.status = 'processing'
      ) reserved ON reserved.deal_id = d.id
      WHERE d.paid_at IS NOT NULL AND (? OR d.manager_id = ?)
      ORDER BY d.paid_at DESC, d.id DESC`, Number(leader), user.id).map(row => {
      const { owner_id, manager_id, manager_name, client_id, ...deal } = row;
      const earned = commission(row);
      return {
        ...deal, ...(leader ? { manager_id, manager_name } : {}),
        client_id: leader || owner_id === user.id ? client_id : null,
        commission_cents: earned,
        available_cents: row.payout_id || row.processing_id ? 0 : earned,
        adjustment_cents: row.payout_id ? earned - row.transferred_cents : 0,
      };
    });
    const payouts = all(`SELECT p.*, m.name AS manager_name, l.name AS leader_name
      FROM payouts p JOIN users m ON m.id = p.manager_id JOIN users l ON l.id = p.leader_id
      WHERE ? OR (p.manager_id = ? AND p.status <> 'cancelled') ORDER BY p.id DESC`, Number(leader), user.id)
      .map(row => {
        const { manager_id, manager_name, leader_id, leader_name, ...payout } = row;
        const items = all(`SELECT i.deal_id, i.amount_cents, d.title, c.name AS client_name
          FROM payout_items i JOIN deals d ON d.id = i.deal_id JOIN clients c ON c.id = d.client_id
          WHERE i.payout_id = ? ORDER BY d.id`, row.id);
        return { ...payout, items, ...(leader ? { manager_id, manager_name, leader_id, leader_name } : {}) };
      });
    const totals = {
      earned_cents: deals.reduce((sum, row) => sum + row.commission_cents, 0),
      available_cents: deals.reduce((sum, row) => sum + row.available_cents, 0),
      processing_cents: payouts.filter(payout => payout.status === 'processing').reduce((sum, row) => sum + row.total_cents, 0),
      paid_cents: payouts.filter(payout => payout.status === 'paid').reduce((sum, row) => sum + row.total_cents, 0),
      adjustment_cents: deals.reduce((sum, row) => sum + row.adjustment_cents, 0),
    };
    return { deals, payouts, totals };
  }

  function startPayout(user, input) {
    requireLeader(user);
    const managerId = Number(input.manager_id);
    const through = date(input.through) ?? today(clock());
    if (through > today(clock())) fail(400, 'Дата окончания периода должна быть не позднее сегодняшней.');
    return transaction(() => {
      const recipient = manager(managerId);
      if (one("SELECT 1 FROM payouts WHERE manager_id = ? AND status = 'processing'", managerId)) {
        fail(409, 'У этого менеджера уже есть выплата в работе.');
      }
      const end = new Date(through + 'T00:00:00+03:00').valueOf() + 86400000;
      const available = all(`SELECT d.* FROM deals d WHERE d.manager_id = ? AND d.paid_at < ?
        AND NOT EXISTS (SELECT 1 FROM payout_items i JOIN payouts p ON p.id = i.payout_id
          WHERE i.deal_id = d.id AND p.status IN ('processing', 'paid'))
        ORDER BY d.paid_at, d.id`, managerId, end).map(deal => ({ id: deal.id, amount: commission(deal) }))
        .filter(deal => deal.amount > 0);
      const total = available.reduce((sum, row) => sum + row.amount, 0);
      if (!total) fail(409, 'За выбранный период нет начислений к выплате.');
      const id = run(`INSERT INTO payouts(manager_id, leader_id, status, total_cents, created_at)
        VALUES (?, ?, 'processing', ?, ?)`, managerId, user.id, total, clock()).lastInsertRowid;
      for (const row of available) {
        run('INSERT INTO payout_items VALUES (?, ?, ?)', id, row.id, row.amount);
      }
      event(user, 'payout_started', { manager: recipient.id, note: 'Выплата #' + id, leaderOnly: true });
      return { id };
    });
  }

  function finishPayout(user, id, input) {
    requireLeader(user);
    const action = choices(input.action, ['paid', 'cancelled'], 'Выберите статус выплаты.');
    const note = field(input.note, 'Комментарий к выплате', 1000, action === 'cancelled');
    return transaction(() => {
      const payout = one('SELECT * FROM payouts WHERE id = ?', id);
      if (!payout) fail(404, 'Выплата не найдена.');
      if (payout.status !== 'processing') fail(409, 'Эта выплата уже закрыта.');
      if (payout.leader_id !== user.id) fail(403, 'Эту выплату ведёт другой руководитель.');
      const paidAt = action === 'paid' ? clock() : null;
      run('UPDATE payouts SET status = ?, note = ?, paid_at = ? WHERE id = ?', action, note, paidAt, id);
      event(user, action === 'paid' ? 'payout_paid' : 'payout_cancelled',
        { manager: payout.manager_id, note: 'Выплата #' + id + (note ? ' · ' + note : ''), leaderOnly: true });
      if (action === 'paid') {
        const rows = all('SELECT deal_id FROM payout_items WHERE payout_id = ?', id);
        for (const row of rows) {
          const deal = one('SELECT client_id FROM deals WHERE id = ?', row.deal_id);
          event(user, 'payout_paid', { client: deal.client_id, deal: row.deal_id, manager: payout.manager_id });
        }
        notify(payout.manager_id, null, 'Проведена выплата · ' + (payout.total_cents / 100).toLocaleString('ru-RU') + ' ₽');
      }
      return { id, status: action };
    });
  }

  function team(user) {
    requireLeader(user);
    return all("SELECT id, name, login, active, must_change FROM users WHERE role = 'manager' ORDER BY active DESC, name COLLATE NOCASE")
      .map(person => ({
        ...person, rate: rate(person.id),
        rates: all('SELECT week, rate_bp, updated_at FROM rates WHERE manager_id = ? ORDER BY week DESC', person.id),
      }));
  }

  function addManager(user, input) {
    requireLeader(user);
    const name = field(input.name, 'Имя менеджера', 100, true);
    const login = field(input.login, 'Логин', 50, true).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,49}$/.test(login)) fail(400, 'Логин от 3 символов, латиница, цифры, точка, дефис или подчёркивание.');
    const firstRate = input.rate === '' || input.rate == null ? null : decimal(input.rate, 'Процент', 10000);
    const password = randomBytes(15).toString('base64url');
    return transaction(() => {
      if (one('SELECT 1 FROM users WHERE login = ?', login)) fail(409, 'Этот логин уже используется.');
      const id = insertUser(db, { name, login, password, role: 'manager' }, clock());
      if (firstRate !== null) run('INSERT INTO rates VALUES (?, ?, ?, ?)', id, weekOf(clock()), firstRate, clock());
      event(user, 'manager_created', { manager: id, leaderOnly: true });
      return { id, login, password };
    });
  }

  function changeManager(user, id, input) {
    requireLeader(user);
    const action = choices(input.action, ['deactivate', 'activate', 'reset'], 'Выберите действие.');
    return transaction(() => {
      const person = manager(id);
      if (action === 'reset') {
        const password = randomBytes(15).toString('base64url');
        run('UPDATE users SET password = ?, must_change = 1 WHERE id = ?', passwordHash(password), id);
        run('DELETE FROM sessions WHERE user_id = ?', id);
        event(user, 'manager_reset', { manager: id, leaderOnly: true });
        return { id, login: person.login, password };
      }
      const active = action === 'activate';
      run('UPDATE users SET active = ? WHERE id = ?', Number(active), id);
      if (!active) run('DELETE FROM sessions WHERE user_id = ?', id);
      event(user, 'manager_' + action, { manager: id, leaderOnly: true });
      return { id, active };
    });
  }

  function setRate(user, id, input) {
    requireLeader(user);
    const rateBp = decimal(input.rate, 'Процент', 10000);
    const now = clock();
    const current = weekOf(now);
    const next = weekOf(now + 7 * 86400000);
    const week = date(input.week) ?? current;
    if (week !== current && week !== next) fail(400, 'Можно указать ставку для текущей или следующей недели.');
    return transaction(() => {
      manager(id);
      run(`INSERT INTO rates VALUES (?, ?, ?, ?) ON CONFLICT(manager_id, week)
        DO UPDATE SET rate_bp = excluded.rate_bp, updated_at = excluded.updated_at`, id, week, rateBp, now);
      event(user, 'rate_set', { manager: id, note: week + ' · ' + rateBp / 100 + '%', leaderOnly: true });
      return { id, rate: rate(id), week, rate_bp: rateBp };
    });
  }

  function overview(user, filters) {
    const now = clock();
    const start = date(filters.start) ?? weekOf(now);
    const end = date(filters.end) ?? today(now);
    if (start > end) fail(400, 'Начало периода должно быть раньше окончания.');
    const startAt = new Date(start + 'T00:00:00+03:00').valueOf();
    const endAt = new Date(end + 'T00:00:00+03:00').valueOf() + 86400000;
    const leader = user.role === 'leader';
    const selectedManager = leader && filters.manager ? Number(filters.manager) : null;
    if (selectedManager !== null) manager(selectedManager);

    const selected = leader ? selectedManager : user.id;
    const activity = all(`SELECT manager_id,
        count(DISTINCT CASE WHEN type = 'sent' THEN client_id END) AS sent,
        count(DISTINCT CASE WHEN type = 'talking' THEN client_id END) AS talking,
        count(DISTINCT CASE WHEN type = 'handoff' THEN client_id END) AS handoff
      FROM events WHERE created_at >= ? AND created_at < ? AND manager_id IS NOT NULL
      AND (? IS NULL OR manager_id = ?) GROUP BY manager_id`, startAt, endAt, selected, selected);
    const paid = all(`SELECT manager_id, count(*) AS paid, coalesce(sum(paid_cents), 0) AS revenue_cents
      FROM deals WHERE paid_at >= ? AND paid_at < ? AND paid_cents > 0
      AND (? IS NULL OR manager_id = ?) GROUP BY manager_id`, startAt, endAt, selected, selected);
    const totals = { sent: 0, talking: 0, handoff: 0, paid: 0, revenue_cents: 0 };
    const people = leader ? all("SELECT id, name, active FROM users WHERE role = 'manager' AND (? IS NULL OR id = ?) ORDER BY active DESC, name",
      selected, selected) : [{ id: user.id }];
    const rows = people.map(person => {
      const activityRow = activity.find(item => item.manager_id === person.id);
      const paymentRow = paid.find(item => item.manager_id === person.id);
      const row = {};
      for (const key of Object.keys(totals)) {
        row[key] = activityRow?.[key] ?? paymentRow?.[key] ?? 0;
        totals[key] += row[key];
      }
      return { ...person, ...row };
    });
    const clients = listClients(user).filter(row => !row.archived && (selectedManager === null || row.owner_id === selectedManager));
    const followUps = clients.filter(row => row.next_contact && !closedStatuses.includes(row.status) &&
      ['sent', 'talking', 'no_reply', 'returned'].includes(row.status))
      .sort((first, second) => first.next_contact.localeCompare(second.next_contact)).slice(0, 8);
    const lossReasons = all(`SELECT note AS reason, count(*) AS count FROM events
      WHERE type IN ('rejected', 'cancelled') AND note <> '' AND created_at >= ? AND created_at < ?
      AND (? IS NULL OR manager_id = ?) GROUP BY note ORDER BY count DESC, note`, startAt, endAt, selected, selected);
    const { totals: balances } = finance(user);
    const pending = clients.filter(row => row.status === 'handoff').sort((first, second) => first.queue_since - second.queue_since);
    return {
      start, end, today: today(now), week: weekOf(now), next_week: weekOf(now + 7 * 86400000),
      totals, active_clients: clients.filter(row => !closedStatuses.includes(row.status)).length,
      balances, follow_ups: followUps, pending,
      ...(leader ? { managers: rows, reasons: lossReasons } : { rate: rate(user.id) }),
    };
  }

  function notifications(user) {
    return all(`SELECT n.id, n.text, n.seen, n.created_at,
        CASE WHEN (? OR c.owner_id = ?) THEN n.client_id ELSE NULL END AS client_id
      FROM notifications n LEFT JOIN clients c ON c.id = n.client_id
      WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 50`, Number(user.role === 'leader'), user.id, user.id);
  }

  function markSeen(user) {
    run('UPDATE notifications SET seen = 1 WHERE user_id = ?', user.id);
    return { ok: true };
  }

  function listTemplates(user) {
    requireManager(user);
    return all(`SELECT id, title, body, updated_at FROM message_templates WHERE manager_id = ?
      ORDER BY updated_at DESC, id DESC`, user.id);
  }

  function addTemplate(user, input) {
    requireManager(user);
    const [title, body] = templateFields(input);
    return { id: run(`INSERT INTO message_templates (manager_id, title, body, updated_at)
      VALUES (?, ?, ?, ?)`, user.id, title, body, clock()).lastInsertRowid };
  }

  function updateTemplate(user, id, input) {
    requireManager(user);
    const [title, body] = templateFields(input);
    const result = run(`UPDATE message_templates SET title = ?, body = ?, updated_at = ?
      WHERE manager_id = ? AND id = ?`, title, body, clock(), user.id, id);
    if (!result.changes) fail(404, 'Черновик не найден.');
    return { id };
  }

  function deleteTemplate(user, id) {
    requireManager(user);
    const result = run('DELETE FROM message_templates WHERE manager_id = ? AND id = ?', user.id, id);
    if (!result.changes) fail(404, 'Черновик не найден.');
    return { ok: true };
  }

  const dummyPassword = passwordHash(randomBytes(20).toString('hex'));
  function login(input) {
    const login = field(input.login, 'Логин', 100, true).toLowerCase();
    const password = field(input.password, 'Пароль', 200, true);
    const person = one('SELECT * FROM users WHERE login = ?', login);
    if (!passwordMatches(password, person?.password ?? dummyPassword) || !person?.active) {
      fail(401, 'Проверьте логин и пароль.');
    }
    const token = randomBytes(32).toString('hex');
    transaction(() => {
      run('DELETE FROM sessions WHERE expires_at <= ?', clock());
      run('INSERT INTO sessions VALUES (?, ?, ?)', hashToken(token), person.id, clock() + sessionAge);
    });
    return { user: publicUser(person), token };
  }

  function logout(token) {
    if (token) run('DELETE FROM sessions WHERE token = ?', hashToken(token));
    return { ok: true };
  }

  function userForToken(token) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const user = one(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`, hashToken(token), clock());
    return user ? publicUser(user) : null;
  }

  function changePassword(user, input, token) {
    const current = field(input.current, 'Текущий пароль', 200, true);
    const password = field(input.password, 'Новый пароль', 200, true);
    if (password.length < 10 || password === current) fail(400, 'Задайте новый пароль длиной от 10 символов.');
    return transaction(() => {
      const person = one('SELECT * FROM users WHERE id = ?', user.id);
      if (!passwordMatches(current, person.password)) fail(400, 'Текущий пароль введён неверно.');
      run('UPDATE users SET password = ?, must_change = 0 WHERE id = ?', passwordHash(password), user.id);
      run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', user.id, hashToken(token));
      return { user: { ...user, must_change: false } };
    });
  }

  return {
    listClients, details, addClient, updateClient, reassign, archive, addDeal, changeDeal, confirmPayment, correctPayment,
    finance, startPayout, finishPayout, team, addManager, changeManager, setRate, overview, notifications, markSeen,
    listTemplates, addTemplate, updateTemplate, deleteTemplate,
    login, logout, userForToken, changePassword, reasons,
  };
}

