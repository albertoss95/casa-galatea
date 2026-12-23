/*
 * Almacenamiento. Toda la app pasa por InvStore.load() / InvStore.save(state).
 * Modo local (por defecto): guarda en el navegador (IndexedDB, con localStorage de reserva).
 * Modo nube: si la página trae window.INV_CONFIG con supabaseUrl y supabaseAnonKey
 * (solo la versión publicada, ver publicar.ps1), InvStore es el almacén de Supabase
 * (js/cloud-store.js) con la misma interfaz y alguna función más (sesión, tiempo real, fotos).
 */
(function () {
  'use strict';

  var DB_NAME = 'inventario-casa';
  var STORE = 'kv';
  var KEY = 'state';
  var LS_KEY = 'inventario-casa:state';

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('Sin IndexedDB')); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbGet(key) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readonly');
        var r = tx.objectStore(STORE).get(key || KEY);
        r.onsuccess = function () { resolve(r.result || null); };
        r.onerror = function () { reject(r.error); };
      });
    });
  }

  function idbPut(key, value) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(value, key || KEY);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  var useLocal = false;

  function load() {
    return idbGet(KEY).catch(function () {
      useLocal = true;
      var raw = localStorage.getItem(LS_KEY);
      return raw ? JSON.parse(raw) : null;
    });
  }

  function save(state) {
    // Copia limpia: lo que se guarda es exactamente lo que se exportaría.
    var copy = JSON.parse(JSON.stringify(state));
    if (useLocal) {
      localStorage.setItem(LS_KEY, JSON.stringify(copy));
      return Promise.resolve();
    }
    return idbPut(KEY, copy).catch(function () {
      useLocal = true;
      localStorage.setItem(LS_KEY, JSON.stringify(copy));
    });
  }

  function backend() { return useLocal ? 'localStorage (reserva, hasta unos 5 MB)' : 'IndexedDB'; }

  var localStore = { load: load, save: save, backend: backend, mode: function () { return 'local'; } };

  // Lo que el almacén de la nube usa de aquí: su caché sin conexión y el inventario local (migración).
  var localHelpers = { idbGet: idbGet, idbPut: idbPut, load: load };

  var cfg = window.INV_CONFIG;
  var cloud = cfg && typeof cfg.supabaseUrl === 'string' && cfg.supabaseUrl && typeof cfg.supabaseAnonKey === 'string' && cfg.supabaseAnonKey &&
    window.InvCloud && window.InvCloudStore;
  window.InvStore = cloud ? window.InvCloudStore.create(window.InvCloud.create(cfg), localHelpers) : localStore;
})();
