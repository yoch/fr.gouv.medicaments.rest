'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ARCHIVE = 'amm-vet-fr-v2-v.7z';
const PRODUCTS = 'amm-vet-fr-v2-v.xml';
const DICT = 'amm-vet-fr-v2-d.xml';
const DAY_MS = 24 * 60 * 60 * 1000;

// Faux 7-Zip : les deux XML extraits reprennent le contenu de l'archive.
const FAKE_7ZIP = `#!/bin/sh
for arg; do case "$arg" in -o*) out="\${arg#-o}";; *) archive="$arg";; esac; done
cat "$archive" > "$out/${PRODUCTS}" && cat "$archive" > "$out/${DICT}"
`;

describe('mise à jour des données vétérinaires', () => {
  const env = { ...process.env };
  let dir;
  let requests;
  let remote;

  beforeEach(() => {
    jest.resetModules();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vet-refresh-'));
    dir = path.join(root, 'veterinaires');
    fs.mkdirSync(dir);
    process.env.DATA_DIR = root;
    process.env.VET_DATA_DIR = dir;
    delete process.env.VET_DICT_FILE;
    delete process.env.VET_PRODUCTS_FILE;
    delete process.env.VET_CHECK_INTERVAL_HOURS;
    setSevenZip(FAKE_7ZIP);

    requests = [];
    remote = { content: 'v1', etag: '"v1"' };
    jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
      const method = options?.method || 'GET';
      requests.push(`${method} ${String(url).split('/').pop()}`);
      return new Response(method === 'HEAD' ? null : remote.content, {
        headers: { etag: remote.etag, 'content-length': String(remote.content.length) }
      });
    });
    for (const level of ['log', 'warn', 'error']) jest.spyOn(console, level).mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
    jest.resetModules();
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  });

  function setSevenZip(script) {
    process.env.SEVEN_ZIP_PATH = path.join(path.dirname(dir), 'faux-7za');
    fs.writeFileSync(process.env.SEVEN_ZIP_PATH, script, { mode: 0o755 });
  }

  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
  const readMeta = () => JSON.parse(read('meta.json'));
  const refresh = () => require('../src/services/vetDataDownloader').downloadVetDataIfNeeded();

  /** Archive `v1` déjà extraite, vérifiée il y a `checkedDaysAgo` jours. */
  function install({ checkedDaysAgo, dict = 'v1', extraMeta = {} }) {
    const checkedAt = new Date(Date.now() - checkedDaysAgo * DAY_MS).toISOString();
    fs.writeFileSync(path.join(dir, ARCHIVE), 'v1');
    fs.writeFileSync(path.join(dir, PRODUCTS), 'v1');
    fs.writeFileSync(path.join(dir, DICT), dict);
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
      [ARCHIVE]: {
        checkedAt,
        hash: crypto.createHash('sha256').update('v1').digest('hex'),
        remote: { etag: '"v1"', lastModified: null, contentLength: 2 }
      },
      ...extraMeta
    }));
  }

  it('prend le dictionnaire de l\'archive à la première installation', async () => {
    expect(await refresh()).toEqual({ changed: true });
    expect(read(DICT)).toBe('v1');
    expect(requests.filter((request) => request.includes(DICT))).toEqual([]);
    expect(Object.keys(readMeta())).toEqual([ARCHIVE]);
  });

  // Même taille : seul l'ETag distingue les deux versions.
  it('télécharge une archive plus récente même si le fichier local est intact', async () => {
    install({ checkedDaysAgo: 30 });
    remote = { content: 'v2', etag: '"v2"' };
    expect(await refresh()).toEqual({ changed: true });
    expect(read(PRODUCTS)).toBe('v2');
    expect(read(DICT)).toBe('v2');
  });

  it('ne télécharge rien quand l\'archive distante n\'a pas changé', async () => {
    install({ checkedDaysAgo: 30 });
    expect(await refresh()).toEqual({ changed: false });
    expect(requests).toEqual([`HEAD ${ARCHIVE}`]);
    expect(Date.now() - new Date(readMeta()[ARCHIVE].checkedAt)).toBeLessThan(DAY_MS);
  });

  it('garde les données quand l\'ANSES ne répond pas', async () => {
    install({ checkedDaysAgo: 30 });
    global.fetch.mockRejectedValue(new Error('réseau coupé'));
    expect(await refresh()).toEqual({ changed: false });
    expect(read(PRODUCTS)).toBe('v1');
    expect(Date.now() - new Date(readMeta()[ARCHIVE].checkedAt)).toBeGreaterThan(29 * DAY_MS);
  });

  describe('dictionnaire téléchargé à part par une version précédente', () => {
    const legacy = { checkedDaysAgo: 0, dict: 'ancien', extraMeta: { [DICT]: { hash: 'x', checkedAt: new Date().toISOString() } } };

    it('est remplacé par celui de l\'archive locale, une seule fois et sans réseau', async () => {
      install(legacy);
      expect(await refresh()).toEqual({ changed: true });
      expect(read(DICT)).toBe('v1');
      expect(readMeta()).not.toHaveProperty([DICT]);
      expect(await refresh()).toEqual({ changed: false });
      expect(requests).toEqual([]);
    });

    it('est gardé, puis réessayé, si l\'extraction échoue', async () => {
      install(legacy);
      setSevenZip('#!/bin/sh\nexit 2\n');
      expect(await refresh()).toEqual({ changed: false });
      expect(read(DICT)).toBe('ancien');
      setSevenZip(FAKE_7ZIP);
      expect(await refresh()).toEqual({ changed: true });
      expect(read(DICT)).toBe('v1');
    });
  });

  it.each([DICT, PRODUCTS])('réextrait l\'archive locale si %s manque', async (name) => {
    install({ checkedDaysAgo: 0 });
    fs.rmSync(path.join(dir, name));
    expect(await refresh()).toEqual({ changed: true });
    expect(read(name)).toBe('v1');
    expect(requests).toEqual([]);
  });
});
