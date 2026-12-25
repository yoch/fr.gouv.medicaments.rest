const fs = require('fs-extra');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { shouldRecheckFile } = require('../utils/remoteFileProbe');
const { describeError } = require('../utils/httpErrors');
const config = require('../config');
const { singleFlight } = require('../utils/singleFlight');
const {
  hashFile,
  loadJsonMeta,
  saveJsonMeta,
  downloadFile,
  probeRemote,
  remoteUnchanged,
  touchChecked
} = require('./download/syncHelpers');

const execFileAsync = promisify(execFile);

const VET_DATA_DIR = config.vetDataDir;
const META_FILE = path.join(VET_DATA_DIR, 'meta.json');
const CHECK_INTERVAL_HOURS = config.vetCheckIntervalHours;

const ARCHIVE_URL = 'https://pro.anses.fr/RCP/amm-vet-fr-v2-v.7z';
const DICT_URL = 'https://pro.anses.fr/RCP/amm-vet-fr-v2-d.xml';

const ARCHIVE_NAME = 'amm-vet-fr-v2-v.7z';
const PRODUCTS_XML_NAME = config.vetProductsFile;
const DICT_XML_NAME = config.vetDictFile;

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
 * Extrait dans un dossier temporaire, puis remplace les fichiers : une extraction interrompue
 * laisserait sinon un XML tronqué, que le chargement lirait sans erreur.
 *
 * L'extraction prend quelques secondes. Sans délai, un 7-Zip bloqué suspendrait pour toujours les
 * mises à jour vétérinaires, puisqu'un seul cycle tourne à la fois. SIGKILL, car un 7-Zip bloqué
 * dans une lecture survit à SIGTERM.
 */
async function extractArchive(archivePath, destDir, timeoutMs = 5 * 60 * 1000) {
  const bin = await resolve7zip();
  const tempDir = path.join(destDir, '.extraction');
  await fs.emptyDir(tempDir);
  try {
    await execFileAsync(bin, ['x', '-y', `-o${tempDir}`, archivePath], {
      timeout: timeoutMs,
      killSignal: 'SIGKILL'
    });
    for (const name of await fs.readdir(tempDir)) {
      await fs.rename(path.join(tempDir, name), path.join(destDir, name));
    }
  } catch (error) {
    if (!error.killed) throw error;
    throw new Error(`7-Zip interrompu après ${timeoutMs / 1000} s`, { cause: error });
  } finally {
    await fs.remove(tempDir);
  }
}

async function processRemoteFile({ filename, url, metadata, extract = false }) {
  const finalPath = path.join(VET_DATA_DIR, filename);
  const tempPath = path.join(os.tmpdir(), `vet-${filename}`);
  const fileMeta = metadata[filename] ?? {};

  if (!shouldRecheckFile(fileMeta, CHECK_INTERVAL_HOURS) && fs.existsSync(finalPath)) {
    console.log(
      `✓ ${filename} (vétérinaire) vérifié récemment (< ${CHECK_INTERVAL_HOURS}h)`
    );
    return { changed: false };
  }

  try {
    const existingHash = fileMeta.hash;
    if (existingHash && fs.existsSync(finalPath)) {
      const localHash = await hashFile(finalPath);
      if (localHash === existingHash) {
        touchChecked(metadata, filename);
        await saveJsonMeta(META_FILE, metadata, VET_DATA_DIR);
        console.log(`✓ ${filename} (vétérinaire) inchangé (hash local identique)`);
        return { changed: false };
      }
    }

    const remoteFingerprint = await probeRemote(url, {
      timeoutMs: 60000,
      userAgent: HTTP_HEADERS['User-Agent']
    });
    if (
      remoteFingerprint &&
      remoteUnchanged(fileMeta.remote, remoteFingerprint) &&
      existingHash &&
      fs.existsSync(finalPath)
    ) {
      touchChecked(metadata, filename, { remote: remoteFingerprint });
      await saveJsonMeta(META_FILE, metadata, VET_DATA_DIR);
      console.log(
        `✓ ${filename} (vétérinaire) inchangé (sonde distante, pas de téléchargement)`
      );
      return { changed: false };
    }

    // Vérifier 7za avant de télécharger : une archive enregistrée sans être extraite
    // aurait un hash à jour et ne serait plus jamais extraite.
    if (extract) await resolve7zip();

    const fileHash = await downloadFile(url, tempPath, {
      headers: HTTP_HEADERS,
      timeoutMs: 120000
    });

    if (existingHash && fileHash === existingHash && fs.existsSync(finalPath)) {
      await fs.remove(tempPath);
      touchChecked(metadata, filename, {
        remote: remoteFingerprint ?? fileMeta.remote
      });
      await saveJsonMeta(META_FILE, metadata, VET_DATA_DIR);
      console.log(`✓ ${filename} (vétérinaire) inchangé (hash distant identique)`);
      return { changed: false };
    }

    await fs.move(tempPath, finalPath, { overwrite: true });

    // Extraire avant d'enregistrer le hash : si l'extraction échoue, le cycle suivant
    // voit un hash différent et recommence au lieu de garder l'ancien XML.
    if (extract) {
      await extractArchive(finalPath, VET_DATA_DIR);
      console.log(`✓ Archive vétérinaire extraite dans ${VET_DATA_DIR}`);
    }

    metadata[filename] = {
      downloadedAt: new Date().toISOString(),
      checkedAt: new Date().toISOString(),
      hash: fileHash,
      source: 'remote',
      remote: remoteFingerprint ?? fileMeta.remote ?? null
    };
    await saveJsonMeta(META_FILE, metadata, VET_DATA_DIR);
    console.log(`✓ ${filename} (vétérinaire) mis à jour`);

    return { changed: true };
  } catch (error) {
    console.error(`✗ Échec traitement ${filename} (vétérinaire):`, describeError(error));
    await fs.remove(tempPath).catch(() => {});
    if (!fs.existsSync(finalPath)) {
      console.log(`Le fichier ${filename} n'existe pas localement et le téléchargement a échoué`);
    } else {
      console.log(`Conservation de la version locale de ${filename} (vétérinaire)`);
    }
    return { changed: false };
  }
}

const downloadVetDataIfNeeded = singleFlight(downloadVetDataCycle);

async function downloadVetDataCycle() {
  await fs.ensureDir(VET_DATA_DIR);
  let metadata = await loadJsonMeta(META_FILE);
  let changed = false;

  const archiveResult = await processRemoteFile({
    filename: ARCHIVE_NAME,
    url: ARCHIVE_URL,
    metadata,
    extract: true
  });
  changed = changed || archiveResult.changed;
  metadata = await loadJsonMeta(META_FILE);

  const dictResult = await processRemoteFile({
    filename: DICT_XML_NAME,
    url: DICT_URL,
    metadata,
    extract: false
  });
  changed = changed || dictResult.changed;

  const productsPath = path.join(VET_DATA_DIR, PRODUCTS_XML_NAME);
  if (!fs.existsSync(productsPath)) {
    console.warn(
      `Fichier produits ${PRODUCTS_XML_NAME} absent après extraction — vérifier l'archive ${ARCHIVE_NAME}`
    );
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
