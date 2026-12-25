'use strict';

/**
 * Source unique de vérité pour la configuration runtime.
 *
 * Toute lecture de `process.env` hors de ce module est un smell — la config
 * est figée au démarrage et consommée sous forme d'objet gelé. Les variables
 * documentées dans `.env.example` doivent toutes apparaître ici.
 */

const path = require('path');
const { parseIntervalHours } = require('./utils/remoteFileProbe');
const { validateTimerDelay } = require('./utils/periodicTask');

function parsePositiveInt(raw, fallback) {
  const parsed = parseInt(raw ?? String(fallback), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseBoolFlag(raw, defaultValue) {
  if (raw == null || raw === '') return defaultValue;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return defaultValue;
}

function parseReloadStrategy(raw) {
  const value = String(raw || 'in-process').toLowerCase();
  const accepted = new Set(['in-process', 'restart', 'exit']);
  return accepted.has(value) ? value : 'in-process';
}

/**
 * Réglage `trust proxy` d'Express : false, des adresses (`loopback`, CIDR) séparées par des
 * virgules, ou un nombre de proxys. `true` est refusé : tout client pourrait alors choisir son
 * adresse dans X-Forwarded-For et échapper à la limitation de débit. Un nombre a le même défaut
 * si le port de l'API est joignable sans passer par le proxy.
 */
function parseTrustProxy(raw) {
  const value = String(raw ?? '').trim();
  if (value === '' || value === 'false' || value === '0') return false;
  if (value === 'true') {
    throw new RangeError('TRUST_PROXY=true n\'est pas accepté : indiquer `loopback`, une adresse ou un CIDR');
  }
  return /^\d+$/.test(value) ? Number(value) : value;
}

function parseSearchWarmupMode(raw) {
  const value = String(raw || 'legacy').toLowerCase().trim();
  const accepted = new Set(['legacy', 'structured', 'concepts']);
  return accepted.has(value) ? value : 'legacy';
}

// Remplacé par "1" à la compilation (`npm run build:aot`, `--define`). Sous Node, la
// variable d'environnement du même nom n'est normalement pas définie.
const STANDALONE = process.env.MEDICAMENTS_STANDALONE === '1';

// Dans un exécutable compilé, `__dirname` désigne le dossier source de la machine de
// build : un défaut relatif à `__dirname` pointerait en silence vers ce checkout.
if (STANDALONE && !process.env.DATA_DIR) {
  throw new Error(
    'DATA_DIR est obligatoire pour l\'exécutable compilé (chemin absolu du dossier des données BDPM)'
  );
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');
const VET_DATA_DIR = process.env.VET_DATA_DIR || path.join(DATA_DIR, 'veterinaires');

// Binaire 7-Zip d'extraction de l'archive vétérinaire (chemin absolu). null : vetDataDownloader
// cherche `7za` puis `7zz` dans le PATH (paquet système 7zip), puis, sous Node seulement, celui
// de `7zip-bin`.
const SEVEN_ZIP_PATH = process.env.SEVEN_ZIP_PATH || null;

const config = Object.freeze({
  // Serveur
  port: parseInt(process.env.PORT, 10) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),

  // Cycle de vie / rechargement
  reloadStrategy: parseReloadStrategy(process.env.RELOAD_STRATEGY),
  searchWarmupMode: parseSearchWarmupMode(process.env.SEARCH_WARMUP_MODE),
  vetLoadDeferred: parseBoolFlag(process.env.VET_LOAD_DEFERRED, false),
  vetLoadDelayMs: validateTimerDelay(parsePositiveInt(process.env.VET_LOAD_DELAY_MS, 0), 'VET_LOAD_DELAY_MS', true),
  postLoadGc: parseBoolFlag(process.env.POST_LOAD_GC, false),

  // Rate limiting
  enableRateLimit: parseBoolFlag(process.env.ENABLE_RATE_LIMIT, false),
  rateLimitWindowMs: validateTimerDelay(parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000), 'RATE_LIMIT_WINDOW_MS'),
  rateLimitMax: parsePositiveInt(process.env.RATE_LIMIT_MAX, 500),

  // Corpus BDPM
  loadHasAvis: parseBoolFlag(process.env.LOAD_HAS_AVIS, true),
  loadMitm: parseBoolFlag(process.env.LOAD_MITM, true),
  corpusLightProfile: parseBoolFlag(process.env.CORPUS_LIGHT_PROFILE, false),

  // Hydratation recherche
  searchHydrateRelatedLimit: Math.max(
    1,
    parseInt(process.env.SEARCH_HYDRATE_RELATED_LIMIT || '50', 10)
  ),
  detailHydrateRelatedLimit: Math.max(
    0,
    parseInt(process.env.DETAIL_HYDRATE_RELATED_LIMIT || '0', 10)
  ),

  // Intervalles de rafraîchissement
  bdpmCheckIntervalHours: parseIntervalHours(process.env.BDPM_CHECK_INTERVAL_HOURS, 72),
  vetCheckIntervalHours: parseIntervalHours(process.env.VET_CHECK_INTERVAL_HOURS, 72),

  // Exécutable compilé (Bun --compile --aot)
  standalone: STANDALONE,
  sevenZipPath: SEVEN_ZIP_PATH,

  // Chemins données
  dataDir: DATA_DIR,
  vetDataDir: process.env.VET_DATA_DIR || VET_DATA_DIR,
  vetProductsFile: process.env.VET_PRODUCTS_FILE || 'amm-vet-fr-v2-v.xml',
  vetDictFile: process.env.VET_DICT_FILE || 'amm-vet-fr-v2-d.xml',

  // Chemins d'export (scripts)
  searchIndexOutDir:
    process.env.SEARCH_INDEX_OUT_DIR || path.join(DATA_DIR, 'search-indexes'),
  corpusExportOutDir:
    process.env.CORPUS_EXPORT_OUT_DIR || path.join(DATA_DIR, 'corpus-export'),
  skipVet: parseBoolFlag(process.env.SKIP_VET, false)
});

module.exports = config;
