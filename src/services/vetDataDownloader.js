const fs = require('fs-extra');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { shouldRecheckFile } = require('../utils/remoteFileProbe');
const { describeError } = require('../utils/httpErrors');
const config = require('../config');
const { singleFlight } = require('../utils/singleFlight');
const { checkVetFiles } = require('./vet/loadPipeline');
const {
  hashFile,
  loadJsonMeta,
  saveJsonMeta,
  downloadFile,
  probeRemote,
  touchChecked
} = require('./download/syncHelpers');

const execFileAsync = promisify(execFile);

const VET_DATA_DIR = config.vetDataDir;
const META_FILE = path.join(VET_DATA_DIR, 'meta.json');
const CHECK_INTERVAL_HOURS = config.vetCheckIntervalHours;

const ARCHIVE_URL = 'https://pro.anses.fr/RCP/amm-vet-fr-v2-v.7z';

const ARCHIVE_NAME = 'amm-vet-fr-v2-v.7z';
// Noms dans l'archive, puis noms sous lesquels le chargement lit les fichiers.
const ARCHIVE_PRODUCTS_NAME = 'amm-vet-fr-v2-v.xml';
const ARCHIVE_DICT_NAME = 'amm-vet-fr-v2-d.xml';
const PRODUCTS_XML_NAME = config.vetProductsFile;
const DICT_XML_NAME = config.vetDictFile;

const WORK_DIR_PREFIX = '.extraction-';
const STALE_WORK_DIR_MS = 60 * 60 * 1000;

const HTTP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; fr.gouv.medicaments.rest/1.1)'
};

// 7-Zip système, cherché dans le PATH : `7za` (paquets Debian/Ubuntu 7zip et p7zip), puis
// `7zz` (7-Zip officiel, Homebrew sevenzip). Même syntaxe `x -y -o<dir>` pour les deux.
const SYSTEM_7ZIP_NAMES = ['7za', '7zz'];

async function isExecutableFile(file) {
  try {
    await fs.access(file, fs.constants.X_OK);
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

async function findSystem7zip(searchPath = process.env.PATH || '') {
  const dirs = searchPath.split(path.delimiter).filter((dir) => dir && path.isAbsolute(dir));
  for (const name of SYSTEM_7ZIP_NAMES) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      if (await isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Binaire 7-Zip à utiliser : SEVEN_ZIP_PATH, sinon un 7-Zip système du PATH, sinon (sous Node
 * seulement) celui de `7zip-bin`, figé en 16.02 et gardé pour le développement.
 */
async function resolve7zip() {
  const configured = config.sevenZipPath;
  if (configured) {
    if (!path.isAbsolute(configured)) {
      throw new Error(`SEVEN_ZIP_PATH doit être un chemin absolu: ${configured}`);
    }
    // Utilisé tel quel, éventuellement en lecture seule, donc seulement vérifié.
    if (!(await isExecutableFile(configured))) {
      throw new Error(`Binaire 7za introuvable ou non exécutable: ${configured} (SEVEN_ZIP_PATH)`);
    }
    return configured;
  }
  const system = await findSystem7zip();
  if (system) return system;
  if (config.standalone) {
    throw new Error(
      'Binaire 7za introuvable ou non exécutable : installer le paquet système 7zip (7za dans le PATH) ou définir SEVEN_ZIP_PATH'
    );
  }
  const bin = require('7zip-bin').path7za;
  if (!fs.existsSync(bin)) {
    throw new Error(`Binaire 7za introuvable: ${bin}`);
  }
  // Le binaire livré par 7zip-bin perd parfois son bit x à l'installation.
  await fs.chmod(bin, 0o755);
  return bin;
}

/**
 * L'extraction prend quelques secondes. Sans délai, un 7-Zip bloqué suspendrait pour toujours les
 * mises à jour vétérinaires, puisqu'un seul cycle tourne à la fois. SIGKILL, car un 7-Zip bloqué
 * dans une lecture survit à SIGTERM.
 */
async function extractArchive(archivePath, destDir, timeoutMs = 5 * 60 * 1000) {
  const bin = await resolve7zip();
  try {
    await execFileAsync(bin, ['x', '-y', `-o${destDir}`, archivePath], {
      timeout: timeoutMs,
      killSignal: 'SIGKILL'
    });
  } catch (error) {
    if (!error.killed) throw error;
    throw new Error(`7-Zip interrompu après ${timeoutMs / 1000} s`, { cause: error });
  }
}

/**
 * Dossier de travail propre à chaque appel : deux serveurs peuvent partager le dossier de données.
 * Il s'y trouve aussi, pour que les fichiers prêts soient mis en place par simple renommage.
 */
async function withWorkDir(task) {
  for (const name of await fs.readdir(VET_DATA_DIR)) {
    if (!name.startsWith(WORK_DIR_PREFIX)) continue;
    // Laissé par un processus tué en plein travail. Un dossier récent peut encore servir.
    const stale = path.join(VET_DATA_DIR, name);
    const { mtimeMs } = await fs.stat(stale).catch(() => ({ mtimeMs: Date.now() }));
    if (Date.now() - mtimeMs > STALE_WORK_DIR_MS) await fs.remove(stale);
  }
  const workDir = await fs.mkdtemp(path.join(VET_DATA_DIR, WORK_DIR_PREFIX));
  try {
    return await task(workDir);
  } finally {
    await fs.remove(workDir);
  }
}

/**
 * Extrait l'archive et vérifie les deux XML avant de remplacer ceux en place : une archive que le
 * chargement refuserait viderait sinon l'API vétérinaire jusqu'à la publication suivante.
 */
async function installArchive(archivePath, workDir) {
  const extracted = path.join(workDir, 'extraction');
  await extractArchive(archivePath, extracted);
  const products = path.join(extracted, ARCHIVE_PRODUCTS_NAME);
  const dict = path.join(extracted, ARCHIVE_DICT_NAME);
  await checkVetFiles(products, dict);
  await fs.rename(products, path.join(VET_DATA_DIR, PRODUCTS_XML_NAME));
  await fs.rename(dict, path.join(VET_DATA_DIR, DICT_XML_NAME));
}

/** Installe l'archive de l'ANSES si elle a changé. Retourne true si les XML ont été remplacés. */
async function updateArchive(metadata) {
  const finalPath = path.join(VET_DATA_DIR, ARCHIVE_NAME);
  const fileMeta = metadata[ARCHIVE_NAME] ?? {};
  const present = fs.existsSync(finalPath);

  if (present && !shouldRecheckFile(fileMeta, CHECK_INTERVAL_HOURS)) {
    console.log(
      `✓ ${ARCHIVE_NAME} (vétérinaire) vérifié récemment (< ${CHECK_INTERVAL_HOURS}h)`
    );
    return false;
  }

  try {
    const intact = present && Boolean(fileMeta.hash) && (await hashFile(finalPath)) === fileMeta.hash;
    const remote = await probeRemote(ARCHIVE_URL, {
      timeoutMs: 30000,
      userAgent: HTTP_HEADERS['User-Agent']
    });
    if (intact && !remote) {
      // Le serveur n'écoute pas encore au premier appel : ne pas attendre aussi un téléchargement.
      console.warn(`⚠ ${ARCHIVE_NAME} (vétérinaire) : l'ANSES ne répond pas, version locale conservée`);
      return false;
    }
    // Un hash local identique ne dit rien sur une nouvelle version distante.
    if (intact && remote.etag && remote.etag === fileMeta.remote?.etag) {
      touchChecked(metadata, ARCHIVE_NAME, { remote });
      await saveJsonMeta(META_FILE, metadata, VET_DATA_DIR);
      console.log(
        `✓ ${ARCHIVE_NAME} (vétérinaire) inchangé (sonde distante, pas de téléchargement)`
      );
      return false;
    }

    // Vérifier 7za avant de télécharger, pour ne pas télécharger en vain à chaque cycle.
    await resolve7zip();

    return await withWorkDir(async (workDir) => {
      const tempPath = path.join(workDir, ARCHIVE_NAME);
      const fileHash = await downloadFile(ARCHIVE_URL, tempPath, {
        headers: HTTP_HEADERS,
        timeoutMs: 120000
      });

      if (intact && fileHash === fileMeta.hash) {
        touchChecked(metadata, ARCHIVE_NAME, { remote });
        await saveJsonMeta(META_FILE, metadata, VET_DATA_DIR);
        console.log(`✓ ${ARCHIVE_NAME} (vétérinaire) inchangé (hash distant identique)`);
        return false;
      }

      // L'archive locale n'est remplacée qu'ensuite : elle sert à réparer un XML manquant.
      await installArchive(tempPath, workDir);
      await fs.rename(tempPath, finalPath);

      const now = new Date().toISOString();
      metadata[ARCHIVE_NAME] = {
        downloadedAt: now,
        checkedAt: now,
        hash: fileHash,
        source: 'remote',
        remote
      };
      delete metadata[DICT_XML_NAME];
      await saveJsonMeta(META_FILE, metadata, VET_DATA_DIR);
      console.log(`✓ ${ARCHIVE_NAME} (vétérinaire) mis à jour`);
      return true;
    });
  } catch (error) {
    console.error(`✗ Échec traitement ${ARCHIVE_NAME} (vétérinaire):`, describeError(error));
    if (!present) {
      console.log(`Le fichier ${ARCHIVE_NAME} n'existe pas localement et son installation a échoué`);
    } else {
      console.log(`Conservation de la version locale de ${ARCHIVE_NAME} (vétérinaire)`);
    }
    return false;
  }
}

/**
 * Réinstalle l'archive locale si un XML manque, ou si le dictionnaire vient d'une version
 * précédente. Celle-ci le téléchargeait à part, d'une adresse où l'ANSES ne le met plus à jour
 * (janvier 2025), par-dessus celui de l'archive : des codes récents restaient sans libellé.
 * Son entrée dans meta.json signale ce cas. Retourne true si les XML ont été remplacés.
 */
async function repairFromLocalArchive(metadata) {
  const archivePath = path.join(VET_DATA_DIR, ARCHIVE_NAME);
  const outdatedDict = Boolean(metadata[DICT_XML_NAME]);
  const missing = [PRODUCTS_XML_NAME, DICT_XML_NAME].some((name) => !fs.existsSync(path.join(VET_DATA_DIR, name)));
  if ((!outdatedDict && !missing) || !fs.existsSync(archivePath)) return false;

  try {
    await withWorkDir((workDir) => installArchive(archivePath, workDir));
    console.log(`✓ Archive vétérinaire locale réinstallée dans ${VET_DATA_DIR}`);
    if (outdatedDict) {
      delete metadata[DICT_XML_NAME];
      await saveJsonMeta(META_FILE, metadata, VET_DATA_DIR);
    }
    return true;
  } catch (error) {
    console.error('✗ Échec de la réinstallation de l\'archive vétérinaire locale :', describeError(error));
    return false;
  }
}

const downloadVetDataIfNeeded = singleFlight(downloadVetDataCycle);

async function downloadVetDataCycle() {
  await fs.ensureDir(VET_DATA_DIR);
  const metadata = await loadJsonMeta(META_FILE);
  const changed = (await updateArchive(metadata)) || (await repairFromLocalArchive(metadata));

  for (const name of [PRODUCTS_XML_NAME, DICT_XML_NAME]) {
    if (!fs.existsSync(path.join(VET_DATA_DIR, name))) {
      console.warn(`Fichier ${name} absent : données vétérinaires indisponibles`);
    }
  }

  return { changed };
}

module.exports = {
  downloadVetDataIfNeeded,
  VET_DATA_DIR,
  PRODUCTS_XML_NAME,
  DICT_XML_NAME,
  extractArchive,
  findSystem7zip,
  resolve7zip
};
