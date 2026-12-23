/*
 * Almacén en la nube (Supabase) con la misma interfaz que el local (InvStore).
 * window.InvCloudStore.create(client, local):
 *   client = window.InvCloud.create(cfg); local = ayudantes de IndexedDB de storage.js.
 *
 * Modelo de sincronización (plan D5/D7):
 * - «base» = última fila conocida del servidor (y su version) por tabla e id.
 * - save(state) compara el estado de la app con base y manda solo lo cambiado:
 *   filas nuevas en un upsert por tabla, cambios con PATCH de los campos tocados y
 *   version=eq.<base>, borrados en un DELETE por tabla (orden: altas plantas → habitaciones
 *   → cosas; bajas cosas → habitaciones → plantas).
 * - Si otro escribió antes (PATCH sin filas), se lee la fila: los campos que el otro no
 *   tocó llevan nuestro valor y se reintenta una vez; los que tocaron los dos se quedan
 *   como en el servidor y se avisa. Si la fila ya no existe, se avisa y no se recrea.
 * - Guardados en serie; los que llegan durante uno en curso se juntan en uno.
 * - Un guardado fallido (sin red) no avanza base: el cambio queda pendiente y se reintenta.
 * - Fotos: una foto nueva (data: URL) se sube al cubo privado y la fila guarda photo_path.
 */
(function () {
  'use strict';

  var ORDER = ['floors', 'rooms', 'items'];
  var CACHE_KEY = 'cloud-cache';
  var CHUNK = 200;
  var POLL_MS = 30000;

  // Columna de la base de datos ↔ campo de la app, y etiqueta en español para los avisos.
  var MAP = {
    floors: { name: 'name', note: 'note', sort_order: 'order', level: 'level', outdoor: 'outdoor' },
    rooms: { floor_id: 'floorId', name: 'name', x: 'x', y: 'y', w: 'w', h: 'h', guess: 'guess' },
    items: { room_id: 'roomId', name: 'name', spot: 'spot', notes: 'notes', tags: 'tags', photo_path: 'photoPath', demo: 'demo' }
  };
  var LABEL = {
    name: 'nombre', note: 'nota', sort_order: 'posición', level: 'altura', outdoor: 'altura',
    floor_id: 'planta', x: 'posición', y: 'posición', w: 'tamaño', h: 'tamaño', guess: 'aproximado',
    room_id: 'habitación', spot: 'sitio', notes: 'notas', tags: 'etiquetas', photo_path: 'foto', demo: 'ejemplo'
  };
  var MSG_OFFLINE = 'Sin conexión: se guardará cuando vuelva la conexión (no cierres la app).';

  function noop() {}
  // Error que no se arregla reintentando (4xx salvo 401/408/429): p. ej. 409/23503 si la
  // habitación ya no existe o 400/23514 si no cumple una restricción.
  function permanent(e) {
    var st = e && !e.offline ? Number(e.status) : 0;
    return st >= 400 && st < 500 && st !== 401 && st !== 408 && st !== 429;
  }
  function why(e) {
    return e && e.code === '23503' ? 'su habitación o planta se ha borrado en otro dispositivo'
      : 'la nube lo ha rechazado (código ' + e.status + ')';
  }
  function s(v) { return typeof v === 'string' ? v : (v === null || v === undefined ? '' : String(v)); }
  function n(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function isIso(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !isNaN(Date.parse(v)); }
  function enc(v) { return encodeURIComponent(v); }
  function inList(ids) {
    return enc('(' + ids.map(function (id) { return '"' + String(id).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'; }).join(',') + ')');
  }
  function joinEs(list) {
    if (list.length <= 1) return list.join('');
    return list.slice(0, -1).join(', ') + ' y ' + list[list.length - 1];
  }

  // Valores normalizados por columna, iguales vengan de la app o del servidor.
  function appCols(table, o) {
    if (table === 'floors') {
      return {
        name: s(o.name), note: s(o.note), sort_order: n(o.order),
        level: typeof o.level === 'number' && isFinite(o.level) ? Math.round(o.level) : null,
        outdoor: typeof o.outdoor === 'boolean' ? o.outdoor : null
      };
    }
    if (table === 'rooms') {
      return { floor_id: s(o.floorId), name: s(o.name), x: n(o.x), y: n(o.y), w: n(o.w), h: n(o.h), guess: !!o.guess };
    }
    return {
      room_id: s(o.roomId), name: s(o.name), spot: s(o.spot), notes: s(o.notes),
      tags: Array.isArray(o.tags) ? o.tags.filter(function (t) { return typeof t === 'string'; }) : [],
      photo_path: s(o.photoPath), demo: !!o.demo
    };
  }
  function rowCols(table, r) {
    if (table === 'floors') {
      return {
        name: s(r.name), note: s(r.note), sort_order: n(r.sort_order),
        level: r.level === null || r.level === undefined ? null : Math.round(n(r.level)),
        outdoor: r.outdoor === null || r.outdoor === undefined ? null : !!r.outdoor
      };
    }
    if (table === 'rooms') {
      return { floor_id: s(r.floor_id), name: s(r.name), x: n(r.x), y: n(r.y), w: n(r.w), h: n(r.h), guess: !!r.guess };
    }
    return {
      room_id: s(r.room_id), name: s(r.name), spot: s(r.spot), notes: s(r.notes),
      tags: Array.isArray(r.tags) ? r.tags.slice() : [], photo_path: s(r.photo_path), demo: !!r.demo
    };
  }
  function toApp(table, id, cols, meta) {
    if (table === 'floors') {
      var f = { id: id, name: cols.name, note: cols.note, order: cols.sort_order };
      if (cols.level !== null) f.level = cols.level;
      if (cols.outdoor !== null) f.outdoor = cols.outdoor;
      return f;
    }
    if (table === 'rooms') {
      return { id: id, floorId: cols.floor_id, name: cols.name, x: cols.x, y: cols.y, w: cols.w, h: cols.h, guess: cols.guess };
    }
    return {
      id: id, roomId: cols.room_id, name: cols.name, spot: cols.spot, notes: cols.notes, tags: cols.tags.slice(),
      photoPath: cols.photo_path, demo: cols.demo, createdAt: (meta && meta.created_at) || '', updatedAt: (meta && meta.updated_at) || ''
    };
  }
  function changedCols(a, b) { return Object.keys(b).filter(function (c) { return !same(a[c], b[c]); }); }
  function keysOf(table, cols) {
    var out = [];
    cols.forEach(function (c) { var k = MAP[table][c]; if (k && out.indexOf(k) === -1) out.push(k); });
    return out;
  }
  function labels(cols) {
    var out = [];
    cols.forEach(function (c) { var l = LABEL[c] || c; if (out.indexOf(l) === -1) out.push(l); });
    return joinEs(out);
  }

  function dataUrlToBlob(url) {
    var m = /^data:([^;,]+)(;base64)?,(.*)$/.exec(url);
    if (!m) throw new Error('foto');
    var bin = m[2] ? window.atob(m[3]) : decodeURIComponent(m[3]);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { blob: new window.Blob([bytes], { type: m[1] }), type: m[1] };
  }
  var EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
  function randomName() {
    var a = '';
    var c = window.crypto;
    if (c && c.getRandomValues) {
      var b = new Uint8Array(8);
      c.getRandomValues(b);
      for (var i = 0; i < b.length; i++) a += ('0' + b[i].toString(16)).slice(-2);
    } else {
      a = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }
    return a;
  }

  function create(client, local) {
    var base = { floors: {}, rooms: {}, items: {} };
    var latest = null;
    var pending = false;
    var lock = Promise.resolve();
    var saveQueued = null;
    var inflight = {};       // 'tabla:id' -> columnas que estamos enviando (para reconocer nuestro eco)
    var uploaded = {};       // id de cosa -> { dataUrl, path } ya subida
    var photoCache = {};     // path -> Promise<object URL>
    var onChange = noop, onNotice = null, buffered = [];
    var rt = null, pollTimer = null, cacheTimer = null, listening = false;

    function notice(msg) {
      if (onNotice) onNotice(msg); else buffered.push(msg);
    }
    function emit(ch) { try { onChange(ch); } catch (e) { /* la app no debe romper la sincronización */ } }

    function exclusive(fn) {
      var p = lock.then(fn);
      lock = p.catch(noop);
      return p;
    }

    function setBase(table, row) {
      base[table][row.id] = {
        cols: rowCols(table, row), version: Number(row.version) || 0,
        meta: { created_at: row.created_at || '', updated_at: row.updated_at || '' }
      };
    }

    function stateFromBase() {
      var st = { app: 'inventario-casa', version: 1, updatedAt: new Date().toISOString(), floors: [], rooms: [], items: [] };
      ORDER.forEach(function (t) {
        Object.keys(base[t]).sort().forEach(function (id) {
          var b = base[t][id];
          st[t].push(toApp(t, id, b.cols, b.meta));
        });
      });
      return st;
    }

    function writeCache() {
      if (!local || !local.idbPut) return Promise.resolve();
      return local.idbPut(CACHE_KEY, { v: 1, base: clone(base) }).catch(noop);
    }
    function cacheSoon() {
      clearTimeout(cacheTimer);
      cacheTimer = setTimeout(writeCache, 500);
    }

    // Fila del servidor (tiempo real o relectura). Avisa a la app solo de lo que cambió fuera.
    function applyServerRow(table, row) {
      var cur = base[table][row.id];
      var v = Number(row.version) || 0;
      if (cur && v && cur.version && v < cur.version) return; // llega tarde: ya tenemos algo más nuevo
      var cols = rowCols(table, row);
      var diff = cur ? changedCols(cur.cols, cols) : Object.keys(cols);
      var mine = inflight[table + ':' + row.id];
      if (mine) diff = diff.filter(function (c) { return !(c in mine) || !same(mine[c], cols[c]); });
      setBase(table, row);
      if (cur && !diff.length) return;
      if (!cur && mine && !diff.length) return; // eco de nuestra propia alta
      emit({ table: table, type: 'upsert', row: toApp(table, row.id, cols, base[table][row.id].meta), fields: cur ? keysOf(table, diff) : null });
    }

    function applyServerDelete(table, id) {
      if (!base[table][id]) return;
      delete base[table][id];
      emit({ table: table, type: 'delete', id: id });
    }

    function onRealtime(d) {
      var table = d.table;
      if (!MAP[table]) return;
      var type = String(d.type || d.eventType || '').toUpperCase();
      if (type === 'DELETE') {
        var old = d.old_record || d.old || {};
        if (old.id) applyServerDelete(table, old.id);
      } else {
        var rec = d.record || d.new;
        if (rec && rec.id) applyServerRow(table, rec);
      }
      cacheSoon();
    }

    function fetchAll() {
      return Promise.all(ORDER.map(function (t) { return client.rest('GET', t + '?select=*&order=id'); }));
    }

    function load() {
      return fetchAll().then(function (res) {
        base = { floors: {}, rooms: {}, items: {} };
        ORDER.forEach(function (t, i) { (res[i] || []).forEach(function (r) { setBase(t, r); }); });
        writeCache();
        return stateFromBase();
      }, function (err) {
        if (!err || !err.offline || !local || !local.idbGet) throw err;
        return local.idbGet(CACHE_KEY).catch(function () { return null; }).then(function (c) {
          if (!c || !c.base) throw err;
          base = { floors: c.base.floors || {}, rooms: c.base.rooms || {}, items: c.base.items || {} };
          notice('Sin conexión: muestro la última copia guardada en este dispositivo.');
          return stateFromBase();
        });
      });
    }

    // Relectura completa: aplica altas, cambios y bajas que no llegaron en tiempo real.
    function reconcile() {
      return exclusive(function () {
        return fetchAll().then(function (res) {
          ORDER.forEach(function (t, i) {
            var seen = {};
            (res[i] || []).forEach(function (r) { seen[r.id] = true; applyServerRow(t, r); });
            Object.keys(base[t]).forEach(function (id) { if (!seen[id]) applyServerDelete(t, id); });
          });
          return writeCache();
        });
      }).catch(noop);
    }

    // ---------- Guardar ----------
    function uploadPhotos(st) {
      var jobs = [];
      (st.items || []).forEach(function (it) {
        if (typeof it.photo !== 'string' || it.photo.slice(0, 5) !== 'data:') return;
        var up = uploaded[it.id];
        if (up && up.dataUrl === it.photo) { it.photoPath = up.path; return; }
        var conv = dataUrlToBlob(it.photo);
        var path = it.id + '/' + randomName() + '.' + (EXT[conv.type] || 'jpg');
        var dataUrl = it.photo;
        jobs.push(function () {
          return client.storageUpload(path, conv.blob, conv.type).then(function () {
            uploaded[it.id] = { dataUrl: dataUrl, path: path };
            if (it.photo === dataUrl) it.photoPath = path;
          });
        });
      });
      return jobs.reduce(function (p, job) { return p.then(job); }, Promise.resolve());
    }

    function insertRow(table, o) {
      var row = Object.assign({ id: s(o.id) }, appCols(table, o));
      if (table === 'items') {
        if (isIso(o.createdAt)) row.created_at = o.createdAt;
        if (isIso(o.updatedAt)) row.updated_at = o.updatedAt;
      }
      return row;
    }

    function removePhotos(paths) {
      paths = paths.filter(Boolean);
      if (!paths.length) return Promise.resolve();
      paths.forEach(function (p) { delete photoCache[p]; });
      return client.storageDelete(paths).then(noop, noop); // mejor esfuerzo
    }

    // Alta rechazada para siempre: no se reintenta; se quita de la app y se avisa.
    function rejectInsert(table, o, e) {
      notice('«' + s(o.name) + '» no se ha guardado: ' + why(e) + '. Se ha quitado de este dispositivo.');
      emit({ table: table, type: 'delete', id: s(o.id) });
    }

    function postRows(table, chunk) {
      var rows = chunk.map(function (o) { return insertRow(table, o); });
      rows.forEach(function (r) { inflight[table + ':' + r.id] = appCols(table, chunk.find(function (o) { return o.id === r.id; })); });
      return client.rest('POST', table + '?on_conflict=id', rows, 'resolution=merge-duplicates,return=representation')
        .then(function (out) {
          (out || []).forEach(function (r) { setBase(table, r); });
        })
        .then(function () { rows.forEach(function (r) { delete inflight[table + ':' + r.id]; }); },
          function (e) {
            rows.forEach(function (r) { delete inflight[table + ':' + r.id]; });
            if (!permanent(e)) throw e;
            // Un upsert es todo o nada: se prueba fila a fila para guardar las buenas.
            if (chunk.length === 1) { rejectInsert(table, chunk[0], e); return; }
            return chunk.reduce(function (p, o) { return p.then(function () { return postRows(table, [o]); }); }, Promise.resolve());
          });
    }

    function upsertTable(table, objs) {
      var chunks = [];
      for (var i = 0; i < objs.length; i += CHUNK) chunks.push(objs.slice(i, i + CHUNK));
      return chunks.reduce(function (p, chunk) {
        return p.then(function () { return postRows(table, chunk); });
      }, Promise.resolve());
    }

    function patchRow(table, id, fields, version) {
      return client.rest('PATCH', table + '?id=eq.' + enc(id) + '&version=eq.' + version, fields, 'return=representation');
    }

    // PATCH con comprobación de versión; en conflicto, mezcla campo a campo o avisa.
    function updateRow(table, o) {
      var id = o.id, b = base[table][id];
      if (!b) return Promise.resolve('gone');
      var mineCols = appCols(table, o);
      var cols = changedCols(b.cols, mineCols); // otra vez: el tiempo real puede haber movido base
      if (!cols.length) return Promise.resolve('same');
      var fields = {};
      cols.forEach(function (c) { fields[c] = mineCols[c]; });
      var key = table + ':' + id;
      var oldPhoto = table === 'items' ? b.cols.photo_path : '';
      inflight[key] = fields;
      var finish = function (r) { delete inflight[key]; return r; };
      return patchRow(table, id, fields, b.version).then(function (out) {
        if (out && out.length) {
          setBase(table, out[0]);
          return 'ok';
        }
        return client.rest('GET', table + '?select=*&id=eq.' + enc(id)).then(function (rows) {
          var srv = rows && rows[0];
          if (!srv) {
            delete base[table][id];
            notice('«' + s(o.name) + '» se ha eliminado en otro dispositivo; no se ha guardado el cambio.');
            emit({ table: table, type: 'delete', id: id });
            return 'gone';
          }
          var scols = rowCols(table, srv);
          var bcols = b.cols;
          var keep = {}, lost = [];
          Object.keys(fields).forEach(function (c) {
            if (same(scols[c], bcols[c]) || same(scols[c], fields[c])) keep[c] = fields[c];
            else lost.push(c);
          });
          var serverWins = function (row, cs) {
            setBase(table, row);
            var cur = base[table][id];
            if (cs.length) {
              notice('«' + cur.cols.name + '» lo cambió otra persona a la vez; se queda su cambio de ' + labels(cs) + '.');
            }
            // A la app solo vuelve lo que gana el servidor: lo perdido y lo que cambió el otro.
            var all = changedCols(appCols(table, o), cur.cols).filter(function (c) {
              return cs.indexOf(c) !== -1 || !same(cur.cols[c], bcols[c]);
            });
            if (all.length) emit({ table: table, type: 'upsert', row: toApp(table, id, cur.cols, cur.meta), fields: keysOf(table, all) });
          };
          var todo = Object.keys(keep).filter(function (c) { return !same(scols[c], keep[c]); });
          if (!todo.length) { serverWins(srv, lost); return 'merged'; }
          var send = {};
          todo.forEach(function (c) { send[c] = keep[c]; });
          inflight[key] = send;
          return patchRow(table, id, send, Number(srv.version) || 0).then(function (out2) {
            if (out2 && out2.length) { serverWins(out2[0], lost); return 'merged'; }
            // Otro cambio más entre medias: se queda lo del servidor.
            return client.rest('GET', table + '?select=*&id=eq.' + enc(id)).then(function (rows3) {
              var srv3 = rows3 && rows3[0];
              if (!srv3) { delete base[table][id]; emit({ table: table, type: 'delete', id: id }); return 'gone'; }
              serverWins(srv3, Object.keys(fields));
              return 'lost';
            });
          });
        });
      }).then(function (r) {
        finish();
        if (table === 'items' && oldPhoto && base[table][id] && base[table][id].cols.photo_path !== oldPhoto) removePhotos([oldPhoto]);
        return r;
      }, function (e) {
        finish();
        if (!permanent(e)) throw e;
        return rejectUpdate(table, o, e);
      });
    }

    // Cambio rechazado para siempre: se descarta y la app vuelve a lo que hay en la nube.
    function rejectUpdate(table, o, e) {
      var id = o.id;
      return client.rest('GET', table + '?select=*&id=eq.' + enc(id)).then(function (rows) {
        var srv = rows && rows[0];
        if (!srv) {
          delete base[table][id];
          notice('«' + s(o.name) + '» se ha eliminado en otro dispositivo; no se ha guardado el cambio.');
          emit({ table: table, type: 'delete', id: id });
          return 'gone';
        }
        setBase(table, srv);
        var cur = base[table][id];
        notice('El cambio de «' + s(o.name) + '» no se ha guardado: ' + why(e) + '. Se queda como está en la nube.');
        var cs = changedCols(appCols(table, o), cur.cols);
        if (cs.length) emit({ table: table, type: 'upsert', row: toApp(table, id, cur.cols, cur.meta), fields: keysOf(table, cs) });
        return 'rejected';
      });
    }

    function deleteTable(table, ids) {
      var photos = [];
      var chunks = [], blocked = false;
      for (var i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
      return chunks.reduce(function (p, chunk) {
        return p.then(function () {
          return client.rest('DELETE', table + '?id=in.' + inList(chunk), null, 'return=minimal').then(function () {
            chunk.forEach(function (id) {
              if (table === 'items' && base.items[id]) photos.push(base.items[id].cols.photo_path);
              delete base[table][id];
            });
          }, function (e) {
            if (e && e.code === '23503') {
              // Alguien ha guardado algo dentro mientras tanto: no se borra; la relectura lo devuelve.
              chunk.forEach(function (id) { delete base[table][id]; });
              notice('No se ha podido borrar: hay cosas nuevas dentro guardadas desde otro dispositivo.');
              blocked = true;
              return;
            }
            if (permanent(e)) {
              // Rechazo que no se arregla reintentando: no se borra; la relectura lo devuelve.
              chunk.forEach(function (id) { delete base[table][id]; });
              notice('No se ha podido borrar: ' + why(e) + '.');
              blocked = true;
              return;
            }
            throw e;
          });
        });
      }, Promise.resolve()).then(function () {
        removePhotos(photos);
        return blocked ? 'fk' : 'ok';
      });
    }

    function syncOnce() {
      var st = latest;
      if (!st) return Promise.resolve();
      var needReload = false;
      return uploadPhotos(st).then(function () {
        var plan = {};
        ORDER.forEach(function (t) {
          var cur = {};
          (st[t] || []).forEach(function (o) { if (o && o.id) cur[o.id] = o; });
          var add = [], upd = [], del = [];
          Object.keys(cur).forEach(function (id) {
            var b = base[t][id];
            if (!b) { add.push(cur[id]); return; }
            var cs = changedCols(b.cols, appCols(t, cur[id]));
            if (cs.length) upd.push({ o: cur[id], cols: cs });
          });
          Object.keys(base[t]).forEach(function (id) { if (!cur[id]) del.push(id); });
          plan[t] = { add: add, upd: upd, del: del };
        });
        var p = Promise.resolve();
        ORDER.forEach(function (t) { if (plan[t].add.length) p = p.then(function () { return upsertTable(t, plan[t].add); }); });
        ORDER.forEach(function (t) {
          plan[t].upd.forEach(function (u) { p = p.then(function () { return updateRow(t, u.o); }); });
        });
        ORDER.slice().reverse().forEach(function (t) {
          if (plan[t].del.length) p = p.then(function () { return deleteTable(t, plan[t].del).then(function (r) { if (r === 'fk') needReload = true; }); });
        });
        return p;
      }).then(function () {
        pending = false;
        writeCache();
        if (needReload) {
          // Relectura fuera del cerrojo actual para devolver a la app lo que no se pudo borrar.
          setTimeout(reconcile, 0);
        }
      }, function (e) {
        pending = true;
        var err = e && typeof e === 'object' ? e : new Error(String(e));
        if (err.offline) err.userMessage = MSG_OFFLINE;
        else if (!err.userMessage) err.userMessage = 'No se ha podido guardar en la nube. Se reintentará.';
        throw err;
      });
    }

    function save(state) {
      latest = state;
      if (saveQueued) return saveQueued;
      saveQueued = exclusive(function () { saveQueued = null; return syncOnce(); });
      return saveQueued;
    }

    // ---------- Tiempo real, relectura y reintentos ----------
    function onStatus(st) {
      if (st === 'joined') { stopPoll(); reconcile(); }
      else if (st === 'down') startPoll();
    }
    function visible() { var d = window.document; return !d || d.visibilityState !== 'hidden'; }
    function startPoll() {
      if (pollTimer) return;
      pollTimer = setInterval(function () { if (visible()) reconcile(); }, POLL_MS);
    }
    function stopPoll() { clearInterval(pollTimer); pollTimer = null; }
    function onOnline() {
      if (pending && latest) save(latest).catch(noop);
      if (rt) reconcile();
    }
    function onVisibility() { if (rt && visible()) reconcile(); }

    function subscribe(cb, noticeCb) {
      onChange = cb || noop;
      onNotice = noticeCb || null;
      if (onNotice) { var b = buffered; buffered = []; b.forEach(function (m) { onNotice(m); }); }
      if (rt) rt.close();
      startPoll(); // hasta que el socket entre; luego se para
      rt = client.realtime(onRealtime, onStatus);
      if (!listening) {
        listening = true;
        if (window.addEventListener) window.addEventListener('online', onOnline);
        if (window.document && window.document.addEventListener) window.document.addEventListener('visibilitychange', onVisibility);
      }
    }

    function unsubscribe() {
      if (rt) rt.close();
      rt = null;
      stopPoll();
      onChange = noop;
      onNotice = null;
    }

    // ---------- Sesión ----------
    function signIn(email, password) {
      return client.signIn(email, password).then(function (ses) {
        return client.memberRole().then(function (role) {
          if (role !== 'owner') {
            return client.signOut().then(function () { var e = new Error('Esta cuenta no tiene acceso a la casa.'); e.userMessage = e.message; throw e; });
          }
          return ses;
        });
      });
    }

    function signOut() {
      unsubscribe();
      base = { floors: {}, rooms: {}, items: {} };
      latest = null; pending = false; uploaded = {};
      Object.keys(photoCache).forEach(function (p) {
        photoCache[p].then(function (u) { if (u && window.URL && window.URL.revokeObjectURL) window.URL.revokeObjectURL(u); }, noop);
      });
      photoCache = {};
      var clear = local && local.idbPut ? local.idbPut(CACHE_KEY, null).catch(noop) : Promise.resolve();
      return clear.then(function () { return client.signOut(); });
    }

    // ---------- Fotos ----------
    function photoUrl(path) {
      if (!path) return Promise.resolve('');
      if (!photoCache[path]) {
        photoCache[path] = client.storageGet(path).then(function (blob) { return window.URL.createObjectURL(blob); }, function () {
          delete photoCache[path];
          return '';
        });
      }
      return photoCache[path];
    }

    function photoDataUrl(path) {
      if (!path) return Promise.resolve('');
      return client.storageGet(path).then(function (blob) {
        return new Promise(function (resolve) {
          var r = new window.FileReader();
          r.onload = function () { resolve(String(r.result || '')); };
          r.onerror = function () { resolve(''); };
          r.readAsDataURL(blob);
        });
      }, function () { return ''; });
    }

    function localSnapshot() {
      if (!local || !local.load) return Promise.resolve(null);
      return local.load().catch(function () { return null; });
    }

    return {
      mode: function () { return 'cloud'; },
      backend: function () { return 'Supabase (nube compartida)'; },
      load: load,
      save: save,
      reconcile: reconcile,
      pending: function () { return pending; },
      session: function () { return client.session(); },
      onSignedOut: function (cb) { client.onSignedOut(function () { unsubscribe(); cb(); }); },
      signIn: signIn,
      signOut: signOut,
      subscribe: subscribe,
      photoUrl: photoUrl,
      photoDataUrl: photoDataUrl,
      localSnapshot: localSnapshot
    };
  }

  window.InvCloudStore = { create: create };
})();
