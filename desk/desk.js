/* Calvine Desk: tickets, customers, devices, checklists, screen shares, quotes and invoices.
   Everything is stored in the calvine-desk Supabase project. Row-level security only lets the
   owner's account in, and only after the 2-step code. This file never builds HTML from data:
   every value goes in as text through h(). */
(function () {
  'use strict';
  var CFG = window.DESK_CONFIG;
  var sb = window.supabase.createClient(CFG.url, CFG.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' }
  });
  window.__desk = sb; // handy for testing in the console

  /* ---------- Small helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'selected' || k === 'disabled') el[k] = !!v;
      else if (k === 'dataset') Object.keys(v).forEach(function (d) { el.dataset[d] = v[d]; });
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { add(el, k); }); return; }
    el.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function opt(value, label, sel) { return h('option', { value: value, selected: String(sel) === String(value) }, label); }

  var TZ = 'America/Los_Angeles';
  function fmtDate(d) { if (!d) return ''; var x = new Date(d.length === 10 ? d + 'T12:00:00' : d); return x.toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' }); }
  function fmtWhen(d) { if (!d) return ''; return new Date(d).toLocaleString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  function ago(d) {
    var s = (Date.now() - new Date(d).getTime()) / 1000;
    if (s < 90) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' hr ago'; if (s < 86400 * 7) return Math.round(s / 86400) + ' days ago';
    return fmtDate(d);
  }
  // A datetime-local input value in Pacific time, and back.
  function toLocalInput(d) {
    if (!d) return '';
    var p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(d));
    var g = {}; p.forEach(function (x) { g[x.type] = x.value; });
    return g.year + '-' + g.month + '-' + g.day + 'T' + g.hour + ':' + g.minute;
  }
  function fromLocalInput(v) {
    if (!v) return null;
    // Find the UTC moment whose Pacific wall time equals v (handles daylight time).
    var guess = new Date(v + ':00Z');
    for (var i = 0; i < 2; i++) {
      var shown = toLocalInput(guess.toISOString());
      var diff = new Date(v + ':00Z') - new Date(shown + ':00Z');
      guess = new Date(guess.getTime() + diff);
    }
    return guess.toISOString();
  }
  function today() { return toLocalInput(new Date().toISOString()).slice(0, 10); }
  var money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  function $$(n) { return money.format(Number(n) || 0); }
  function num(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function hm(min) { min = Math.round(min || 0); return Math.floor(min / 60) + ':' + String(min % 60).padStart(2, '0'); }
  function niceHours(min) { var hh = Math.floor(min / 60), mm = min % 60; return (hh ? hh + ' hr ' : '') + (mm || !hh ? mm + ' min' : ''); }

  var toastTimer;
  function toast(msg, err) {
    var t = $('toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, err ? 6000 : 2200);
  }
  function friendly(e) {
    var m = (e && (e.message || e.error_description)) || String(e);
    if (/JWT|aal|row-level security|permission denied/i.test(m)) return 'Locked. Sign in again with your 2-step code.';
    if (/Failed to fetch|NetworkError/i.test(m)) return 'No connection. Check the internet and try again.';
    return m;
  }
  async function run(p) { var r = await p; if (r.error) throw r.error; return r.data; }
  function guard(fn) {
    return async function () {
      try { return await fn.apply(this, arguments); }
      catch (e) { console.error(e); toast(friendly(e), true); }
    };
  }
  async function copy(text, label) {
    try { await navigator.clipboard.writeText(text); toast((label || 'Copied') + '.'); }
    catch (e) { window.prompt('Copy this:', text); }
  }

  /* ---------- Words ---------- */
  var STATUS = { new: 'New', scheduled: 'Scheduled', working: 'Working on it', waiting_parts: 'Waiting on parts', waiting_customer: 'Waiting on them', done: 'Done, not paid', closed: 'Closed', cancelled: 'Cancelled' };
  var OPEN = ['new', 'scheduled', 'working', 'waiting_parts', 'waiting_customer', 'done'];
  var SOURCE = { manual: 'Added by me', web: 'Website form', remote_page: 'Screen-share page', email: 'Email', phone: 'Phone or text', in_person: 'In person' };
  var WHERE = { remote: 'Screen share', onsite: 'At their place', dropoff: 'Drop-off', unsure: 'Not decided' };
  var DEVICE = { desktop: 'Desktop', laptop: 'Laptop', phone: 'Phone', tablet: 'Tablet', console: 'Game console', printer: 'Printer', router: 'Router or modem', camera: 'Camera', other: 'Other', computer: 'Computer' };
  var CHECKS = [
    { id: 'backup', label: 'Back up first', hint: 'Copy their files off before touching the drive. Note where the copy is.' },
    { id: 'price_ok', label: 'Price approved', hint: 'They said yes to the price. Note how: email, text, or in person.' },
    { id: 'remote_off', label: 'Remote access removed', hint: 'RustDesk closed, no saved password, uninstalled if they want. N/A if no screen share.' },
    { id: 'wipe_log', label: 'Drive wipe logged', hint: 'Any drive wiped, kept, or recycled: serial, method, date. N/A if none.' }
  ];
  var RSTATUS = { requested: 'Requested', scheduled: 'Scheduled', connected: 'Connected now', done: 'Done', cancelled: 'Cancelled' };
  var DSTATUS = { draft: 'Draft', sent: 'Sent', approved: 'Approved', declined: 'Declined', paid: 'Paid', void: 'Void' };
  var PARTSTATUS = { needed: 'Needed', ordered: 'Ordered', arrived: 'Arrived', installed: 'Installed', returned: 'Returned' };
  var PAYMETHOD = { '': 'Not paid yet', cash: 'Cash', card: 'Card', square: 'Square link', venmo: 'Venmo', zelle: 'Zelle', check: 'Check', other: 'Other' };
  function pill(kind, labels) { return h('span', { class: 'pill ' + kind }, labels[kind] || kind); }

  /* ---------- Sign-in ---------- */
  var forms = ['loginForm', 'codeForm', 'enrollForm', 'newPassForm', 'notOwner'];
  var recovering = false, enrollFactorId = null, booted = false;
  function showGate(which, msg, ok) {
    $('app').hidden = true; $('gate').hidden = false;
    forms.forEach(function (f) { $(f).hidden = f !== which; });
    var m = $('gateMsg'); m.textContent = msg || ''; m.className = 'gate-msg' + (ok ? ' ok' : '');
    var first = $(which).querySelector('input:not([type=hidden])');
    if (first) setTimeout(function () { (which === 'loginForm' ? $('loginPass') : first).focus(); }, 30);
  }
  function gateErr(e) { $('gateMsg').className = 'gate-msg'; $('gateMsg').textContent = friendlyAuth(e); }
  function friendlyAuth(e) {
    var m = (e && e.message) || String(e);
    if (/Invalid login credentials/i.test(m)) return 'That email and password don\'t match.';
    if (/Invalid TOTP|invalid.*code|expired/i.test(m)) return 'That code didn\'t work. Wait for a fresh one and try again.';
    if (/rate limit|too many/i.test(m)) return 'Too many tries. Wait a few minutes.';
    return friendly(e);
  }

  async function decide() {
    var s = (await sb.auth.getSession()).data.session;
    if (!s) { showGate('loginForm'); return; }
    var aal = await run(sb.auth.mfa.getAuthenticatorAssuranceLevel());
    if (aal.currentLevel !== 'aal2') {
      if (aal.nextLevel === 'aal2') { showGate('codeForm'); return; }
      return startEnroll();
    }
    var who = await run(sb.rpc('desk_whoami'));
    if (!who.owner) { showGate('notOwner'); return; }
    if (recovering) { showGate('newPassForm', 'Code accepted. Now pick a new password.', true); return; }
    openApp();
  }

  async function startEnroll() {
    // Clear any half-finished setup, then make a fresh QR code.
    var f = await run(sb.auth.mfa.listFactors());
    for (var i = 0; i < (f.all || []).length; i++) {
      if (f.all[i].status !== 'verified') await sb.auth.mfa.unenroll({ factorId: f.all[i].id });
    }
    var e = await run(sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Calvine Desk ' + new Date().toISOString().slice(0, 16), issuer: 'Calvine Desk' }));
    enrollFactorId = e.id;
    $('enrollQr').src = e.totp.qr_code;
    $('enrollSecret').textContent = e.totp.secret;
    showGate('enrollForm');
  }

  $('loginForm').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var btn = this.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      await run(sb.auth.signInWithPassword({ email: $('loginEmail').value.trim(), password: $('loginPass').value }));
      $('loginPass').value = '';
      await decide();
    } catch (e) { gateErr(e); } finally { btn.disabled = false; }
  });
  $('codeForm').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var btn = this.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      var f = await run(sb.auth.mfa.listFactors());
      var totp = (f.totp || []).filter(function (x) { return x.status === 'verified'; });
      if (!totp.length) return startEnroll();
      var code = $('codeIn').value.replace(/\D/g, ''), ok = false, lastErr;
      // Try each authenticator (there can be a spare on a second phone).
      for (var i = 0; i < totp.length && !ok; i++) {
        var r = await sb.auth.mfa.challengeAndVerify({ factorId: totp[i].id, code: code });
        if (!r.error) ok = true; else lastErr = r.error;
      }
      if (!ok) throw lastErr;
      $('codeIn').value = '';
      await decide();
    } catch (e) { gateErr(e); } finally { btn.disabled = false; }
  });
  $('enrollForm').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var btn = this.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      await run(sb.auth.mfa.challengeAndVerify({ factorId: enrollFactorId, code: $('enrollCode').value.replace(/\D/g, '') }));
      $('enrollCode').value = '';
      toast('2-step codes are on.');
      await decide();
    } catch (e) { gateErr(e); } finally { btn.disabled = false; }
  });
  $('newPassForm').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var a = $('newPass1').value, b = $('newPass2').value;
    if (a.length < 12) return gateErr('Use at least 12 characters.');
    if (a !== b) return gateErr('The two passwords don\'t match.');
    try {
      await run(sb.auth.updateUser({ password: a }));
      recovering = false; $('newPass1').value = $('newPass2').value = '';
      history.replaceState(null, '', location.pathname + '#/');
      toast('Password saved.'); openApp();
    } catch (e) { gateErr(e); }
  });
  $('forgotBtn').addEventListener('click', async function () {
    var email = $('loginEmail').value.trim();
    if (!email) return gateErr('Type your email first.');
    try {
      await run(sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }));
      showGate('loginForm', 'If that\'s the shop address, a reset link is on its way. Open it on this device.', true);
    } catch (e) { gateErr(e); }
  });
  document.addEventListener('click', function (ev) {
    if (ev.target.closest('[data-signout]')) signOut();
  });
  async function signOut() {
    await sb.auth.signOut(); booted = false; cache = {};
    clear($('main')); showGate('loginForm', 'Signed out.', true);
  }
  sb.auth.onAuthStateChange(function (event) {
    if (event === 'PASSWORD_RECOVERY') { recovering = true; setTimeout(function () { decide().catch(gateErr); }, 0); }
    if (event === 'SIGNED_OUT' && booted) { booted = false; showGate('loginForm', 'Signed out.', true); }
  });

  // Lock the desk after 12 hours without use.
  var IDLE_MS = 12 * 3600 * 1000;
  function bump() { try { localStorage.setItem('desk-last', String(Date.now())); } catch (e) {} }
  function idleTooLong() { try { var t = +localStorage.getItem('desk-last'); return t && Date.now() - t > IDLE_MS; } catch (e) { return false; } }
  ['click', 'keydown'].forEach(function (t) { document.addEventListener(t, bump, { passive: true }); });

  /* ---------- App frame ---------- */
  function openApp() {
    $('gate').hidden = true; $('app').hidden = false;
    bump();
    if (!booted) { booted = true; window.addEventListener('hashchange', route); }
    route();
  }

  var cache = {};
  async function prices() { if (!cache.prices) cache.prices = await run(sb.from('price_list').select('*').order('sort')); return cache.prices; }
  async function zones() { if (!cache.zones) cache.zones = await run(sb.from('trip_zones').select('*').order('sort')); return cache.zones; }
  async function settings() { if (!cache.settings) cache.settings = await run(sb.from('settings').select('*').eq('id', 1).single()); return cache.settings; }
  async function customerList() { return run(sb.from('customers').select('id,name,email,phone,town').order('name')); }

  var routes = [
    [/^\/?$/, viewToday, 'today'],
    [/^\/tickets$/, viewTickets, 'tickets'],
    [/^\/tickets\/new$/, viewNewTicket, 'tickets'],
    [/^\/ticket\/(\d+)$/, viewTicket, 'tickets'],
    [/^\/customers$/, viewCustomers, 'customers'],
    [/^\/customers\/new$/, viewNewCustomer, 'customers'],
    [/^\/customer\/(\d+)$/, viewCustomer, 'customers'],
    [/^\/remote$/, viewRemote, 'remote'],
    [/^\/billing$/, viewBilling, 'billing'],
    [/^\/doc\/(\d+)$/, viewDoc, 'billing'],
    [/^\/settings$/, viewSettings, 'settings']
  ];
  var routeSeq = 0;
  async function route() {
    if (idleTooLong()) { await sb.auth.signOut(); showGate('loginForm', 'Locked after 12 hours away. Sign in again.', true); return; }
    var raw = location.hash.replace(/^#/, '');
    var path = raw.split('?')[0], query = new URLSearchParams(raw.split('?')[1] || '');
    if (/access_token|type=recovery/.test(raw)) return;
    var m, hit;
    for (var i = 0; i < routes.length; i++) { m = path.match(routes[i][0]); if (m) { hit = routes[i]; break; } }
    if (!hit) { location.hash = '#/'; return; }
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      if (a.dataset.nav === hit[2]) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    var seq = ++routeSeq, main = $('main');
    var box = h('div');
    try {
      await hit[1](box, m[1], query);
      if (seq !== routeSeq) return; // a newer page was opened meanwhile
      clear(main).appendChild(box);
      window.scrollTo(0, 0);
    } catch (e) {
      console.error(e);
      if (seq !== routeSeq) return;
      clear(main).appendChild(h('div', { class: 'card' }, h('h2', { text: 'That didn\'t load' }), h('p', { class: 'muted', text: friendly(e) }), h('p', null, h('a', { href: '#/', text: 'Back to Today' }))));
    }
  }
  function head(title, sub, actions, backHref, backText) {
    return h('div', null,
      backHref ? h('a', { class: 'back', href: backHref }, '← ' + (backText || 'Back')) : null,
      h('div', { class: 'page-head' }, h('div', null, h('h1', { text: title }), sub ? h('p', { text: sub }) : null), actions ? h('div', { class: 'row' }, actions) : null));
  }
  function field(label, input, help) {
    var id = input.id || ('f' + Math.random().toString(36).slice(2, 8)); input.id = id;
    return h('div', null, h('label', { class: 'fl', for: id }, label), input, help ? h('p', { class: 'help', text: help }) : null);
  }
  function autosave(input, save) {
    // Save when the field loses focus or a select changes, and say so.
    var last = input.type === 'checkbox' ? input.checked : input.value;
    var ev = input.tagName === 'SELECT' || input.type === 'checkbox' || input.type === 'date' || input.type === 'datetime-local' ? 'change' : 'blur';
    input.addEventListener(ev, guard(async function () {
      var v = input.type === 'checkbox' ? input.checked : input.value;
      if (v === last) return;
      await save(v); last = v; toast('Saved.');
    }));
    return input;
  }

  /* ---------- Today ---------- */
  async function viewToday(box) {
    var res = await Promise.all([
      run(sb.from('tickets').select('id,title,status,source,created_at,scheduled_for,contact_name,customers(name)').in('status', OPEN).order('created_at', { ascending: false }).limit(300)),
      run(sb.from('remote_sessions').select('id,status,preferred_time,scheduled_for,created_at,ticket_id,customers(name)').in('status', ['requested', 'scheduled', 'connected']).order('created_at', { ascending: false })),
      run(sb.from('billing_docs').select('id,number,kind,status,bill_name,issued_on,billing_lines(qty,unit_price),trip_fee').in('status', ['sent', 'approved', 'draft']).order('created_at', { ascending: false }))
    ]);
    var tickets = res[0], remote = res[1], docs = res[2];
    var fresh = tickets.filter(function (t) { return t.status === 'new'; });
    var unpaid = docs.filter(function (d) { return d.kind === 'invoice' && d.status === 'sent'; });
    var owed = unpaid.reduce(function (s, d) { return s + docTotal(d); }, 0);
    var waiting = remote.filter(function (r) { return r.status === 'requested'; });
    var hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    box.appendChild(head(hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.', new Date().toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric' }),
      [h('a', { class: 'btn btn-gold', href: '#/tickets/new' }, '+ New ticket')]));
    box.appendChild(h('div', { class: 'tiles' },
      h('a', { class: 'tile' + (fresh.length ? ' hot' : ''), href: '#/tickets?status=new' }, h('b', { text: String(fresh.length) }), h('span', { text: 'New, not looked at' })),
      h('a', { class: 'tile', href: '#/tickets' }, h('b', { text: String(tickets.length) }), h('span', { text: 'Open tickets' })),
      h('a', { class: 'tile' + (waiting.length ? ' hot' : ''), href: '#/remote' }, h('b', { text: String(waiting.length) }), h('span', { text: 'Screen-share requests' })),
      h('a', { class: 'tile', href: '#/billing?show=unpaid' }, h('b', { text: $$(owed).replace('.00', '') }), h('span', { text: unpaid.length + ' unpaid bill' + (unpaid.length === 1 ? '' : 's') }))));

    // Coming up: anything scheduled in the next 14 days.
    var soon = [];
    var horizon = Date.now() + 14 * 86400000;
    tickets.forEach(function (t) { if (t.scheduled_for && new Date(t.scheduled_for).getTime() < horizon) soon.push({ at: t.scheduled_for, label: '#' + t.id + ' ' + t.title, who: (t.customers && t.customers.name) || t.contact_name, href: '#/ticket/' + t.id }); });
    remote.forEach(function (r) { if (r.scheduled_for && new Date(r.scheduled_for).getTime() < horizon) soon.push({ at: r.scheduled_for, label: 'Screen share', who: r.customers && r.customers.name, href: '#/remote' }); });
    soon.sort(function (a, b) { return new Date(a.at) - new Date(b.at); });

    var cols = h('div', { class: 'cols' });
    var left = h('div'), right = h('div');
    cols.appendChild(left); cols.appendChild(right);
    left.appendChild(ticketCard('Open tickets', tickets.slice(0, 25), 'Nothing open. Enjoy the quiet.'));
    right.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Coming up' }),
      soon.length ? h('ul', { class: 'list' }, soon.map(function (s) {
        return h('li', null, h('a', { class: 'item', href: s.href }, h('div', { class: 'main-t' }, h('b', { text: s.label }), h('small', { text: s.who || '' })), h('div', { class: 'side' }, h('span', { class: 'mono', text: fmtWhen(s.at) }))));
      })) : h('p', { class: 'empty', text: 'Nothing on the calendar for the next two weeks.' })));
    if (waiting.length) right.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Waiting for a screen share' }),
      h('ul', { class: 'list' }, waiting.map(function (r) {
        return h('li', null, h('a', { class: 'item', href: '#/remote' }, h('div', { class: 'main-t' }, h('b', { text: (r.customers && r.customers.name) || 'Someone' }), h('small', { text: r.preferred_time ? 'Best time: ' + r.preferred_time : 'No time given' })), h('div', { class: 'side' }, h('small', { class: 'muted', text: ago(r.created_at) }))));
      }))));
    box.appendChild(cols);
  }
  function ticketCard(title, rows, emptyText, extra) {
    return h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: title }), extra || null),
      rows.length ? h('ul', { class: 'list' }, rows.map(ticketRow)) : h('p', { class: 'empty', text: emptyText }));
  }
  function ticketRow(t) {
    var who = (t.customers && t.customers.name) || t.contact_name || 'No customer yet';
    return h('li', null, h('a', { class: 'item', href: '#/ticket/' + t.id },
      h('div', { class: 'main-t' }, h('b', { text: '#' + t.id + ' · ' + t.title }), h('small', { text: who + (t.source === 'web' || t.source === 'remote_page' ? ' · from the website' : '') })),
      h('div', { class: 'side' }, pill(t.status, STATUS), h('small', { class: 'muted', text: ago(t.created_at) }))));
  }

  /* ---------- Tickets ---------- */
  async function viewTickets(box, _, query) {
    var rows = await run(sb.from('tickets').select('id,title,status,source,created_at,contact_name,contact_email,details,town,customers(name,email,phone)').order('created_at', { ascending: false }).limit(1000));
    var filter = query.get('status') || 'open', term = '';
    box.appendChild(head('Tickets', rows.length + ' in all', [h('a', { class: 'btn btn-gold', href: '#/tickets/new' }, '+ New ticket')]));
    var search = h('input', { type: 'search', placeholder: 'Search name, email, words, or ticket #', 'aria-label': 'Search tickets' });
    var sel = h('select', { 'aria-label': 'Which tickets' }, opt('open', 'Open', filter), opt('all', 'All', filter), Object.keys(STATUS).map(function (k) { return opt(k, STATUS[k], filter); }));
    var listBox = h('div');
    box.appendChild(h('div', { class: 'toolbar' }, search, sel));
    box.appendChild(listBox);
    function draw() {
      var q = term.toLowerCase().trim();
      var shown = rows.filter(function (t) {
        if (filter === 'open' && OPEN.indexOf(t.status) < 0) return false;
        if (filter !== 'open' && filter !== 'all' && t.status !== filter) return false;
        if (!q) return true;
        if (q.replace('#', '') === String(t.id)) return true;
        var c = t.customers || {};
        return [t.title, t.contact_name, t.contact_email, t.details, t.town, c.name, c.email, c.phone].join(' ').toLowerCase().indexOf(q) > -1;
      });
      clear(listBox).appendChild(ticketCard(shown.length + ' shown', shown, q ? 'Nothing matches that.' : 'No tickets here.'));
    }
    search.addEventListener('input', function () { term = search.value; draw(); });
    sel.addEventListener('change', function () { filter = sel.value; draw(); });
    draw();
  }

  async function viewNewTicket(box, _, query) {
    var custs = await customerList();
    var pre = query.get('customer');
    box.appendChild(head('New ticket', 'For a job that came in by phone, text, email, or in person.', null, '#/tickets', 'Tickets'));
    var cust = h('select', null, opt('', 'Pick a customer…', pre || ''), opt('new', '+ New customer', pre || ''), custs.map(function (c) { return opt(c.id, c.name + (c.town ? ' · ' + c.town : ''), pre || ''); }));
    var nName = h('input', { autocomplete: 'off' }), nEmail = h('input', { type: 'email', autocomplete: 'off' }), nPhone = h('input', { type: 'tel', autocomplete: 'off' });
    var zs = await zones();
    var nTown = townSelect('', zs);
    var newBox = h('div', { class: 'inline-form', hidden: true }, h('div', { class: 'grid2' }, field('Name', nName), field('Town', nTown), field('Email', nEmail), field('Phone', nPhone)));
    var title = h('input', { placeholder: 'Laptop won\'t turn on', maxlength: 300 });
    var where = h('select', null, Object.keys(WHERE).map(function (k) { return opt(k, WHERE[k], 'unsure'); }));
    var source = h('select', null, ['phone', 'email', 'in_person', 'manual'].map(function (k) { return opt(k, SOURCE[k], 'phone'); }));
    var details = h('textarea', { placeholder: 'What they said, what you saw.' });
    cust.addEventListener('change', function () { newBox.hidden = cust.value !== 'new'; });
    var save = h('button', { class: 'btn btn-gold', type: 'submit' }, 'Make the ticket');
    var form = h('form', { class: 'card stack' }, field('Customer', cust), newBox, field('What\'s the job?', title), h('div', { class: 'grid2' }, field('Where', where), field('How it came in', source)), field('Details', details), h('div', { class: 'row' }, save));
    form.addEventListener('submit', guard(async function (ev) {
      ev.preventDefault();
      if (!title.value.trim()) { title.focus(); throw new Error('Give the job a short name.'); }
      var cid = cust.value;
      if (cid === 'new') {
        if (!nName.value.trim()) { nName.focus(); throw new Error('The new customer needs a name.'); }
        var c = await run(sb.from('customers').insert({ name: nName.value.trim(), email: nEmail.value.trim() || null, phone: nPhone.value.trim() || null, town: nTown.value || null }).select('id').single());
        cid = c.id;
      }
      var t = await run(sb.from('tickets').insert({ customer_id: cid ? Number(cid) : null, title: title.value.trim(), where_work: where.value, source: source.value, details: details.value.trim(), town: cust.value === 'new' ? nTown.value : (custs.find(function (c) { return String(c.id) === String(cid); }) || {}).town || '' }).select('id').single());
      toast('Ticket #' + t.id + ' made.');
      location.hash = '#/ticket/' + t.id;
    }));
    box.appendChild(form);
    if (pre) cust.value = pre;
  }
  function townSelect(cur, zs) {
    return h('select', null, opt('', 'Pick a town…', cur || ''), zs.map(function (z) { return opt(z.town, z.town + (Number(z.fee) ? ' ($' + Number(z.fee) + ' trip)' : ' (free trip)'), cur || ''); }), opt('Somewhere else', 'Somewhere else', cur || ''));
  }

  async function viewTicket(box, id) {
    id = Number(id);
    var res = await Promise.all([
      run(sb.from('tickets').select('*, customers(id,name,email,phone,town)').eq('id', id).single()),
      run(sb.from('ticket_checks').select('*').eq('ticket_id', id)),
      run(sb.from('time_entries').select('*').eq('ticket_id', id).order('worked_on', { ascending: false }).order('id', { ascending: false })),
      run(sb.from('parts').select('*').eq('ticket_id', id).order('id')),
      run(sb.from('ticket_notes').select('*').eq('ticket_id', id).order('created_at', { ascending: false })),
      run(sb.from('remote_sessions').select('*').eq('ticket_id', id).order('created_at', { ascending: false })),
      run(sb.from('billing_docs').select('id,number,kind,status,issued_on,trip_fee,billing_lines(qty,unit_price)').eq('ticket_id', id).order('created_at'))
    ]);
    var t = res[0], checks = res[1], times = res[2], parts = res[3], notes = res[4], sessions = res[5], docs = res[6];
    var c = t.customers;
    var devices = c ? await run(sb.from('devices').select('*').eq('customer_id', c.id).order('id')) : [];
    var custs = await customerList();
    var zs = await zones();
    function upd(patch) { return run(sb.from('tickets').update(patch).eq('id', id)); }

    var doneCount = checks.filter(function (k) { return k.state !== 'todo'; }).length;
    box.appendChild(head('#' + t.id + ' · ' + t.title, SOURCE[t.source] + ' · opened ' + fmtWhen(t.created_at), null, '#/tickets', 'Tickets'));

    var cols = h('div', { class: 'cols' }), left = h('div'), right = h('div');
    cols.appendChild(left); cols.appendChild(right); box.appendChild(cols);

    // The job
    var status = autosave(h('select', null, Object.keys(STATUS).map(function (k) { return opt(k, STATUS[k], t.status); })), async function (v) {
      var open = checks.filter(function (k) { return k.state === 'todo'; });
      if ((v === 'closed' || v === 'done') && open.length && !confirm('The checklist still has ' + open.length + ' step' + (open.length > 1 ? 's' : '') + ' open. Mark it ' + STATUS[v] + ' anyway?')) { status.value = t.status; throw new Error('Not changed.'); }
      await upd({ status: v, closed_at: v === 'closed' || v === 'cancelled' ? new Date().toISOString() : null }); t.status = v;
    });
    var titleIn = autosave(h('input', { value: t.title, maxlength: 300 }), function (v) { if (!v.trim()) throw new Error('The job needs a name.'); return upd({ title: v.trim() }); });
    var where = autosave(h('select', null, Object.keys(WHERE).map(function (k) { return opt(k, WHERE[k], t.where_work); })), function (v) { return upd({ where_work: v }); });
    var town = autosave(townSelect(t.town, zs), function (v) { return upd({ town: v }); });
    var sched = autosave(h('input', { type: 'datetime-local', value: toLocalInput(t.scheduled_for) }), function (v) { return upd({ scheduled_for: fromLocalInput(v) }); });
    var details = autosave(h('textarea', { value: t.details }), function (v) { return upd({ details: v }); });
    left.appendChild(h('div', { class: 'card stack' },
      h('div', { class: 'grid2' }, field('Status', status), field('Scheduled for', sched)),
      field('Job name', titleIn),
      h('div', { class: 'grid2' }, field('Where', where), field('Town', town)),
      t.picks && t.picks.length ? h('div', null, h('span', { class: 'fl', text: 'Picked on the website' }), h('ul', null, t.picks.map(function (p) { return h('li', null, p.label + (p.show ? ' (' + p.show + ')' : '')); }))) : null,
      field('What\'s going on', details)));

    // Checklist
    var chkBox = h('div', { class: 'chk' });
    var chkCount = h('span', { class: 'chk-n', text: doneCount + ' of 4' });
    CHECKS.forEach(function (def) {
      var k = checks.find(function (x) { return x.item === def.id; }) || { item: def.id, state: 'todo', note: '' };
      var wrap = h('div', { class: 'chk-item ' + k.state });
      var when = h('small', { class: 'muted', text: k.done_at ? 'Marked ' + fmtWhen(k.done_at) : '' });
      var note = autosave(h('input', { value: k.note, placeholder: def.id === 'wipe_log' ? 'Drive serial, how it was wiped, date' : 'Note (optional)', 'aria-label': def.label + ' note', maxlength: 2000 }), function (v) {
        return run(sb.from('ticket_checks').update({ note: v }).eq('ticket_id', id).eq('item', def.id));
      });
      var seg = h('div', { class: 'seg', role: 'group', 'aria-label': def.label });
      [['todo', 'To do'], ['done', 'Done'], ['na', 'N/A']].forEach(function (s) {
        seg.appendChild(h('button', { type: 'button', 'aria-pressed': String(k.state === s[0]), onclick: guard(async function () {
          var at = s[0] === 'todo' ? null : new Date().toISOString();
          await run(sb.from('ticket_checks').update({ state: s[0], done_at: at }).eq('ticket_id', id).eq('item', def.id));
          k.state = s[0]; k.done_at = at;
          wrap.className = 'chk-item ' + s[0];
          seg.querySelectorAll('button').forEach(function (b, i) { b.setAttribute('aria-pressed', String(['todo', 'done', 'na'][i] === s[0])); });
          when.textContent = at ? 'Marked ' + fmtWhen(at) : '';
          var ix = checks.findIndex(function (x) { return x.item === def.id; }); if (ix > -1) checks[ix].state = s[0];
          chkCount.textContent = checks.filter(function (x) { return x.state !== 'todo'; }).length + ' of 4';
        }) }, s[1]));
      });
      wrap.appendChild(h('div', { class: 'chk-top' }, h('div', null, h('b', { text: def.label }), h('small', { text: def.hint })), seg));
      wrap.appendChild(note); wrap.appendChild(when);
      chkBox.appendChild(wrap);
    });
    left.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Job checklist' }), chkCount), chkBox));

    // Time
    var totalMin = times.reduce(function (s, x) { return s + x.minutes; }, 0);
    var timeList = h('ul', { class: 'list' });
    times.forEach(function (x) {
      timeList.appendChild(h('li', null, h('div', { class: 'item' }, h('div', { class: 'main-t' }, h('b', { text: niceHours(x.minutes) }), h('small', { text: fmtDate(x.worked_on) + (x.note ? ' · ' + x.note : '') })),
        h('button', { class: 'btn btn-sm btn-line', type: 'button', 'aria-label': 'Remove this time', onclick: guard(async function () { if (!confirm('Remove ' + niceHours(x.minutes) + '?')) return; await run(sb.from('time_entries').delete().eq('id', x.id)); route(); }) }, 'Remove'))));
    });
    var tMin = h('input', { type: 'number', min: 1, max: 1440, placeholder: 'Minutes', 'aria-label': 'Minutes', class: 'w-qty' });
    var tNote = h('input', { placeholder: 'What you did (optional)', 'aria-label': 'What you did', maxlength: 500 });
    var tDay = h('input', { type: 'date', value: today(), 'aria-label': 'Day' });
    async function addTime(m) {
      m = Math.round(num(m));
      if (m < 1 || m > 1440) throw new Error('Minutes should be between 1 and 1440.');
      await run(sb.from('time_entries').insert({ ticket_id: id, minutes: m, note: tNote.value.trim(), worked_on: tDay.value || today() }));
      toast('Added ' + niceHours(m) + '.'); route();
    }
    left.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: 'Time spent' }), h('span', { class: 'time-total', text: hm(totalMin) })),
      h('div', { class: 'row' }, [15, 30, 60].map(function (m) { return h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(function () { return addTime(m); }) }, '+' + (m === 60 ? '1 hr' : m + ' min')); })),
      h('div', { class: 'inline-form' }, h('div', { class: 'grid3' }, field('Minutes', tMin), field('Day', tDay), field('Note', tNote)), h('div', { class: 'row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(function () { return addTime(tMin.value); }) }, 'Add time'))),
      times.length ? timeList : h('p', { class: 'empty', text: 'No time logged yet.' })));

    // Parts
    var partTotal = parts.reduce(function (s, p) { return s + num(p.cost) * num(p.qty); }, 0);
    var ptb = h('tbody');
    parts.forEach(function (p) {
      function pu(patch) { return run(sb.from('parts').update(patch).eq('id', p.id)); }
      ptb.appendChild(h('tr', null,
        h('td', { class: 'desc' }, autosave(h('input', { value: p.description, 'aria-label': 'Part', maxlength: 300 }), function (v) { if (!v.trim()) throw new Error('A part needs a name.'); return pu({ description: v.trim() }); })),
        h('td', null, autosave(h('input', { type: 'number', min: 0.01, step: 'any', value: p.qty, class: 'w-qty', 'aria-label': 'How many' }), function (v) { return pu({ qty: num(v) || 1 }); })),
        h('td', null, autosave(h('input', { type: 'number', min: 0, step: '0.01', value: p.cost, class: 'w-price', 'aria-label': 'Cost each' }), function (v) { return pu({ cost: num(v) }); })),
        h('td', null, autosave(h('select', { 'aria-label': 'Part status' }, Object.keys(PARTSTATUS).map(function (k) { return opt(k, PARTSTATUS[k], p.status); })), function (v) { return pu({ status: v }); })),
        h('td', null, h('button', { class: 'btn btn-sm btn-line', type: 'button', 'aria-label': 'Remove part', onclick: guard(async function () { if (!confirm('Remove ' + p.description + '?')) return; await run(sb.from('parts').delete().eq('id', p.id)); route(); }) }, '×'))));
    });
    var pDesc = h('input', { placeholder: 'Samsung 870 EVO 500GB', maxlength: 300 }), pCost = h('input', { type: 'number', min: 0, step: '0.01', placeholder: '0.00' }), pSup = h('input', { placeholder: 'Amazon, Best Buy…', maxlength: 200 });
    left.appendChild(h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: 'Parts' }), h('span', { class: 'mono', text: $$(partTotal) + ' at cost' })),
      parts.length ? h('div', { class: 'scroll-x' }, h('table', { class: 'tbl lines-tbl' }, h('thead', null, h('tr', null, h('th', null, 'Part'), h('th', null, 'Qty'), h('th', null, 'Cost each'), h('th', null, 'Status'), h('th'))), ptb)) : h('p', { class: 'empty', text: 'No parts yet.' }),
      h('div', { class: 'inline-form' }, h('div', { class: 'grid3' }, field('Part', pDesc), field('Cost each', pCost), field('From', pSup)),
        h('div', { class: 'row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(async function () {
          if (!pDesc.value.trim()) { pDesc.focus(); throw new Error('Name the part.'); }
          await run(sb.from('parts').insert({ ticket_id: id, description: pDesc.value.trim(), cost: num(pCost.value), supplier: pSup.value.trim() }));
          toast('Part added.'); route();
        }) }, 'Add part')))));

    // Notes
    var nBody = h('textarea', { placeholder: 'What happened, what you tried, what they said.', 'aria-label': 'New note' });
    left.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Notes' }),
      h('div', { class: 'stack' }, nBody, h('div', { class: 'row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(async function () {
        if (!nBody.value.trim()) return;
        await run(sb.from('ticket_notes').insert({ ticket_id: id, body: nBody.value.trim() }));
        toast('Note added.'); route();
      }) }, 'Add note'))),
      notes.length ? h('ul', { class: 'list' }, notes.map(function (n) {
        return h('li', null, h('div', { class: 'item' }, h('div', { class: 'main-t' }, h('div', { class: 'note-body', text: n.body }), h('small', { text: fmtWhen(n.created_at) })),
          h('button', { class: 'btn btn-sm btn-line', type: 'button', 'aria-label': 'Delete note', onclick: guard(async function () { if (!confirm('Delete this note?')) return; await run(sb.from('ticket_notes').delete().eq('id', n.id)); route(); }) }, '×')));
      })) : null));

    // Right column: customer, device, screen shares, quotes
    var custSel = autosave(h('select', { 'aria-label': 'Customer' }, opt('', 'No customer', t.customer_id || ''), custs.map(function (x) { return opt(x.id, x.name, t.customer_id || ''); })), async function (v) {
      await upd({ customer_id: v ? Number(v) : null, device_id: null }); route();
    });
    right.appendChild(h('div', { class: 'card stack' }, h('div', { class: 'card-head' }, h('h2', { text: 'Customer' }), c ? h('a', { href: '#/customer/' + c.id, text: 'Open' }) : null),
      field('Who', custSel),
      c ? h('dl', { class: 'kv' }, h('dt', null, 'Email'), h('dd', null, c.email ? h('a', { href: 'mailto:' + c.email, text: c.email }) : '—'), h('dt', null, 'Phone'), h('dd', null, c.phone ? h('a', { href: 'tel:' + c.phone, text: c.phone }) : '—'), h('dt', null, 'Town'), h('dd', null, c.town || '—')) : null,
      (t.contact_name || t.contact_email || t.contact_phone) ? h('div', { class: 'warn' }, h('b', null, 'From the form: '), [t.contact_name, t.contact_email, t.contact_phone].filter(Boolean).join(' · ')) : null,
      !c ? h('a', { class: 'btn btn-sm btn-line', href: '#/customers/new?ticket=' + id }, '+ Make a new customer') : null));

    if (c) {
      var devSel = autosave(h('select', { 'aria-label': 'Device' }, opt('', 'No device picked', t.device_id || ''), devices.map(function (d) { return opt(d.id, (DEVICE[d.kind] || d.kind) + (d.make_model ? ' · ' + d.make_model : ''), t.device_id || ''); })), function (v) { return upd({ device_id: v ? Number(v) : null }); });
      right.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'Device' }), field('Which one', devSel), h('a', { href: '#/customer/' + c.id + '?add=device&ticket=' + id }, '+ Add a device to ' + c.name)));
    }

    right.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Screen shares' }),
      h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(async function () {
        if (!confirm('Start a screen-share record for this ticket? Only connect after they agree (the consent form).')) return;
        await run(sb.from('remote_sessions').insert({ ticket_id: id, customer_id: t.customer_id, status: 'scheduled' }));
        toast('Added. Fill it in on the Screen shares page.'); location.hash = '#/remote';
      }) }, '+ Add')),
      sessions.length ? h('ul', { class: 'list' }, sessions.map(function (s) {
        return h('li', null, h('a', { class: 'item', href: '#/remote' }, h('div', { class: 'main-t' }, h('b', { text: s.rustdesk_id ? 'RustDesk ' + s.rustdesk_id : 'Screen share' }), h('small', { text: s.consent_at ? 'Agreed ' + fmtWhen(s.consent_at) : 'No consent recorded yet' })), h('div', { class: 'side' }, pill(s.status, RSTATUS), s.access_removed_at ? h('small', { class: 'saved', text: 'Access removed' }) : null)));
      })) : h('p', { class: 'empty', text: 'None.' })));

    right.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Quotes and bills' }),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(function () { return newDoc('quote', t); }) }, '+ Quote'),
        h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(function () { return newDoc('invoice', t); }) }, '+ Bill'))),
      docs.length ? h('ul', { class: 'list' }, docs.map(docRow)) : h('p', { class: 'empty', text: 'None yet.' })));

    right.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'Danger zone' }),
      h('p', { class: 'help', text: 'Deleting removes the ticket with its notes, time, parts, and checklist. Quotes and bills stay for your tax records.' }),
      h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: guard(async function () {
        if (prompt('Type DELETE to remove ticket #' + id + ' for good.') !== 'DELETE') return;
        await run(sb.from('tickets').delete().eq('id', id)); toast('Ticket deleted.'); location.hash = '#/tickets';
      }) }, 'Delete this ticket')));

    // A new ticket from the website gets marked as seen once it's opened.
    if (t.status === 'new' && (t.source === 'web' || t.source === 'remote_page')) {
      box.insertBefore(h('div', { class: 'warn', style: 'margin-bottom:14px' }, 'This came in from the website. Change the status once you\'ve written back.'), cols);
    }
  }

  /* ---------- Customers ---------- */
  async function viewCustomers(box) {
    var rows = await run(sb.from('customers').select('id,name,email,phone,town,created_at,tickets(id,status)').order('name'));
    box.appendChild(head('Customers', rows.length + ' people', [h('a', { class: 'btn btn-gold', href: '#/customers/new' }, '+ New customer')]));
    var search = h('input', { type: 'search', placeholder: 'Search name, email, phone, or town', 'aria-label': 'Search customers' });
    var listBox = h('div');
    box.appendChild(h('div', { class: 'toolbar' }, search)); box.appendChild(listBox);
    function draw() {
      var q = search.value.toLowerCase().trim();
      var shown = rows.filter(function (c) { return !q || [c.name, c.email, c.phone, c.town].join(' ').toLowerCase().indexOf(q) > -1; });
      clear(listBox).appendChild(h('div', { class: 'card' }, shown.length ? h('ul', { class: 'list' }, shown.map(function (c) {
        var open = (c.tickets || []).filter(function (t) { return OPEN.indexOf(t.status) > -1; }).length;
        return h('li', null, h('a', { class: 'item', href: '#/customer/' + c.id }, h('div', { class: 'main-t' }, h('b', { text: c.name }), h('small', { text: [c.town, c.email, c.phone].filter(Boolean).join(' · ') || 'No contact info' })),
          h('div', { class: 'side' }, open ? h('span', { class: 'pill working', text: open + ' open' }) : null, h('small', { class: 'muted', text: (c.tickets || []).length + ' ticket' + ((c.tickets || []).length === 1 ? '' : 's') }))));
      })) : h('p', { class: 'empty', text: q ? 'Nobody matches that.' : 'No customers yet.' })));
    }
    search.addEventListener('input', draw); draw();
  }

  async function viewNewCustomer(box, _, query) {
    var zs = await zones();
    var ticketId = query.get('ticket');
    var t = ticketId ? await run(sb.from('tickets').select('id,contact_name,contact_email,contact_phone,town').eq('id', ticketId).single()) : null;
    box.appendChild(head('New customer', null, null, ticketId ? '#/ticket/' + ticketId : '#/customers', ticketId ? 'Ticket #' + ticketId : 'Customers'));
    var name = h('input', { value: t ? t.contact_name : '', maxlength: 200 }), email = h('input', { type: 'email', value: t ? t.contact_email : '' }), phone = h('input', { type: 'tel', value: t ? t.contact_phone : '' });
    var town = townSelect(t ? t.town : '', zs), notes = h('textarea', { placeholder: 'Gate code, dog\'s name, best time to call…' });
    var form = h('form', { class: 'card stack' }, h('div', { class: 'grid2' }, field('Name', name), field('Town', town), field('Email', email), field('Phone', phone)), field('Notes', notes), h('div', { class: 'row' }, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Save customer')));
    form.addEventListener('submit', guard(async function (ev) {
      ev.preventDefault();
      if (!name.value.trim()) { name.focus(); throw new Error('Add a name.'); }
      var c = await run(sb.from('customers').insert({ name: name.value.trim(), email: email.value.trim() || null, phone: phone.value.trim() || null, town: town.value || null, notes: notes.value }).select('id').single());
      if (ticketId) { await run(sb.from('tickets').update({ customer_id: c.id }).eq('id', ticketId)); location.hash = '#/ticket/' + ticketId; }
      else location.hash = '#/customer/' + c.id;
      toast('Customer saved.');
    }));
    box.appendChild(form);
  }

  async function viewCustomer(box, id, query) {
    id = Number(id);
    var res = await Promise.all([
      run(sb.from('customers').select('*').eq('id', id).single()),
      run(sb.from('devices').select('*').eq('customer_id', id).order('id')),
      run(sb.from('tickets').select('id,title,status,source,created_at,contact_name').eq('customer_id', id).order('created_at', { ascending: false })),
      run(sb.from('billing_docs').select('id,number,kind,status,issued_on,trip_fee,billing_lines(qty,unit_price)').eq('customer_id', id).order('created_at', { ascending: false })),
      zones()
    ]);
    var c = res[0], devices = res[1], tickets = res[2], docs = res[3], zs = res[4];
    function upd(patch) { return run(sb.from('customers').update(patch).eq('id', id)); }
    box.appendChild(head(c.name, 'Customer since ' + fmtDate(c.created_at), [h('a', { class: 'btn btn-gold', href: '#/tickets/new?customer=' + id }, '+ New ticket')], '#/customers', 'Customers'));
    var cols = h('div', { class: 'cols' }), left = h('div'), right = h('div');
    cols.appendChild(left); cols.appendChild(right); box.appendChild(cols);

    left.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'Contact' }),
      h('div', { class: 'grid2' },
        field('Name', autosave(h('input', { value: c.name, maxlength: 200 }), function (v) { if (!v.trim()) throw new Error('A name is needed.'); return upd({ name: v.trim() }); })),
        field('Town', autosave(townSelect(c.town, zs), function (v) { return upd({ town: v || null }); })),
        field('Email', autosave(h('input', { type: 'email', value: c.email || '' }), function (v) { return upd({ email: v.trim() || null }); })),
        field('Phone', autosave(h('input', { type: 'tel', value: c.phone || '' }), function (v) { return upd({ phone: v.trim() || null }); }))),
      field('Notes', autosave(h('textarea', { value: c.notes }), function (v) { return upd({ notes: v }); })),
      h('div', { class: 'row' }, c.email ? h('a', { class: 'btn btn-sm btn-line', href: 'mailto:' + c.email }, 'Email') : null, c.phone ? h('a', { class: 'btn btn-sm btn-line', href: 'tel:' + c.phone }, 'Call') : null, c.phone ? h('a', { class: 'btn btn-sm btn-line', href: 'sms:' + c.phone }, 'Text') : null)));

    left.appendChild(ticketCard('Tickets', tickets, 'No tickets yet.'));
    left.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Quotes and bills' }), docs.length ? h('ul', { class: 'list' }, docs.map(docRow)) : h('p', { class: 'empty', text: 'None yet.' })));

    // Devices
    var devBox = h('div', { class: 'stack' });
    devices.forEach(function (d) {
      function du(patch) { return run(sb.from('devices').update(patch).eq('id', d.id)); }
      devBox.appendChild(h('div', { class: 'chk-item' },
        h('div', { class: 'grid2' },
          field('Kind', autosave(h('select', null, Object.keys(DEVICE).map(function (k) { return opt(k, DEVICE[k], d.kind); })), function (v) { return du({ kind: v }); })),
          field('Make and model', autosave(h('input', { value: d.make_model, maxlength: 200 }), function (v) { return du({ make_model: v }); })),
          field('Serial', autosave(h('input', { value: d.serial, maxlength: 120 }), function (v) { return du({ serial: v }); })),
          field('System', autosave(h('input', { value: d.os, placeholder: 'Windows 11, macOS…', maxlength: 120 }), function (v) { return du({ os: v }); }))),
        field('Notes', autosave(h('input', { value: d.notes, placeholder: 'No passwords here', maxlength: 10000 }), function (v) { return du({ notes: v }); })),
        h('div', { class: 'row end' }, h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: guard(async function () { if (!confirm('Remove this device?')) return; await run(sb.from('devices').delete().eq('id', d.id)); route(); }) }, 'Remove'))));
    });
    var dKind = h('select', null, Object.keys(DEVICE).map(function (k) { return opt(k, DEVICE[k], 'laptop'); })), dModel = h('input', { placeholder: 'Dell Inspiron 15', maxlength: 200 }), dSerial = h('input', { maxlength: 120 });
    var addForm = h('div', { class: 'inline-form' }, h('div', { class: 'grid3' }, field('Kind', dKind), field('Make and model', dModel), field('Serial', dSerial)),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(async function () {
        var d = await run(sb.from('devices').insert({ customer_id: id, kind: dKind.value, make_model: dModel.value.trim(), serial: dSerial.value.trim() }).select('id').single());
        var tid = query.get('ticket');
        if (tid) { await run(sb.from('tickets').update({ device_id: d.id }).eq('id', tid)); toast('Device added to ticket #' + tid + '.'); location.hash = '#/ticket/' + tid; return; }
        toast('Device added.'); route();
      }) }, 'Add device')));
    right.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Devices' }), devices.length ? devBox : h('p', { class: 'empty', text: 'No devices yet.' }), addForm));
    if (query.get('add') === 'device') setTimeout(function () { dModel.focus(); }, 50);

    right.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'Privacy' }),
      h('p', { class: 'help', text: 'If they ask you to delete their info: this removes the customer, their devices, tickets, and screen-share records. Quotes and bills keep the name for 4 years for taxes.' }),
      h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(function () { return exportCustomer(c, devices, tickets, docs); }) }, 'Download their info'),
      h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: guard(async function () {
        if (prompt('Type DELETE to erase ' + c.name + ' and their tickets for good.') !== 'DELETE') return;
        await run(sb.from('remote_sessions').delete().eq('customer_id', id));
        if (tickets.length) await run(sb.from('tickets').delete().in('id', tickets.map(function (t) { return t.id; })));
        await run(sb.from('customers').delete().eq('id', id));
        toast('Erased.'); location.hash = '#/customers';
      }) }, 'Erase this customer')));
  }
  async function exportCustomer(c, devices, tickets) {
    var ids = tickets.map(function (t) { return t.id; });
    var full = ids.length ? await run(sb.from('tickets').select('*, ticket_notes(*), time_entries(*), parts(*), ticket_checks(*)').in('id', ids)) : [];
    var sessions = await run(sb.from('remote_sessions').select('*').eq('customer_id', c.id));
    var docs = await run(sb.from('billing_docs').select('*, billing_lines(*)').eq('customer_id', c.id));
    download('calvine-customer-' + c.id + '.json', { exported_at: new Date().toISOString(), customer: c, devices: devices, tickets: full, screen_shares: sessions, quotes_and_bills: docs });
  }
  function download(name, obj) {
    var blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    var a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  /* ---------- Screen shares ---------- */
  async function viewRemote(box) {
    var rows = await run(sb.from('remote_sessions').select('*, customers(id,name,email,phone), tickets(id,title,details)').order('created_at', { ascending: false }).limit(300));
    var show = 'active';
    box.appendChild(head('Screen shares', 'RustDesk sessions. Only connect after they agree, and remove access when you\'re done.'));
    box.appendChild(h('details', { class: 'card' }, h('summary', null, h('b', null, 'How to connect (crib sheet)')),
      h('ol', null,
        h('li', null, 'Send them to calvine.net/remote. It walks them through RustDesk.'),
        h('li', null, 'Call or text at the set time. Have them read you the ID and one-time password.'),
        h('li', null, 'Open RustDesk on your computer, type their ID, connect, then type the password.'),
        h('li', null, 'Tell them what you\'re doing as you go. They can watch and stop it any time.'),
        h('li', null, 'When done: disconnect, have them close RustDesk (or uninstall it), then tap "Access removed" here.'))));
    var seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Which sessions' });
    var listBox = h('div');
    [['active', 'Waiting and booked'], ['all', 'All']].forEach(function (s) {
      seg.appendChild(h('button', { type: 'button', 'aria-pressed': String(show === s[0]), onclick: function () { show = s[0]; seg.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.textContent === s[1])); }); draw(); } }, s[1]));
    });
    box.appendChild(h('div', { class: 'toolbar' }, seg)); box.appendChild(listBox);
    function draw() {
      var shown = rows.filter(function (r) { return show === 'all' || ['requested', 'scheduled', 'connected'].indexOf(r.status) > -1 || (r.status === 'done' && !r.access_removed_at); });
      clear(listBox);
      if (!shown.length) { listBox.appendChild(h('div', { class: 'card' }, h('p', { class: 'empty', text: 'No screen shares waiting.' }))); return; }
      shown.forEach(function (r) { listBox.appendChild(remoteCard(r)); });
    }
    draw();
  }
  function remoteCard(r) {
    function upd(patch) { return run(sb.from('remote_sessions').update(patch).eq('id', r.id)); }
    var c = r.customers || {};
    var card = h('div', { class: 'card stack' });
    var statusPill = h('span', null, pill(r.status, RSTATUS));
    var times = h('p', { class: 'help' });
    function drawTimes() {
      clear(times).appendChild(document.createTextNode([
        r.consent_at ? 'Agreed ' + fmtWhen(r.consent_at) + (r.consent_version ? ' (' + r.consent_version + ')' : '') : 'No consent recorded',
        r.started_at ? 'connected ' + fmtWhen(r.started_at) : '',
        r.ended_at ? 'ended ' + fmtWhen(r.ended_at) : '',
        r.access_removed_at ? 'access removed ' + fmtWhen(r.access_removed_at) : ''].filter(Boolean).join(' · ')));
      clear(statusPill).appendChild(pill(r.status, RSTATUS));
    }
    drawTimes();
    async function set(patch, msg) {
      await upd(patch); Object.assign(r, patch); drawTimes(); drawButtons(); toast(msg);
    }
    var btns = h('div', { class: 'row' });
    function drawButtons() {
      clear(btns);
      if (!r.consent_at) btns.appendChild(h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(async function () {
        if (!confirm('Did they agree to the screen share (the consent form), out loud or in writing?')) return;
        await set({ consent_at: new Date().toISOString(), consent_version: 'verbal / written' }, 'Consent recorded.');
      }) }, 'They agreed'));
      if (r.status !== 'connected' && r.status !== 'done') btns.appendChild(h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(async function () {
        if (!r.consent_at) throw new Error('Record their consent first.');
        await set({ status: 'connected', started_at: new Date().toISOString() }, 'Marked connected.');
      }) }, 'Connected'));
      if (r.status === 'connected') btns.appendChild(h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(async function () {
        await set({ status: 'done', ended_at: new Date().toISOString() }, 'Session ended. Now remove access.');
      }) }, 'End session'));
      if (!r.access_removed_at && (r.status === 'done' || r.started_at)) btns.appendChild(h('button', { class: 'btn btn-sm btn-gold', type: 'button', onclick: guard(async function () {
        if (!confirm('RustDesk is closed on their side, there\'s no saved password, and you\'re disconnected?')) return;
        var at = new Date().toISOString();
        await set({ access_removed_at: at, status: 'done', ended_at: r.ended_at || at }, 'Access removed. Checklist updated.');
        if (r.ticket_id) await run(sb.from('ticket_checks').update({ state: 'done', done_at: at, note: 'Screen share ended, RustDesk closed' }).eq('ticket_id', r.ticket_id).eq('item', 'remote_off'));
      }) }, 'Access removed'));
      if (r.status === 'requested' || r.status === 'scheduled') btns.appendChild(h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: guard(async function () {
        await set({ status: 'cancelled' }, 'Cancelled.');
      }) }, 'Cancel'));
    }
    drawButtons();
    var rid = autosave(h('input', { value: r.rustdesk_id, inputmode: 'numeric', placeholder: '9 or 10 numbers', maxlength: 40 }), function (v) { r.rustdesk_id = v.replace(/[^0-9]/g, ''); return upd({ rustdesk_id: r.rustdesk_id }); });
    var sched = autosave(h('input', { type: 'datetime-local', value: toLocalInput(r.scheduled_for) }), async function (v) {
      var patch = { scheduled_for: fromLocalInput(v) };
      if (v && r.status === 'requested') patch.status = 'scheduled';
      await upd(patch); Object.assign(r, patch); drawTimes(); drawButtons();
    });
    var notes = autosave(h('textarea', { value: r.notes, placeholder: 'What you did on their computer.' }), function (v) { return upd({ notes: v }); });
    card.appendChild(h('div', { class: 'card-head' }, h('div', null, h('h2', { text: c.name || 'Someone' }), h('small', { class: 'muted', text: [c.email, c.phone].filter(Boolean).join(' · ') })), statusPill));
    if (r.tickets) card.appendChild(h('p', null, h('a', { href: '#/ticket/' + r.tickets.id, text: 'Ticket #' + r.tickets.id + ' · ' + r.tickets.title }), r.tickets.details ? h('span', { class: 'muted', text: ' · ' + r.tickets.details.slice(0, 160) }) : null));
    if (r.preferred_time) card.appendChild(h('p', null, h('b', null, 'Best time for them: '), r.preferred_time));
    card.appendChild(h('div', { class: 'grid2' }, field('RustDesk ID', rid), field('Booked for', sched)));
    if (r.rustdesk_id) card.appendChild(h('div', { class: 'row' }, h('span', { class: 'copy-id', text: r.rustdesk_id.replace(/(\d{3})(?=\d)/g, '$1 ') }), h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: function () { copy(r.rustdesk_id, 'ID copied'); } }, 'Copy ID')));
    card.appendChild(field('Notes', notes));
    card.appendChild(times);
    card.appendChild(btns);
    return card;
  }

  /* ---------- Quotes and bills ---------- */
  function linesTotal(lines) { return (lines || []).reduce(function (s, l) { return s + num(l.qty) * num(l.unit_price); }, 0); }
  function docTotal(d) { return linesTotal(d.billing_lines) + num(d.trip_fee); }
  function docRow(d) {
    return h('li', null, h('a', { class: 'item', href: '#/doc/' + d.id },
      h('div', { class: 'main-t' }, h('b', { text: (d.kind === 'quote' ? 'Quote ' : 'Bill ') + d.number }), h('small', { text: [d.bill_name, fmtDate(d.issued_on)].filter(Boolean).join(' · ') })),
      h('div', { class: 'side' }, pill(d.status, DSTATUS), h('span', { class: 'mono', text: $$(docTotal(d)) }))));
  }
  async function newDoc(kind, t, fromQuote) {
    var number = await run(sb.rpc('next_doc_number', { p_kind: kind }));
    var st = await settings();
    var c = t && t.customers ? t.customers : null;
    if (!c && t && t.customer_id) c = await run(sb.from('customers').select('*').eq('id', t.customer_id).single());
    var row = {
      kind: kind, number: number, ticket_id: t ? t.id : null, customer_id: c ? c.id : null,
      town: (t && t.town) || (c && c.town) || '',
      trip_mode: t && (t.where_work === 'remote' || t.where_work === 'dropoff') ? 'none' : 'auto',
      bill_name: c ? c.name : (t ? t.contact_name : ''), bill_email: c ? (c.email || '') : (t ? t.contact_email : ''), bill_phone: c ? (c.phone || '') : '',
      valid_until: kind === 'quote' ? new Date(Date.now() + st.quote_days * 86400000).toISOString().slice(0, 10) : null
    };
    if (fromQuote) {
      Object.assign(row, { ticket_id: fromQuote.ticket_id, customer_id: fromQuote.customer_id, town: fromQuote.town, trip_mode: fromQuote.trip_mode, bill_name: fromQuote.bill_name, bill_email: fromQuote.bill_email, bill_phone: fromQuote.bill_phone, notes: fromQuote.notes, from_quote_id: fromQuote.id, trip_fee: fromQuote.trip_fee });
    }
    var d = await run(sb.from('billing_docs').insert(row).select('id').single());
    if (fromQuote && fromQuote.billing_lines.length) {
      await run(sb.from('billing_lines').insert(fromQuote.billing_lines.map(function (l) { return { doc_id: d.id, kind: l.kind, description: l.description, qty: l.qty, unit_price: l.unit_price, sort: l.sort }; })));
    }
    location.hash = '#/doc/' + d.id;
  }

  async function viewBilling(box, _, query) {
    var rows = await run(sb.from('billing_docs').select('id,number,kind,status,bill_name,issued_on,trip_fee,created_at,billing_lines(qty,unit_price)').order('created_at', { ascending: false }).limit(1000));
    var show = query.get('show') || 'all';
    var unpaid = rows.filter(function (d) { return d.kind === 'invoice' && d.status === 'sent'; });
    var yr = String(new Date().getFullYear());
    var paidYear = rows.filter(function (d) { return d.kind === 'invoice' && d.status === 'paid' && String(d.issued_on).slice(0, 4) === yr; }).reduce(function (s, d) { return s + docTotal(d); }, 0);
    box.appendChild(head('Quotes and bills', 'Prices come from your price list, with trip fees by town.', [
      h('button', { class: 'btn btn-line', type: 'button', onclick: guard(function () { return newDoc('quote', null); }) }, '+ Quote'),
      h('button', { class: 'btn btn-gold', type: 'button', onclick: guard(function () { return newDoc('invoice', null); }) }, '+ Bill')]));
    box.appendChild(h('div', { class: 'tiles' },
      h('div', { class: 'tile' }, h('b', { text: $$(unpaid.reduce(function (s, d) { return s + docTotal(d); }, 0)) }), h('span', { text: 'Owed to you (sent bills)' })),
      h('div', { class: 'tile' }, h('b', { text: $$(paidYear) }), h('span', { text: 'Paid in ' + yr }))));
    var sel = h('select', { 'aria-label': 'Which ones' }, opt('all', 'All', show), opt('quotes', 'Quotes', show), opt('invoices', 'Bills', show), opt('unpaid', 'Unpaid bills', show), opt('drafts', 'Drafts', show));
    var listBox = h('div');
    box.appendChild(h('div', { class: 'toolbar' }, sel)); box.appendChild(listBox);
    function draw() {
      var s = sel.value;
      var shown = rows.filter(function (d) {
        return s === 'all' || (s === 'quotes' && d.kind === 'quote') || (s === 'invoices' && d.kind === 'invoice') || (s === 'unpaid' && d.kind === 'invoice' && d.status === 'sent') || (s === 'drafts' && d.status === 'draft');
      });
      clear(listBox).appendChild(h('div', { class: 'card' }, shown.length ? h('ul', { class: 'list' }, shown.map(docRow)) : h('p', { class: 'empty', text: 'Nothing here yet.' })));
    }
    sel.addEventListener('change', draw); draw();
  }

  // Trip fee: free under the town's fee of $0, waived once the work (not parts) reaches the settings amount.
  function tripFor(doc, lines, zs, st) {
    var labor = lines.filter(function (l) { return l.kind !== 'part'; }).reduce(function (s, l) { return s + num(l.qty) * num(l.unit_price); }, 0);
    var z = zs.find(function (x) { return x.town === doc.town; });
    var fee = z ? num(z.fee) : 0;
    if (doc.trip_mode === 'none') return { fee: 0, label: null };
    if (!doc.town) return { fee: 0, label: 'Trip fee: pick a town' };
    if (!z) return { fee: 0, label: 'Trip fee, ' + doc.town + ': set by hand', ask: true };
    if (doc.trip_mode === 'waived') return { fee: 0, label: 'Trip fee, ' + doc.town + ' (waived)' };
    if (doc.trip_mode === 'charge') return { fee: fee, label: 'Trip fee, ' + doc.town };
    if (fee === 0) return { fee: 0, label: 'Trip fee, ' + doc.town + ' (free)' };
    if (labor >= num(st.trip_waive_at)) return { fee: 0, label: 'Trip fee, ' + doc.town + ' (free on ' + $$(st.trip_waive_at).replace('.00', '') + '+ jobs)' };
    return { fee: fee, label: 'Trip fee, ' + doc.town };
  }

  async function viewDoc(box, id) {
    id = Number(id);
    var res = await Promise.all([
      run(sb.from('billing_docs').select('*, billing_lines(*)').eq('id', id).single()),
      prices(), zones(), settings(), customerList()
    ]);
    var d = res[0], pl = res[1], zs = res[2], st = res[3], custs = res[4];
    var lines = d.billing_lines.sort(function (a, b) { return a.sort - b.sort || a.id - b.id; });
    var ticket = d.ticket_id ? await run(sb.from('tickets').select('id,title,where_work,time_entries(minutes),parts(description,qty,cost)').eq('id', d.ticket_id).maybeSingle()) : null;
    var isQuote = d.kind === 'quote';
    function upd(patch) { Object.assign(d, patch); return run(sb.from('billing_docs').update(patch).eq('id', id)); }

    box.appendChild(head((isQuote ? 'Quote ' : 'Bill ') + d.number, d.bill_name || 'No customer yet', [
      h('button', { class: 'btn btn-line', type: 'button', onclick: function () { printDoc(d, lines, zs, st); } }, 'Print or save PDF'),
      h('button', { class: 'btn btn-line', type: 'button', onclick: function () { copy(emailText(d, lines, zs, st), 'Email text copied'); } }, 'Copy email text')
    ], ticket ? '#/ticket/' + ticket.id : '#/billing', ticket ? 'Ticket #' + ticket.id : 'Quotes and bills'));

    var cols = h('div', { class: 'cols' }), left = h('div'), right = h('div');
    cols.appendChild(left); cols.appendChild(right); box.appendChild(cols);

    // Lines
    var tbody = h('tbody');
    var totalsBox = h('div', { class: 'totals' });
    function drawTotals() {
      var trip = tripFor(d, lines, zs, st);
      var labor = lines.filter(function (l) { return l.kind !== 'part'; }).reduce(function (s, l) { return s + num(l.qty) * num(l.unit_price); }, 0);
      var partsT = lines.filter(function (l) { return l.kind === 'part'; }).reduce(function (s, l) { return s + num(l.qty) * num(l.unit_price); }, 0);
      clear(totalsBox);
      totalsBox.appendChild(h('div', null, h('span', null, 'Work'), h('span', null, $$(labor))));
      totalsBox.appendChild(h('div', null, h('span', null, 'Parts and gear'), h('span', null, $$(partsT))));
      if (trip.label) totalsBox.appendChild(h('div', null, h('span', null, trip.label), h('span', null, $$(trip.fee))));
      totalsBox.appendChild(h('div', { class: 'grand' }, h('span', null, 'Total'), h('span', null, $$(labor + partsT + trip.fee))));
      if (num(d.trip_fee) !== trip.fee) { d.trip_fee = trip.fee; run(sb.from('billing_docs').update({ trip_fee: trip.fee }).eq('id', id)).catch(function (e) { toast(friendly(e), true); }); }
    }
    function lineRow(l) {
      function lu(patch) { Object.assign(l, patch); drawTotals(); return run(sb.from('billing_lines').update(patch).eq('id', l.id)); }
      var tot = h('td', { class: 'num', text: $$(num(l.qty) * num(l.unit_price)) });
      function retot() { tot.textContent = $$(num(l.qty) * num(l.unit_price)); }
      var qty = autosave(h('input', { type: 'number', min: 0.01, step: 'any', value: l.qty, class: 'w-qty', 'aria-label': 'Quantity' }), async function (v) { await lu({ qty: num(v) || 1 }); retot(); });
      var price = autosave(h('input', { type: 'number', min: 0, step: '0.01', value: l.unit_price, class: 'w-price', 'aria-label': 'Price each' }), async function (v) { await lu({ unit_price: num(v) }); retot(); });
      return h('tr', null,
        h('td', { class: 'desc' }, autosave(h('input', { value: l.description, 'aria-label': 'Description', maxlength: 300 }), function (v) { if (!v.trim()) throw new Error('A line needs a description.'); return lu({ description: v.trim() }); })),
        h('td', null, autosave(h('select', { class: 'w-kind', 'aria-label': 'Kind' }, opt('labor', 'Work', l.kind), opt('part', 'Part/gear', l.kind), opt('other', 'Other', l.kind)), function (v) { return lu({ kind: v }); })),
        h('td', null, qty), h('td', null, price), tot,
        h('td', null, h('button', { class: 'btn btn-sm btn-line', type: 'button', 'aria-label': 'Remove line', onclick: guard(async function () {
          await run(sb.from('billing_lines').delete().eq('id', l.id));
          lines.splice(lines.indexOf(l), 1); this.closest('tr').remove(); drawTotals();
        }) }, '×')));
    }
    lines.forEach(function (l) { tbody.appendChild(lineRow(l)); });
    async function addLine(row) {
      row.doc_id = id; row.sort = lines.length ? Math.max.apply(null, lines.map(function (l) { return l.sort; })) + 1 : 1;
      var l = await run(sb.from('billing_lines').insert(row).select('*').single());
      lines.push(l); tbody.appendChild(lineRow(l)); drawTotals();
    }
    var pick = h('select', { 'aria-label': 'Add from the price list' }, opt('', 'Add from the price list…', ''),
      ['desk', 'repair', 'install', 'other'].map(function (g) {
        var items = pl.filter(function (p) { return p.grp === g && p.active; });
        return items.length ? h('optgroup', { label: { desk: 'From my desk', repair: 'Repairs', install: 'Installs', other: 'Other' }[g] }, items.map(function (p) { return opt(p.id, p.label + ' · ' + (p.shown || (p.price == null ? 'quoted' : $$(p.price))), ''); })) : null;
      }));
    pick.addEventListener('change', guard(async function () {
      var p = pl.find(function (x) { return String(x.id) === pick.value; }); pick.value = '';
      if (!p) return;
      await addLine({ kind: 'labor', description: p.label, qty: p.unit === 'hour' ? 1 : 1, unit_price: p.price == null ? 0 : p.price });
      if (p.price == null) toast('This one is "quoted". Type the price on the line.');
      if (p.plus_part) toast('Remember to add the part or gear as its own line.');
    }));
    var fromTicket = null;
    if (ticket) {
      var mins = (ticket.time_entries || []).reduce(function (s, x) { return s + x.minutes; }, 0);
      var hourly = pl.filter(function (p) { return p.unit === 'hour' && p.active; });
      var rate = h('select', { 'aria-label': 'Hourly rate' }, hourly.map(function (p) { return opt(p.id, p.label + ' · ' + $$(p.price) + '/hr', ticket.where_work === 'onsite' ? (hourly.find(function (x) { return x.grp === 'repair'; }) || {}).id : (hourly[0] || {}).id); }));
      fromTicket = h('div', { class: 'inline-form' }, h('b', null, 'From ticket #' + ticket.id),
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-sm btn-line', type: 'button', disabled: !(ticket.parts || []).length, onclick: guard(async function () {
            for (var i = 0; i < ticket.parts.length; i++) { var p = ticket.parts[i]; await addLine({ kind: 'part', description: p.description, qty: p.qty, unit_price: p.cost }); }
            toast('Parts added at cost.');
          }) }, 'Add ' + (ticket.parts || []).length + ' part' + ((ticket.parts || []).length === 1 ? '' : 's') + ' at cost')),
        mins ? h('div', { class: 'row' }, rate, h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(async function () {
          var p = hourly.find(function (x) { return String(x.id) === rate.value; });
          if (!p) throw new Error('Add an hourly price in Settings first.');
          await addLine({ kind: 'labor', description: p.label + ', ' + niceHours(mins), qty: Math.round(mins / 60 * 100) / 100, unit_price: p.price });
        }) }, 'Add ' + hm(mins) + ' of time')) : h('p', { class: 'help', text: 'No time logged on the ticket yet.' }));
    }
    left.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Lines' }),
      h('table', { class: 'tbl lines-tbl' }, h('thead', null, h('tr', null, h('th', null, 'What'), h('th', null, 'Kind'), h('th', null, 'Qty'), h('th', null, 'Each'), h('th', { class: 'num' }, 'Total'), h('th'))), tbody),
      h('div', { class: 'stack', style: 'margin-top:12px' }, pick,
        h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(function () { return addLine({ kind: 'labor', description: 'Work', qty: 1, unit_price: 0 }); }) }, '+ Blank line'),
        h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(function () { return addLine({ kind: 'part', description: 'Part', qty: 1, unit_price: 0 }); }) }, '+ Part or gear (at cost)')),
      fromTicket, totalsBox));
    drawTotals();

    // Who and where
    var custSel = autosave(h('select', null, opt('', 'No customer', d.customer_id || ''), custs.map(function (c) { return opt(c.id, c.name, d.customer_id || ''); })), async function (v) {
      var c = custs.find(function (x) { return String(x.id) === v; });
      await upd({ customer_id: v ? Number(v) : null, bill_name: c ? c.name : d.bill_name, bill_email: c ? (c.email || '') : d.bill_email, bill_phone: c ? (c.phone || '') : d.bill_phone, town: d.town || (c && c.town) || '' });
      route();
    });
    var town = autosave(townSelect(d.town, zs), async function (v) { await upd({ town: v }); drawTotals(); });
    var tripMode = autosave(h('select', null, opt('auto', 'Usual rule', d.trip_mode), opt('none', 'No trip (screen share or drop-off)', d.trip_mode), opt('waived', 'Waive it this time', d.trip_mode), opt('charge', 'Charge it anyway', d.trip_mode)), async function (v) { await upd({ trip_mode: v }); drawTotals(); });
    left.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'Who and where' }),
      field('Customer', custSel),
      h('div', { class: 'grid2' },
        field('Name on it', autosave(h('input', { value: d.bill_name, maxlength: 200 }), function (v) { return upd({ bill_name: v }); })),
        field('Email', autosave(h('input', { type: 'email', value: d.bill_email }), function (v) { return upd({ bill_email: v }); })),
        field('Town', town),
        field('Trip fee', tripMode, 'Usual rule: the town\'s fee, free once the work is ' + $$(st.trip_waive_at).replace('.00', '') + ' or more (parts don\'t count).')),
      field('Note on the ' + (isQuote ? 'quote' : 'bill'), autosave(h('textarea', { value: d.notes, placeholder: isQuote ? 'What\'s included, what isn\'t.' : 'Thanks for your business.' }), function (v) { return upd({ notes: v }); }))));

    // Status and payment
    var statusOpts = isQuote ? ['draft', 'sent', 'approved', 'declined', 'void'] : ['draft', 'sent', 'paid', 'void'];
    var status = autosave(h('select', null, statusOpts.map(function (k) { return opt(k, DSTATUS[k], d.status); })), async function (v) {
      var patch = { status: v };
      if (v === 'paid' && !d.paid_on) patch.paid_on = today();
      await upd(patch);
      if (isQuote && v === 'approved' && d.ticket_id) {
        await run(sb.from('ticket_checks').update({ state: 'done', done_at: new Date().toISOString(), note: 'Quote ' + d.number + ' approved' }).eq('ticket_id', d.ticket_id).eq('item', 'price_ok'));
        toast('Approved. Ticket checklist updated.');
      }
      route();
    });
    var sq = h('input', { type: 'url', value: d.square_link, placeholder: 'https://square.link/u/…', inputmode: 'url' });
    autosave(sq, async function (v) {
      v = v.trim();
      if (v && !/^https:\/\/\S+$/.test(v)) throw new Error('Paste the full link, starting with https://');
      await upd({ square_link: v }); sqOpen.hidden = !v; sqOpen.href = v || '#';
    });
    var sqOpen = h('a', { class: 'btn btn-sm btn-line', href: d.square_link || '#', target: '_blank', rel: 'noopener noreferrer', hidden: !d.square_link }, 'Test the link');
    var payCard = h('div', { class: 'card stack' }, h('h2', { text: isQuote ? 'Status' : 'Status and payment' }), field('Status', status),
      h('div', { class: 'grid2' },
        field('Date', autosave(h('input', { type: 'date', value: d.issued_on }), function (v) { return upd({ issued_on: v || today() }); })),
        isQuote ? field('Good until', autosave(h('input', { type: 'date', value: d.valid_until || '' }), function (v) { return upd({ valid_until: v || null }); })) : null));
    if (!isQuote) {
      payCard.appendChild(field('Square payment link', sq, 'In Square: Payment links → Create link → amount ' + $$(docTotal({ billing_lines: lines, trip_fee: d.trip_fee })) + '. Paste it here and it prints on the bill.'));
      payCard.appendChild(sqOpen);
      payCard.appendChild(h('div', { class: 'grid2' },
        field('Paid on', autosave(h('input', { type: 'date', value: d.paid_on || '' }), function (v) { return upd({ paid_on: v || null }); })),
        field('How they paid', autosave(h('select', null, Object.keys(PAYMETHOD).map(function (k) { return opt(k, PAYMETHOD[k], d.paid_method); })), function (v) { return upd({ paid_method: v }); }))));
    }
    if (isQuote) {
      payCard.appendChild(h('button', { class: 'btn btn-gold', type: 'button', onclick: guard(async function () {
        if (d.status !== 'approved' && !confirm('This quote isn\'t marked approved yet. Make a bill from it anyway?')) return;
        await newDoc('invoice', null, Object.assign({}, d, { billing_lines: lines }));
        toast('Bill made from the quote.');
      }) }, 'Turn into a bill'));
    }
    right.appendChild(payCard);
    right.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'Remove' }),
      h('p', { class: 'help', text: 'For a bill that was sent, set it to Void instead so your records stay complete.' }),
      h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: guard(async function () {
        if (d.status !== 'draft' && !confirm('This isn\'t a draft. Delete it anyway? Void keeps a record.')) return;
        if (prompt('Type DELETE to remove ' + d.number + '.') !== 'DELETE') return;
        await run(sb.from('billing_docs').delete().eq('id', id)); toast('Deleted.'); location.hash = ticket ? '#/ticket/' + ticket.id : '#/billing';
      }) }, 'Delete')));
  }

  function emailText(d, lines, zs, st) {
    var trip = tripFor(d, lines, zs, st), isQuote = d.kind === 'quote';
    var first = (d.bill_name || '').split(' ')[0];
    var t = 'Hi' + (first ? ' ' + first : '') + ',\n\n' + (isQuote ? 'Here\'s the price for the job (quote ' + d.number + '):\n\n' : 'Here\'s your bill (' + d.number + '):\n\n');
    lines.forEach(function (l) { t += '- ' + l.description + (num(l.qty) !== 1 ? ' x ' + num(l.qty) : '') + ': ' + $$(num(l.qty) * num(l.unit_price)) + '\n'; });
    if (trip.label) t += '- ' + trip.label + ': ' + $$(trip.fee) + '\n';
    t += '\nTotal: ' + $$(linesTotal(lines) + trip.fee) + '\n';
    if (d.notes) t += '\n' + d.notes + '\n';
    if (isQuote) t += '\nIf that works for you, just reply "yes" and I\'ll get started.' + (d.valid_until ? ' This price is good until ' + fmtDate(d.valid_until) + '.' : '') + '\n';
    else if (d.square_link) t += '\nPay by card here: ' + d.square_link + '\nCash, Venmo, or Zelle work too.\n';
    t += '\nThanks,\n' + st.business_name + '\n' + st.business_email + '\n';
    return t;
  }
  function printDoc(d, lines, zs, st) {
    var trip = tripFor(d, lines, zs, st), isQuote = d.kind === 'quote';
    var area = clear($('printArea'));
    var tb = h('tbody');
    lines.forEach(function (l) { tb.appendChild(h('tr', null, h('td', null, l.description), h('td', { class: 'num' }, String(num(l.qty))), h('td', { class: 'num' }, $$(l.unit_price)), h('td', { class: 'num' }, $$(num(l.qty) * num(l.unit_price))))); });
    if (trip.label) tb.appendChild(h('tr', null, h('td', null, trip.label), h('td', { class: 'num' }, '1'), h('td', { class: 'num' }, $$(trip.fee)), h('td', { class: 'num' }, $$(trip.fee))));
    area.appendChild(h('div', { class: 'doc-print' },
      h('header', null,
        h('div', { class: 'biz' }, h('img', { src: '../favicon.svg', alt: '', width: 56, height: 56 }), h('div', null, h('b', null, st.business_name), h('small', null, st.business_line), h('small', null, st.business_place + ' · ' + st.business_email))),
        h('div', { class: 'meta' }, h('h1', null, isQuote ? 'Quote' : 'Bill'), h('div', null, d.number), h('div', null, fmtDate(d.issued_on)), isQuote && d.valid_until ? h('div', null, 'Good until ' + fmtDate(d.valid_until)) : null, !isQuote && d.status === 'paid' ? h('div', null, 'PAID ' + fmtDate(d.paid_on)) : null)),
      h('div', { class: 'billto' }, h('b', null, isQuote ? 'For: ' : 'Bill to: '), [d.bill_name, d.bill_email, d.bill_phone, d.town].filter(Boolean).join(' · ') || '—'),
      h('table', null, h('thead', null, h('tr', null, h('th', null, 'What'), h('th', { class: 'num' }, 'Qty'), h('th', { class: 'num' }, 'Each'), h('th', { class: 'num' }, 'Total'))), tb),
      h('div', { class: 'tot' }, h('div', { class: 'grand' }, h('span', null, 'Total'), h('span', { class: 'num' }, $$(linesTotal(lines) + trip.fee)))),
      !isQuote && d.square_link && d.status !== 'paid' ? h('div', { class: 'pay' }, h('b', null, 'Pay by card: '), d.square_link) : null,
      d.notes ? h('p', { class: 'terms' }, d.notes) : null,
      h('p', { class: 'terms' }, isQuote ? 'Reply "yes" to approve. Parts are at cost and you keep the old ones. If I can\'t fix it, you only pay the diagnostic.' : st.invoice_terms)));
    setTimeout(function () { window.print(); }, 50);
  }

  /* ---------- Settings ---------- */
  async function viewSettings(box) {
    cache = {};
    var res = await Promise.all([run(sb.auth.mfa.listFactors()), prices(), zones(), settings(), run(sb.auth.getUser())]);
    var factors = (res[0].totp || []).filter(function (f) { return f.status === 'verified'; }), pl = res[1], zs = res[2], st = res[3], user = res[4].user;
    box.appendChild(head('Settings', 'Signed in as ' + user.email, [h('button', { class: 'btn btn-line', type: 'button', 'data-signout': true }, 'Sign out')]));
    var cols = h('div', { class: 'cols' }), left = h('div'), right = h('div');
    cols.appendChild(left); cols.appendChild(right); box.appendChild(cols);

    // Prices
    var ptb = h('tbody');
    pl.forEach(function (p) {
      function pu(patch) { cache.prices = null; return run(sb.from('price_list').update(patch).eq('id', p.id)); }
      ptb.appendChild(h('tr', null,
        h('td', { class: 'desc' }, autosave(h('input', { value: p.label, 'aria-label': 'Name', maxlength: 200 }), function (v) { return pu({ label: v.trim() || p.label }); })),
        h('td', null, autosave(h('input', { type: 'number', min: 0, step: '0.01', value: p.price == null ? '' : p.price, placeholder: 'quoted', class: 'w-price', 'aria-label': 'Price' }), function (v) { return pu({ price: v === '' ? null : num(v) }); })),
        h('td', null, autosave(h('select', { class: 'w-kind', 'aria-label': 'Per' }, opt('each', 'each', p.unit), opt('hour', 'per hour', p.unit), opt('30min', 'first 30 min', p.unit), opt('month', 'per month', p.unit)), function (v) { return pu({ unit: v }); })),
        h('td', null, h('label', { class: 'row' }, autosave(h('input', { type: 'checkbox', checked: p.active }), function (v) { return pu({ active: v }); }), 'On'))));
    });
    var npLabel = h('input', { placeholder: 'New item', maxlength: 200, 'aria-label': 'New item name' }), npPrice = h('input', { type: 'number', min: 0, step: '0.01', placeholder: 'Price', 'aria-label': 'New item price' });
    left.appendChild(h('div', { class: 'card' }, h('h2', { text: 'Price list' }), h('p', { class: 'help', text: 'These fill quotes and bills. Changing them here doesn\'t change calvine.net; ask Claude to update the site too.' }),
      h('table', { class: 'tbl lines-tbl' }, h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', null, 'Price'), h('th', null, 'Per'), h('th', null, 'Use'))), ptb),
      h('div', { class: 'inline-form' }, h('div', { class: 'grid2' }, npLabel, npPrice), h('div', { class: 'row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(async function () {
        if (!npLabel.value.trim()) throw new Error('Name the item.');
        await run(sb.from('price_list').insert({ grp: 'other', label: npLabel.value.trim(), price: npPrice.value === '' ? null : num(npPrice.value), sort: 900 }));
        route();
      }) }, 'Add item')))));

    // Trip zones
    var ztb = h('tbody');
    zs.forEach(function (z) {
      ztb.appendChild(h('tr', null, h('td', { class: 'desc' }, z.town),
        h('td', null, autosave(h('input', { type: 'number', min: 0, step: '1', value: z.fee, class: 'w-price', 'aria-label': 'Trip fee for ' + z.town }), function (v) { cache.zones = null; return run(sb.from('trip_zones').update({ fee: num(v) }).eq('id', z.id)); }))));
    });
    right.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'Trip fees' }),
      h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, 'Town'), h('th', null, 'Fee'))), ztb),
      field('Free trip once the work reaches', autosave(h('input', { type: 'number', min: 0, step: '1', value: st.trip_waive_at }), function (v) { cache.settings = null; return run(sb.from('settings').update({ trip_waive_at: num(v) }).eq('id', 1)); }), 'Parts and gear don\'t count toward it.')));

    // Business details
    function su(k) { return function (v) { var p = {}; p[k] = v; cache.settings = null; return run(sb.from('settings').update(p).eq('id', 1)); }; }
    right.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'On quotes and bills' }),
      field('Business name', autosave(h('input', { value: st.business_name }), su('business_name'))),
      field('Second line', autosave(h('input', { value: st.business_line }), su('business_line'))),
      field('Email', autosave(h('input', { value: st.business_email }), su('business_email'))),
      field('Place', autosave(h('input', { value: st.business_place }), su('business_place'))),
      field('Bottom of every bill', autosave(h('textarea', { value: st.invoice_terms }), su('invoice_terms'))),
      field('Quotes are good for (days)', autosave(h('input', { type: 'number', min: 1, value: st.quote_days }), function (v) { return su('quote_days')(Math.max(1, Math.round(num(v)))); }))));

    // Security
    var p1 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 12 }), p2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 12 });
    var addBox = h('div');
    var sec = h('div', { class: 'card stack' }, h('h2', { text: 'Password and 2-step' }),
      h('div', { class: 'grid2' }, field('New password', p1), field('Same again', p2)),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(async function () {
        if (p1.value.length < 12) throw new Error('Use at least 12 characters.');
        if (p1.value !== p2.value) throw new Error('The two don\'t match.');
        await run(sb.auth.updateUser({ password: p1.value })); p1.value = p2.value = ''; toast('Password changed.');
      }) }, 'Change password')),
      h('h3', { text: 'Authenticator apps' }),
      h('ul', { class: 'list' }, factors.map(function (f) {
        return h('li', null, h('div', { class: 'item' }, h('div', { class: 'main-t' }, h('b', { text: f.friendly_name || 'Authenticator' }), h('small', { text: 'Added ' + fmtDate(f.created_at) })),
          h('button', { class: 'btn btn-sm btn-line', type: 'button', disabled: factors.length < 2, title: factors.length < 2 ? 'Add a second one before removing this' : '', onclick: guard(async function () {
            if (!confirm('Remove this authenticator?')) return;
            await run(sb.auth.mfa.unenroll({ factorId: f.id })); await sb.auth.refreshSession(); route();
          }) }, 'Remove')));
      })),
      h('p', { class: 'help', text: 'Add a spare (a second phone, or Bitwarden) so a lost phone can\'t lock you out.' }),
      h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(async function () {
        var e = await run(sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Spare ' + new Date().toISOString().slice(0, 16), issuer: 'Calvine Desk' }));
        var code = h('input', { class: 'code-in', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code' });
        clear(addBox).appendChild(h('div', { class: 'inline-form' }, h('div', { class: 'qr' }, h('img', { src: e.totp.qr_code, alt: 'QR code', width: 180, height: 180 })), h('code', { class: 'mono', text: e.totp.secret }), field('Code from the new app', code),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: guard(async function () { await run(sb.auth.mfa.challengeAndVerify({ factorId: e.id, code: code.value.replace(/\D/g, '') })); toast('Spare added.'); route(); }) }, 'Add it')));
      }) }, '+ Add a spare authenticator'), addBox);
    left.appendChild(sec);

    left.appendChild(h('div', { class: 'card stack' }, h('h2', { text: 'Backup' }),
      h('p', { class: 'help', text: 'Downloads everything in the desk as one file. Do it once a month and keep it somewhere safe (it has customer info).' }),
      h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: guard(async function () {
        var names = ['customers', 'devices', 'tickets', 'ticket_notes', 'time_entries', 'parts', 'ticket_checks', 'remote_sessions', 'billing_docs', 'billing_lines', 'price_list', 'trip_zones', 'settings'];
        var out = { exported_at: new Date().toISOString() };
        for (var i = 0; i < names.length; i++) out[names[i]] = await run(sb.from(names[i]).select('*').limit(10000));
        download('calvine-desk-backup-' + today() + '.json', out);
      }) }, 'Download a backup'),
      h('button', { class: 'btn btn-sm btn-line', type: 'button', onclick: function () {
        var cur = document.documentElement.getAttribute('data-theme') || 'auto', next = { auto: 'light', light: 'dark', dark: 'auto' }[cur];
        if (next === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', next);
        try { if (next === 'auto') localStorage.removeItem('calvine-theme'); else localStorage.setItem('calvine-theme', next); } catch (e) {}
        this.textContent = 'Theme: ' + next;
      } }, 'Theme: ' + (document.documentElement.getAttribute('data-theme') || 'auto'))));
  }

  /* ---------- Start ---------- */
  try { var th = localStorage.getItem('calvine-theme'); if (th) document.documentElement.setAttribute('data-theme', th); } catch (e) {}
  window.addEventListener('afterprint', function () { clear($('printArea')); });
  decide().catch(function (e) { console.error(e); showGate('loginForm', friendlyAuth(e)); });
})();
