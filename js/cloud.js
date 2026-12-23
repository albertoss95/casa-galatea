/*
 * Cliente mínimo de Supabase escrito a mano (sin supabase-js ni descargas).
 * window.InvCloud.create({supabaseUrl, supabaseAnonKey}) devuelve:
 *   signIn, signOut, session, onSignedOut, rest, memberRole,
 *   storageUpload, storageGet, storageDelete, realtime.
 * Usa solo window.fetch y window.WebSocket (las pruebas los sustituyen).
 * La clave es la pública (anon / publishable): los datos los protege la RLS.
 */
(function () {
  'use strict';

  var SES_KEY = 'inventario-casa:sesion';
  var TOPIC = 'realtime:inventario';
  var TABLES = ['floors', 'rooms', 'items'];
  var BACKOFF = [1000, 2000, 5000, 10000, 30000];

  function noop() {}

  function fail(msg, extra) {
    var e = new Error(msg);
    e.userMessage = msg;
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  function offlineError() { return fail('Sin conexión.', { offline: true }); }

  function encPath(path) { return String(path).split('/').map(encodeURIComponent).join('/'); }

  function create(cfg) {
    var base = String(cfg.supabaseUrl || '').replace(/\/+$/, '');
    var key = String(cfg.supabaseAnonKey || '');
    var session = readSession();
    var signedOutCbs = [];
    var tokenCbs = [];
    var refreshing = null;

    function readSession() {
      try {
        var s = JSON.parse(window.localStorage.getItem(SES_KEY) || 'null');
        return s && s.access_token && s.refresh_token ? s : null;
      } catch (e) { return null; }
    }
    function writeSession(s) {
      session = s;
      try {
        if (s) window.localStorage.setItem(SES_KEY, JSON.stringify(s));
        else window.localStorage.removeItem(SES_KEY);
      } catch (e) { /* almacenamiento lleno o bloqueado: la sesión vive solo en memoria */ }
    }
    function fromAuth(d) {
      var exp = Number(d.expires_at) || (Math.floor(Date.now() / 1000) + (Number(d.expires_in) || 3600));
      var u = d.user || {};
      return { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: exp, user: { id: u.id, email: u.email || '' } };
    }

    function forceSignOut() {
      if (!session) return;
      writeSession(null);
      signedOutCbs.forEach(function (cb) { try { cb(); } catch (e) { /* nada */ } });
    }

    function readJson(res) {
      return res.text().then(function (t) {
        if (!t) return null;
        try { return JSON.parse(t); } catch (e) { return null; }
      });
    }

    function authRequest(path, body, bearer) {
      var h = { apikey: key, 'Content-Type': 'application/json' };
      if (bearer) h.Authorization = 'Bearer ' + bearer;
      return window.fetch(base + '/auth/v1/' + path, { method: 'POST', headers: h, body: JSON.stringify(body || {}) })
        .catch(function () { throw offlineError(); });
    }

    function signIn(email, password) {
      return authRequest('token?grant_type=password', { email: email, password: password }).then(function (res) {
        return readJson(res).then(function (d) {
          if (res.status === 400 || res.status === 401 || res.status === 422) throw fail('Correo o contraseña incorrectos.', { status: res.status });
          if (!res.ok || !d || !d.access_token) throw fail('No se ha podido iniciar sesión (código ' + res.status + ').', { status: res.status });
          writeSession(fromAuth(d));
          return publicSession();
        });
      });
    }

    function fresh(s) { return s.expires_at * 1000 - Date.now() > 60000; }

    // Otra pestaña (o la app instalada) puede haber renovado ya la sesión: Supabase cambia el
    // refresh token en cada renovación y cierra la sesión si se reutiliza uno viejo.
    function adoptStored() {
      var st = readSession();
      if (!st || !session || st.refresh_token === session.refresh_token) return false;
      var tokenChanged = st.access_token !== session.access_token;
      session = st;
      if (tokenChanged) tokenCbs.forEach(function (cb) { cb(session.access_token); });
      return true;
    }

    if (window.addEventListener) {
      window.addEventListener('storage', function (e) {
        if (e.key !== SES_KEY && e.key !== null) return;
        if (!session) return;
        if (readSession()) adoptStored();
        else forceSignOut(); // se cerró la sesión en otra pestaña
      });
    }

    function refresh() {
      if (refreshing) return refreshing;
      if (!session) return Promise.reject(fail('No hay sesión.', { status: 401 }));
      if (adoptStored() && fresh(session)) return Promise.resolve(session);
      var rt = session.refresh_token;
      refreshing = authRequest('token?grant_type=refresh_token', { refresh_token: rt }).then(function (res) {
        return readJson(res).then(function (d) {
          if (!res.ok || !d || !d.access_token) {
            if (res.status >= 400 && res.status < 500) forceSignOut();
            throw fail('La sesión ha caducado. Vuelve a entrar.', { status: 401 });
          }
          writeSession(fromAuth(d));
          tokenCbs.forEach(function (cb) { cb(session.access_token); });
          return session;
        });
      });
      var done = function () { refreshing = null; };
      refreshing.then(done, done);
      return refreshing;
    }

    function ensureFresh() {
      if (!session) return Promise.resolve();
      if (fresh(session)) return Promise.resolve();
      return refresh().then(noop, function (e) { if (!e.offline) throw e; }); // sin red: se intenta con el token actual
    }

    // Petición autenticada: refresca antes de caducar y reintenta una vez tras un 401.
    function authed(url, opts, retried) {
      if (!session) return Promise.reject(fail('La sesión ha caducado. Vuelve a entrar.', { status: 401 }));
      return ensureFresh().then(function () {
        if (!session) throw fail('La sesión ha caducado. Vuelve a entrar.', { status: 401 });
        var h = Object.assign({ apikey: key, Authorization: 'Bearer ' + session.access_token }, opts.headers || {});
        return window.fetch(url, { method: opts.method, headers: h, body: opts.body }).catch(function () { throw offlineError(); });
      }).then(function (res) {
        if (res.status !== 401) return res;
        if (retried) { forceSignOut(); throw fail('La sesión ha caducado. Vuelve a entrar.', { status: 401 }); }
        return refresh().then(function () { return authed(url, opts, true); });
      });
    }

    function httpError(res, d) {
      var code = d && d.code ? String(d.code) : '';
      var msg = res.status === 403 || code === '42501' ? 'Esta cuenta no tiene permiso para este cambio.'
        : 'La nube ha respondido con un error (código ' + res.status + ').';
      return fail(msg, { status: res.status, code: code, detail: d && (d.message || d.error) });
    }

    function rest(method, pathAndQuery, body, prefer) {
      var h = {};
      if (body !== undefined && body !== null) h['Content-Type'] = 'application/json';
      if (prefer) h.Prefer = prefer;
      return authed(base + '/rest/v1/' + pathAndQuery, {
        method: method, headers: h, body: body !== undefined && body !== null ? JSON.stringify(body) : undefined
      }).then(function (res) {
        return readJson(res).then(function (d) {
          if (!res.ok) throw httpError(res, d);
          return d;
        });
      });
    }

    function memberRole() {
      if (!session || !session.user || !session.user.id) return Promise.resolve(null);
      return rest('GET', 'members?select=role&user_id=eq.' + encodeURIComponent(session.user.id)).then(function (rows) {
        return rows && rows[0] && rows[0].role ? rows[0].role : null;
      });
    }

    function signOut() {
      var s = session;
      writeSession(null);
      if (!s) return Promise.resolve();
      return authRequest('logout', {}, s.access_token).then(noop, noop);
    }

    function publicSession() {
      return session ? { email: session.user && session.user.email || '', userId: session.user && session.user.id || '' } : null;
    }

    // ---------- Storage (cubo privado «fotos») ----------
    function storageUpload(path, blob, type) {
      return authed(base + '/storage/v1/object/fotos/' + encPath(path), {
        method: 'POST', headers: { 'Content-Type': type || blob.type || 'application/octet-stream', 'x-upsert': 'true' }, body: blob
      }).then(function (res) {
        return readJson(res).then(function (d) { if (!res.ok) throw httpError(res, d); return d; });
      });
    }

    function storageGet(path) {
      return authed(base + '/storage/v1/object/authenticated/fotos/' + encPath(path), { method: 'GET' }).then(function (res) {
        if (!res.ok) return readJson(res).then(function (d) { throw httpError(res, d); });
        return res.blob();
      });
    }

    function storageDelete(paths) {
      if (!paths || !paths.length) return Promise.resolve([]);
      return authed(base + '/storage/v1/object/fotos', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: paths })
      }).then(function (res) {
        return readJson(res).then(function (d) { if (!res.ok) throw httpError(res, d); return d; });
      });
    }

    // ---------- Realtime (protocolo Phoenix, vsn 1.0.0) ----------
    function realtime(onEvent, onStatus) {
      var ws = null, hb = null, timer = null, attempt = 0, stopped = false, joined = false, ref = 0, joinRef = null;
      onStatus = onStatus || noop;

      function wsUrl() {
        return base.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(key) + '&vsn=1.0.0';
      }
      function send(topic, event, payload) {
        if (!ws || ws.readyState !== 1) return null;
        ref += 1;
        ws.send(JSON.stringify({ topic: topic, event: event, payload: payload, ref: String(ref) }));
        return String(ref);
      }
      function onToken(tok) { if (joined) send(TOPIC, 'access_token', { access_token: tok }); }
      tokenCbs.push(onToken);

      function cleanup() {
        clearInterval(hb); hb = null;
        joined = false;
        if (ws) { ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null; }
      }
      function schedule() {
        if (stopped) return;
        var d = BACKOFF[Math.min(attempt, BACKOFF.length - 1)];
        attempt += 1;
        clearTimeout(timer);
        timer = setTimeout(connect, d);
      }
      function connect() {
        if (stopped) return;
        ensureFresh().catch(noop).then(function () {
          if (stopped) return;
          if (!session) { onStatus('down'); return; }
          try { ws = new window.WebSocket(wsUrl()); } catch (e) { onStatus('down'); schedule(); return; }
          var sock = ws;
          sock.onopen = function () {
            joinRef = send(TOPIC, 'phx_join', {
              config: {
                broadcast: { self: false }, presence: { key: '' },
                postgres_changes: TABLES.map(function (t) { return { event: '*', schema: 'public', table: t }; })
              },
              access_token: session ? session.access_token : key
            });
            hb = setInterval(function () { send('phoenix', 'heartbeat', {}); }, 25000);
          };
          sock.onmessage = function (m) {
            var msg;
            try { msg = JSON.parse(m.data); } catch (e) { return; }
            if (!msg) return;
            if (msg.event === 'phx_reply' && msg.ref === joinRef && msg.topic === TOPIC) {
              if (msg.payload && msg.payload.status === 'ok') {
                joined = true; attempt = 0;
                onStatus('joined');
              } else { sock.close(); }
            } else if (msg.topic === TOPIC && msg.event === 'postgres_changes') {
              var d = msg.payload && msg.payload.data;
              if (d) onEvent(d);
            } else if (msg.topic === TOPIC && (msg.event === 'phx_error' || msg.event === 'phx_close')) {
              sock.close();
            }
          };
          sock.onerror = noop; // siempre llega después un close
          sock.onclose = function () {
            if (ws !== sock) return;
            cleanup();
            ws = null;
            onStatus('down');
            schedule();
          };
        });
      }

      connect();
      return {
        connected: function () { return joined; },
        close: function () {
          stopped = true;
          clearTimeout(timer);
          var i = tokenCbs.indexOf(onToken);
          if (i !== -1) tokenCbs.splice(i, 1);
          var s = ws;
          cleanup();
          ws = null;
          if (s) { try { s.close(); } catch (e) { /* ya cerrado */ } }
        }
      };
    }

    return {
      signIn: signIn,
      signOut: signOut,
      session: publicSession,
      onSignedOut: function (cb) { signedOutCbs.push(cb); },
      rest: rest,
      memberRole: memberRole,
      storageUpload: storageUpload,
      storageGet: storageGet,
      storageDelete: storageDelete,
      realtime: realtime
    };
  }

  window.InvCloud = { create: create };
})();
