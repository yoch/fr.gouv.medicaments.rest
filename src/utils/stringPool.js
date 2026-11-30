'use strict';

/**
 * Pools d'interning des strings : dédupliquent les valeurs string répétées
 * (champs BDPM/vétérinaire à faible cardinalité) pour réduire le résident et
 * le garbage transient au chargement.
 *
 * V8 n'interne pas les strings heap issues d'I/O ; un pool explicite Map<string,string>
 * est l'approche idiomatique (O(1), dédup par référence). Le pool est utilisé
 * pendant la phase de chargement (`withInternPool`), puis sa Map est libérée
 * dès la fin du chargement : les enregistrements du corpus conservent les
 * références directes aux chaînes dédupliquées, sans retenir la table de hachage
 * du pool (~2-3 Mo) en mémoire résidente.
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const activePool = new AsyncLocalStorage();
const defaultPool = new Map();
const domainPools = new Map();
const domainPoolSizes = new Map();

/** Une génération par domaine : libère la Map dès la fin du chargement en gardant son compteur. */
function withInternPool(domain, load) {
  const pool = new Map();
  domainPools.set(domain, pool);
  domainPoolSizes.delete(domain);
  return activePool.run(pool, async () => {
    try {
      const result = await load();
      if (domainPools.get(domain) === pool) {
        domainPoolSizes.set(domain, pool.size);
      }
      return result;
    } catch (error) {
      if (domainPools.get(domain) === pool) {
        domainPoolSizes.delete(domain);
      }
      throw error;
    } finally {
      if (domainPools.get(domain) === pool) domainPools.delete(domain);
      pool.clear();
    }
  });
}

/**
 * Retourne la réf poolée pour `s` (la crée si absente). Null/empty passent à travers.
 * @param {string|undefined|null} s
 * @returns {string}
 */
function intern(s) {
  if (s == null || s === '') return s;
  const pool = activePool.getStore() || defaultPool;
  const cached = pool.get(s);
  if (cached !== undefined) return cached;
  pool.set(s, s);
  return s;
}

/** Taille courante du pool (nb de valeurs distinctes internées par domaine actif ou chargé). */
function internPoolSize() {
  let size = defaultPool.size;
  for (const pool of domainPools.values()) size += pool.size;
  for (const count of domainPoolSizes.values()) size += count;
  return size;
}

/** Vide le pool (tests / reset entre cycles de load). */
function clearInternPool() {
  defaultPool.clear();
  for (const pool of domainPools.values()) pool.clear();
  domainPools.clear();
  domainPoolSizes.clear();
}

module.exports = {
  intern,
  internPoolSize,
  clearInternPool,
  withInternPool
};
