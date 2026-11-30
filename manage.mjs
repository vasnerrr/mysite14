import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { openDatabase, insertUser, inTransaction } from './db.mjs';

const [command, ...args] = process.argv.slice(2);
if (!['setup', 'backup'].includes(command)) {
  console.error('Используйте npm run setup или npm run backup.');
  process.exit(1);
}

const db = openDatabase();
try {
  if (command === 'setup') {
    const founders = [
      { login: 'founder', name: args[0]?.trim() || 'Руководитель 1' },
      { login: 'founder2', name: args[1]?.trim() || 'Руководитель 2' },
    ];
    for (const founder of founders) founder.password = randomBytes(16).toString('base64url');
    inTransaction(db, () => {
      if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
        throw new Error('В базе уже есть аккаунты.');
      }
      for (const founder of founders) insertUser(db, { ...founder, role: 'leader' });
    });
    console.log('Временные пароли. Передайте каждому руководителю его пароль.');
    for (const { login, password } of founders) console.log(login + '  ' + password);
  } else {
    if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new Error('Сначала настройте базу командой npm run setup.');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = resolve(args[0] ?? 'data/backups/crm-' + stamp + '.sqlite');
    mkdirSync(dirname(target), { recursive: true });
    db.prepare('VACUUM INTO ?').run(target);
    console.log(target);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
