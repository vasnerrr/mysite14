import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Moscow',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function today(time = Date.now()) {
  const parts = Object.fromEntries(dateFormat.formatToParts(time).map(({ type, value }) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}

export function weekOf(time = Date.now()) {
  const monday = new Date(today(time) + 'T00:00:00Z');
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return monday.toISOString().slice(0, 10);
}

export function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function passwordMatches(password, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(hash, 'hex'));
}

export function openDatabase({ demo = false, filename } = {}) {
  const path = filename ?? (demo ? join(root, 'data', 'demo.sqlite') :
    process.env.SIENT_DB ?? join(root, 'data', 'crm.sqlite'));

  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      login TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('leader', 'manager')),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      must_change INTEGER NOT NULL DEFAULT 1 CHECK (must_change IN (0, 1)),
      created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS rates (
      manager_id INTEGER NOT NULL REFERENCES users(id),
      week TEXT NOT NULL,
      rate_bp INTEGER NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (manager_id, week)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('telegram', 'whatsapp', 'max', 'other')),
      contact TEXT NOT NULL,
      contact_key TEXT NOT NULL UNIQUE,
      notes TEXT NOT NULL DEFAULT '',
      owner_id INTEGER NOT NULL REFERENCES users(id),
      next_contact TEXT,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS deals (
      id INTEGER PRIMARY KEY,
      client_id INTEGER NOT NULL REFERENCES clients(id),
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN (
        'sent', 'talking', 'no_reply', 'rejected', 'handoff', 'returned',
        'accepted', 'working', 'won', 'cancelled'
      )),
      manager_id INTEGER REFERENCES users(id),
      leader_id INTEGER REFERENCES users(id),
      transferred_at INTEGER,
      rate_week TEXT,
      rate_bp INTEGER CHECK (rate_bp BETWEEN 0 AND 10000),
      price_cents INTEGER CHECK (price_cents > 0),
      paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
      paid_at INTEGER,
      handoff_note TEXT NOT NULL DEFAULT '',
      return_note TEXT NOT NULL DEFAULT '',
      close_reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      CHECK (paid_cents <= coalesce(price_cents, 0)),
      CHECK ((manager_id IS NULL AND transferred_at IS NULL AND rate_week IS NULL AND rate_bp IS NULL)
        OR (manager_id IS NOT NULL AND transferred_at IS NOT NULL AND rate_week IS NOT NULL AND rate_bp IS NOT NULL))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      client_id INTEGER REFERENCES clients(id),
      deal_id INTEGER REFERENCES deals(id),
      actor_id INTEGER NOT NULL REFERENCES users(id),
      manager_id INTEGER REFERENCES users(id),
      type TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      leader_only INTEGER NOT NULL DEFAULT 0 CHECK (leader_only IN (0, 1)),
      created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      client_id INTEGER REFERENCES clients(id),
      text TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0, 1)),
      created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS payouts (
      id INTEGER PRIMARY KEY,
      manager_id INTEGER NOT NULL REFERENCES users(id),
      leader_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL CHECK (status IN ('processing', 'paid', 'cancelled')),
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      paid_at INTEGER
    ) STRICT;

    CREATE TABLE IF NOT EXISTS payout_items (
      payout_id INTEGER NOT NULL REFERENCES payouts(id),
      deal_id INTEGER NOT NULL REFERENCES deals(id),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      PRIMARY KEY (payout_id, deal_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS message_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      manager_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX IF NOT EXISTS clients_owner ON clients(owner_id, archived);
    CREATE INDEX IF NOT EXISTS deals_client ON deals(client_id, id DESC);
    CREATE INDEX IF NOT EXISTS deals_manager ON deals(manager_id, paid_at);
    CREATE INDEX IF NOT EXISTS events_client ON events(client_id, id DESC);
    CREATE INDEX IF NOT EXISTS events_deal ON events(deal_id, type, created_at);
    CREATE INDEX IF NOT EXISTS events_report ON events(created_at, manager_id, type);
    CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id DESC);
    CREATE INDEX IF NOT EXISTS payout_items_deal ON payout_items(deal_id);
    CREATE INDEX IF NOT EXISTS message_templates_manager ON message_templates(manager_id, updated_at DESC, id DESC);
  `);
  return db;
}

export function inTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function insertUser(db, { name, login, password, role, mustChange = 1 }, now = Date.now()) {
  return db.prepare(`
    INSERT INTO users(name, login, password, role, must_change, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(name, login, passwordHash(password), role, mustChange, now).lastInsertRowid;
}

export const demoAccounts = [
  { name: 'Алексей Морозов', login: 'founder', password: 'SientDemo!2026', role: 'leader' },
  { name: 'Мария Волкова', login: 'founder2', password: 'SientDemo!2026', role: 'leader' },
  { name: 'Анна Крылова', login: 'anna', password: 'SientDemo!2026', role: 'manager', rate: 1000 },
  { name: 'Илья Орлов', login: 'ilya', password: 'SientDemo!2026', role: 'manager', rate: 1200 },
  { name: 'София Белова', login: 'sofia', password: 'SientDemo!2026', role: 'manager', rate: 800 },
];

export function seedDemo(db, now = Date.now()) {
  inTransaction(db, () => {
    if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) return;
    const ids = demoAccounts.map(account => {
      const id = insertUser(db, { ...account, mustChange: 0 }, now);
      if (account.rate) {
        db.prepare('INSERT INTO rates VALUES (?, ?, ?, ?)').run(id, weekOf(now), account.rate, now);
      }
      return id;
    });
    const [leader, , anna, ilya, sofia] = ids;
    const rows = [
      ['Студия «Форма»', 'telegram', '@forma_demo', anna, 'handoff', 'Сайт для дизайн-студии', 'Нужны портфолио и форма заявки. Готовы посмотреть демо.'],
      ['North Coffee', 'whatsapp', '+7 000 000-01-02', ilya, 'talking', 'Лендинг кофейни', 'Интересуются страницей меню и адресами.'],
      ['Бюро «Контур»', 'telegram', '@kontur_demo', anna, 'working', 'Сайт архитектурного бюро', 'Согласовали структуру и проекты для портфолио.'],
      ['Лена Цветы', 'max', '+7 000 000-01-04', sofia, 'sent', 'Сайт цветочной студии', 'Предложили демо витрины букетов.'],
      ['Мастерская «Ветвь»', 'telegram', '@vetv_demo', anna, 'won', 'Сайт мастерской', 'Оплачен сайт с каталогом изделий.'],
      ['Ателье «Нить»', 'telegram', '@nit_demo', sofia, 'no_reply', 'Лендинг ателье', 'Отправили первый пример, ждём ответа.'],
    ];
    const byManager = { [anna]: 1000, [ilya]: 1200, [sofia]: 800 };
    rows.forEach(([name, channel, contact, manager, status, title, note], index) => {
      const startOfDay = Date.parse(today(now) + 'T00:00:00+03:00');
      const created = Math.max(startOfDay, now - (index + 1) * 2700000);
      const transferred = ['handoff', 'working', 'won'].includes(status);
      const paid = status === 'won';
      const client = db.prepare(`
        INSERT INTO clients (name, channel, contact, contact_key, notes, owner_id, next_contact, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(name, channel, contact, contact.startsWith('@') ? channel + ':' + contact :
        'tel:' + contact.replace(/\D/g, ''), note, manager, index % 2 ? today(now) : null, created, created).lastInsertRowid;
      const deal = db.prepare(`
        INSERT INTO deals (client_id, title, status, manager_id, leader_id, transferred_at, rate_week, rate_bp,
          price_cents, paid_cents, paid_at, handoff_note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(client, title, status, transferred ? manager : null, status === 'working' || paid ? leader : null,
        transferred ? created : null, transferred ? weekOf(now) : null, transferred ? byManager[manager] : null,
        paid ? 8500000 : null, paid ? 8500000 : 0, paid ? created : null, transferred ? note : '', created, created).lastInsertRowid;
      const events = ['sent'];
      if (transferred || status === 'talking') events.push('talking');
      if (transferred) events.push('handoff');
      if (status === 'working' || paid) events.push('accepted', 'working');
      if (paid) events.push('won', 'payment');
      if (status === 'no_reply') events.push('no_reply');
      for (const type of events) {
        const isLeaderEvent = ['accepted', 'working', 'won', 'payment'].includes(type);
        db.prepare(`INSERT INTO events(client_id, deal_id, actor_id, manager_id, type, note, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(client, deal, isLeaderEvent ? leader : manager, manager, type, type === 'handoff' ? note : '', created);
      }
      if (status === 'handoff') {
        for (const recipient of ids.slice(0, 2)) {
          db.prepare('INSERT INTO notifications(user_id, client_id, text, created_at) VALUES (?, ?, ?, ?)')
            .run(recipient, client, 'Новый клиент на принятие · ' + name, created);
        }
      }
    });
  });
}
