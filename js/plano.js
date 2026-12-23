/*
 * Paso del plano antiguo (aproximado) al plano del croquis oficial, sin perder ninguna cosa.
 * window.InvPlano (necesita window.InvSeed):
 *   status(state)  → 'official' (ya es el plano oficial), 'legacy' (el plano antiguo sin tocar)
 *                    o 'custom' (alguien lo ha editado a mano).
 *   upgrade(state) → { state, unplaced, moved }: plantas y habitaciones del croquis; cada cosa va
 *                    a su habitación nueva (MAP) y las de habitaciones que ya no existen, a
 *                    «Sin ubicar» (Exterior y anexos). No toca el estado recibido.
 *   hasLegacyRooms(state) → quedan habitaciones del plano antiguo que el croquis ya no tiene.
 *   legacy()       → el plano antiguo (para las pruebas).
 *   previous()     → el plano oficial anterior (commit 0a2e009: almacén fuera, distribuidor, sótano
 *                    después de bajo cubierta). Sin tocar, también se actualiza solo.
 *   beforeMerge()  → el plano de a3bbd02 (dormitorios 2 y 3 separados). Sin tocar, se actualiza solo:
 *                    las cosas del Dormitorio 3 pasan al Dormitorio 2.
 *   hasOldRooms(state) → quedan habitaciones del plano antiguo (el aproximado): los dibujos no encajan.
 * Funciona igual en modo local y en la nube: la nube recibe el cambio como un guardado normal
 * (altas, cambios de habitación de cada cosa y, al final, bajas), con las reglas de acceso de siempre.
 */
(function () {
  'use strict';

  var Seed = window.InvSeed;
  var UNPLACED_ID = 'sin-ubicar';
  // «Sin ubicar» no es un sitio de la casa: no se dibuja ni en el plano ni en la 3D (se abre desde la
  // lista). Hasta a3bbd02 se dibujaba aquí, pegado al estudio y al aparcamiento. Su recuadro se guarda
  // igual (las habitaciones lo necesitan).
  var UNPLACED = { id: UNPLACED_ID, floorId: 'ext', name: 'Sin ubicar', x: 90, y: 48, w: 10, h: 12, guess: true };
  var OLD_UNPLACED = '6,44,36,12'; // sitio de «Sin ubicar» hasta 0a2e009 (encima de la casa en el dibujo nuevo)

  // El plano antiguo tal cual lo sembraba la app (las versiones más viejas no tenían level/outdoor).
  var LEGACY_FLOORS = [
    { id: 'pb', name: 'Planta baja', order: 1, level: 0 },
    { id: 'p1', name: 'Planta 1', order: 2, level: 1 },
    { id: 'bc', name: 'Bajo cubierta', order: 3, level: 2 },
    { id: 'ext', name: 'Exterior y anexos', order: 4, level: 0, outdoor: true },
    { id: 'sot', name: 'Sótano (por confirmar)', order: 5, level: -1 }
  ];
  var LEGACY_ROOMS = [
    ['pb-salon', 'pb', 'Salón-comedor', 2, 2, 56, 40, true],
    ['pb-cocina', 'pb', 'Cocina', 60, 2, 38, 24, true],
    ['pb-aseo', 'pb', 'Aseo', 60, 28, 16, 14, true],
    ['pb-recibidor', 'pb', 'Recibidor y escalera', 78, 28, 20, 14, true],
    ['pb-porche', 'pb', 'Porche', 2, 44, 96, 14, true],
    ['p1-terraza-a', 'p1', 'Terraza dormitorio 2', 2, 4, 12, 24, false],
    ['p1-terraza-b', 'p1', 'Terraza dormitorio 3', 2, 30, 12, 24, false],
    ['p1-dorm2', 'p1', 'Dormitorio 2', 16, 4, 26, 24, false],
    ['p1-dorm3', 'p1', 'Dormitorio 3', 16, 30, 30, 24, false],
    ['p1-escalera', 'p1', 'Escalera y pasillo', 44, 4, 26, 14, false],
    ['p1-banio', 'p1', 'Baño', 56, 20, 14, 18, false],
    ['p1-pasillo', 'p1', 'Distribuidor', 44, 20, 10, 18, false],
    ['p1-banio-ppal', 'p1', 'Baño dormitorio principal', 72, 4, 26, 18, false],
    ['p1-dorm-ppal', 'p1', 'Dormitorio principal', 72, 24, 26, 30, false],
    ['p1-armarios', 'p1', 'Armarios del pasillo', 48, 40, 22, 14, true],
    ['bc-estancia', 'bc', 'Estancia', 4, 6, 56, 48, true],
    ['bc-vestidor', 'bc', 'Vestidor', 62, 6, 34, 24, true],
    ['bc-escalera', 'bc', 'Escalera', 62, 32, 34, 22, true],
    ['ext-jardin', 'ext', 'Jardín', 2, 2, 40, 30, true],
    ['ext-piscina', 'ext', 'Piscina', 44, 2, 28, 18, true],
    ['ext-terraza', 'ext', 'Terraza', 44, 22, 28, 10, true],
    ['ext-almacen', 'ext', 'Almacén', 2, 36, 30, 22, true],
    ['ext-deportivo', 'ext', 'Espacio deportivo', 34, 36, 26, 22, true],
    ['ext-aparcamiento', 'ext', 'Aparcamiento', 62, 36, 18, 22, true],
    ['sot-sotano', 'sot', 'Sótano', 10, 8, 80, 44, true]
  ].map(function (a) { return { id: a[0], floorId: a[1], name: a[2], x: a[3], y: a[4], w: a[5], h: a[6], guess: a[7] }; });

  // El plano oficial anterior (0a2e009), tal cual lo sembraba la app.
  var PREV_FLOORS = [
    { id: 'pb', name: 'Planta baja', order: 1, level: 0 },
    { id: 'p1', name: 'Planta 1', order: 2, level: 1 },
    { id: 'bc', name: 'Bajo cubierta', order: 3, level: 2 },
    { id: 'sot', name: 'Sótano', order: 4, level: -1 },
    { id: 'ext', name: 'Exterior y anexos', order: 5, level: 0, outdoor: true }
  ];
  var PREV_ROOMS = [
    ['pb-cocina', 'pb', 'Cocina', 21, 0, 30, 47, false],
    ['pb-salon', 'pb', 'Salón comedor', 51, 0, 39, 47, false],
    ['pb-aseo', 'pb', 'Baño planta baja', 21, 47, 14, 12, false],
    ['p1-dorm2', 'p1', 'Dormitorio 2', 21, 0, 19, 24, false],
    ['p1-dorm3', 'p1', 'Dormitorio 3', 21, 24, 30, 23, false],
    ['p1-pasillo', 'p1', 'Distribuidor', 40, 0, 36, 17, false],
    ['p1-banio', 'p1', 'Baño planta 1', 76, 0, 14, 16, false],
    ['p1-dorm-ppal', 'p1', 'Dormitorio principal', 51, 17, 39, 30, false],
    ['bc-estancia', 'bc', 'Salón bajo cubierta', 21, 0, 46, 47, false],
    ['bc-banio', 'bc', 'Baño bajo cubierta', 67, 0, 23, 16, false],
    ['bc-vestidor', 'bc', 'Dormitorio bajo cubierta', 67, 16, 23, 31, false],
    ['sot-sotano', 'sot', 'Sótano', 21, 0, 30, 47, false],
    ['ext-almacen', 'ext', 'Almacén', 6, 6, 36, 32, true]
  ].map(function (a) { return { id: a[0], floorId: a[1], name: a[2], x: a[3], y: a[4], w: a[5], h: a[6], guess: a[7] }; });

  // El plano de a3bbd02 (con el Dormitorio 3 aparte). Sus plantas son las de ahora.
  var MERGE_ROOMS = [
    ['pb-cocina', 'pb', 'Cocina', 21, 0, 30, 47],
    ['pb-salon', 'pb', 'Salón comedor', 51, 0, 39, 47],
    ['pb-aseo', 'pb', 'Baño planta baja', 21, 47, 14, 12],
    ['pb-almacen', 'pb', 'Almacén', 35, 47, 16, 12],
    ['pb-estudio', 'pb', 'Estudio', 51, 47, 39, 12],
    ['pb-armario-escalera', 'pb', 'Armario bajo la escalera', 45, 1, 29, 7],
    ['p1-dorm2', 'p1', 'Dormitorio 2', 21, 0, 19, 24],
    ['p1-dorm3', 'p1', 'Dormitorio 3', 21, 24, 30, 23],
    ['p1-banio', 'p1', 'Baño planta 1', 76, 0, 14, 16],
    ['p1-dorm-ppal', 'p1', 'Dormitorio principal', 51, 17, 39, 30],
    ['bc-estancia', 'bc', 'Salón bajo cubierta', 21, 0, 46, 47],
    ['bc-banio', 'bc', 'Baño bajo cubierta', 67, 0, 23, 16],
    ['bc-vestidor', 'bc', 'Dormitorio bajo cubierta', 67, 16, 23, 31],
    ['sot-sotano', 'sot', 'Sótano', 21, 0, 30, 47]
  ].map(function (a) { return { id: a[0], floorId: a[1], name: a[2], x: a[3], y: a[4], w: a[5], h: a[6], guess: false }; });

  // Habitación antigua → habitación del croquis. Las que no están aquí ni en el croquis → «Sin ubicar».
  var MAP = {
    'pb-salon': 'pb-salon', 'pb-cocina': 'pb-cocina', 'pb-aseo': 'pb-aseo', 'pb-recibidor': 'pb-salon',
    // Los dormitorios 2 y 3 son ya uno solo, el Dormitorio 2.
    'p1-dorm2': 'p1-dorm2', 'p1-dorm3': 'p1-dorm2', 'p1-dorm-ppal': 'p1-dorm-ppal',
    'p1-banio': 'p1-banio', 'p1-banio-ppal': 'p1-banio',
    'bc-estancia': 'bc-estancia', 'bc-escalera': 'bc-estancia', 'bc-vestidor': 'bc-vestidor',
    // El almacén de fuera pasa al de la planta baja; el distribuidor ya no es una habitación.
    'ext-almacen': 'pb-almacen', 'sot-sotano': 'sot-sotano',
    'p1-pasillo': UNPLACED_ID, 'p1-escalera': UNPLACED_ID, 'p1-armarios': UNPLACED_ID,
    'pb-porche': UNPLACED_ID, 'p1-terraza-a': UNPLACED_ID, 'p1-terraza-b': UNPLACED_ID,
    'ext-terraza': UNPLACED_ID, 'ext-jardin': UNPLACED_ID, 'ext-piscina': UNPLACED_ID,
    'ext-deportivo': UNPLACED_ID, 'ext-aparcamiento': UNPLACED_ID
  };

  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function byId(a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }
  function roomKey(r) { return [r.id, r.floorId, r.name, +r.x, +r.y, +r.w, +r.h, !!r.guess].join('|'); }

  function sameRooms(have, want) {
    var a = have.slice().sort(byId).map(roomKey), b = want.slice().sort(byId).map(roomKey);
    return a.length === b.length && a.every(function (k, i) { return k === b[i]; });
  }

  // Planta igual a la de referencia; level/outdoor ausentes valen (datos de antes de la 3D).
  function sameFloor(f, ref) {
    if (!f || f.name !== ref.name || f.order !== ref.order) return false;
    if (typeof f.level === 'number' && f.level !== ref.level) return false;
    if (typeof f.outdoor === 'boolean' && f.outdoor !== !!ref.outdoor) return false;
    return true;
  }
  function sameFloors(have, want) {
    if (have.length !== want.length) return false;
    return want.every(function (ref) { return sameFloor(have.find(function (f) { return f.id === ref.id; }), ref); });
  }

  function status(state) {
    var rooms = (state.rooms || []).filter(function (r) { return r.id !== UNPLACED_ID; });
    var floors = state.floors || [];
    var official = Seed.floors();
    if (sameFloors(floors, official) && sameRooms(rooms, Seed.rooms())) return 'official';
    // Plano antiguo sin tocar. Borrar «Sótano (por confirmar)» lo sugería la propia app: no cuenta como edición.
    var noSot = !floors.some(function (f) { return f.id === 'sot'; }) && !rooms.some(function (r) { return r.id === 'sot-sotano'; });
    var lf = LEGACY_FLOORS.filter(function (f) { return !(noSot && f.id === 'sot'); });
    var lr = LEGACY_ROOMS.filter(function (r) { return !(noSot && r.id === 'sot-sotano'); });
    if (rooms.length === (state.rooms || []).length && sameFloors(floors, lf) && sameRooms(rooms, lr)) return 'legacy';
    // Plano oficial anterior sin tocar (puede traer ya «Sin ubicar» de la primera actualización).
    if (sameFloors(floors, PREV_FLOORS) && sameRooms(rooms, PREV_ROOMS)) return 'legacy';
    // Plano de a3bbd02 sin tocar (dormitorios 2 y 3 separados).
    if (sameFloors(floors, official) && sameRooms(rooms, MERGE_ROOMS)) return 'legacy';
    return 'custom';
  }

  function hasRoomsFrom(state, list) {
    var official = Seed.rooms().map(function (r) { return r.id; });
    return (state.rooms || []).some(function (r) {
      return official.indexOf(r.id) === -1 && list.some(function (l) { return l.id === r.id; });
    });
  }
  // Quedan habitaciones que el plano oficial ya no tiene (del antiguo o del anterior).
  function hasLegacyRooms(state) { return hasRoomsFrom(state, LEGACY_ROOMS.concat(PREV_ROOMS, MERGE_ROOMS)); }
  // Quedan habitaciones del plano antiguo (aproximado), que no encajan con los dibujos de orientación.
  var OLD_ONLY = LEGACY_ROOMS.filter(function (l) { return !PREV_ROOMS.some(function (p) { return p.id === l.id; }); });
  function hasOldRooms(state) { return hasRoomsFrom(state, OLD_ONLY); }

  function upgrade(state) {
    var next = copy(state);
    var oldRooms = {};
    (state.rooms || []).forEach(function (r) { oldRooms[r.id] = r; });
    var rooms = Seed.rooms();
    var ids = rooms.map(function (r) { return r.id; });
    var names = {};
    rooms.forEach(function (r) { names[r.id] = r.name; });
    var unplaced = 0, moved = 0;
    next.items.forEach(function (it) {
      var from = it.roomId, to;
      if (from === UNPLACED_ID) to = UNPLACED_ID;
      else if (ids.indexOf(from) !== -1 && !(from in MAP)) to = from;
      else to = MAP[from] || UNPLACED_ID;
      if (to === from) return;
      var old = oldRooms[from];
      // Se apunta de dónde venía cuando cambia de habitación (no si solo cambia el nombre).
      if (old && old.name && old.name !== names[to]) {
        var was = 'Antes en «' + old.name + '».';
        if (String(it.notes || '').indexOf(was) === -1) it.notes = it.notes ? was + ' ' + it.notes : was;
      }
      it.roomId = to;
      if (to === UNPLACED_ID) unplaced++; else moved++;
    });
    var keepUnplaced = next.items.some(function (it) { return it.roomId === UNPLACED_ID; });
    if (keepUnplaced) {
      var old = oldRooms[UNPLACED_ID], u = copy(UNPLACED);
      if (old && old.floorId === 'ext') {
        u = roomOf(old);
        // En su sitio de antes taparía la casa en el dibujo del exterior: va al nuevo.
        if ([+old.x, +old.y, +old.w, +old.h].join() === OLD_UNPLACED) { u.x = UNPLACED.x; u.y = UNPLACED.y; u.w = UNPLACED.w; u.h = UNPLACED.h; }
      }
      rooms.push(u);
    }
    next.floors = Seed.floors();
    next.rooms = rooms;
    return { state: next, unplaced: unplaced, moved: moved };
  }

  function roomOf(r) { return { id: r.id, floorId: r.floorId, name: r.name, x: r.x, y: r.y, w: r.w, h: r.h, guess: !!r.guess }; }

  function legacy() {
    return { app: 'inventario-casa', version: 1, updatedAt: '2026-12-01T10:00:00.000Z', floors: copy(LEGACY_FLOORS), rooms: copy(LEGACY_ROOMS), items: [] };
  }

  function previous() {
    return { app: 'inventario-casa', version: 1, updatedAt: '2026-12-20T10:00:00.000Z', floors: copy(PREV_FLOORS), rooms: copy(PREV_ROOMS), items: [] };
  }

  function beforeMerge() {
    return { app: 'inventario-casa', version: 1, updatedAt: '2026-12-22T10:00:00.000Z', floors: Seed.floors(), rooms: copy(MERGE_ROOMS), items: [] };
  }

  window.InvPlano = {
    status: status, upgrade: upgrade, hasLegacyRooms: hasLegacyRooms, hasOldRooms: hasOldRooms, legacy: legacy, previous: previous,
    beforeMerge: beforeMerge,
    MAP: copy(MAP), UNPLACED_ID: UNPLACED_ID
  };
})();
