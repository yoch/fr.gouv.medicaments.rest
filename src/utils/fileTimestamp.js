'use strict';

/**
 * Date de modification d'un fichier en ISO 8601, tronquée à la milliseconde.
 *
 * `stats.mtime` n'est pas portable : pour un mtime à 11,3356 s, Node arrondit
 * (`…11.336Z`) et Bun tronque (`…11.335Z`). `stats.mtimeMs` est identique sur
 * les deux runtimes ; la troncature donne donc la même valeur sous Node et dans
 * l'exécutable compilé.
 *
 * @param {import('fs').Stats} stats
 * @returns {string}
 */
function mtimeIso(stats) {
  return new Date(Math.floor(stats.mtimeMs)).toISOString();
}

module.exports = { mtimeIso };
