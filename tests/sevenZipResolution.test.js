'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

describe('résolution de 7-Zip', () => {
  const env = { ...process.env };
  let dir;

  beforeEach(() => {
    jest.resetModules();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seven-zip-'));
    process.env.DATA_DIR = dir;
    delete process.env.SEVEN_ZIP_PATH;
    delete process.env.MEDICAMENTS_STANDALONE;
  });

  afterEach(() => {
    process.env = { ...env };
    jest.resetModules();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function fakeBinary(subdir, name, mode = 0o755) {
    const binDir = path.join(dir, subdir);
    fs.mkdirSync(binDir, { recursive: true });
    const file = path.join(binDir, name);
    fs.writeFileSync(file, '#!/bin/sh\n');
    fs.chmodSync(file, mode);
    return file;
  }

  /** Faux 7-Zip : `$out` vaut le dossier passé avec `-o`. */
  function fakeExtractor(script) {
    process.env.SEVEN_ZIP_PATH = fakeBinary('faux', '7za');
    fs.writeFileSync(
      process.env.SEVEN_ZIP_PATH,
      `#!/bin/sh\nfor arg; do case "$arg" in -o*) out="\${arg#-o}";; esac; done\n${script}\n`
    );
  }

  it('préfère 7za à 7zz, en suivant l\'ordre du PATH', async () => {
    const zz = fakeBinary('a', '7zz');
    const za = fakeBinary('b', '7za');
    const { findSystem7zip } = require('../src/services/vetDataDownloader');
    expect(await findSystem7zip([path.join(dir, 'a'), path.join(dir, 'b')].join(path.delimiter))).toBe(za);
    expect(await findSystem7zip(path.join(dir, 'a'))).toBe(zz);
  });

  it('ignore les fichiers non exécutables et les entrées relatives du PATH', async () => {
    fakeBinary('a', '7za', 0o644);
    fakeBinary('rel', '7za');
    const { findSystem7zip } = require('../src/services/vetDataDownloader');
    expect(await findSystem7zip([path.join(dir, 'a'), 'rel', ''].join(path.delimiter))).toBeNull();
  });

  it('utilise d\'abord SEVEN_ZIP_PATH', async () => {
    fakeBinary('sys', '7za');
    process.env.PATH = path.join(dir, 'sys');
    process.env.SEVEN_ZIP_PATH = fakeBinary('custom', '7za');
    const { resolve7zip } = require('../src/services/vetDataDownloader');
    expect(await resolve7zip()).toBe(process.env.SEVEN_ZIP_PATH);
  });

  it('prend le 7-Zip du PATH avant celui de 7zip-bin', async () => {
    const za = fakeBinary('sys', '7za');
    process.env.PATH = path.join(dir, 'sys');
    const { resolve7zip } = require('../src/services/vetDataDownloader');
    expect(await resolve7zip()).toBe(za);
  });

  it('se replie sur 7zip-bin sous Node', async () => {
    process.env.PATH = path.join(dir, 'vide');
    const { resolve7zip } = require('../src/services/vetDataDownloader');
    expect(await resolve7zip()).toBe(require('7zip-bin').path7za);
  });

  it('exige le 7-Zip du système dans l\'exécutable compilé', async () => {
    process.env.PATH = path.join(dir, 'vide');
    process.env.MEDICAMENTS_STANDALONE = '1';
    const { resolve7zip } = require('../src/services/vetDataDownloader');
    await expect(resolve7zip()).rejects.toThrow(/installer le paquet système 7zip/);
  });

  it('interrompt une extraction bloquée', async () => {
    // Ignore SIGTERM, comme un vrai 7-Zip bloqué dans un appel système.
    fakeExtractor('trap "" TERM\ntouch "$0.pret"\nexec sleep 4');
    const { extractArchive } = require('../src/services/vetDataDownloader');
    await expect(extractArchive('archive.7z', dir, 1000)).rejects.toThrow('7-Zip interrompu après 1 s');
    expect(fs.existsSync(`${process.env.SEVEN_ZIP_PATH}.pret`)).toBe(true);
  });

  it('garde les fichiers en place quand l\'extraction est interrompue', async () => {
    const out = path.join(dir, 'veterinaires');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'produits.xml'), 'complet');
    fakeExtractor('echo tronqué > "$out/produits.xml"\ntouch "$0.pret"\nexec sleep 4');
    const { extractArchive } = require('../src/services/vetDataDownloader');
    await expect(extractArchive('archive.7z', out, 1000)).rejects.toThrow(/interrompu/);
    expect(fs.existsSync(`${process.env.SEVEN_ZIP_PATH}.pret`)).toBe(true);
    expect(fs.readFileSync(path.join(out, 'produits.xml'), 'utf8')).toBe('complet');
    expect(fs.readdirSync(out)).toEqual(['produits.xml']);
  });

  it('remplace les fichiers après une extraction réussie', async () => {
    const out = path.join(dir, 'veterinaires');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'produits.xml'), 'ancien');
    fakeExtractor('printf nouveau > "$out/produits.xml"\nprintf dico > "$out/dico.xml"');
    const { extractArchive } = require('../src/services/vetDataDownloader');
    await extractArchive('archive.7z', out);
    expect(fs.readFileSync(path.join(out, 'produits.xml'), 'utf8')).toBe('nouveau');
    expect(fs.readdirSync(out).sort()).toEqual(['dico.xml', 'produits.xml']);
  });

  it('garde l\'erreur de 7-Zip quand l\'extraction échoue d\'elle-même', async () => {
    fakeExtractor('echo "archive corrompue" >&2\nexit 2');
    const { extractArchive } = require('../src/services/vetDataDownloader');
    await expect(extractArchive('archive.7z', dir)).rejects.toThrow(/archive corrompue/);
  });
});
