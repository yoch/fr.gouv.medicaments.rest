'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ARCHIVE = 'amm-vet-fr-v2-v.7z';
const PRODUCTS = 'amm-vet-fr-v2-v.xml';
const DICT = 'amm-vet-fr-v2-d.xml';
const DAY_MS = 24 * 60 * 60 * 1000;

// Faux 7-Zip : l'archive est un petit script qui écrit les XML avec `produits` et `dictionnaire`.
const FAKE_7ZIP = `#!/bin/sh
for arg; do case "$arg" in -o*) out="\${arg#-o}";; *) archive="$arg";; esac; done
mkdir -p "$out"
produits() { printf '<jeu>\n<medicinal-product><num>1</num><nom>%s</nom></medicinal-product>\n</jeu>\n' "$1" > "$out/${PRODUCTS}"; }
dictionnaire() { printf '<ref><term-tit><entry><source-code>1</source-code><source-desc>%s</source-desc></entry></term-tit></ref>' "$1" > "$out/${DICT}"; }
. "$archive"
`;
const archiveOf = (version) => `produits ${version}; dictionnaire ${version}`;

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
    remote = { content: archiveOf('v1'), etag: '"v1"' };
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
  const versions = (products = PRODUCTS, dict = DICT) => [products, dict].map((name) => /v\d|ancien/.exec(read(name))[0]);

  /** Archive `v1` déjà extraite, vérifiée il y a `checkedDaysAgo` jours. */
  function install({ checkedDaysAgo, archive = archiveOf('v1'), dict = 'v1', dictName = DICT, extraMeta = {} }) {
    const checkedAt = new Date(Date.now() - checkedDaysAgo * DAY_MS).toISOString();
    fs.writeFileSync(path.join(dir, ARCHIVE), archive);
    fs.writeFileSync(path.join(dir, process.env.VET_PRODUCTS_FILE || PRODUCTS), 'v1');
    fs.writeFileSync(path.join(dir, dictName), dict);
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
      [ARCHIVE]: {
        checkedAt,
        hash: crypto.createHash('sha256').update(archive).digest('hex'),
        remote: { etag: '"v1"', lastModified: null, contentLength: archive.length }
      },
      ...extraMeta
    }));
  }

  /** Dictionnaire téléchargé à part par une version précédente. */
  const legacy = (options = {}) => {
    const dictName = options.dictName || DICT;
    return { checkedDaysAgo: 0, dict: 'ancien', extraMeta: { [dictName]: { hash: 'x' } }, ...options };
  };

  it('prend le dictionnaire de l\'archive à la première installation', async () => {
    expect(await refresh()).toEqual({ changed: true });
    expect(versions()).toEqual(['v1', 'v1']);
    expect(requests.filter((request) => request.includes(DICT))).toEqual([]);
    expect(Object.keys(readMeta())).toEqual([ARCHIVE]);
    expect(fs.readdirSync(dir).sort()).toEqual([DICT, ARCHIVE, PRODUCTS, 'meta.json'].sort());
  });

  // Même taille : seul l'ETag distingue les deux versions.
  it('télécharge une archive plus récente même si le fichier local est intact', async () => {
    install({ checkedDaysAgo: 30 });
    remote = { content: archiveOf('v2'), etag: '"v2"' };
    expect(await refresh()).toEqual({ changed: true });
    expect(versions()).toEqual(['v2', 'v2']);
    expect(read(ARCHIVE)).toBe(archiveOf('v2'));
  });

  it('ne télécharge rien quand l\'archive distante n\'a pas changé', async () => {
    install({ checkedDaysAgo: 30 });
    expect(await refresh()).toEqual({ changed: false });
    expect(requests).toEqual([`HEAD ${ARCHIVE}`]);
    expect(Date.now() - new Date(readMeta()[ARCHIVE].checkedAt)).toBeLessThan(DAY_MS);
  });

  // Sinon le démarrage attendrait aussi le délai du téléchargement avant d'ouvrir le port.
  it('se contente de la sonde quand l\'ANSES ne répond pas', async () => {
    install({ checkedDaysAgo: 30 });
    global.fetch.mockRejectedValue(new Error('réseau coupé'));
    expect(await refresh()).toEqual({ changed: false });
    expect(global.fetch.mock.calls.map(([, options]) => options.headers.Range || options.method)).toEqual(['HEAD', 'bytes=0-0']);
    expect(versions()).toEqual(['v1', 'v1']);
    expect(Date.now() - new Date(readMeta()[ARCHIVE].checkedAt)).toBeGreaterThan(29 * DAY_MS);
  });

  describe.each([
    ['illisible', 'produits v2; exit 2'],
    ['sans dictionnaire', 'produits v2'],
    ['sans produits', 'dictionnaire v2'],
    ['au dictionnaire vide', 'produits v2; printf "<ref></ref>" > "$out/amm-vet-fr-v2-d.xml"'],
    ['aux produits vides', 'dictionnaire v2; printf "<jeu></jeu>" > "$out/amm-vet-fr-v2-v.xml"'],
    ['à la date invalide', 'dictionnaire v2; printf "<date-jeu-de-donnees>hier</date-jeu-de-donnees>\\n<medicinal-product><num>1</num><nom>v2</nom></medicinal-product>\\n" > "$out/amm-vet-fr-v2-v.xml"'],
    ['à la ligne trop longue', 'produits v2; dictionnaire v2; head -c 1100000 /dev/zero | tr "\\0" x >> "$out/amm-vet-fr-v2-v.xml"']
  ])('nouvelle archive %s', (_name, content) => {
    it('ne remplace rien et sera réessayée', async () => {
      install({ checkedDaysAgo: 30 });
      const before = readMeta();
      const files = fs.readdirSync(dir).sort();
      remote = { content, etag: '"v2"' };
      for (let cycle = 0; cycle < 2; cycle++) {
        expect(await refresh()).toEqual({ changed: false });
        expect(versions()).toEqual(['v1', 'v1']);
        expect(read(ARCHIVE)).toBe(archiveOf('v1'));
        expect(readMeta()).toEqual(before);
        expect(fs.readdirSync(dir).sort()).toEqual(files);
      }
      remote = { content: archiveOf('v3'), etag: '"v3"' };
      expect(await refresh()).toEqual({ changed: true });
      expect(versions()).toEqual(['v3', 'v3']);
    });
  });

  describe('dictionnaire téléchargé à part par une version précédente', () => {
    it('est remplacé par celui de l\'archive locale, une seule fois et sans réseau', async () => {
      install(legacy());
      expect(await refresh()).toEqual({ changed: true });
      expect(versions()).toEqual(['v1', 'v1']);
      expect(readMeta()).not.toHaveProperty([DICT]);
      expect(await refresh()).toEqual({ changed: false });
      expect(requests).toEqual([]);
    });

    it('est gardé, puis réessayé, si l\'extraction échoue', async () => {
      install(legacy());
      setSevenZip('#!/bin/sh\nexit 2\n');
      expect(await refresh()).toEqual({ changed: false });
      expect(read(DICT)).toBe('ancien');
      setSevenZip(FAKE_7ZIP);
      expect(await refresh()).toEqual({ changed: true });
      expect(versions()).toEqual(['v1', 'v1']);
    });

    it('est remplacé par celui de l\'archive locale si la nouvelle archive est illisible', async () => {
      install(legacy({ checkedDaysAgo: 30 }));
      remote = { content: 'exit 2', etag: '"v2"' };
      expect(await refresh()).toEqual({ changed: true });
      expect(versions()).toEqual(['v1', 'v1']);
    });

    it('est remplacé sous le nom choisi par VET_DICT_FILE', async () => {
      process.env.VET_DICT_FILE = 'dico-perso.xml';
      install(legacy({ dictName: 'dico-perso.xml' }));
      expect(await refresh()).toEqual({ changed: true });
      expect(versions(PRODUCTS, 'dico-perso.xml')).toEqual(['v1', 'v1']);
      expect(await refresh()).toEqual({ changed: false });
    });
  });

  it.each([DICT, PRODUCTS])('réextrait l\'archive locale si %s manque', async (name) => {
    install({ checkedDaysAgo: 0 });
    fs.rmSync(path.join(dir, name));
    expect(await refresh()).toEqual({ changed: true });
    expect(versions()).toEqual(['v1', 'v1']);
    expect(requests).toEqual([]);
  });

  // Avec RELOAD_STRATEGY=restart, `changed: true` redémarre le serveur.
  it('n\'annonce pas de changement si le fichier manquant n\'est pas dans l\'archive', async () => {
    install({ checkedDaysAgo: 0, archive: 'produits v1' });
    fs.rmSync(path.join(dir, DICT));
    expect(await refresh()).toEqual({ changed: false });
  });

  it('installe les fichiers sous les noms configurés', async () => {
    process.env.VET_DICT_FILE = 'dico-perso.xml';
    process.env.VET_PRODUCTS_FILE = 'produits-perso.xml';
    expect(await refresh()).toEqual({ changed: true });
    expect(versions('produits-perso.xml', 'dico-perso.xml')).toEqual(['v1', 'v1']);
    expect(await refresh()).toEqual({ changed: false });
  });

  it('supprime les dossiers de travail abandonnés, pas les récents', async () => {
    install(legacy());
    for (const name of ['.extraction-vieux', '.extraction-actif']) fs.mkdirSync(path.join(dir, name));
    const old = new Date(Date.now() - DAY_MS);
    fs.utimesSync(path.join(dir, '.extraction-vieux'), old, old);
    expect(await refresh()).toEqual({ changed: true });
    expect(fs.readdirSync(dir).filter((name) => name.startsWith('.extraction'))).toEqual(['.extraction-actif']);
  });

  it('deux processus peuvent extraire en même temps dans le même dossier', async () => {
    install(legacy({ archive: 'produits v1; sleep 0.4; dictionnaire v1; sleep 0.4' }));
    const first = refresh();
    await new Promise((resolve) => setTimeout(resolve, 200));
    jest.resetModules(); // seconde instance : son propre verrou, comme un autre processus
    const second = refresh();
    expect(await Promise.all([first, second])).toEqual([{ changed: true }, { changed: true }]);
    expect(console.error).not.toHaveBeenCalled();
    expect(versions()).toEqual(['v1', 'v1']);
    expect(fs.readdirSync(dir).some((name) => name.startsWith('.extraction'))).toBe(false);
  });
});
