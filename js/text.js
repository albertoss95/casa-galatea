/* Normalización de texto para la búsqueda: sin tildes, sin mayúsculas, sin signos. */
(function () {
  'use strict';

  var STOP = ['de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'en', 'un', 'una', 'unos', 'unas', 'al', 'a', 'con', 'para', 'por'];

  function norm(s) {
    return String(s == null ? '' : s)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function tokens(s) {
    var t = norm(s).split(' ').filter(Boolean);
    var kept = t.filter(function (w) { return STOP.indexOf(w) === -1; });
    // Si la búsqueda es solo palabras vacías ("de"), se usan tal cual.
    return kept.length ? kept : t;
  }

  window.InvText = { norm: norm, tokens: tokens };
})();
