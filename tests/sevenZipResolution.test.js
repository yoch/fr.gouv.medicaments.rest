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
});
