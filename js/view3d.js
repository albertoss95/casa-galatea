/*
 * Vista 3D tipo "casa de muñecas", generada a partir de las plantas y habitaciones del plano
 * (no hay un modelo 3D aparte: si cambias el plano, cambia la 3D).
 * Usa three.js r147 copiado en vendor/three (sin CDN, funciona sin conexión y con doble clic).
 *
 * InvView3D.create(contenedor, { onRoom(id), onFloor(id) }) → vista, o null si no hay WebGL.
 * vista.sync(modelo) con { floors, rooms, fixtures, counts, mode: 'all'|'floor', floorId, selRoomId, hlRoomIds, focusRoomId }.
 * fixtures: escaleras, porche, puerta, paso abierto y zonas de fuera (jardín, piscina…): se dibujan,
 * pero no se pueden tocar. Las zonas de fuera van alrededor de la planta baja, a ras de suelo.
 */
(function () {
  'use strict';

  var THREE = window.THREE;
  var WALL = 3.2, WALL_OUT = 0.7, SLAB = 0.6, THICK = 0.5, PLATE = 0.9;
  var GAP_COMPACT = WALL + PLATE + 2.2, GAP_EXPLODED = 24;
  // El exterior va delante de la planta baja, lo bastante lejos para no tapar el sótano
  // (que queda debajo) desde la vista de toda la casa.
  var OUT_DZ = 100;
  var C = {
    bg: 0xefeae0, plate: 0xb9ad97, slab: 0xf3e9d6, wall: 0xc9b99b, wallGuess: 0xd6c9b0, edge: 0x5f6a64,
    sel: 0xcfe6dc, selWall: 0x2f6f5e, hl: 0xf5b45c, hlWall: 0xe08a1e,
    water: 0x8fc6db, grass: 0xbcd59b, paving: 0xe3d9c5, stairs: 0xa8987a, carPaint: 0x3a3d42
  };
  // El coche va con la escala del plano (InvSeed.SCALE unidades por metro) en los tres ejes. Las paredes no:
  // son bajas a propósito (casa de muñecas), así que no sirven para medir su alto.
  var carGroup = null;

  function webglOk() {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (e) { return false; }
  }

  function norm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function now() { return performance.now(); }

  function create(host, cb) {
    if (!THREE || !THREE.OrbitControls || !webglOk()) return null;

    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: (window.devicePixelRatio || 1) < 2, powerPreference: 'low-power' });
    } catch (e) { return null; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputEncoding = THREE.sRGBEncoding;
    var canvas = renderer.domElement;
    canvas.className = 'canvas3d';
    canvas.setAttribute('aria-label', 'Vista 3D de la casa. Arrastra para girar, rueda o pellizco para acercar.');
    var labels = document.createElement('div');
    labels.className = 'labels3d';
    host.append(canvas, labels);

    var scene = new THREE.Scene();
    scene.background = new THREE.Color(C.bg);
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb8ab94, 0.75));
    var sun = new THREE.DirectionalLight(0xfff1dc, 0.7);
    sun.position.set(60, 140, 90);
    scene.add(sun);

    var camera = new THREE.PerspectiveCamera(38, 1, 1, 3000);
    camera.position.set(70, 120, 170);
    var controls = new THREE.OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = true;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.minDistance = 12;
    controls.maxDistance = 600;
    controls.target.set(0, 0, 20);

    var world = new THREE.Group();
    scene.add(world);

    var floors = {};      // id → { group, y, targetY, opacity, targetOpacity, def, plate }
    var rooms = {};       // id → { floorId, slab, walls[], edge, def, labelEl }
    var floorLabels = {}; // id → elemento
    var decos = [];       // etiquetas de las zonas de fuera: { el, def, floorId }
    var fixtureCount = 0;
    var stairsInfo = [];  // por escalera: { floorId, up } según la altura real de sus peldaños
    var pickables = [];
    var sig = '';
    var model = null, flyKey = '', fly = null, pulseUntil = 0, visible = true, frame = 0, lastSize = '';

    function disposeAll() {
      world.traverse(function (o) {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      world.clear();
      labels.replaceChildren();
      floors = {}; rooms = {}; floorLabels = {}; pickables = []; decos = []; fixtureCount = 0; stairsInfo = []; carGroup = null;
    }

    // Escalera: peldaños a lo largo del lado largo, hasta algo más alto que las paredes.
    // up: 'left' = sube hacia x (el peldaño más alto en x); si no, hacia x + w.
    // down: la escalera baja a la planta de abajo (el sótano) por un hueco en el suelo: cada peldaño, un
    // bloque desde su huella hasta el suelo de esa planta (en la vista compacta); baja hacia x + w o y + h,
    // o hacia x / y con up: 'left'.
    function addStairs(g, d, m, floorId) {
      var along = d.w >= d.h, len = along ? d.w : d.h, n = Math.max(4, Math.round(len / 2.4)), step = len / n;
      if (d.down) {
        for (var j = 0; j < n; j++) {
          var kk = d.up === 'left' ? n - j : j + 1, topY = -(GAP_COMPACT - SLAB) * kk / n, bh = topY + GAP_COMPACT;
          var dx = along ? d.x + step * (j + 0.5) : d.x + d.w / 2, dz = along ? d.y + d.h / 2 : d.y + step * (j + 0.5);
          g.add(box(along ? step * 0.96 : d.w, bh, along ? d.h : step * 0.96, m, dx - 50, topY - bh / 2, dz - 30));
        }
        return;
      }
      var toStart = d.up === 'left', first = 0, last = 0;
      for (var i = 0; i < n; i++) {
        var k = toStart ? n - i : i + 1;
        var hgt = SLAB + (WALL * 1.15) * k / n;
        if (i === 0) first = hgt;
        last = hgt;
        var cx = along ? d.x + step * (i + 0.5) : d.x + d.w / 2, cz = along ? d.y + d.h / 2 : d.y + step * (i + 0.5);
        g.add(box(along ? step * 0.96 : d.w, hgt, along ? d.h : step * 0.96, m, cx - 50, hgt / 2, cz - 30));
      }
      stairsInfo.push({ floorId: floorId, up: first > last ? 'left' : 'right' });
    }

    function line(points, m) {
      return new THREE.Line(new THREE.BufferGeometry().setFromPoints(points.map(function (p) { return new THREE.Vector3(p[0], p[1], p[2]); })), m);
    }

    // Piscina con forma de alubia (la misma curva que el plano 2D: InvSeed.smoothOutline), en una losa fina.
    function kidneyMesh(d, hgt, m) {
      var c = window.InvSeed.smoothOutline(d);
      var sh = new THREE.Shape();
      sh.moveTo(c.start[0] - 50, -(c.start[1] - 30));
      c.segs.forEach(function (s) {
        sh.bezierCurveTo(s[0] - 50, -(s[1] - 30), s[2] - 50, -(s[3] - 30), s[4] - 50, -(s[5] - 30));
      });
      var mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: hgt, bevelEnabled: false, curveSegments: 10 }), m);
      mesh.rotation.x = -Math.PI / 2;
      return mesh;
    }

    function addFixture(f, d) {
      var g = f.group, cx = d.x + d.w / 2 - 50, cz = d.y + d.h / 2 - 30;
      if (d.only2d || d.kind === 'part') return; // los trozos de habitación se dibujan con su habitación
      fixtureCount++;
      if (d.kind === 'stairs') {
        var sm = mat(C.stairs);
        f.mats.push(sm);
        addStairs(g, d, sm, f.def.id);
        return;
      }
      if (d.kind === 'open') {
        // Sin tabique: solo una línea discontinua suave en el suelo.
        var om = new THREE.LineDashedMaterial({ color: C.edge, dashSize: 1, gapSize: 1, transparent: true, opacity: 0.45 });
        f.mats.push(om);
        var ol = line([[d.x - 50, SLAB + 0.03, d.y - 30], [d.x + d.w - 50, SLAB + 0.03, d.y + d.h - 30]], om);
        ol.computeLineDistances();
        g.add(ol);
        return;
      }
      if (d.kind === 'door') {
        // Hoja abierta hacia dentro y el arco de su giro en el suelo (misma geometría que el 2D: InvSeed.doorGeom).
        // Las aproximadas (guess: no salen en el croquis): hoja más clara y arco discontinuo.
        var dg = window.InvSeed.doorGeom(d), hp = dg.hinge, lp = dg.leaf, ep = dg.end, r = dg.r, dh = WALL * 0.85;
        var dm = mat(d.guess ? C.wallGuess : C.selWall), lm = d.guess
          ? new THREE.LineDashedMaterial({ color: C.edge, dashSize: 0.6, gapSize: 0.6, transparent: true, opacity: 1 })
          : new THREE.LineBasicMaterial({ color: C.edge, transparent: true, opacity: 1 });
        f.mats.push(dm, lm);
        // Unitarios: u de la bisagra a la punta de la hoja, v de la bisagra al otro extremo del hueco.
        var ux = (lp[0] - hp[0]) / r, uz = (lp[1] - hp[1]) / r, vx = (ep[0] - hp[0]) / r, vz = (ep[1] - hp[1]) / r;
        var hx = hp[0] - 50, hz = hp[1] - 30, along = ux !== 0;
        g.add(box(along ? r : 0.25, dh, along ? 0.25 : r, dm, hx + ux * r / 2 + vx * 0.4, SLAB + dh / 2, hz + uz * r / 2 + vz * 0.4));
        var arc = [];
        for (var a = 0; a <= 12; a++) {
          var t = Math.PI / 2 * a / 12, c = Math.cos(t), sn = Math.sin(t);
          arc.push([hx + r * (ux * c + vx * sn), SLAB + 0.05, hz + r * (uz * c + vz * sn)]);
        }
        var al = line(arc, lm);
        if (d.guess) al.computeLineDistances();
        g.add(al);
        return;
      }
      if (d.kind === 'car') { addCar(f, d); return; }
      if (d.kind === 'well') {
        // Hueco de escalera: losa baja del color de la escalera (bajo una habitación no se ve) y contorno discontinuo.
        var wm2 = mat(C.stairs), wl = new THREE.LineDashedMaterial({ color: C.edge, dashSize: 1, gapSize: 0.7, transparent: true, opacity: 1 });
        f.mats.push(wm2, wl);
        g.add(box(d.w, 0.3, d.h, wm2, cx, 0.15, cz));
        var wy = SLAB + 0.04, wxa = d.x - 50, wxb = d.x + d.w - 50, wza = d.y - 30, wzb = d.y + d.h - 30;
        var wline = line([[wxa, wy, wza], [wxb, wy, wza], [wxb, wy, wzb], [wxa, wy, wzb], [wxa, wy, wza]], wl);
        wline.computeLineDistances();
        g.add(wline);
        return;
      }
      var tone = d.tone === 'water' ? C.water : d.tone === 'grass' ? C.grass : C.paving;
      // Zonas: losas finas (el jardín, la más baja; encima piscina y aparcamiento). Porche: losa con contorno.
      var hgt = d.kind === 'outline' ? 0.3 : d.tone === 'grass' ? 0.18 : 0.32;
      var am = mat(tone);
      f.mats.push(am);
      if (d.shape === 'kidney') g.add(kidneyMesh(d, hgt, am));
      else minus(d, holesOf(f.fixtures)).forEach(function (q) { g.add(box(q.w, hgt, q.h, am, q.x + q.w / 2 - 50, hgt / 2, q.y + q.h / 2 - 30)); });
      if (d.kind === 'outline') {
        var em = new THREE.LineBasicMaterial({ color: C.edge, transparent: true, opacity: 1 });
        f.mats.push(em);
        var y = hgt + 0.02, xa = d.x - 50, xb = d.x + d.w - 50, za = d.y - 30, zb = d.y + d.h - 30;
        g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(xa, y, za), new THREE.Vector3(xb, y, za), new THREE.Vector3(xb, y, zb),
          new THREE.Vector3(xa, y, zb), new THREE.Vector3(xa, y, za)
        ]), em));
        return;
      }
      var le = document.createElement('div');
      le.className = 'label3d deco';
      le.setAttribute('data-fixture3d', d.name);
      le.textContent = d.name;
      labels.append(le);
      decos.push({ el: le, def: d, floorId: f.def.id });
    }

    // El coche: maqueta sencilla de un BMW X1 gris oscuro mate, hecha en metros (4,50 x 1,85 x 1,60 m) y pasada
    // con la escala del plano (InvSeed.SCALE unidades por metro) en los tres ejes, para que no quede aplastado.
    // Carrocería, cabina y techo: perfiles de lado (Shape) extruidos a lo ancho con los cantos biselados: morro
    // alto con el capó corto inclinado, pasos de rueda recortados, parabrisas inclinado, techo largo con barras
    // plateadas y un alerón pequeño, luneta inclinada. En los lados, el montante de atrás del color de la
    // carrocería con el «Hofmeister kink» (la esquina de atrás del cristal, en punta hacia atrás). Delante, el
    // doble riñón (dos rectángulos redondeados oscuros con marco cromado) entre faros finos en ángulo; detrás,
    // pilotos rojos en L tumbada. Pasos de rueda negros y 4 ruedas negras con llantas claras.
    // Ejes del coche: x a lo largo (+x = morro), y hacia arriba, z a lo ancho.
    // Debajo, una sombra suave en una losa del color del aparcamiento. No se puede tocar (no va en pickables).
    function addCar(f, d) {
      var U = window.InvSeed.SCALE, L = d.h / U, W = d.w / U, H = d.height || 1.6, hl = L / 2, hw = W / 2;
      var g = new THREE.Group();
      var phong = function (color, spec, shin) {
        return new THREE.MeshPhongMaterial({ color: color, specular: spec, shininess: shin, transparent: true, opacity: 1 });
      };
      var paint = phong(0x2a2d31, 0x2c3035, 10), glass = phong(0x0b0e12, 0x6a7480, 70), chrome = phong(0xc9cdd3, 0xffffff, 90);
      var black = mat(0x141517), tyre = mat(0x0a0a0b), rimM = mat(0xb4b9bf), railM = mat(0xbfc3c8), plate = mat(0xf1f1ee);
      var head = new THREE.MeshBasicMaterial({ color: 0xf4f7ff, transparent: true, opacity: 1 });
      var tail = new THREE.MeshBasicMaterial({ color: 0xc8231d, transparent: true, opacity: 1 });
      f.mats.push(paint, glass, chrome, black, tyre, rimM, railM, plate, head, tail);
      var shape = function (pts) { return new THREE.Shape(pts.map(function (p) { return new THREE.Vector2(p[0], p[1]); })); };
      var rrect = function (a, y0, b, y1, r) {
        var x0 = Math.min(a, b), x1 = Math.max(a, b), s = new THREE.Shape();
        s.moveTo(x0 + r, y0); s.lineTo(x1 - r, y0); s.quadraticCurveTo(x1, y0, x1, y0 + r); s.lineTo(x1, y1 - r);
        s.quadraticCurveTo(x1, y1, x1 - r, y1); s.lineTo(x0 + r, y1); s.quadraticCurveTo(x0, y1, x0, y1 - r);
        s.lineTo(x0, y0 + r); s.quadraticCurveTo(x0, y0, x0 + r, y0);
        return s;
      };
      var add = function (geo, m) { var mesh = new THREE.Mesh(geo, m); g.add(mesh); return mesh; };
      // Perfil de lado (x, y) extruido a lo ancho, centrado en z = 0. El bisel b redondea los cantos y suma b
      // por fuera del perfil, así que los perfiles de abajo van dibujados b hacia dentro de la medida final.
      var prism = function (s, width, m, b) {
        var geo = new THREE.ExtrudeGeometry(s, { depth: width - 2 * b, bevelEnabled: b > 0, bevelThickness: b, bevelSize: b,
          bevelSegments: 2, curveSegments: 8 });
        geo.translate(0, 0, -(width - 2 * b) / 2);
        return add(geo, m);
      };
      // Piezas planas en la cara de delante (front) o de detrás, dibujadas en (z, y) y con grosor hacia fuera.
      var face = function (shapes, x0, depth, m, front) {
        var geo = new THREE.ExtrudeGeometry(shapes, { depth: depth, bevelEnabled: false, curveSegments: 6 });
        geo.rotateY(front ? Math.PI / 2 : -Math.PI / 2);
        geo.translate(x0, 0, 0);
        return add(geo, m);
      };
      // Piezas planas en los dos lados de la cabina (cada lado una malla con su copia en espejo).
      var sides = function (shapes, z, m) {
        [1, -1].forEach(function (sg) {
          var geo = new THREE.ExtrudeGeometry(shapes, { depth: 0.01, bevelEnabled: false });
          geo.translate(0, 0, sg > 0 ? z : -z - 0.01);
          add(geo, m);
        });
      };
      var pair = function (fn) { return [fn(1), fn(-1)]; };
      var arc = function (pts, cx, cy, r, a0, a1, n) {
        for (var i = 0; i <= n; i++) { var a = a0 + (a1 - a0) * i / n; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
        return pts;
      };
      var WR = 0.36, WT = 0.24, fa = hl - 0.86, ra = fa - 2.67, AR = 0.47, bodyW = 2 * hw - 0.05;
      // Carrocería (bisel 0,05): de 0,24 m del suelo a la cintura (~1,04 m), con los pasos de rueda recortados,
      // el morro casi vertical y el capó corto subiendo hasta el parabrisas.
      var F = hl - 0.05, R = -hl + 0.05, body = [[R + 0.05, 0.29], [ra - AR, 0.29]];
      arc(body, ra, 0.36, AR, Math.PI, 0, 12);
      body.push([ra + AR, 0.29], [fa - AR, 0.29]);
      arc(body, fa, 0.36, AR, Math.PI, 0, 12);
      body.push([fa + AR, 0.29], [F - 0.06, 0.29], [F, 0.38], [F, 0.78], [F - 0.08, 0.84], [F - 0.6, 0.9], [hl - 1.15, 0.95],
        [-1.9, 0.99], [R + 0.06, 0.97], [R, 0.9], [R, 0.38]);
      prism(shape(body), bodyW, paint, 0.05);
      // Cabina de cristales oscuros (bisel 0,03): parabrisas inclinado, techo largo, luneta inclinada.
      var cabW = 1.5;
      prism(shape([[1.12, 0.94], [0.3, 1.44], [-1.66, 1.44], [-2.0, 1.0], [-2.0, 0.94]]), cabW, glass, 0.03);
      // Techo del color de la carrocería, con el alerón pequeño encima de la luneta.
      prism(shape([[0.24, 1.46], [-1.7, 1.46], [-1.84, 1.47], [-1.86, 1.51], [-1.6, 1.53], [0.26, 1.52], [0.36, 1.48]]), cabW, paint, 0.02);
      // Barras de techo plateadas (arriba del todo, a 1,60 m), con sus patas.
      [0.64, -0.64].forEach(function (z) {
        g.add(box(1.6, 0.03, 0.05, railM, -0.65, H - 0.015, z));
        g.add(box(0.1, 0.06, 0.05, railM, 0.1, H - 0.03, z), box(0.1, 0.06, 0.05, railM, -1.4, H - 0.03, z));
      });
      // Montante del parabrisas y montante de atrás con el «Hofmeister kink», del color de la carrocería.
      sides([shape([[1.05, 0.98], [0.33, 1.42], [0.23, 1.42], [0.95, 0.98]]),
        shape([[-1.36, 1.0], [-1.97, 0.98], [-1.69, 1.42], [-1.12, 1.42], [-1.48, 1.24], [-1.62, 1.21], [-1.5, 1.09], [-1.36, 1.05]])], cabW / 2, paint);
      // Retrovisores.
      [1, -1].forEach(function (sg) { g.add(box(0.14, 0.1, 0.17, paint, 1.0, 1.1, sg * (cabW / 2 + 0.085))); });
      // Pasos de rueda negros (por dentro también, como el guardabarros) y moldura negra baja entre ellos.
      var archs = [fa, ra].map(function (x) {
        var pts = arc([], x, 0.36, AR, -0.12, Math.PI + 0.12, 14);
        return shape(arc(pts, x, 0.36, WR + 0.01, Math.PI + 0.12, -0.12, 14));
      });
      var ag = new THREE.ExtrudeGeometry(archs, { depth: W, bevelEnabled: false });
      ag.translate(0, 0, -hw);
      add(ag, black);
      [1, -1].forEach(function (sg) { g.add(box(fa - ra - 2 * AR + 0.04, 0.1, 0.02, black, (fa + ra) / 2, 0.3, sg * (bodyW / 2 - 0.005))); });
      // 4 ruedas negras en los ejes (batalla 2,67 m) con llantas claras por fuera.
      var wg = new THREE.CylinderGeometry(WR, WR, WT, 20), rg = new THREE.CylinderGeometry(0.24, 0.24, 0.02, 18), hg = new THREE.CylinderGeometry(0.07, 0.07, 0.03, 10);
      wg.rotateX(Math.PI / 2); rg.rotateX(Math.PI / 2); hg.rotateX(Math.PI / 2);
      [[fa, 1], [fa, -1], [ra, 1], [ra, -1]].forEach(function (w) {
        var zc = w[1] * (hw - 0.04 - WT / 2), wm = new THREE.Mesh(wg, tyre);
        wm.name = 'wheel';
        wm.position.set(w[0], WR, zc);
        var rm = new THREE.Mesh(rg, rimM), hm = new THREE.Mesh(hg, black);
        rm.position.set(w[0], WR, zc + w[1] * (WT / 2 + 0.005));
        hm.position.set(w[0], WR, zc + w[1] * (WT / 2 + 0.01));
        g.add(wm, rm, hm);
      });
      // Delante (cara x = hl): doble riñón con marco cromado, faros finos en ángulo, matrícula y toma de aire.
      face(pair(function (s) { return rrect(s * 0.03, 0.52, s * 0.29, 0.77, 0.07); }), hl - 0.01, 0.03, chrome, true);
      face(pair(function (s) { return rrect(s * 0.055, 0.545, s * 0.265, 0.745, 0.05); }), hl, 0.03, black, true);
      face(pair(function (s) { return shape([[s * 0.34, 0.66], [s * 0.82, 0.7], [s * 0.84, 0.77], [s * 0.36, 0.765]]); }), hl - 0.01, 0.025, head, true);
      face([rrect(-0.7, 0.39, 0.7, 0.49, 0.04)], hl - 0.01, 0.02, black, true);
      face([rrect(-0.26, 0.4, 0.26, 0.5, 0.01)], hl, 0.025, plate, true);
      // Detrás (cara x = -hl): pilotos en L tumbada y matrícula.
      face(pair(function (s) {
        return shape([[s * 0.4, 0.84], [s * 0.78, 0.84], [s * 0.78, 0.74], [s * 0.86, 0.74], [s * 0.86, 0.89], [s * 0.4, 0.89]]);
      }), -hl + 0.015, 0.02, tail, false);
      face([rrect(-0.26, 0.55, 0.26, 0.65, 0.01)], -hl + 0.015, 0.02, plate, false);
      // Moldura cromada a lo largo de la base de los cristales laterales, hasta el quiebro de atrás.
      sides([shape([[1.0, 1.045], [-1.37, 1.045], [-1.6, 1.195], [-1.63, 1.215], [-1.36, 1.07], [1.0, 1.07]])], cabW / 2 + 0.002, chrome);
      g.position.set(d.x + d.w / 2 - 50, 0.32, d.y + d.h / 2 - 30);
      g.rotation.y = d.front === 'up' ? Math.PI / 2 : -Math.PI / 2; // morro (+x del coche) hacia y + h del plano
      g.scale.set(U, U, U);
      carGroup = g;
      // Sombra suave: textura con el color del aparcamiento y, en medio, una mancha más oscura difuminada.
      var cv = document.createElement('canvas');
      cv.width = 32; cv.height = 64;
      var cx2 = cv.getContext('2d');
      cx2.fillStyle = '#' + C.paving.toString(16).padStart(6, '0');
      cx2.fillRect(0, 0, 32, 64);
      cx2.filter = 'blur(4px)';
      cx2.fillStyle = '#a49c8c';
      cx2.fillRect(7, 8, 18, 48);
      var sm = new THREE.MeshLambertMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, opacity: 1 });
      f.mats.push(sm);
      var sg = new THREE.PlaneGeometry(d.w * 1.28, d.h * 1.1);
      sg.rotateX(-Math.PI / 2);
      var sh = new THREE.Mesh(sg, sm);
      sh.position.set(d.x + d.w / 2 - 50, 0.34, d.y + d.h / 2 - 30);
      f.group.add(sh, g);
    }

    // Huecos en el suelo de una planta: las escaleras que bajan (al sótano).
    function holesOf(fx) { return (fx || []).filter(function (x) { return x.kind === 'stairs' && x.down; }); }
    // Rectángulo r (x, y, w, h del plano) menos los huecos: trozos que no se solapan.
    function minus(r, hs) {
      var out = [{ x: r.x, y: r.y, w: r.w, h: r.h }];
      hs.forEach(function (hl) {
        out = out.reduce(function (acc, q) {
          var x0 = Math.max(q.x, hl.x), x1 = Math.min(q.x + q.w, hl.x + hl.w), y0 = Math.max(q.y, hl.y), y1 = Math.min(q.y + q.h, hl.y + hl.h);
          if (x1 <= x0 || y1 <= y0) { acc.push(q); return acc; }
          [{ x: q.x, y: q.y, w: x0 - q.x, h: q.h }, { x: x1, y: q.y, w: q.x + q.w - x1, h: q.h },
            { x: x0, y: q.y, w: x1 - x0, h: y0 - q.y }, { x: x0, y: y1, w: x1 - x0, h: q.y + q.h - y1 }]
            .forEach(function (p) { if (p.w > 0.01 && p.h > 0.01) acc.push(p); });
          return acc;
        }, []);
      });
      return out;
    }

    function floorTone(def) {
      var n = norm(def.name);
      if (/piscina/.test(n)) return C.water;
      if (/jardin|cesped|huerto/.test(n)) return C.grass;
      return C.paving;
    }

    function mat(color, extra) {
      return new THREE.MeshLambertMaterial(Object.assign({ color: color, transparent: true, opacity: 1 }, extra || {}));
    }

    function box(w, h, d, m, x, y, z) {
      var mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      return mesh;
    }

    // Posición de cada planta: niveles interiores apilados. Una exterior con dibujos (jardín, piscina…)
    // va alrededor de la planta baja; sin ellos (plano antiguo), delante, para no taparla.
    function layout(defs, fixtures) {
      var out = {}, k = 0;
      defs.forEach(function (f) {
        var site = (fixtures || []).some(function (x) { return x.floorId === f.id && !x.only2d; });
        if (f.outdoor) { out[f.id] = { dz: site ? 0 : OUT_DZ * (++k), level: 0, site: site }; }
        else out[f.id] = { dz: 0, level: f.level };
      });
      return out;
    }

    // Tramos de una pared [a, b] (a lo largo de x o de z) que quedan tras quitar los pasos abiertos.
    function wallParts(a, b, at, vertical, opens) {
      var parts = [[a, b]];
      opens.forEach(function (o) {
        var isV = o.w === 0;
        if (isV !== vertical || Math.abs((vertical ? o.x : o.y) - at) > 0.01) return;
        var lo = vertical ? o.y : o.x, hi = lo + (vertical ? o.h : o.w);
        parts = parts.reduce(function (acc, p) {
          if (hi <= p[0] || lo >= p[1]) acc.push(p);
          else {
            if (lo > p[0]) acc.push([p[0], lo]);
            if (hi < p[1]) acc.push([hi, p[1]]);
          }
          return acc;
        }, []);
      });
      return parts.filter(function (p) { return p[1] - p[0] > 0.05; });
    }

    // Trozos 'part' de una habitación que siguen pegados a ella, con la junta (borde compartido) como
    // paso sin pared: { rects: [habitación, trozos...], joints: [{ x, y, w, h } con w o h = 0] }.
    function roomShape(r, fx) {
      var rects = [r], joints = [];
      fx.forEach(function (p) {
        if (p.kind !== 'part' || p.roomId !== r.id) return;
        var j = null, lo, hi;
        if (r.x + r.w === p.x || p.x + p.w === r.x) {
          lo = Math.max(r.y, p.y); hi = Math.min(r.y + r.h, p.y + p.h);
          if (hi > lo) j = { x: r.x + r.w === p.x ? p.x : r.x, y: lo, w: 0, h: hi - lo };
        } else if (r.y + r.h === p.y || p.y + p.h === r.y) {
          lo = Math.max(r.x, p.x); hi = Math.min(r.x + r.w, p.x + p.w);
          if (hi > lo) j = { x: lo, y: r.y + r.h === p.y ? p.y : r.y, w: hi - lo, h: 0 };
        }
        if (j) { rects.push(p); joints.push(j); }
      });
      return { rects: rects, joints: joints };
    }

    // Habitación bajo una escalera (el armario): paredes bajas, que no tapen los peldaños.
    function underStairs(r, fx) {
      return fx.some(function (d) { return d.kind === 'stairs' && r.x >= d.x && r.y >= d.y && r.x + r.w <= d.x + d.w && r.y + r.h <= d.y + d.h; });
    }

    function build(m) {
      disposeAll();
      var lay = layout(m.floors, m.fixtures);
      m.floors.forEach(function (fd) {
        var g = new THREE.Group();
        g.position.z = lay[fd.id].dz;
        world.add(g);
        var fr = m.rooms.filter(function (r) { return r.floorId === fd.id; });
        var fx = (m.fixtures || []).filter(function (x) { return x.floorId === fd.id; });
        var f = { group: g, def: fd, level: lay[fd.id].level, dz: lay[fd.id].dz, site: !!lay[fd.id].site, y: null, targetY: 0, opacity: 1,
          targetOpacity: 1, mats: [], fixtures: fx.filter(function (x) { return !x.only2d; }) };
        // Pasos sin pared: el paso abierto (cocina-salón) y el hueco de cada puerta.
        var opens = fx.filter(function (x) { return x.kind === 'open'; }).concat(fx.filter(function (x) { return x.kind === 'door' && !x.only2d; })
          .map(function (x) { return window.InvSeed.doorGeom(x).gap; }));
        floors[fd.id] = f;
        if (fr.length && !fd.outdoor) {
          var x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
          fr.concat(fx).forEach(function (r) { x0 = Math.min(x0, r.x); x1 = Math.max(x1, r.x + r.w); z0 = Math.min(z0, r.y); z1 = Math.max(z1, r.y + r.h); });
          var pm = mat(C.plate);
          f.mats.push(pm);
          // Con el hueco de la escalera que baja (si la hay).
          minus({ x: x0 - 1.5, y: z0 - 1.5, w: x1 - x0 + 3, h: z1 - z0 + 3 }, holesOf(fx)).forEach(function (q) {
            g.add(box(q.w, PLATE, q.h, pm, q.x + q.w / 2 - 50, -PLATE / 2, q.y + q.h / 2 - 30));
          });
        }
        fr.forEach(function (r) {
          var cx = r.x + r.w / 2 - 50, cz = r.y + r.h / 2 - 30;
          var slabColor = fd.outdoor ? floorTone(r) : C.slab;
          var sm = mat(slabColor), wm = mat(r.guess ? C.wallGuess : C.wall);
          var em = new THREE.LineBasicMaterial({ color: C.edge, transparent: true, opacity: 1 });
          f.mats.push(sm, wm, em);
          var slab = box(r.w, SLAB, r.h, sm, cx, SLAB / 2, cz);
          slab.userData.roomId = r.id;
          g.add(slab);
          var wh = fd.outdoor || underStairs(r, fx) ? WALL_OUT : WALL, wy = SLAB + wh / 2;
          var walls = [], top = SLAB + wh + 0.02, segs = [];
          // La habitación y sus trozos en L (el Dormitorio 2): mismo suelo y paredes, sin pared en la junta.
          var shape = roomShape(r, fx), ropens = opens.concat(shape.joints);
          shape.rects.forEach(function (q, qi) {
            if (qi) {
              var ps = box(q.w, SLAB, q.h, sm, q.x + q.w / 2 - 50, SLAB / 2, q.y + q.h / 2 - 30);
              ps.userData.roomId = r.id;
              g.add(ps);
              pickables.push(ps);
            }
            // Paredes de arriba y abajo (a lo largo de x) y de los lados (a lo largo de z), sin los pasos abiertos.
            [[q.y, q.y - 30 + THICK / 2], [q.y + q.h, q.y + q.h - 30 - THICK / 2]].forEach(function (h) {
              wallParts(q.x, q.x + q.w, h[0], false, ropens).forEach(function (p) {
                walls.push(box(p[1] - p[0], wh, THICK, wm, (p[0] + p[1]) / 2 - 50, wy, h[1]));
              });
              wallParts(q.x, q.x + q.w, h[0], false, shape.joints).forEach(function (p) { segs.push([p[0], h[0], p[1], h[0]]); });
            });
            [[q.x, q.x - 50 + THICK / 2], [q.x + q.w, q.x + q.w - 50 - THICK / 2]].forEach(function (v) {
              wallParts(q.y + THICK, q.y + q.h - THICK, v[0], true, ropens).forEach(function (p) {
                walls.push(box(THICK, wh, p[1] - p[0], wm, v[1], wy, (p[0] + p[1]) / 2 - 30));
              });
              wallParts(q.y, q.y + q.h, v[0], true, shape.joints).forEach(function (p) { segs.push([v[0], p[0], v[0], p[1]]); });
            });
          });
          walls.forEach(function (w) { w.userData.roomId = r.id; g.add(w); });
          // Contorno de arriba de las paredes (sin la junta de los trozos en L).
          var pts = [];
          segs.forEach(function (s) { pts.push(new THREE.Vector3(s[0] - 50, top, s[1] - 30), new THREE.Vector3(s[2] - 50, top, s[3] - 30)); });
          var edge = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), em);
          g.add(edge);
          pickables.push(slab);
          walls.forEach(function (w) { pickables.push(w); });
          var le = document.createElement('div');
          le.className = 'label3d';
          le.setAttribute('data-room3d', r.id);
          var ln = document.createElement('b');
          var lc = document.createElement('span');
          le.append(ln, lc);
          labels.append(le);
          rooms[r.id] = { floorId: fd.id, slab: slab, walls: walls, edge: edge, sm: sm, wm: wm, def: r, outdoor: !!fd.outdoor,
            baseSlab: slabColor, baseWall: r.guess ? C.wallGuess : C.wall, labelEl: le, nameEl: ln, countEl: lc, wh: wh };
        });
        fx.forEach(function (d) { addFixture(f, d); });
        var fl = document.createElement('button');
        fl.type = 'button';
        fl.className = 'floor3d';
        fl.setAttribute('data-floor3d', fd.id);
        fl.textContent = fd.name;
        fl.addEventListener('click', function () { cb.onFloor(fd.id); });
        labels.append(fl);
        floorLabels[fd.id] = fl;
      });
    }

    function floorY(f, exploded) {
      var gap = exploded ? GAP_EXPLODED : GAP_COMPACT;
      return f.def.outdoor ? -0.5 : f.level * gap;
    }

    // Caja que hay que encuadrar: una planta, una habitación o toda la casa.
    function frameBox(m) {
      var b = new THREE.Box3();
      var add = function (r, f, y) {
        b.expandByPoint(new THREE.Vector3(r.x - 50, y, r.y - 30 + f.dz));
        b.expandByPoint(new THREE.Vector3(r.x + r.w - 50, y + WALL, r.y + r.h - 30 + f.dz));
      };
      if (m.focusRoomId && rooms[m.focusRoomId]) {
        var rr = rooms[m.focusRoomId], ff = floors[rr.floorId], y0 = ff.targetY;
        var d = rr.def, pad = 10;
        b.expandByPoint(new THREE.Vector3(d.x - 50 - pad, y0, d.y - 30 + ff.dz - pad));
        b.expandByPoint(new THREE.Vector3(d.x + d.w - 50 + pad, y0 + WALL, d.y + d.h - 30 + ff.dz + pad));
        return b;
      }
      Object.keys(rooms).forEach(function (id) {
        var r = rooms[id], f = floors[r.floorId];
        if (m.mode === 'all' || r.floorId === m.floorId) add(r.def, f, f.targetY);
      });
      var act = floors[m.floorId], ground = act && !act.def.outdoor && act.level === 0;
      Object.keys(floors).forEach(function (id) {
        var f = floors[id];
        // Con la planta baja aislada también se encuadra lo de fuera (jardín, piscina, aparcamiento).
        if (m.mode === 'all' || id === m.floorId || (f.site && ground)) f.fixtures.forEach(function (d) { add(d, f, f.targetY); });
      });
      if (b.isEmpty()) b.set(new THREE.Vector3(-50, 0, -30), new THREE.Vector3(50, WALL, 30));
      return b;
    }

    function startFly(m) {
      var b = frameBox(m), c = new THREE.Vector3(), s = new THREE.Vector3();
      b.getCenter(c); b.getSize(s);
      var radius = Math.max(8, s.length() / 2);
      var vf = THREE.MathUtils.degToRad(camera.fov), hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
      var dist = radius / Math.sin(Math.min(vf, hf) / 2) * 0.92;
      dist = THREE.MathUtils.clamp(dist, controls.minDistance + 2, controls.maxDistance - 10);
      // Mantiene el giro que haya elegido el usuario; ajusta la inclinación según lo que se mira.
      var off = new THREE.Vector3().subVectors(camera.position, controls.target);
      var sph = new THREE.Spherical().setFromVector3(off);
      sph.radius = dist;
      sph.phi = m.mode === 'all' && !m.focusRoomId ? 1.12 : (m.focusRoomId ? 0.78 : 0.85);
      var to = new THREE.Vector3().setFromSpherical(sph).add(c);
      fly = { t0: now(), dur: 850, fromPos: camera.position.clone(), fromTgt: controls.target.clone(), toPos: to, toTgt: c };
    }

    function applyStyles(m) {
      var hl = {};
      (m.hlRoomIds || []).forEach(function (id) { hl[id] = true; });
      var active = floors[m.floorId];
      Object.keys(floors).forEach(function (id) {
        var f = floors[id];
        f.targetY = floorY(f, m.mode === 'all');
        if (f.y === null) { f.y = f.targetY; f.group.position.y = f.y; }
        // Planta aislada: las de encima se ocultan, las de abajo (y las del mismo nivel) quedan en tenue.
        var show = 1;
        if (m.mode === 'floor' && active && id !== m.floorId) show = f.level > active.level ? 0 : 0.16;
        // Con la planta baja aislada, el jardín, la piscina y el aparcamiento se ven a su alrededor.
        if (m.mode === 'floor' && active && f.site && !active.def.outdoor && active.level === 0) show = 1;
        f.targetOpacity = show;
      });
      Object.keys(rooms).forEach(function (id) {
        var r = rooms[id];
        var isHl = !!hl[id], isSel = id === m.selRoomId;
        r.sm.color.setHex(isHl ? C.hl : (isSel ? C.sel : r.baseSlab));
        r.wm.color.setHex(isHl ? C.hlWall : (isSel ? C.selWall : r.baseWall));
        r.sm.emissive.setHex(0x000000);
        r.wm.emissive.setHex(0x000000);
        r.isHl = isHl;
        var n = m.counts[id] || 0;
        r.nameEl.textContent = r.def.name;
        r.countEl.textContent = n === 1 ? '1 cosa' : n + ' cosas';
        r.count = n;
        r.labelEl.classList.toggle('hl', isHl);
        r.labelEl.classList.toggle('sel', isSel);
      });
      if (m.hlRoomIds && m.hlRoomIds.length) pulseUntil = now() + 4200;
    }

    function step() {
      frame = 0;
      if (!visible || !model) return;
      var t = now(), busy = false;
      resize();
      Object.keys(floors).forEach(function (id) {
        var f = floors[id];
        var dy = f.targetY - f.y, dop = f.targetOpacity - f.opacity;
        if (Math.abs(dy) > 0.02) { f.y += dy * 0.16; busy = true; } else f.y = f.targetY;
        if (Math.abs(dop) > 0.01) { f.opacity += dop * 0.2; busy = true; } else f.opacity = f.targetOpacity;
        f.group.position.y = f.y;
        f.group.visible = f.opacity > 0.02;
        f.mats.forEach(function (mt) {
          mt.opacity = f.opacity;
          mt.depthWrite = f.opacity > 0.9;
        });
      });
      if (fly) {
        var k = Math.min(1, (t - fly.t0) / fly.dur), e = ease(k);
        camera.position.lerpVectors(fly.fromPos, fly.toPos, e);
        controls.target.lerpVectors(fly.fromTgt, fly.toTgt, e);
        if (k >= 1) fly = null;
        busy = true;
      }
      if (controls.update()) busy = true;
      if (t < pulseUntil) {
        var glow = 0.25 + 0.25 * Math.sin(t / 180);
        Object.keys(rooms).forEach(function (id) {
          var r = rooms[id];
          if (r.isHl) { r.sm.emissive.setRGB(glow, glow * 0.3, 0); r.wm.emissive.setRGB(glow * 0.6, glow * 0.18, 0); }
        });
        busy = true;
      } else {
        Object.keys(rooms).forEach(function (id) {
          var r = rooms[id];
          if (r.isHl) { r.sm.emissive.setRGB(0.12, 0.03, 0); r.wm.emissive.setRGB(0.08, 0.02, 0); }
        });
      }
      renderer.render(scene, camera);
      placeLabels();
      if (busy) invalidate();
    }

    function invalidate() {
      if (!frame) frame = requestAnimationFrame(step);
    }

    function resize() {
      var w = host.clientWidth, h = host.clientHeight;
      var key = w + 'x' + h;
      if (!w || !h || key === lastSize) return;
      lastSize = key;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }

    var v = new THREE.Vector3();
    function project(x, y, z) {
      v.set(x, y, z).project(camera);
      return { x: (v.x + 1) / 2 * host.clientWidth, y: (1 - v.y) / 2 * host.clientHeight, behind: v.z > 1 };
    }

    function placeLabels() {
      var m = model, allMode = m.mode === 'all';
      var shown = [];
      Object.keys(rooms).forEach(function (id) {
        var r = rooms[id], f = floors[r.floorId], d = r.def;
        // Planta aislada: todas sus habitaciones. Toda la casa: solo las que tienen cosas o resaltadas.
        var show = f.opacity > 0.9 && (allMode ? (r.count > 0 || r.isHl) : r.floorId === m.floorId);
        // Toda la casa: el nombre en el borde delantero de la habitación, a ras de su suelo, para que
        // no parezca de la planta de encima. Una planta aislada: en el centro, sobre las paredes.
        var p = !show ? null : allMode && !r.outdoor ? project(d.x + d.w / 2 - 50, f.y + SLAB, d.y + d.h - 30 - 1 + f.dz)
          : project(d.x + d.w / 2 - 50, f.y + r.wh + 1.5, d.y + d.h / 2 - 30 + f.dz);
        r.drift = 0;
        if (!p || p.behind) { r.labelEl.hidden = true; return; }
        r.labelEl.hidden = false;
        shown.push({ el: r.labelEl, x: p.x, y: p.y, room: r });
      });
      var boxes = []; // lo ya colocado: nombres de planta (pill: true) y etiquetas de habitación
      // Zonas de fuera (jardín, piscina…): su nombre solo con esa planta aislada.
      decos.forEach(function (o) {
        var f = floors[o.floorId], d = o.def;
        var active = floors[m.floorId];
        var mine = o.floorId === m.floorId || (f.site && active && !active.def.outdoor && active.level === 0);
        var p = !allMode && mine && f.opacity > 0.9 ? project(d.x + 3 - 50, f.y + 0.4, d.y + 3 - 30 + f.dz) : null;
        if (!p || p.behind) { o.el.hidden = true; return; }
        o.el.hidden = false;
        o.el.style.transform = 'translate(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px) translate(0,-50%)';
      });
      Object.keys(floorLabels).forEach(function (id) {
        var f = floors[id], el = floorLabels[id];
        var show = allMode && f.opacity > 0.5 && Object.keys(rooms).some(function (rid) { return rooms[rid].floorId === id; });
        if (!show) { el.hidden = true; return; }
        var minX = Infinity, minZ = Infinity, maxZ = -Infinity;
        Object.keys(rooms).map(function (rid) { return rooms[rid].floorId === id ? rooms[rid].def : null; }).concat(f.fixtures).forEach(function (d) {
          if (!d) return;
          minX = Math.min(minX, d.x); minZ = Math.min(minZ, d.y); maxZ = Math.max(maxZ, d.y + d.h);
        });
        // El exterior, en su borde delantero (así no choca con el sótano, que queda detrás y debajo).
        var p = project(minX - 50 - 16, f.y, (f.def.outdoor ? maxZ : (minZ + maxZ) / 2) - 30 + f.dz);
        if (p.behind) { el.hidden = true; return; }
        el.hidden = false;
        // Pegado al borde izquierdo de la planta, pero siempre dentro del recuadro.
        var x = Math.max(6, p.x - el.offsetWidth), y = Math.min(Math.max(4, p.y - el.offsetHeight / 2), host.clientHeight - el.offsetHeight - 4);
        el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
        boxes.push({ left: x, top: y, w: el.offsetWidth, h: el.offsetHeight, pill: true });
      });
      // Etiquetas que se pisan: la de más abajo (más cerca) se queda; las otras se apartan de lado
      // (nunca hacia arriba: así cada etiqueta sigue a la altura de su planta).
      shown.sort(function (a, b) { return b.y - a.y; });
      shown.forEach(function (o) {
        var w = o.el.offsetWidth, h = o.el.offsetHeight, top = o.y - h, x0 = o.x - w / 2, left = x0;
        var free = function (l) { return !boxes.some(function (b) { return l < b.left + b.w && b.left < l + w && top < b.top + b.h && b.top < top + h; }); };
        if (!free(left)) {
          // Prueba huecos a la derecha y a la izquierda de lo que pisa; se queda con el más cercano.
          var cands = [];
          boxes.forEach(function (b) { cands.push(b.left + b.w + 2, b.left - w - 2); });
          cands = cands.filter(free).sort(function (a, b) { return Math.abs(a - x0) - Math.abs(b - x0); });
          if (cands.length) left = cands[0];
        }
        boxes.push({ left: left, top: top, w: w, h: h });
        if (o.room) o.room.drift = Math.round(o.y - (top + h));
        o.el.style.transform = 'translate(' + left.toFixed(1) + 'px,' + top.toFixed(1) + 'px)';
      });
    }

    // Toque / clic sin arrastrar → habitación.
    var down = null, ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    function pick(clientX, clientY) {
      var rect = canvas.getBoundingClientRect();
      ndc.set((clientX - rect.left) / rect.width * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      var cand = pickables.filter(function (o) {
        var r = rooms[o.userData.roomId], f = floors[r.floorId];
        return f.group.visible && f.opacity > 0.9 && (model.mode === 'all' || r.floorId === model.floorId);
      });
      var hit = ray.intersectObjects(cand, false)[0];
      return hit ? hit.object.userData.roomId : null;
    }
    canvas.addEventListener('pointerdown', function (e) { down = { x: e.clientX, y: e.clientY, t: now(), id: e.pointerId }; });
    canvas.addEventListener('pointerup', function (e) {
      var d = down;
      down = null;
      if (!d || d.id !== e.pointerId) return;
      if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 8 || now() - d.t > 700) return;
      var id = pick(e.clientX, e.clientY);
      if (id) cb.onRoom(id);
    });
    controls.addEventListener('start', function () { fly = null; });
    controls.addEventListener('change', invalidate);
    if (window.ResizeObserver) new ResizeObserver(invalidate).observe(host);
    window.addEventListener('resize', invalidate);

    function sync(m) {
      var s = JSON.stringify([m.floors, m.rooms.map(function (r) { return [r.id, r.floorId, r.name, r.x, r.y, r.w, r.h, r.guess]; }), m.fixtures || []]);
      var first = !model;
      if (s !== sig) { sig = s; build(m); }
      model = m;
      applyStyles(m);
      var key = m.mode + '|' + (m.mode === 'floor' ? m.floorId : '') + '|' + (m.focusRoomId || '');
      if (key !== flyKey) {
        flyKey = key;
        resize();
        startFly(m);
        if (first) { // primera vez: sin animación
          camera.position.copy(fly.toPos);
          controls.target.copy(fly.toTgt);
          fly = null;
        }
      }
      invalidate();
    }

    function setVisible(on) {
      visible = on;
      if (on) { lastSize = ''; invalidate(); }
    }

    function carSize() {
      if (!carGroup) return null;
      carGroup.updateMatrixWorld(true);
      var s = new THREE.Box3().setFromObject(carGroup).getSize(new THREE.Vector3()), U = window.InvSeed.SCALE;
      var r = function (v) { return Math.round(v * 100) / 100; };
      var wheels = carGroup.children.filter(function (o) { return o.isMesh && o.name === 'wheel'; }).length;
      return { long: r(Math.max(s.x, s.z) / U), wide: r(Math.min(s.x, s.z) / U), high: r(s.y / U), wheels: wheels };
    }
    // Para las pruebas automáticas.
    var debug = {
      idle: function () {
        return !fly && Object.keys(floors).every(function (id) { var f = floors[id]; return f.y === f.targetY && f.opacity === f.targetOpacity; });
      },
      state: function () {
        var vis = {};
        Object.keys(floors).forEach(function (id) {
          var o = floors[id].targetOpacity;
          vis[id] = o === 1 ? 'shown' : (o === 0 ? 'hidden' : 'faded');
        });
        return {
          mode: model && model.mode, floorId: model && model.floorId, floors: vis,
          highlighted: Object.keys(rooms).filter(function (id) { return rooms[id].isHl; }),
          target: controls.target.toArray().map(function (n) { return Math.round(n * 10) / 10; }),
          camera: camera.position.toArray().map(function (n) { return Math.round(n * 10) / 10; }),
          distance: Math.round(camera.position.distanceTo(controls.target) * 10) / 10,
          labels: Array.prototype.filter.call(labels.querySelectorAll('.label3d:not(.deco)'), function (e) { return !e.hidden; }).length,
          fixtures: fixtureCount,
          stairs: stairsInfo.slice(),
          // Píxeles que se ha movido en vertical la etiqueta de cada habitación visible (0 = en su planta).
          labelDrift: Object.keys(rooms).filter(function (id) { return !rooms[id].labelEl.hidden; }).reduce(function (o, id) { o[id] = rooms[id].drift || 0; return o; }, {}),
          decoLabels: decos.filter(function (o) { return !o.el.hidden; }).map(function (o) { return o.def.name; }),
          // Medidas del coche en metros (largo y ancho con la escala del plano; alto con la de las paredes).
          car: carSize()
        };
      },
      // Vista cercana del coche con la casa al lado (para la captura del aparcamiento).
      // close: solo el coche, de tres cuartos por delante; 'side': solo el coche, de lado (desde fuera de la casa).
      carView: function (close) {
        if (!carGroup) return;
        fly = null;
        var c = new THREE.Box3().setFromObject(carGroup).getCenter(new THREE.Vector3());
        if (close === 'side') {
          controls.target.copy(c);
          camera.position.set(c.x + 46, c.y + 4, c.z);
        } else if (close) {
          controls.target.copy(c);
          camera.position.set(c.x + 38, c.y + 20, c.z + 50);
        } else {
          controls.target.set(c.x - 10, c.y, c.z - 4);
          camera.position.set(c.x + 28, c.y + 30, c.z + 46);
        }
        controls.update();
        invalidate();
      },
      // Vista cenital (desde arriba, con el norte del plano 2D arriba), para las capturas.
      topView: function () {
        fly = null;
        var sph = new THREE.Spherical().setFromVector3(new THREE.Vector3().subVectors(camera.position, controls.target));
        sph.phi = 0.0001; sph.theta = 0; sph.radius *= 0.72;
        camera.position.setFromSpherical(sph).add(controls.target);
        controls.update();
        invalidate();
      },
      screenPos: function (id) {
        var r = rooms[id];
        if (!r) return null;
        var f = floors[r.floorId], d = r.def;
        var p = project(d.x + d.w / 2 - 50, f.y + SLAB, d.y + d.h / 2 - 30 + f.dz);
        var rect = canvas.getBoundingClientRect();
        return { x: rect.left + p.x, y: rect.top + p.y };
      },
      // Pinta y cuenta colores distintos en una rejilla: > 1 = hay algo dibujado.
      sample: function () {
        renderer.render(scene, camera);
        var gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(4), seen = {};
        for (var i = 1; i < 8; i++) for (var j = 1; j < 8; j++) {
          gl.readPixels(Math.floor(w * i / 8), Math.floor(h * j / 8), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          seen[px.join(',')] = true;
        }
        return { colors: Object.keys(seen).length, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
      }
    };

    return { sync: sync, setVisible: setVisible, debug: debug };
  }

  window.InvView3D = { create: create };
})();
