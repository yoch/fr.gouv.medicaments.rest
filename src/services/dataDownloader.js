const fs = require('fs-extra');
const path = require('path');
const { streamBdpmTsv, BdpmFormatError } = require('../utils/streamBdpmTsv');
const { BDPM_INDEX_SPECS, BDPM_FILE_TYPES, REQUIRED_BDPM_TYPES } = require('../search/indexSpecs');
const { downloadWarnings, loadWarnings } = require('./bdpm/state');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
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
  probeRemote
} = require('./download/syncHelpers');

const execFileAsync = promisify(execFile);

const DATA_DIR = config.dataDir;
const META_FILE = path.join(DATA_DIR, 'meta.json');
const BASE_URL = 'https://base-donnees-publique.medicaments.gouv.fr/download';
const CHECK_INTERVAL_HOURS = config.bdpmCheckIntervalHours;

const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
};

/**
 * Fichiers sources BDPM désactivés (réserve).
 *
 * Conservés ici pour réactivation rapide en cas de changement d'avis.
 * `BDPM_FILE_TYPES` ne les inclut pas — ne pas supprimer sans discussion.
 *
 * Notes de réactivation :
 *   - CIS_InfoImportantes.txt : URL sans suffixe /file/
 *     `${BASE_URL}/${filename}` au lieu de `${BASE_URL}/file/${filename}`
 *   - HAS_LiensPageCT_bdpm.txt : URL distante distincte
 *     https://base-donnees-publique.medicaments.gouv.fr/download/file/HAS_LiensPageCT_bdpm.txt
 */
// eslint-disable-next-line no-unused-vars -- réserve : voir la note ci-dessus
const BDPM_DISABLED_FILES = ['CIS_InfoImportantes.txt', 'HAS_LiensPageCT_bdpm.txt'];

async function checkAndConvertToUTF8(filepath) {
  const input = path.resolve(filepath);
  const { stdout } = await execFileAsync('file', ['-b', '--mime-encoding', input], { timeout: 30000 });
  const encoding = stdout.trim();
  if (encoding === 'utf-8' || encoding === 'us-ascii') return;

  const source = ['unknown-8bit', 'binary'].includes(encoding) ? 'ISO-8859-1' : encoding;
  const temp = input + '.tmp';
  async function convert(from) {
    // Écriture directe sans tampon JS ni option -o, absente sur macOS.
    const output = await fs.open(temp, 'w');
    try {
      const child = spawn('iconv', ['-f', from, '-t', 'UTF-8', input], {
        stdio: ['ignore', output, 'inherit'],
        timeout: 120000
      });
      const [code, signal] = await once(child, 'close');
      if (signal) throw new Error(`iconv interrompu par ${signal}`);
      return code === 0;
    } finally {
      await fs.close(output);
    }
  }

  try {
    if (!await convert(source) && !await convert('windows-1252')) {
      throw new Error(`Échec de la conversion UTF-8 depuis ${source} et windows-1252`);
    }
    await fs.rename(temp, input);
  } finally {
    await fs.remove(temp);
  }
}

const downloadDataIfNeeded = singleFlight(downloadDataCycle);

async function downloadDataCycle() {
  await fs.ensureDir(DATA_DIR);
  const metadata = await loadJsonMeta(META_FILE);
  let changed = false;

  for (const type of BDPM_FILE_TYPES) {
    const filename = BDPM_INDEX_SPECS[type].file;
    const finalPath = path.join(DATA_DIR, filename);
    // Même volume que la destination pour une publication par renommage atomique.
    const tempPath = `${finalPath}.${process.pid}.part`;
    const url = `${BASE_URL}/file/${filename}`;
    const fileMeta = metadata[filename];
    const present = fs.existsSync(finalPath);
    const retry = downloadWarnings.has(filename) || loadWarnings.has(filename);
    if (present && !retry && !shouldRecheckFile(fileMeta, CHECK_INTERVAL_HOURS)) continue;

    try {
      const localHash = present ? await hashFile(finalPath) : null;
      const remote = await probeRemote(url, {
        timeoutMs: 30000,
        userAgent: HTTP_HEADERS['User-Agent']
      });
      // Un hash local identique ne dit rien sur une nouvelle version distante.
      if (!retry && localHash && localHash === fileMeta?.localHash &&
          remote?.etag && remote.etag === fileMeta.remote?.etag) {
        fileMeta.checkedAt = new Date().toISOString();
        await saveJsonMeta(META_FILE, metadata);
        continue;
      }

      const hash = await downloadFile(url, tempPath, { headers: HTTP_HEADERS });
      await checkAndConvertToUTF8(tempPath);
      await streamBdpmTsv(tempPath, type);
      const convertedHash = await hashFile(tempPath);
      if (convertedHash !== localHash) {
        await fs.rename(tempPath, finalPath);
        changed = true;
        console.log(`✓ ${filename} validé et mis à jour`);
      }

      if (loadWarnings.has(filename)) changed = true;
      const now = new Date().toISOString();
      metadata[filename] = {
        downloadedAt: now, checkedAt: now, hash, localHash: convertedHash,
        source: 'remote', encoding: 'utf-8', remote
      };
      await saveJsonMeta(META_FILE, metadata);
      downloadWarnings.delete(filename);
    } catch (error) {
      const reason = error instanceof BdpmFormatError ? error.message : 'Échec de la mise à jour';
      downloadWarnings.set(filename, reason);
      console.error(`✗ ${filename} : ${describeError(error)}. ${present ? 'Version locale conservée' : 'Aucune version locale'}.`);
      if (!present && REQUIRED_BDPM_TYPES.includes(type)) throw error;
    } finally {
      await fs.remove(tempPath);
    }
  }

  return { changed };
}

module.exports = { downloadDataIfNeeded };
