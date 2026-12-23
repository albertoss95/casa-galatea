/*
 * Plano inicial de la casa y unas cosas de ejemplo.
 * Sale del croquis oficial de la tasación de 2006 (planta baja, planta primera y bajo cubierta),
 * con los cambios que pidió Alber al revisarlo.
 * Coordenadas en una cuadrícula de 100 x 60 por planta, a escala: 8 unidades = 1 metro
 * (1 unidad = 12,5 cm). Las plantas están alineadas entre sí, así que se apilan bien en la 3D.
 * guess: true = la habitación existe, pero su sitio y tamaño en el plano son una estimación
 * (se dibuja con borde discontinuo). Las del croquis van con borde continuo.
 * level: altura de la planta en la vista 3D (0 = planta baja, -1 = sótano); outdoor: va junto a la planta baja.
 * order: las pestañas van en el orden del edificio, de abajo arriba (sótano primero) y el exterior al final.
 * fixtures: lo que se dibuja para orientarse pero no es una habitación (no guarda cosas):
 * escaleras, rellano, porche, puerta, paso abierto y, fuera, el jardín, la piscina y el aparcamiento.
 */
(function () {
  'use strict';

  var floors = [
    { id: 'sot', name: 'Sótano', order: 1, level: -1,
      note: 'Debajo de la cocina, con su misma planta. Se baja por la escalera estrecha del porche, que llega junto a su pared.' },
    { id: 'pb', name: 'Planta baja', order: 2, level: 0,
      note: 'Cocina y salón comedor en un solo espacio abierto; a lo largo del lado de abajo, baño, almacén y estudio; armario bajo la escalera. La entrada está en la pared del salón que da al aparcamiento; la cocina y el baño tienen también puerta a la calle. En el porche, pegada a la cocina, baja una escalera estrecha al sótano. El porche se dibuja solo como contorno.' },
    { id: 'p1', name: 'Planta 1', order: 3, level: 1,
      note: 'Según el croquis oficial, con los dormitorios 2 y 3 unidos en uno (Dormitorio 2, sin tabique entre ellos): dos dormitorios y un baño. El rellano con la escalera se dibuja solo como contorno.' },
    { id: 'bc', name: 'Bajo cubierta', order: 4, level: 2,
      note: 'Según el croquis oficial: salón, baño y dormitorio. Es la última planta: la escalera de la planta 1 llega aquí y no sigue subiendo.' },
    { id: 'ext', name: 'Exterior y anexos', order: 5, level: 0, outdoor: true,
      note: 'Solo para orientarse: el jardín con la piscina (con su forma de alubia del Catastro), junto a la cocina, y el aparcamiento, a todo el lado derecho de la casa, con la puerta de entrada. Aquí no se guardan cosas.' }
  ];

  var rooms = [
    // Planta baja: la casa mide 8,66 x 5,90 m y, por el lado de abajo, una franja de 1,5 m con
    // baño, almacén y estudio. Cocina y salón comparten un espacio abierto (sin tabique).
    { id: 'pb-cocina', floorId: 'pb', name: 'Cocina', x: 21, y: 0, w: 30, h: 47 },
    { id: 'pb-salon', floorId: 'pb', name: 'Salón comedor', x: 51, y: 0, w: 39, h: 47 },
    { id: 'pb-aseo', floorId: 'pb', name: 'Baño planta baja', x: 21, y: 47, w: 14, h: 12 },
    { id: 'pb-almacen', floorId: 'pb', name: 'Almacén', x: 35, y: 47, w: 16, h: 12 },
    { id: 'pb-estudio', floorId: 'pb', name: 'Estudio', x: 51, y: 47, w: 39, h: 12 },
    // Debajo de la escalera, con su misma huella (va dentro de la cocina y el salón).
    { id: 'pb-armario-escalera', floorId: 'pb', name: 'Armario bajo la escalera', x: 45, y: 1, w: 29, h: 7 },

    // Planta 1 (croquis); el rellano de la escalera no es una habitación. El Dormitorio 2 es el 2 y
    // el 3 del croquis unidos (sin tabique): tiene forma de L, con el trozo de abajo a la derecha
    // como fixture 'part' (las habitaciones son rectángulos).
    { id: 'p1-dorm2', floorId: 'p1', name: 'Dormitorio 2', x: 21, y: 0, w: 19, h: 47 },
    { id: 'p1-banio', floorId: 'p1', name: 'Baño planta 1', x: 76, y: 0, w: 14, h: 16 },
    { id: 'p1-dorm-ppal', floorId: 'p1', name: 'Dormitorio principal', x: 51, y: 17, w: 39, h: 30 },

    // Bajo cubierta (croquis)
    { id: 'bc-estancia', floorId: 'bc', name: 'Salón bajo cubierta', x: 21, y: 0, w: 46, h: 47 },
    { id: 'bc-banio', floorId: 'bc', name: 'Baño bajo cubierta', x: 67, y: 0, w: 23, h: 16 },
    { id: 'bc-vestidor', floorId: 'bc', name: 'Dormitorio bajo cubierta', x: 67, y: 16, w: 23, h: 31 },

    // Sótano: debajo de la cocina, misma planta
    { id: 'sot-sotano', floorId: 'sot', name: 'Sótano', x: 21, y: 0, w: 30, h: 47 }
  ];

  // kind: 'stairs' (peldaños a lo largo del lado largo; up: hacia dónde sube, 'left' = hacia x),
  // down: true = baja (a la planta de abajo; up dice entonces hacia dónde baja),
  // 'well' (hueco de escalera: solo su contorno, con nombre, sin peldaños),
  // 'outline' (contorno; label: true = con nombre), 'area' (zona de orientación con nombre;
  // tone: grass, water o paving; shape: 'kidney' = forma de alubia, con outline: su contorno en
  // fracciones del recuadro), 'door' (puerta con su giro;
  // hinge: esquina de las bisagras, p. ej. 'top-right'; wall: lado del recuadro con el hueco, 'right' (x + w) si no se dice), 'open' (paso abierto sin tabique: línea de x,y a x+w,y+h).
  // 'part' (trozo más de la habitación roomId, pegado a ella y sin tabique en medio: se dibuja
  // y se toca como la habitación). 'car' (el coche, visto desde arriba en 2D y como maqueta en la 3D;
  // front: hacia dónde mira el morro, 'down' o 'up'). only2d: solo en el plano 2D (en la 3D ya lo dibuja la planta baja).
  // Fuera, las zonas salen de la cuadrícula (x < 0 o x > 100): la casa no se mueve.
  var fixtures = [
    { floorId: 'pb', kind: 'outline', name: 'Porche de la entrada', x: 9, y: 0, w: 12, h: 47 },
    { floorId: 'pb', kind: 'stairs', name: 'Escalera', up: 'left', x: 45, y: 1, w: 29, h: 7 },
    { floorId: 'pb', kind: 'open', name: 'Cocina y salón abiertos', x: 51, y: 17, w: 0, h: 30 },
    { floorId: 'pb', kind: 'door', name: 'Puerta de entrada', hinge: 'top-right', x: 83, y: 2, w: 7, h: 7 },
    // Escalera muy estrecha al sótano, en la mitad del porche pegada a la pared de la cocina: baja hacia y + h.
    { floorId: 'pb', kind: 'stairs', name: 'Escalera al sótano', down: true, up: 'right', x: 15, y: 10, w: 6, h: 30 },
    // Puertas a la calle en la pared x = 21: la de la cocina al porche (junto a la escalera) y la del baño.
    { floorId: 'pb', kind: 'door', name: 'Puerta de la cocina', hinge: 'top-right', x: 16, y: 2, w: 5, h: 5 },
    { floorId: 'pb', kind: 'door', name: 'Puerta del baño', hinge: 'bottom-right', x: 15, y: 52, w: 6, h: 6 },
    // En el sótano, dónde llega esa escalera (fuera de su planta, pegada a la pared x = 21) y el paso a él.
    { floorId: 'sot', kind: 'well', name: 'Escalera de la planta baja', x: 15, y: 10, w: 6, h: 30 },
    { floorId: 'sot', kind: 'open', name: 'Paso de la escalera', x: 21, y: 32, w: 0, h: 8 },
    { floorId: 'p1', kind: 'outline', name: 'Rellano', x: 40, y: 0, w: 36, h: 17 },
    { floorId: 'p1', kind: 'stairs', name: 'Escalera', up: 'left', x: 41, y: 1, w: 34, h: 7 },
    { floorId: 'p1', kind: 'part', name: 'Dormitorio 2', roomId: 'p1-dorm2', x: 40, y: 24, w: 11, h: 23 },
    // Bajo cubierta es la última planta: solo el hueco por donde llega la escalera de la planta 1.
    { floorId: 'bc', kind: 'well', name: 'Hueco de la escalera', x: 46, y: 1, w: 20, h: 7 },
    { floorId: 'ext', kind: 'area', name: 'Jardín', tone: 'grass', x: -15, y: 0, w: 24, h: 59 },
    // Piscina: la alubia del Catastro (consulta gráfica de 12-11-2026), girada como la casa (el lado
    // largo de la parcela, del fondo a la calle, es aquí el eje x) y sin espejo. En el Catastro mide
    // unos 5,7 x 4,7 m y está a unos 2 m de la casa; aquí va reducida para caber en el jardín.
    { floorId: 'ext', kind: 'area', name: 'Piscina', tone: 'water', shape: 'kidney', x: -14, y: 35, w: 22, h: 18,
      outline: [[0.03, 0.55], [0.15, 0.43], [0.29, 0.39], [0.36, 0.36], [0.42, 0.33], [0.48, 0.29], [0.54, 0.24], [0.65, 0.13],
        [0.85, 0.00], [0.96, 0.09], [1.00, 0.21], [0.94, 0.41], [0.89, 0.55], [0.83, 0.67], [0.77, 0.74], [0.70, 0.83],
        [0.63, 0.89], [0.55, 0.94], [0.47, 0.97], [0.36, 1.00], [0.23, 1.00], [0.10, 0.94], [0.02, 0.82], [0.00, 0.71]] },
    // Todo el lateral derecho de la casa, también junto a la franja del estudio.
    { floorId: 'ext', kind: 'area', name: 'Aparcamiento', tone: 'paving', x: 90, y: 0, w: 24, h: 59 },
    // El coche (un BMW X1 gris oscuro: 4,5 x 1,85 m, 1,6 m de alto) aparcado a lo largo del aparcamiento, a escala
    // (8 unidades = 1 m), centrado en el aparcamiento y con el morro hacia abajo (front: 'down' = hacia y + h).
    // height: su alto en metros; la 3D lo pasa con la misma escala vertical que las paredes (STOREY_M).
    { floorId: 'ext', kind: 'car', name: 'BMW X1', front: 'down', height: 1.6, x: 94.6, y: 11.5, w: 14.8, h: 36 },
    { floorId: 'ext', kind: 'outline', name: 'Casa', label: true, only2d: true, x: 21, y: 0, w: 69, h: 47 },
    { floorId: 'ext', kind: 'outline', name: 'Baño, almacén y estudio', only2d: true, x: 21, y: 47, w: 69, h: 12 },
    { floorId: 'ext', kind: 'outline', name: 'Porche', label: true, only2d: true, x: 9, y: 0, w: 12, h: 47 },
    { floorId: 'ext', kind: 'door', name: 'Puerta de entrada', hinge: 'top-right', only2d: true, x: 83, y: 2, w: 7, h: 7 },
    { floorId: 'ext', kind: 'door', name: 'Puerta de la cocina', hinge: 'top-right', only2d: true, x: 16, y: 2, w: 5, h: 5 },
    { floorId: 'ext', kind: 'door', name: 'Puerta del baño', hinge: 'bottom-right', only2d: true, x: 15, y: 52, w: 6, h: 6 },
    // Puertas entre habitaciones (interior: true; connects: las dos habitaciones, o el rellano por su nombre).
    // Hojas de unos 0,8 m (6,4 unidades); wall: lado del recuadro donde va el hueco. Las del croquis van con
    // su pared y sitio; guess: true = no salen en el croquis, sitio aproximado (se dibujan más claras).
    // Planta 1 (croquis): desde el rellano al Dormitorio 2 (una sola: el 2 y el 3 son ya la misma habitación),
    // al dormitorio principal y al baño.
    { floorId: 'p1', kind: 'door', interior: true, name: 'Puerta del Dormitorio 2', connects: ['p1-dorm2', 'Rellano'],
      wall: 'right', hinge: 'top-right', x: 33.6, y: 10, w: 6.4, h: 6.4 },
    { floorId: 'p1', kind: 'door', interior: true, name: 'Puerta del dormitorio principal', connects: ['p1-dorm-ppal', 'Rellano'],
      wall: 'top', hinge: 'top-left', x: 52, y: 17, w: 6.4, h: 6.4 },
    { floorId: 'p1', kind: 'door', interior: true, name: 'Puerta del baño planta 1', connects: ['p1-banio', 'Rellano'],
      wall: 'left', hinge: 'bottom-left', x: 76, y: 9, w: 6.4, h: 6.4 },
    // Bajo cubierta (croquis): desde el salón al baño y al dormitorio, a los dos lados del tabique entre ellos.
    { floorId: 'bc', kind: 'door', interior: true, name: 'Puerta del baño bajo cubierta', connects: ['bc-banio', 'bc-estancia'],
      wall: 'left', hinge: 'top-left', x: 67, y: 9.4, w: 6.4, h: 6.4 },
    { floorId: 'bc', kind: 'door', interior: true, name: 'Puerta del dormitorio bajo cubierta', connects: ['bc-vestidor', 'bc-estancia'],
      wall: 'left', hinge: 'bottom-left', x: 67, y: 16.4, w: 6.4, h: 6.4 },
    // Planta baja: no salen en el croquis. Aproximadas: el baño y el estudio dan a la cocina y al salón por su
    // pared y = 47 (lejos del paso abierto x = 51); el armario bajo la escalera, una puerta pequeña al salón.
    { floorId: 'pb', kind: 'door', interior: true, guess: true, name: 'Puerta del baño planta baja', connects: ['pb-aseo', 'pb-cocina'],
      wall: 'top', hinge: 'top-right', x: 26, y: 47, w: 6.4, h: 6.4 },
    // El almacén (confirmado por Alber): su puerta da al estudio, en la pared x = 51 que comparten dentro de la franja.
    { floorId: 'pb', kind: 'door', interior: true, name: 'Puerta del almacén', connects: ['pb-almacen', 'pb-estudio'],
      wall: 'right', hinge: 'top-right', x: 45.4, y: 49.6, w: 5.6, h: 5.6 },
    { floorId: 'pb', kind: 'door', interior: true, guess: true, name: 'Puerta del estudio', connects: ['pb-estudio', 'pb-salon'],
      wall: 'top', hinge: 'top-left', x: 58, y: 47, w: 6.4, h: 6.4 },
    { floorId: 'pb', kind: 'door', interior: true, guess: true, name: 'Puerta del armario bajo la escalera', connects: ['pb-armario-escalera', 'pb-salon'],
      wall: 'top', hinge: 'top-right', x: 62, y: 8, w: 5, h: 5 }
  ];

  var items = [
    { name: 'Árbol de Navidad', roomId: 'pb-almacen', spot: 'estantería del fondo', notes: 'En su caja verde, desmontado.', tags: ['navidad', 'decoración'] },
    { name: 'Adornos de Navidad', roomId: 'pb-almacen', spot: 'caja roja grande', notes: 'Bolas, luces y el belén.', tags: ['navidad', 'decoración'] },
    { name: 'Caja de herramientas', roomId: 'pb-almacen', spot: 'estantería izquierda', notes: '', tags: ['bricolaje'] },
    { name: 'Bicicletas', roomId: 'sot-sotano', spot: 'colgadas en la pared', notes: '', tags: ['deporte'] },
    { name: 'Toallas de piscina', roomId: 'pb-aseo', spot: 'armario', notes: '', tags: ['verano'] },
    { name: 'Maletas grandes', roomId: 'bc-vestidor', spot: 'altillo', notes: '', tags: ['viajes'] },
    { name: 'Ropa de invierno', roomId: 'bc-vestidor', spot: 'cajas transparentes', notes: 'Abrigos y mantas.', tags: ['ropa'] },
    { name: 'Botiquín', roomId: 'p1-banio', spot: 'armario bajo el lavabo', notes: '', tags: ['salud'] },
    { name: 'Vajilla de fiestas', roomId: 'pb-cocina', spot: 'armario alto derecho', notes: '', tags: ['cocina'] }
  ];

  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  // Curva cerrada y suave por los puntos del contorno (Catmull-Rom pasada a Bézier), en coordenadas
  // del plano: { start: [x, y], segs: [[c1x, c1y, c2x, c2y, x, y], ...] }. La usan el 2D y la 3D.
  function smoothOutline(f) {
    var p = (f.outline || []).map(function (q) { return [f.x + q[0] * f.w, f.y + q[1] * f.h]; }), n = p.length, segs = [];
    for (var i = 0; i < n; i++) {
      var a = p[(i - 1 + n) % n], b = p[i], c = p[(i + 1) % n], d = p[(i + 2) % n];
      segs.push([b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]]);
    }
    return { start: n ? p[0] : [f.x, f.y], segs: segs };
  }

  // Geometría de una puerta, en coordenadas del plano (la usan el 2D, la 3D y los tests).
  // wall: lado del recuadro x,y,w,h donde va el hueco ('right' si no se dice); hinge: esquina de las bisagras.
  // La hoja se abre hacia dentro del recuadro. Devuelve hinge (bisagras), end (el otro extremo del hueco),
  // leaf (punta de la hoja abierta), r (ancho del hueco) y gap: el hueco como recuadro de ancho o alto 0.
  function doorGeom(f) {
    var wall = f.wall || 'right', hz = (f.hinge || 'top-right').split('-'), vert = wall === 'left' || wall === 'right';
    var r = vert ? f.h : f.w, hx, hy, end, leaf;
    if (vert) {
      hx = wall === 'right' ? f.x + f.w : f.x;
      hy = hz[0] === 'bottom' ? f.y + f.h : f.y;
      end = [hx, hz[0] === 'bottom' ? hy - r : hy + r];
      leaf = [wall === 'right' ? hx - r : hx + r, hy];
    } else {
      hy = wall === 'bottom' ? f.y + f.h : f.y;
      hx = hz[1] === 'right' ? f.x + f.w : f.x;
      end = [hz[1] === 'right' ? hx - r : hx + r, hy];
      leaf = [hx, wall === 'bottom' ? hy - r : hy + r];
    }
    var gap = vert ? { x: hx, y: Math.min(hy, end[1]), w: 0, h: r } : { x: Math.min(hx, end[0]), y: hy, w: r, h: 0 };
    return { hinge: [hx, hy], end: end, leaf: leaf, r: r, gap: gap };
  }

  function roomRow(r) { return { id: r.id, floorId: r.floorId, name: r.name, x: r.x, y: r.y, w: r.w, h: r.h, guess: !!r.guess }; }

  function fresh() {
    var now = new Date().toISOString();
    return {
      app: 'inventario-casa',
      version: 1,
      updatedAt: now,
      floors: copy(floors),
      rooms: rooms.map(roomRow),
      items: items.map(function (it, i) {
        return {
          id: 'demo-' + (i + 1), name: it.name, roomId: it.roomId, spot: it.spot, notes: it.notes,
          tags: it.tags.slice(), photo: '', demo: true, createdAt: now, updatedAt: now
        };
      })
    };
  }

  window.InvSeed = {
    fresh: fresh,
    floors: function () { return copy(floors); },
    rooms: function () { return rooms.map(roomRow); },
    fixtures: function () { return copy(fixtures); },
    smoothOutline: smoothOutline,
    doorGeom: doorGeom,
    SCALE: 8, // unidades del plano por metro
    STOREY_M: 2.5 // alto de una planta en metros: en la 3D, la pared (WALL) mide eso
  };
})();
