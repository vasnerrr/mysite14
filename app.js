const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');

const status = {
  sent: ['Сообщение отправлено', 'blue'], talking: ['Общаемся', 'purple'],
  no_reply: ['Нет ответа', 'gray'], rejected: ['Отказ', 'rose'],
  handoff: ['Передан руководству', 'amber'], returned: ['На уточнении', 'amber'],
  accepted: ['Клиент принят', 'blue'], working: ['В работе', 'purple'],
  won: ['Заказ успешен', 'green'], cancelled: ['Отменён', 'rose'],
};
const statusHistory = {
  ...Object.fromEntries(Object.entries(status).map(([key, value]) => [key, value[0]])),
  client_edit: 'Карточка обновлена', handoff_again: 'Передан повторно', reassign: 'Сменился менеджер',
  archive: 'Перенесён в архив', restore: 'Возвращён из архива', payment: 'Подтверждена полная оплата',
  payment_adjusted: 'Оплата скорректирована', payout_paid: 'Выплата проведена',
};
const channels = { telegram: 'Telegram', whatsapp: 'WhatsApp', max: 'MAX', other: 'Другой' };
const reasons = ['Дорого', 'Отложили', 'Есть подрядчик', 'Не актуально', 'Другое'];
const templateExamples = [
  { id: 'full-intro', title: 'Первое сообщение с предложением демо',
    body: [
      'Добрый день, посмотрел ваш канал "канал", "что зацепило". "Проблема/В чем неудобство"',
      'Я менеджер SIENT, мы занимаемся разработкой сайтов и мини-приложений, можете посмотреть работы — https://sient.ru',
      'Предлагаю собрать демо-версию сайта/мини-приложения для вашего магазина, это ни к чему не обязывает и бесплатно на данном этапе',
      'Подскажите, вам интересно такое предложение?',
    ].join('\n\n') },
  { id: 'intro', title: 'Первое сообщение',
    body: 'Здравствуйте, [имя]! Я из команды SIENT. Мы разрабатываем сайты для бизнеса. Есть идея для [название компании] — [конкретное предложение]. Если актуально, могу коротко рассказать здесь.' },
  { id: 'demo', title: 'Предложение демо',
    body: 'Можем показать, как будет выглядеть первый экран сайта для [название компании]. Какие услуги или преимущества вы бы хотели вывести на первый план?' },
  { id: 'follow-up', title: 'Повторное касание',
    body: 'Здравствуйте, [имя]! Возвращаюсь к сообщению про сайт для [название компании]. Если вопрос ещё актуален, могу прислать идею и обсудить детали в переписке.' },
];
const sections = {
  overview: ['Обзор', 'grid'], clients: ['Клиенты', 'people'], queue: ['Передачи', 'inbox'],
  templates: ['Шаблоны сообщений', 'note'], finance: ['Начисления и выплаты', 'wallet'], team: ['Команда и ставки', 'shield'],
};
const state = {
  config: {}, user: null, page: 'overview', data: null, clients: [], team: [], notifications: [], templates: [],
  filters: { query: '', status: '', owner: '', payment: '', follow: '', archived: 'active' },
  report: { start: '', end: '', manager: '' }, reportPeriod: 'week', client: null, notificationOpen: false,
};
const leader = () => state.user?.role === 'leader';
const canOpenPage = page => leader() ? page !== 'templates' : !['queue', 'team'].includes(page);
const money = cents => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: cents % 100 ? 2 : 0 })
  .format((cents ?? 0) / 100);
const percent = bp => bp == null ? '—' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(bp / 100) + '%';
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));
const dateLabel = (value, options = { day: 'numeric', month: 'short' }) => {
  if (!value) return '—';
  const time = typeof value === 'string' ? new Date(value + 'T12:00:00+03:00') : new Date(value);
  return new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'Europe/Moscow' }).format(time);
};
const localDayFormat = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Moscow' });
const day = () => {
  const parts = Object.fromEntries(localDayFormat.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
};
const queueTime = value => dateLabel(value, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const plusDays = (value, days) => new Date(Date.parse(value + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const initials = value => String(value ?? '').trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
const icon = name => `<i class="icon icon-${name}" aria-hidden="true"></i>`;
const sientMark = className => `<svg class="${className}" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true" focusable="false">
  <rect x="35" y="18" width="30" height="30" rx="6"/>
  <rect class="mark-accent" x="69" y="18" width="30" height="30" rx="6"/>
  <rect x="1" y="52" width="30" height="30" rx="6"/>
  <rect x="35" y="52" width="30" height="30" rx="6"/>
</svg>`;
const brand = () => `<div class="brand">${sientMark('brand-mark')}<span>SIENT <small>CRM</small></span></div>`;
const badge = code => `<span class="badge ${status[code]?.[1] ?? 'gray'}">${esc(status[code]?.[0] ?? code)}</span>`;
const stageLabel = code => ({ handoff: 'Передать руководству', accepted: 'Принять клиента', returned: 'Вернуть на уточнение',
  cancelled: 'Отменить заказ' })[code] ?? status[code][0];
const button = (label, action, { kind = 'secondary', attrs = {}, glyph = '' } = {}) =>
  `<button type="button" class="button ${kind}" data-action="${action}" ${Object.entries(attrs).map(([key, value]) => `data-${key}="${esc(value)}"`).join(' ')}>${glyph ? icon(glyph) : ''}${esc(label)}</button>`;
const empty = (text, description = '') => `<div class="empty"><span class="empty-icon">${icon('inbox')}</span><strong>${esc(text)}</strong>
  ${description ? `<p>${esc(description)}</p>` : ''}</div>`;
const personAvatar = name => `<span class="avatar" aria-hidden="true">${esc(initials(name))}</span>`;
const makeOptions = (entries, selected = '') => entries.map(([id, text]) =>
  `<option value="${esc(id)}"${String(id) === String(selected) ? ' selected' : ''}>${esc(text)}</option>`).join('');

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

let toastTimer;
function notify(message, error = false) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle('error', error);
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4600);
}

function handleActionError(error) {
  if (error.status === 401 && state.user) clearAccount();
  const feedback = dialog.open ? dialog.querySelector('.drawer-feedback') : null;
  if (!feedback) return notify(error.message, true);
  feedback.textContent = error.message;
  feedback.hidden = false;
}

function showLogin() {
  const demo = state.config.demo;
  app.innerHTML = `<div class="login-layout">
    <aside class="login-brand">${brand()}${sientMark('login-graphic')}
      <div><h1>Работа с клиентами SIENT</h1><p>Клиенты, заказы и выплаты в одном месте.</p></div>
    </aside>
    <main class="login-panel"><div class="login-form-wrap">
      <div class="login-mobile-brand">${brand()}</div>
      <h2>Вход в CRM</h2>
      <form id="login-form" class="fields" autocomplete="on">
        <label>Логин<input name="login" autocomplete="username" required></label>
        <label>Пароль<input type="password" name="password" autocomplete="current-password" required></label>
        <p class="form-error" role="alert" hidden></p>
        <button class="button primary" type="submit">Войти</button>
      </form>
      ${demo ? `<div class="demo-login"><strong>Демонстрационные аккаунты</strong><p>Открыть CRM на тестовых данных.</p>
        <div>${button('Руководитель', 'demo-login', { attrs: { login: 'founder' } })}
          ${button('Менеджер', 'demo-login', { attrs: { login: 'anna' } })}</div></div>` : ''}
      ${!state.config.initialized ? '<p class="setup-note">Для создания аккаунтов руководителей запустите npm run setup.</p>' : ''}
    </div></main>
  </div>`;
}

function shell(content) {
  const nav = Object.entries(sections).filter(([key]) => canOpenPage(key));
  const unread = state.notifications.filter(item => !item.seen).length;
  return `<div class="layout"><button class="menu-scrim" data-action="toggle-menu" type="button" aria-label="Закрыть меню"></button>
    <aside class="sidebar" id="sidebar">
      ${brand()}
      <nav aria-label="Разделы CRM">${nav.map(([key, [label, glyph]]) => {
        const showBalance = key === 'finance' && !leader();
        const totals = state.data?.balances ?? state.data?.totals;
        return `<button class="nav-item ${state.page === key ? 'selected' : ''}${showBalance ? ' nav-balance' : ''}"
          type="button" data-action="navigate" data-page="${key}" ${state.page === key ? 'aria-current="page"' : ''}>
          ${icon(glyph)}${showBalance ? `<span class="nav-balance-copy"><span>К выплате</span>
            <strong>${totals ? money(totals.available_cents + totals.processing_cents) : '—'}</strong></span>` : `<span>${label}</span>`}</button>`;
      }).join('')}</nav>
      <div class="sidebar-bottom">
        ${state.config.demo ? '<span class="demo-mode"><span></span> Демо</span>' : ''}
        <button class="profile" type="button" data-action="account">${personAvatar(state.user.name)}
          <span><strong>${esc(state.user.name)}</strong><small>${leader() ? 'Руководитель' : 'Менеджер'}</small></span>
        </button>
      </div>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="topbar-left">
          <button class="icon-button mobile-menu" type="button" data-action="toggle-menu" aria-label="Меню">${icon('menu')}</button>
          <span>SIENT CRM</span><span class="breadcrumb-separator">/</span><strong>${sections[state.page][0]}</strong>
        </div>
        <div class="topbar-actions">
          <button class="icon-button bell" type="button" data-action="notifications" aria-label="Уведомления${unread ? ', есть новые' : ''}"
            aria-expanded="${state.notificationOpen}">${icon('bell')}${unread ? '<b></b>' : ''}</button>
          <button class="top-profile" type="button" data-action="account" aria-label="Аккаунт">${personAvatar(state.user.name)}</button>
        </div>
        ${state.notificationOpen ? notificationPanel() : ''}
      </header>
      <main class="content" id="main">${content}</main>
    </div>
  </div>`;
}
function notificationPanel() {
  return `<section class="notification-panel" aria-label="Уведомления">
    <div class="panel-top"><h2>Уведомления</h2>${button('Прочитано', 'mark-notifications', { kind: 'plain' })}</div>
    ${state.notifications.length ? state.notifications.map(item =>
      `<button type="button" class="notification ${item.seen ? '' : 'unread'}" data-action="notification-item" data-id="${item.client_id ?? ''}">
        <span class="notice-dot"></span><span>${esc(item.text)}<small>${dateLabel(item.created_at)}</small></span>
      </button>`).join('') : empty('Пока нет уведомлений')}
  </section>`;
}

function heading(title, subtitle, action = '') {
  return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div>${action}</div>`;
}
function stat(label, value, glyph, color = 'blue', small = '') {
  return `<article class="stat"><div class="stat-label"><span class="stat-icon ${color}">${icon(glyph)}</span><span>${label}</span></div>
    <strong>${value}</strong>${small ? `<small>${small}</small>` : ''}</article>`;
}
function reportControls(data) {
  if (!leader()) return `<span class="date-caption">${dateLabel(data.today, { day: 'numeric', month: 'long', year: 'numeric' })}</span>`;
  return `<form class="report-controls" id="report-form">
    <label class="visually-hidden" for="report-period">Период</label>
    <select id="report-period" name="period">${makeOptions([['week', 'Эта неделя'], ['month', 'Этот месяц'], ['custom', 'Свой период']], state.reportPeriod)}</select>
    ${state.reportPeriod === 'custom' ? `<label>С<input type="date" name="start" value="${esc(data.start)}" required></label>
      <label>По<input type="date" name="end" value="${esc(data.end)}" required></label>` : ''}
    <label class="visually-hidden" for="report-manager">Менеджер</label>
    <select id="report-manager" name="manager">${makeOptions([['', 'Все менеджеры'], ...state.team.map(person => [person.id, person.name])], state.report.manager)}</select>
    ${state.reportPeriod === 'custom' ? '<button class="button secondary" type="submit">Применить</button>' : ''}
  </form>`;
}
function statusControl(deal, clientName, inList = false) {
  if (!deal.next_statuses.length) return badge(deal.status);
  return `<select class="status-select ${status[deal.status][1]}" aria-label="${esc('Статус клиента ' + clientName)}"
    data-status-deal="${deal.deal_id ?? deal.id}" data-current="${deal.status}" data-surface="${inList ? 'list' : 'card'}">
    ${makeOptions([[deal.status, status[deal.status][0]], ...deal.next_statuses.map(code => [code, stageLabel(code)])], deal.status)}
  </select>`;
}
function chart(data) {
  const rows = [['Первое сообщение', 'sent'], ['В общении', 'talking'], ['Передано', 'handoff'], ['Оплачено', 'paid']];
  const maximum = Math.max(1, ...rows.map(([, key]) => data.totals[key]));
  return `<div class="funnel">${rows.map(([label, key]) => `<div class="funnel-row">
    <div><span>${label}</span><strong>${data.totals[key]}</strong></div>
    <progress class="progress-${key}" aria-label="${label}" value="${data.totals[key]}" max="${maximum}"></progress>
  </div>`).join('')}</div>`;
}
function contactRows(rows, mode, currentDay) {
  if (!rows.length) return empty(mode === 'queue' ? 'Все клиенты приняты' : 'Нет запланированных касаний',
    mode === 'queue' ? 'Новые передачи появятся в этой очереди.' : 'Поставьте дату следующего сообщения в карточке клиента.');
  return `<div class="compact-list">${rows.map(row => `<button class="compact-item" type="button" data-action="open-client" data-id="${row.id}">
    ${personAvatar(row.name)}<span><strong>${esc(row.name)}</strong><small>${mode === 'queue' ? esc(row.owner_name ?? row.title) : esc(row.contact)}</small></span>
    ${mode === 'queue' ? `<small>${queueTime(row.queue_since)}</small>` :
      `<small class="${row.next_contact < currentDay ? 'overdue' : ''}">${row.next_contact === currentDay ? 'Сегодня' : dateLabel(row.next_contact)}</small>`}
  </button>`).join('')}</div>`;
}
function teamReport(data) {
  return `<section class="panel"><div class="panel-top"><div><h2>Работа менеджеров</h2><p>${dateLabel(data.start)} — ${dateLabel(data.end)}</p></div></div>
    ${data.managers.length ? `<div class="table-wrap"><table><thead><tr><th>Менеджер</th><th>Написали</th><th>В общении</th>
      <th>Передали</th><th>Оплатили</th><th>Оплачено клиентами</th></tr></thead>
      <tbody>${data.managers.map(row => `<tr><td><div class="cell-person">${personAvatar(row.name)}<strong>${esc(row.name)}</strong></div></td>
       <td>${row.sent}</td><td>${row.talking}</td><td>${row.handoff}</td><td>${row.paid}</td><td class="number">${money(row.revenue_cents)}</td></tr>`).join('')}</tbody>
    </table></div>` : empty('Добавьте первого менеджера')}</section>`;
}
function overviewContent(data) {
  const isLeader = leader();
  return `<div class="overview-hero">${sientMark('hero-mark')}
    ${heading(isLeader ? 'Обзор продаж' : 'Моя работа',
      isLeader ? 'Воронка, передачи и платежи клиентов.' : 'Клиенты, следующие касания и ваш процент.',
      button('Новый клиент', 'add-client', { kind: 'primary', glyph: 'plus' }))}
    <div class="dashboard-toolbar">${reportControls(data)}</div>
  </div>
    <div class="stats-grid${isLeader ? '' : ' manager-stats'}">
      ${stat('Активные клиенты', data.active_clients, 'people')}
      ${isLeader ? stat('Ждут принятия', data.pending.length, 'inbox', 'amber') : stat('Моя ставка', percent(data.rate?.rate_bp), 'percent', 'purple')}
      ${isLeader ? stat('Оплатили заказ', data.totals.paid, 'check', 'green') : ''}
      ${isLeader ? stat('Оплачено клиентами', money(data.totals.revenue_cents), 'wallet', 'purple') :
        stat('Выплачено', money(data.balances.paid_cents), 'check', 'green')}
    </div>
    <div class="dashboard-grid">
      <section class="panel"><div class="panel-top"><div><h2>${isLeader ? 'Воронка продаж' : 'Моя воронка'}</h2>
        <p>${dateLabel(data.start)} — ${dateLabel(data.end)}</p></div></div>${chart(data)}</section>
      <section class="panel"><div class="panel-top"><div><h2>${isLeader ? 'Очередь передач' : 'Следующие касания'}</h2>
        <p>${isLeader ? 'Клиенты, ожидающие принятия' : 'Когда снова написать клиенту'}</p></div>
        ${button(isLeader ? 'Вся очередь' : 'Все клиенты', 'navigate',
          { kind: 'plain', attrs: { page: isLeader ? 'queue' : 'clients' } })}</div>
        ${contactRows(isLeader ? data.pending.slice(0, 4) : data.follow_ups.slice(0, 4), isLeader ? 'queue' : 'follow', data.today)}</section>
    </div>
    ${isLeader ? teamReport(data) : ''}
    ${isLeader && data.reasons.length ? `<section class="panel reasons"><div class="panel-top"><h2>Причины закрытия</h2></div>
      ${data.reasons.map(row => `<div class="reason"><span>${esc(row.reason)}</span><strong>${row.count}</strong></div>`).join('')}</section>` : ''}`;
}

function filteredClients() {
  const { query, status: stage, owner, payment, follow, archived } = state.filters;
  const queue = state.page === 'queue';
  const search = query.toLowerCase().trim();
  const phoneSearch = /^\+?[\d\s().-]{4,}$/.test(search) ? search.replace(/\D/g, '') : '';
  return state.clients.filter(row => {
    if (queue) {
      if (row.status !== 'handoff' || row.archived) return false;
    } else if ((archived === 'archive') !== !!row.archived && archived !== 'all') return false;
    if (search && ![row.name, row.contact, row.title].some(value => value?.toLowerCase().includes(search)) &&
      !(phoneSearch && row.contact.replace(/\D/g, '').includes(phoneSearch))) return false;
    if (!queue && stage && row.status !== stage) return false;
    if (owner && row.owner_id !== Number(owner)) return false;
    if (payment === 'paid' && !(row.paid_at && row.paid_cents === row.price_cents)) return false;
    if (payment === 'waiting' && (row.status !== 'won' || row.paid_at)) return false;
    if (payment === 'adjusted' && !(row.paid_at && row.paid_cents !== row.price_cents)) return false;
    if (follow === 'today' && row.next_contact !== day()) return false;
    if (follow === 'overdue' && !(row.next_contact && row.next_contact < day())) return false;
    return true;
  }).sort((a, b) => state.page === 'queue' ? a.queue_since - b.queue_since : b.updated_at - a.updated_at);
}
function paymentBadge(row) {
  if (row.paid_at && row.paid_cents === row.price_cents) return '<span class="badge green">Оплачено</span>';
  if (row.paid_at && row.paid_cents < row.price_cents) return '<span class="badge amber">Скорректировано</span>';
  return row.status === 'won' && row.price_cents ? '<span class="badge gray">Ждёт оплаты</span>' : '—';
}
function contactTable() {
  const rows = filteredClients();
  const queue = state.page === 'queue';
  if (!rows.length) return empty(queue ? 'Нет клиентов на принятие' : 'Клиенты не найдены',
    queue ? 'Переданные карточки появятся здесь.' : 'Измените фильтры или добавьте клиента.');
  return `<div class="table-wrap"><table class="client-table" role="table"><thead><tr><th>Клиент</th><th>Статус</th>
    ${leader() ? '<th>Менеджер</th>' : ''}<th>${queue ? 'В очереди с' : 'Следующее касание'}</th>
    ${queue ? '<th><span class="visually-hidden">Действия</span></th>' : '<th>Оплата</th>'}</tr></thead><tbody role="rowgroup">
    ${rows.map(row => `<tr role="row">
      <td class="client-cell" role="cell"><button class="row-link" type="button" data-action="open-client" data-id="${row.id}"><span class="cell-person">
        ${personAvatar(row.name)}<span><strong>${esc(row.name)}</strong><small>${esc(channels[row.channel])} · ${esc(row.contact)}</small></span></span></button></td>
      <td role="cell" data-label="Статус">${statusControl(row, row.name, true)}</td>
      ${leader() ? `<td role="cell" data-label="Менеджер">${esc(row.owner_name)}</td>` : ''}
      <td role="cell" data-label="${queue ? 'В очереди с' : 'Следующее касание'}"
        class="${!queue && row.next_contact && row.next_contact < day() ? 'overdue' : ''}">${queue ? queueTime(row.queue_since) : dateLabel(row.next_contact)}</td>
      ${queue ? `<td class="queue-action" role="cell">${button('Принять', 'deal-status', { kind: 'primary',
        attrs: { id: row.deal_id, status: 'accepted', current: row.status, surface: 'list' } })}</td>` :
        `<td role="cell" data-label="Оплата">${paymentBadge(row)}</td>`}</tr>`).join('')}</tbody></table></div>`;
}
function clientsContent() {
  const queue = state.page === 'queue';
  const filter = state.filters;
  const select = (name, label, entries) => `<label class="visually-hidden" for="filter-${name}">${label}</label>
    <select id="filter-${name}" data-filter="${name}">${makeOptions(entries, filter[name])}</select>`;
  return `${heading(queue ? 'Передачи' : 'Клиенты',
    queue ? 'Очередь клиентов, которых можно принять в работу.' : 'Контакты, переписка и история заказов.',
    !queue ? button('Новый клиент', 'add-client', { kind: 'primary', glyph: 'plus' }) : '')}
    <section class="panel">
      <div class="table-toolbar">
        <label class="search">${icon('search')}<span class="visually-hidden">Поиск клиента</span>
          <input data-filter="query" placeholder="Имя, телефон или @username" type="search" value="${esc(filter.query)}"></label>
        ${!queue ? select('status', 'Статус', [['', 'Все статусы'], ...Object.entries(status).map(([key, value]) => [key, value[0]])]) : ''}
        ${leader() ? select('owner', 'Менеджер', [['', 'Все менеджеры'], ...state.team.map(row => [row.id, row.name])]) : ''}
        ${!queue ? select('follow', 'Следующее касание', [['', 'Касания'], ['today', 'На сегодня'], ['overdue', 'Просрочены']]) +
          select('payment', 'Оплата', [['', 'Оплата'], ['paid', 'Оплачено'], ['waiting', 'Ждёт оплаты'], ['adjusted', 'Скорректировано']]) +
          select('archived', 'Архив', [['active', 'Рабочие'], ['archive', 'Архив'], ['all', 'Все карточки']]) : ''}
      </div>
      <div id="client-rows">${contactTable()}</div>
    </section>`;
}

function financeContent(data) {
  const isLeader = leader();
  const [list, payouts] = [data.deals, data.payouts];
  const payStates = { processing: ['В работе', 'amber'], paid: ['Проведена', 'green'], cancelled: ['Отменена', 'gray'] };
  const recipients = new Set(list.filter(row => row.available_cents > 0).map(row => row.manager_id));
  return `${heading('Начисления и выплаты',
    isLeader ? 'Комиссии по оплаченным заказам и история переводов.' : 'Ваши комиссии по оплаченным заказам и проведённые переводы.',
    isLeader ? button('Собрать выплату', 'start-payout', { kind: 'primary', glyph: 'wallet' }) : '')}
    <div class="stats-grid">
      ${stat('Начислено всего', money(data.totals.earned_cents), 'percent', 'purple')}
      ${stat('Доступно к выплате', money(data.totals.available_cents), 'wallet')}
      ${stat('Выплаты в работе', money(data.totals.processing_cents), 'clock', 'amber')}
      ${stat('Выплачено', money(data.totals.paid_cents), 'check', 'green')}
    </div>
    <section class="panel"><div class="panel-top"><div><h2>Начисления</h2>
      <p>${isLeader && recipients.size ? 'Готовы к выплате · ' + recipients.size + ' из команды' : 'После полной оплаты клиента'}</p></div></div>
      ${list.length ? `<div class="table-wrap"><table><thead><tr><th>Заказ</th>${isLeader ? '<th>Менеджер</th>' : ''}<th>Оплата</th>
        <th>Ставка</th><th>Комиссия</th><th>Статус</th>${isLeader ? '<th>Корректировка</th>' : ''}</tr></thead><tbody>
      ${list.map(row => `<tr><td>${row.client_id ? `<button class="row-link" type="button" data-action="open-client" data-id="${row.client_id}"><strong>${esc(row.title)}</strong></button>` :
        `<strong>${esc(row.title)}</strong>`}<small class="cell-note">${esc(row.client_name)}</small></td>
        ${isLeader ? `<td>${esc(row.manager_name)}</td>` : ''}<td class="number">${money(row.paid_cents)}</td>
        <td>${percent(row.rate_bp)}<small class="cell-note">с ${dateLabel(row.rate_week)}</small></td>
        <td class="number">${money(row.commission_cents)}</td>
        <td><span class="badge ${row.payout_id ? 'green' : row.processing_id ? 'amber' : 'blue'}">${row.payout_id ? 'Выплачено' :
          row.processing_id ? 'В работе' : row.available_cents ? 'К выплате' : 'Без начисления'}</span></td>
        ${isLeader ? `<td class="${row.adjustment_cents ? 'overdue number' : ''}">${row.adjustment_cents ? money(row.adjustment_cents) : '—'}</td>` : ''}</tr>`).join('')}
      </tbody></table></div>` : empty('Начислений пока нет', 'Они появятся после подтверждения оплаты заказа.')}
    </section>
    <section class="panel"><div class="panel-top"><div><h2>Выплаты</h2><p>Дата, состав и статус каждого перевода</p></div></div>
      ${payouts.length ? `<div class="payout-list">${payouts.map(payout => `<details class="payout">
        <summary><span><strong>Выплата №${payout.id}</strong><small>${isLeader ? esc(payout.manager_name) + ' · ' : ''}${dateLabel(payout.paid_at ?? payout.created_at)}</small></span>
          <span class="badge ${payStates[payout.status][1]}">${payStates[payout.status][0]}</span><strong class="number">${money(payout.total_cents)}</strong></summary>
        <div class="payout-detail">${isLeader ? `<p>${payout.status === 'processing' ? 'Ведёт' : 'Руководитель'} · ${esc(payout.leader_name)}</p>` : ''}
          ${payout.items.map(item => `<div class="payout-line"><span>${esc(item.client_name)} · ${esc(item.title)}</span>
            <strong class="number">${money(item.amount_cents)}</strong></div>`).join('')}
          ${payout.note ? `<p>${esc(payout.note)}</p>` : ''}
          ${isLeader && payout.status === 'processing' && payout.leader_id === state.user.id ? `<div class="actions">
            ${button('Отметить перевод', 'finish-payout', { kind: 'primary', attrs: { id: payout.id, status: 'paid' } })}
            ${button('Отменить выплату', 'finish-payout', { attrs: { id: payout.id, status: 'cancelled' } })}</div>` : ''}</div>
      </details>`).join('')}</div>` : empty('Выплат пока нет')}
    </section>`;
}

function templatesContent() {
  const card = (template, source) => {
    const attrs = { id: template.id, source };
    return `<article class="template-card${template.id === 'full-intro' ? ' template-card-wide' : ''}"><h3>${esc(template.title)}</h3>
      <p class="multiline template-message">${esc(template.body)}</p>
      <div class="actions">${button('Копировать текст', 'copy-template', { attrs })}
        ${source === 'example' ? button('В мои черновики', 'edit-template', { kind: 'plain', attrs }) :
          button('Редактировать', 'edit-template', { kind: 'plain', attrs }) +
          button('Удалить', 'delete-template', { kind: 'plain', attrs })}</div>
    </article>`;
  };
  return `${heading('Шаблоны сообщений', 'Можете составлять свои текста. Делайте так, как чувствуете и как продается',
    button('Новый черновик', 'add-template', { kind: 'primary', glyph: 'plus' }))}
    <section class="panel">
      <div class="panel-top"><div><h2>Мои черновики</h2><p>Доступны только вам.</p></div></div>
      ${state.templates.length ? `<div class="template-grid">${state.templates.map(template => card(template, 'draft')).join('')}</div>` :
        empty('Черновиков пока нет', 'Создайте свой или возьмите за основу готовый пример.')}
    </section>
    <section class="panel">
      <div class="panel-top"><h2>Готовые примеры</h2></div>
      <div class="template-grid">${templateExamples.map(template => card(template, 'example')).join('')}</div>
    </section>`;
}

function teamContent() {
  return `${heading('Команда и ставки', 'Доступ менеджеров и проценты на текущую и следующую неделю.',
    button('Добавить менеджера', 'add-manager', { kind: 'primary', glyph: 'plus' }))}
    <section class="panel"><div class="panel-top"><div><h2>Менеджеры</h2><p>Неделя с понедельника по воскресенье по Москве</p></div></div>
      ${state.team.length ? `<div class="team-list">${state.team.map(person => `<article class="team-card">
        <div class="team-card-top"><div class="cell-person">${personAvatar(person.name)}<span><strong>${esc(person.name)}</strong>
          <small>${esc(person.login)}</small></span></div><span class="badge ${person.active ? 'green' : 'gray'}">${person.active ? 'Активен' : 'Доступ закрыт'}</span></div>
        <div class="team-rate"><span>Текущая ставка</span><strong>${percent(person.rate?.rate_bp)}</strong>
          ${person.rate ? `<small>Установлена с ${dateLabel(person.rate.week)}</small>` : '<small>Задайте ставку перед первой передачей</small>'}</div>
        <div class="actions">${button('Задать ставку', 'set-rate', { kind: 'primary', attrs: { id: person.id } })}
          ${button('Доступ', 'manager-access', { attrs: { id: person.id } })}</div>
        ${person.rates.length ? `<details class="rate-history"><summary>История ставок</summary>${person.rates.map(row =>
          `<div><span>с ${dateLabel(row.week, { day: 'numeric', month: 'long', year: 'numeric' })}</span><strong>${percent(row.rate_bp)}</strong></div>`).join('')}</details>` : ''}
      </article>`).join('')}</div>` : empty('В команде пока нет менеджеров')}</section>`;
}

function render() {
  if (!state.user) return showLogin();
  if (state.user.must_change) {
    app.innerHTML = `<main class="password-required">${brand()}<h1>Смените временный пароль</h1>
      <p>После смены пароля откроется рабочий кабинет.</p>${button('Сменить пароль', 'password', { kind: 'primary' })}
      ${button('Выйти', 'logout', { kind: 'plain' })}</main>`;
    return;
  }
  const pages = { overview: () => overviewContent(state.data), clients: clientsContent, queue: clientsContent,
    templates: templatesContent, finance: () => financeContent(state.data), team: teamContent };
  app.innerHTML = shell(pages[state.page]());
}

let loadId = 0;
async function refresh() {
  if (!state.user || state.user.must_change) return render();
  const id = ++loadId;
  const page = state.page;
  const dataPath = page === 'overview' ? 'overview?' + new URLSearchParams(
    Object.entries(state.report).filter(([, value]) => value)) : page === 'finance' || !leader() ? 'finance' : undefined;
  const [data, clients, team, notifications, templates] = await Promise.all([
    dataPath ? api(dataPath) : Promise.resolve(null),
    ['clients', 'queue'].includes(page) ? api('clients') : Promise.resolve(state.clients),
    leader() ? api('team') : Promise.resolve([]),
    api('notifications'),
    page === 'templates' ? api('templates') : Promise.resolve([]),
  ]);
  if (id !== loadId || page !== state.page || !state.user) return;
  Object.assign(state, { data, clients, team, notifications, templates });
  render();
}
function navigate(page) {
  if (!sections[page] || !canOpenPage(page)) return;
  if (page !== state.page && ['clients', 'queue'].includes(page)) {
    state.filters = { query: '', status: '', owner: '', payment: '', follow: '', archived: 'active' };
  }
  state.page = page;
  state.notificationOpen = false;
  return refresh();
}

function openDialog(title, content, drawer = false) {
  dialog.classList.toggle('drawer', drawer);
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${esc(title)}</h2>
    <button type="button" class="icon-button close" data-action="close" aria-label="Закрыть">×</button></div>${content}`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

function orderActions(client, deal, isLatest) {
  if (client.archived) return '';
  const actions = [];
  const next = { sent: 'handoff', talking: 'handoff', no_reply: 'handoff', returned: 'handoff',
    handoff: 'accepted', accepted: 'working', working: 'won' }[deal.status];
  if (isLatest && deal.next_statuses.includes(next)) {
    actions.push(button(next === 'working' ? 'В работу' : stageLabel(next), 'deal-status',
      { kind: 'primary', attrs: { id: deal.id, status: next, current: deal.status, surface: 'card' } }));
  }
  if (leader() && deal.status === 'won') {
    actions.push(deal.paid_at ? button('Скорректировать оплату', 'payment', { attrs: { id: deal.id, mode: 'adjust' } }) :
      button('Подтвердить оплату', 'payment', { kind: 'primary', attrs: { id: deal.id, mode: 'confirm' } }));
  }
  return actions.length ? `<div class="actions">${actions.join('')}</div>` : '';
}

function clientContent(client) {
  const latest = client.deals[0];
  const mayArchive = ['no_reply', 'rejected', 'cancelled'].includes(latest.status) || (latest.status === 'won' && latest.paid_at);
  const readyForAnother = ['cancelled', 'rejected'].includes(latest.status) || (latest.status === 'won' && latest.paid_at);
  return `<div class="drawer-content">
    <div class="client-summary"><div class="cell-person">${personAvatar(client.name)}<div><strong>${esc(client.contact)}</strong>
      <small>${channels[client.channel]}${leader() ? ' · ' + esc(client.owner_name) : ''}</small></div></div>
      <div class="client-status"><span>Статус клиента${client.archived ? ' · архив' : ''}</span>
        ${statusControl(latest, client.name)}</div></div>
    <p class="form-error drawer-feedback" role="alert" hidden></p>
    <div class="actions">${button('Редактировать', 'edit-client')}
      ${leader() ? button('Сменить менеджера', 'reassign') : ''}
      ${client.archived ? button('Вернуть из архива', 'archive', { attrs: { mode: 'restore' } }) :
        mayArchive ? button('В архив', 'archive', { attrs: { mode: 'archive' } }) : ''}
      ${readyForAnother && !client.archived ? button('Новый заказ', 'add-order', { kind: 'primary', glyph: 'plus' }) : ''}</div>
    <section class="drawer-section"><h3>Контакт и пожелания</h3>
      <p class="multiline">${esc(client.notes) || 'Пожелания пока не добавлены.'}</p>
      <p class="detail-inline">${icon('clock')} Следующее касание <strong>${dateLabel(client.next_contact)}</strong></p></section>
    <section class="drawer-section"><h3>Заказы <span class="inline-count">${client.deals.length}</span></h3>
      ${client.deals.map((deal, index) => `<article class="deal-card"><div class="deal-title">
        <div><strong>${esc(deal.title)}</strong><small>№${deal.id} · ${dateLabel(deal.created_at)}</small></div>${badge(deal.status)}</div>
        ${deal.leader_name ? `<p>Ведёт ${esc(deal.leader_name)}</p>` : ''}
        ${leader() && deal.manager_name ? `<p>Процент за заказ получает ${esc(deal.manager_name)}</p>` : ''}
        ${deal.handoff_note ? `<p class="multiline"><strong>Комментарий при передаче</strong><br>${esc(deal.handoff_note)}</p>` : ''}
        ${deal.return_note ? `<p class="multiline return-note"><strong>Уточнение руководителя</strong><br>${esc(deal.return_note)}</p>` : ''}
        ${deal.close_reason ? `<p>Причина закрытия · ${esc(deal.close_reason)}</p>` : ''}
        ${deal.rate_bp != null ? `<p>Зафиксированный процент <strong>${percent(deal.rate_bp)}</strong> · неделя с ${dateLabel(deal.rate_week)}</p>` : ''}
        ${deal.price_cents ? `<p class="detail-inline">Стоимость <strong>${money(deal.price_cents)}</strong> ${paymentBadge(deal)}</p>` : ''}
        ${deal.paid_at ? `<p class="detail-inline">Оплачено <strong>${money(deal.paid_cents)}</strong> · Комиссия <strong>${money(deal.commission_cents)}</strong></p>` : ''}
        ${index === 0 || deal.status === 'won' ? orderActions(client, deal, index === 0) : ''}</article>`).join('')}
    </section>
    <section class="drawer-section"><h3>История действий</h3><ol class="timeline">${client.history.map(item => `<li>
      <div><strong>${esc(statusHistory[item.type] ?? item.type)}</strong><small>${dateLabel(item.created_at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${esc(item.actor)}</small></div>
      ${item.note ? `<p class="multiline">${esc(item.note)}</p>` : ''}</li>`).join('')}</ol></section>
  </div>`;
}
async function openClient(id) {
  state.client = await api('clients/' + id);
  openDialog(state.client.name, clientContent(state.client), true);
}

let modalSubmit;
let returnToClient = false;

function inputControl({ name, label, type = 'text', value = '', required = false, entries, placeholder = '', max, min, step, autocomplete }) {
  const common = `name="${name}" ${required ? 'required' : ''}`;
  const field = entries ? `<select ${common}>${makeOptions(entries, value)}</select>` :
    type === 'textarea' ? `<textarea ${common} rows="4" maxlength="${max ?? 5000}"
      placeholder="${esc(placeholder)}">${esc(value)}</textarea>` :
    `<input ${common} type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}"
      ${max ? `maxlength="${max}"` : ''} ${min != null ? `min="${min}"` : ''} ${step ? `step="${step}"` : ''}
      ${autocomplete ? `autocomplete="${autocomplete}"` : ''}>`;
  return `<label>${esc(label)}${field}</label>`;
}

function formDialog(title, fields, submit, { back = false, message = '', label = 'Сохранить' } = {}) {
  modalSubmit = submit;
  returnToClient = back;
  openDialog(title, `<form id="modal-form" class="fields modal-form">
    ${message ? `<p class="form-message">${esc(message)}</p>` : ''}${fields.map(inputControl).join('')}
    <p class="form-error" role="alert" hidden></p>
    <div class="actions"><button class="button primary" type="submit">${esc(label)}</button>${button('Отмена', back ? 'back-to-client' : 'close')}</div>
  </form>`);
}
function confirmDialog(title, message, submit, { back = false, label = 'Подтвердить' } = {}) {
  formDialog(title, [], submit, { back, message, label });
}
function closeDialog() {
  if (dialog.open) dialog.close();
  returnToClient = false;
}
function showClient(detail) {
  state.client = detail;
  returnToClient = false;
  openDialog(detail.name, clientContent(detail), true);
}
async function save(path, data, message = 'Изменения сохранены', keepClient = false) {
  const result = await api(path, data);
  if (keepClient) showClient(result);
  else closeDialog();
  notify(message);
  await refresh();
  return result;
}
const clientPath = suffix => 'clients/' + state.client.id + '/' + suffix;
const dealPath = (id, suffix) => 'deals/' + id + '/' + suffix;
const activeManagers = () => state.team.filter(person => person.active).map(person => [person.id, person.name]);

function clientForm(client) {
  if (!client && leader() && !activeManagers().length) {
    openDialog('Новый клиент', `<div class="modal-form"><p>Сначала добавьте активного менеджера, чтобы закрепить за ним клиента.</p>
      <div class="actions">${button('Добавить менеджера', 'add-manager', { kind: 'primary' })}</div></div>`);
    return;
  }
  const fields = [
    { name: 'name', label: 'Имя или название клиента', value: client?.name, max: 120, required: true },
    { name: 'channel', label: 'Канал связи', entries: Object.entries(channels), value: client?.channel ?? 'telegram' },
    { name: 'contact', label: 'Контакт', value: client?.contact, placeholder: '@username, номер или ссылка', max: 300, required: true },
    ...(!client ? [{ name: 'title', label: 'Название заказа', placeholder: 'Сайт', max: 140 }] : []),
    ...(!client && leader() ? [{ name: 'owner_id', label: 'Менеджер', entries: activeManagers(), required: true }] : []),
    { name: 'next_contact', label: 'Следующее касание', type: 'date', value: client?.next_contact },
    { name: 'notes', label: 'Пожелания и важное из переписки', type: 'textarea', value: client?.notes },
  ];
  formDialog(client ? 'Редактировать клиента' : 'Новый клиент', fields,
    data => save(client ? clientPath('edit') : 'clients', data, client ? 'Карточка обновлена' : 'Клиент добавлен', true),
    { back: !!client, label: client ? 'Сохранить' : 'Добавить клиента' });
}

function dealStatusForm(id, code, current, surface) {
  const title = stageLabel(code);
  const inCard = surface === 'card';
  const fields = [];
  if (code === 'won') fields.push({ name: 'price', label: 'Полная стоимость сайта, ₽', type: 'number', min: '0.01', step: '0.01', required: true });
  if (code === 'handoff' || code === 'returned') fields.push({
    name: 'note', label: 'Комментарий', type: 'textarea', max: 2500, required: true,
    placeholder: code === 'handoff' ? 'Что хочет клиент и о чём вы договорились' : 'Что нужно уточнить у клиента',
  });
  if (['rejected', 'cancelled'].includes(code)) fields.push({
    name: 'reason', label: 'Причина', entries: [['', 'Выберите причину'], ...reasons.map(reason => [reason, reason])], required: true,
  });
  const submit = data => save(dealPath(id, 'status'), { ...data, status: code, from_status: current }, 'Статус обновлён', inCard);
  return fields.length ? formDialog(title, fields, submit, { back: inCard, label: title }) : submit({});
}
function paymentForm(id, mode) {
  const deal = state.client.deals.find(row => row.id === Number(id));
  if (mode === 'confirm') {
    formDialog('Подтвердить полную оплату', [
      { name: 'date', label: 'Дата оплаты', type: 'date', value: day(), required: true },
    ], data => save(dealPath(id, 'payment'), data, 'Оплата подтверждена', true),
    { back: true, message: 'Полная стоимость сайта ' + money(deal.price_cents) + '. CRM зафиксирует статус заказа и рассчитает комиссию.',
      label: 'Подтвердить оплату' });
    return;
  }
  formDialog('Скорректировать оплату', [
    { name: 'amount', label: 'Фактически осталось оплачено, ₽', type: 'number', min: 0, step: '0.01', required: true, value: deal.paid_cents / 100 },
    { name: 'note', label: 'Причина корректировки', type: 'textarea', max: 2000, required: true },
  ], data => save(dealPath(id, 'adjustment'), data, 'Оплата скорректирована', true), { back: true });
}

function credentials(result) {
  openDialog('Временный пароль', `<div class="modal-form"><p>Передайте пароль менеджеру. CRM попросит сменить его при первом входе.</p>
    <dl class="credentials"><dt>Логин</dt><dd>${esc(result.login)}</dd><dt>Пароль</dt><dd><code>${esc(result.password)}</code></dd></dl>
    <div class="actions">${button('Готово', 'close', { kind: 'primary' })}</div></div>`);
}
async function signIn(data) {
  const result = await api('login', data);
  Object.assign(state, { user: result.user, page: 'overview', report: { start: '', end: '', manager: '' }, reportPeriod: 'week', notificationOpen: false });
  await refresh();
  if (state.user.must_change) passwordForm();
}
function clearAccount() {
  ++loadId;
  Object.assign(state, { user: null, data: null, clients: [], team: [], notifications: [], templates: [], client: null, notificationOpen: false });
  closeDialog();
  showLogin();
}
function passwordForm() {
  formDialog('Сменить пароль', [
    { name: 'current', label: 'Текущий пароль', type: 'password', autocomplete: 'current-password', required: true },
    { name: 'password', label: 'Новый пароль', type: 'password', autocomplete: 'new-password', required: true },
    { name: 'repeat', label: 'Повторите новый пароль', type: 'password', autocomplete: 'new-password', required: true },
  ], async data => {
    if (data.password !== data.repeat) throw new Error('Пароли должны совпадать.');
    state.user = (await api('account/password', { current: data.current, password: data.password })).user;
    closeDialog();
    notify('Пароль изменён');
    await refresh();
  }, { message: 'Минимум 10 символов.' });
}
function setPeriod(form) {
  const data = Object.fromEntries(new FormData(form));
  const previous = state.reportPeriod;
  state.reportPeriod = data.period;
  state.report.manager = data.manager;
  if (data.period === 'month') {
    state.report.start = day().slice(0, 7) + '-01';
    state.report.end = day();
  } else if (data.period === 'week') {
    state.report.start = '';
    state.report.end = '';
  } else if (previous === 'custom') {
    state.report.start = data.start;
    state.report.end = data.end;
  }
  return refresh();
}

function findTemplate(id, source) {
  const collection = source === 'example' ? templateExamples : state.templates;
  const template = collection.find(item => String(item.id) === id);
  if (!template) throw new Error('Черновик не найден.');
  return template;
}

function templateForm(template, editing = false) {
  return formDialog(editing ? 'Редактировать черновик' : 'Новый черновик', [
    { name: 'title', label: 'Название', value: template?.title, max: 120, required: true, placeholder: 'Например, сообщение после демо' },
    { name: 'body', label: 'Текст сообщения', value: template?.body, type: 'textarea', max: 4000, required: true },
  ], data => save(editing ? 'templates/' + template.id + '/edit' : 'templates', data, 'Черновик сохранён'),
  { label: 'Сохранить черновик' });
}

async function copyTemplate(id, source) {
  const { body } = findTemplate(id, source);
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(body);
      notify('Текст скопирован');
      return;
    } catch {}
  }
  openDialog('Копировать текст', `<div class="fields modal-form"><p>Выделите и скопируйте текст.</p>
    <label>Текст сообщения<textarea readonly rows="7">${esc(body)}</textarea></label></div>`);
  dialog.querySelector('textarea').select();
}

const actions = {
  navigate: ({ page }) => navigate(page),
  'toggle-menu': () => document.querySelector('.layout').classList.toggle('menu-open'),
  close: closeDialog,
  logout: async () => { await api('logout', {}); clearAccount(); },
  'demo-login': ({ login }) => signIn({ login, password: 'SientDemo!2026' }),
  'add-client': () => clientForm(null),
  'add-template': () => templateForm(),
  'edit-template': ({ id, source }) => templateForm(findTemplate(id, source), source === 'draft'),
  'copy-template': ({ id, source }) => copyTemplate(id, source),
  'delete-template': ({ id, source }) => {
    const template = findTemplate(id, source);
    return confirmDialog('Удалить черновик', 'Удалить «' + template.title + '» из ваших черновиков?',
      () => save('templates/' + id + '/delete', {}, 'Черновик удалён'), { label: 'Удалить' });
  },
  'edit-client': () => clientForm(state.client),
  'open-client': ({ id }) => openClient(id),
  'back-to-client': () => showClient(state.client),
  'add-order': () => formDialog('Новый заказ', [{ name: 'title', label: 'Название заказа', required: true, max: 140 }],
    data => save(clientPath('deals'), data, 'Заказ добавлен', true), { back: true, label: 'Добавить заказ' }),
  reassign: () => formDialog('Сменить менеджера', [
    { name: 'owner_id', label: 'Ответственный', entries: activeManagers(), value: state.client.owner_id, required: true },
  ], data => save(clientPath('owner'), data, 'Менеджер назначен', true), { back: true }),
  archive: ({ mode }) => save(clientPath(mode), {}, mode === 'archive' ? 'Карточка в архиве' : 'Карточка вернулась в работу', true),
  'deal-status': ({ id, status: stage, current, surface }) => dealStatusForm(id, stage, current, surface),
  payment: ({ id, mode }) => paymentForm(id, mode),
  'add-manager': () => formDialog('Добавить менеджера', [
    { name: 'name', label: 'Имя и фамилия', required: true, max: 100 },
    { name: 'login', label: 'Логин', required: true, max: 50, placeholder: 'Латиница и цифры' },
    { name: 'rate', label: 'Ставка этой недели, %', type: 'number', min: 0, step: '0.01' },
  ], async data => {
    const result = await api('team', data);
    await refresh();
    credentials(result);
  }, { label: 'Создать аккаунт' }),
  'manager-access': ({ id }) => {
    const person = state.team.find(row => row.id === Number(id));
    openDialog('Доступ · ' + person.name, `<div class="modal-form">
      <p>Логин <strong>${esc(person.login)}</strong></p><div class="actions">
        ${button('Выдать временный пароль', 'reset-manager', { attrs: { id } })}
        ${button(person.active ? 'Отключить доступ' : 'Восстановить доступ', 'toggle-manager', { attrs: { id, mode: person.active ? 'deactivate' : 'activate' } })}
      </div></div>`);
  },
  'reset-manager': ({ id }) => confirmDialog('Выдать временный пароль', 'Действующие сеансы менеджера завершатся.', async () => {
    const result = await api('team/' + id + '/access', { action: 'reset' });
    credentials(result);
  }, { label: 'Выдать пароль' }),
  'toggle-manager': ({ id, mode }) => confirmDialog(mode === 'activate' ? 'Восстановить доступ' : 'Отключить доступ',
    mode === 'activate' ? 'Менеджер снова сможет входить в CRM.' : 'Сеансы менеджера завершатся. Карточки можно переназначить в разделе «Клиенты».',
    () => save('team/' + id + '/access', { action: mode })),
  'set-rate': ({ id }) => {
    const person = state.team.find(row => row.id === Number(id));
    const monday = new Date(day() + 'T00:00:00Z');
    const current = plusDays(day(), -((monday.getUTCDay() + 6) % 7));
    const next = plusDays(current, 7);
    formDialog('Ставка · ' + person.name, [
      { name: 'week', label: 'Неделя', entries: [[current, 'Текущая · с ' + dateLabel(current)], [next, 'Следующая · с ' + dateLabel(next)]], value: current },
      { name: 'rate', label: 'Процент за заказ', type: 'number', min: 0, step: '0.01', value: person.rate ? person.rate.rate_bp / 100 : '', required: true },
    ], data => save('team/' + id + '/rate', data, 'Ставка сохранена'));
  },
  'start-payout': () => {
    const ids = new Set(state.data.deals.filter(row => row.available_cents > 0).map(row => row.manager_id));
    if (!ids.size) return notify('Пока нет начислений к выплате.');
    formDialog('Собрать выплату', [
      { name: 'manager_id', label: 'Менеджер', entries: state.team.filter(person => ids.has(person.id)).map(person => [person.id, person.name]), required: true },
      { name: 'through', label: 'Включить оплаты по дату', type: 'date', value: day(), required: true },
    ], data => save('payouts', data, 'Выплата взята в работу'), { message: 'CRM соберёт доступные начисления до указанной даты включительно.', label: 'Взять в работу' });
  },
  'finish-payout': ({ id, status: action }) => {
    const paid = action === 'paid';
    const payout = state.data.payouts.find(row => row.id === Number(id));
    formDialog(paid ? 'Подтвердить перевод' : 'Отменить выплату', [
      { name: 'note', label: paid ? 'Комментарий к переводу' : 'Причина отмены', type: 'textarea', max: 1000, required: !paid },
    ], data => save('payouts/' + id + '/finish', { ...data, action }, paid ? 'Выплата проведена' : 'Выплата отменена'),
    { message: paid ? 'Подтвердите после перевода ' + money(payout.total_cents) + ' менеджеру ' + payout.manager_name + '.' :
      'Начисления вернутся в список доступных к выплате.', label: paid ? 'Перевод выполнен' : 'Отменить выплату' });
  },
  notifications: async () => {
    state.notifications = await api('notifications');
    state.notificationOpen = !state.notificationOpen;
    render();
  },
  'mark-notifications': async () => {
    await api('notifications/seen', {});
    state.notifications = await api('notifications');
    render();
  },
  'notification-item': async ({ id }) => {
    state.notificationOpen = false;
    render();
    if (id) await openClient(id);
    else await navigate('finance');
  },
  account: () => openDialog('Мой аккаунт', `<div class="modal-form"><div class="cell-person">${personAvatar(state.user.name)}
    <span><strong>${esc(state.user.name)}</strong><small>${esc(state.user.login)}</small></span></div>
    <div class="actions">${button('Сменить пароль', 'password')}${button('Выйти', 'logout')}</div></div>`),
  password: passwordForm,
};

document.addEventListener('click', async event => {
  const target = event.target.closest('button[data-action]');
  const action = actions[target?.dataset.action];
  if (!action) return;
  target.disabled = true;
  try {
    await action(target.dataset);
  } catch (error) {
    handleActionError(error);
  } finally {
    target.disabled = false;
  }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!['login-form', 'modal-form', 'report-form'].includes(form.id)) return;
  event.preventDefault();
  const submit = form.querySelector('[type="submit"]');
  const errors = form.querySelector('.form-error');
  if (submit) submit.disabled = true;
  if (errors) errors.hidden = true;
  try {
    if (form.id === 'report-form') await setPeriod(form);
    else await (form.id === 'login-form' ? signIn : modalSubmit)(Object.fromEntries(new FormData(form)));
  } catch (error) {
    if (error.status === 401 && state.user) clearAccount();
    if (errors && errors.isConnected) {
      errors.textContent = error.message;
      errors.hidden = false;
    } else notify(error.message, true);
  } finally {
    if (submit) submit.disabled = false;
  }
});
document.addEventListener('input', event => {
  const key = event.target.dataset.filter;
  if (!key) return;
  state.filters[key] = event.target.value;
  document.querySelector('#client-rows').innerHTML = contactTable();
});
document.addEventListener('change', async event => {
  if (['report-period', 'report-manager'].includes(event.target.id)) {
    setPeriod(event.target.form).catch(error => notify(error.message, true));
  }
  const { statusDeal, current, surface } = event.target.dataset;
  if (!statusDeal || current === event.target.value) return;
  const stage = event.target.value;
  event.target.value = current;
  event.target.disabled = true;
  try {
    await dealStatusForm(statusDeal, stage, current, surface);
  } catch (error) {
    handleActionError(error);
  } finally {
    event.target.disabled = false;
  }
});
dialog.addEventListener('cancel', event => {
  if (!returnToClient) return;
  event.preventDefault();
  showClient(state.client);
});

async function initialize() {
  [state.config, state.user] = await Promise.all([
    api('config'),
    api('me').then(result => result.user).catch(error => {
      if (error.status === 401) return null;
      throw error;
    }),
  ]);
  await refresh();
}
initialize().catch(error => {
  app.innerHTML = `<main class="password-required"><h1>CRM недоступна</h1><p>${esc(error.message)}</p></main>`;
});
setInterval(async () => {
  if (!state.user || state.user.must_change || document.hidden) return;
  const userId = state.user.id;
  try {
    const notices = await api('notifications');
    if (state.user?.id !== userId) return;
    const changed = JSON.stringify(notices) !== JSON.stringify(state.notifications);
    state.notifications = notices;
    if (!changed) return;
    const bell = document.querySelector('.bell');
    if (state.notificationOpen) render();
    else if (bell) {
      const unread = notices.some(item => !item.seen);
      bell.setAttribute('aria-label', 'Уведомления' + (unread ? ', есть новые' : ''));
      bell.innerHTML = icon('bell') + (unread ? '<b></b>' : '');
    }
  } catch (error) {
    if (error.status === 401) clearAccount();
  }
}, 15000);



