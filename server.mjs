import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, seedDemo } from './db.mjs';
import { createCrm, CrmError } from './crm.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/favicon.ico', ['favicon.ico', 'image/x-icon']],
]);

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new CrmError(415, 'Ожидались данные в формате JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new CrmError(413, 'Слишком большой запрос.');
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (result && typeof result === 'object' && !Array.isArray(result)) return result;
  } catch {}
  throw new CrmError(400, 'Проверьте данные запроса.');
}

function idOf(segment) {
  const id = Number(segment);
  if (!/^[1-9]\d*$/.test(segment) || !Number.isSafeInteger(id)) throw new CrmError(404, 'Запись не найдена.');
  return id;
}

export function createApp({ db, demo = false, origin, clock } = {}) {
  if (demo && origin) throw new Error('Демонстрационный режим доступен по локальному адресу.');
  db ??= openDatabase({ demo });
  if (demo) seedDemo(db, clock?.() ?? Date.now());
  const crm = createCrm(db, clock);
  const failures = new Map();
  const cookieName = origin?.startsWith('https:') ? '__Host-sient_session' : 'sient_session';
  const cookie = (token, age) => cookieName + '=' + token + '; Max-Age=' + age + '; Path=/; HttpOnly; SameSite=Strict' +
    (origin?.startsWith('https:') ? '; Secure' : '');

  function json(response, data, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(data));
  }

  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const serverPort = request.socket.localPort;
      const requestOrigin = origin ?? 'http://' + request.headers.host;
      const allowedHosts = ['127.0.0.1:' + serverPort, 'localhost:' + serverPort, '[::1]:' + serverPort];
      if (!origin && !allowedHosts.includes(request.headers.host)) throw new CrmError(403, 'Адрес CRM не разрешён.');
      const url = new URL(request.url, requestOrigin);
      const method = request.method;
      if (url.origin !== requestOrigin) throw new CrmError(400, 'Неверный адрес.');
      if (!['GET', 'HEAD'].includes(method) && request.headers.origin && request.headers.origin !== requestOrigin) {
        throw new CrmError(403, 'Запрос должен выполняться из CRM.');
      }

      if (!url.pathname.startsWith('/api/')) {
        const file = files.get(url.pathname);
        if (!file || !['GET', 'HEAD'].includes(method)) throw new CrmError(404, 'Страница не найдена.');
        const content = await readFile(join(root, 'public', file[0]));
        response.writeHead(200, { 'Content-Type': file[1], 'Content-Length': content.length });
        response.end(method === 'HEAD' ? undefined : content);
        return;
      }

      const [resource, segment, action, extra] = url.pathname.slice(5).split('/');
      const token = request.headers.cookie?.match(new RegExp('(?:^|;\\s*)' + cookieName + '=([a-f0-9]{64})(?:;|$)'))?.[1];
      if (resource === 'config' && method === 'GET' && !segment) {
        return json(response, { demo, initialized: !!db.prepare('SELECT 1 FROM users LIMIT 1').get() });
      }
      if (resource === 'login' && method === 'POST' && !segment) {
        const now = Date.now();
        const ip = request.socket.remoteAddress;
        for (const [address, record] of failures) {
          if (record.until <= now) failures.delete(address);
        }
        const record = failures.get(ip) ?? { count: 0, until: now + 10 * 60 * 1000 };
        if (record.count >= 18) throw new CrmError(429, 'Слишком много попыток. Повторите вход через несколько минут.');
        const input = await readJson(request);
        try {
          const result = crm.login(input);
          if (token !== result.token) crm.logout(token);
          response.setHeader('Set-Cookie', cookie(result.token, 7 * 24 * 60 * 60));
          return json(response, { user: result.user });
        } catch (error) {
          if (error.status === 401) {
            record.count += 1;
            failures.set(ip, record);
          }
          throw error;
        }
      }
      if (resource === 'logout' && method === 'POST' && !segment) {
        response.setHeader('Set-Cookie', cookie('', 0));
        return json(response, crm.logout(token));
      }

      const user = crm.userForToken(token);
      if (!user) throw new CrmError(401, 'Войдите в CRM.');
      if (resource === 'me' && method === 'GET' && !segment) return json(response, { user });
      if (resource === 'account' && segment === 'password' && method === 'POST' && !action) {
        return json(response, crm.changePassword(user, await readJson(request), token));
      }
      if (user.must_change) throw new CrmError(403, 'Сначала смените временный пароль.');

      if (method === 'GET' && !extra) {
        if (resource === 'overview' && !segment) return json(response, crm.overview(user, Object.fromEntries(url.searchParams)));
        if (resource === 'team' && !segment) return json(response, crm.team(user));
        if (resource === 'finance' && !segment) return json(response, crm.finance(user));
        if (resource === 'templates' && !segment) return json(response, crm.listTemplates(user));
        if (resource === 'notifications' && !segment) return json(response, crm.notifications(user));
        if (resource === 'clients' && !segment) return json(response, crm.listClients(user));
        if (resource === 'clients' && segment && !action) return json(response, crm.details(user, idOf(segment)));
      }
      if (method === 'POST' && !extra) {
        const input = await readJson(request);
        if (resource === 'notifications' && segment === 'seen' && !action) return json(response, crm.markSeen(user));
        if (resource === 'clients' && !segment) return json(response, crm.addClient(user, input), 201);
        if (resource === 'team' && !segment) return json(response, crm.addManager(user, input), 201);
        if (resource === 'templates' && !segment) return json(response, crm.addTemplate(user, input), 201);
        if (resource === 'templates' && segment) {
          const id = idOf(segment);
          if (action === 'edit') return json(response, crm.updateTemplate(user, id, input));
          if (action === 'delete') return json(response, crm.deleteTemplate(user, id));
        }
        if (resource === 'payouts' && !segment) return json(response, crm.startPayout(user, input), 201);
        if (resource === 'clients' && segment) {
          const id = idOf(segment);
          if (action === 'edit') return json(response, crm.updateClient(user, id, input));
          if (action === 'owner') return json(response, crm.reassign(user, id, input));
          if (action === 'archive') return json(response, crm.archive(user, id, true));
          if (action === 'restore') return json(response, crm.archive(user, id, false));
          if (action === 'deals') return json(response, crm.addDeal(user, id, input), 201);
        }
        if (resource === 'deals' && segment) {
          const id = idOf(segment);
          if (action === 'status') return json(response, crm.changeDeal(user, id, input));
          if (action === 'payment') return json(response, crm.confirmPayment(user, id, input));
          if (action === 'adjustment') return json(response, crm.correctPayment(user, id, input));
        }
        if (resource === 'team' && segment) {
          const id = idOf(segment);
          if (action === 'rate') return json(response, crm.setRate(user, id, input));
          if (action === 'access') return json(response, crm.changeManager(user, id, input));
        }
        if (resource === 'payouts' && segment && action === 'finish') {
          return json(response, crm.finishPayout(user, idOf(segment), input));
        }
      }
      throw new CrmError(404, 'Действие не найдено.');
    } catch (error) {
      const status = error instanceof CrmError ? error.status : 500;
      if (status === 500) console.error(error);
      if (!response.headersSent) json(response, { error: status === 500 ? 'Ошибка CRM. Повторите попытку.' : error.message }, status);
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const demo = process.argv.includes('--demo');
  const origin = demo || !process.env.SIENT_ORIGIN ? undefined : new URL(process.env.SIENT_ORIGIN).origin;
  if (origin && !origin.startsWith('https://')) throw new Error('Для общего доступа задайте HTTPS-адрес SIENT_ORIGIN.');
  const port = Number(process.env.PORT ?? 4317);
  const db = openDatabase({ demo });
  const server = createApp({ db, demo, origin });
  server.listen(port, '127.0.0.1', () => {
    console.log('SIENT CRM · http://127.0.0.1:' + server.address().port + (demo ? ' · демо' : ''));
  });
}

