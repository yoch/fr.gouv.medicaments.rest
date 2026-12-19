'use strict';

const fs = require('node:fs');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const request = require('supertest');

const files = {
  'CIS_bdpm.txt': '60234100\tTest\tcomprimé\torale\tAMM\tProc\tCommercialisée\t01/01/2000\t\t\tLABO\tNon',
  'CIS_CIP_bdpm.txt': '60234100\t3595583\tTest\tActive\tCommercialisée\t01/01/2000\t3400935955838\toui\t65 %\t2\t2\t0\t',
  'CIS_COMPO_bdpm.txt': '60234100\tcomprimé\t02202\tTEST\t1 mg\tun comprimé\tSA\t1',
  'CIS_GENER_bdpm.txt': '1\tTEST\t60234100\t0\t1',
  'CIS_CPD_bdpm.txt': '60234100\tTest',
  'CIS_CIP_Dispo_Spec.txt': '60234100\t3400935955838\t1\tTest\t\t\t\thttps://ansm.sante.fr/test'
};
const filename = 'CIS_CPD_bdpm.txt';
let dir;
let target;
let download;
let loadData;
let state;
let app;
let remoteText;
let spawn;

beforeEach(() => {
  jest.resetModules();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdpm-check-'));
  target = path.join(dir, filename);
  jest.doMock('../src/config', () => ({
    ...jest.requireActual('../src/config'), dataDir: dir, loadHasAvis: false, loadMitm: false, enableRateLimit: false
  }));
  const meta = {};
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), text);
    meta[name] = { checkedAt: new Date().toISOString() };
  }
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  const helpers = require('../src/services/download/syncHelpers');
  jest.spyOn(helpers, 'probeRemote').mockResolvedValue(null);
  jest.spyOn(helpers, 'downloadFile').mockImplementation(async (url, dest) => {
    fs.writeFileSync(dest, remoteText);
    return helpers.hashFile(dest);
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  spawn = jest.spyOn(require('node:child_process'), 'spawn');
  download = require('../src/services/dataDownloader').downloadDataIfNeeded;
  loadData = require('../src/services/dataLoader').loadData;
  state = require('../src/services/bdpm/state');
});

afterEach(() => {
  app?.locals.dispose();
  app = null;
  jest.restoreAllMocks();
  jest.dontMock('../src/config');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('refuse le remplacement, signale le rejet et réessaie au cycle suivant', async () => {
  const metaPath = path.join(dir, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaPath));
  meta[filename] = { hash: await require('../src/services/download/syncHelpers').hashFile(target) };
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  remoteText = '60234100\tOK\n60234100\tcolonne\ten trop';
  await expect(download()).resolves.toEqual({ changed: false });
  expect(fs.readFileSync(target, 'utf8')).toBe(files[filename]);
  expect(JSON.parse(fs.readFileSync(metaPath))).toEqual(meta);
  expect(fs.readdirSync(dir).some(name => name.includes('.part'))).toBe(false);
  await loadData();
  app = require('../src/app').createApp();
  const health = await request(app).get('/health').expect(200);
  expect(health.body.bdpm_warnings[filename]).toContain('ligne 2');
  expect(health.body.bdpm_warnings[filename]).toContain('2 colonnes attendues, 3 reçues');

  remoteText = '60234100\tCorrigé';
  await expect(download()).resolves.toEqual({ changed: true });
  expect(fs.readFileSync(target, 'utf8')).toBe(remoteText);
  await loadData();
  expect(state.corpus.conditions[0].condition).toBe('Corrigé');
  expect((await request(app).get('/health')).body.bdpm_warnings).toBeUndefined();
});

test('convertit un fichier Latin-1 en UTF-8 avant validation', async () => {
  const text = '60234100\tComprimé pelliculé sécable à conserver à température ambiante';
  remoteText = Buffer.from(text, 'latin1');
  fs.unlinkSync(target);
  await expect(download()).resolves.toEqual({ changed: true });
  expect(fs.readFileSync(target, 'utf8')).toBe(text);
  expect(fs.readdirSync(dir).some(name => name.includes('.part'))).toBe(false);
});

test('écarte une sortie partielle et conserve le fichier local si les deux essais échouent', async () => {
  const metaPath = path.join(dir, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaPath));
  delete meta[filename];
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  remoteText = Buffer.from('60234100\tComprimé pelliculé sécable', 'latin1');

  let allowFallback = false;
  spawn.mockImplementation((command, args, { stdio }) => {
    const success = allowFallback && args[1] === 'windows-1252';
    const child = new EventEmitter();
    fs.writeSync(stdio[1], success ? '60234100\tOK' : '60234100\tPartiel');
    process.nextTick(() => child.emit('close', success ? 0 : 1, null));
    return child;
  });
  await expect(download()).resolves.toEqual({ changed: false });
  expect(fs.readFileSync(target, 'utf8')).toBe(files[filename]);
  expect(fs.readdirSync(dir).some(name => name.includes('.part'))).toBe(false);

  allowFallback = true;
  await expect(download()).resolves.toEqual({ changed: true });
  expect(fs.readFileSync(target, 'utf8')).toBe('60234100\tOK');
});

test('refuse un premier démarrage sans fichier indispensable valide', async () => {
  fs.unlinkSync(target);
  remoteText = 'format inattendu';
  await expect(download()).rejects.toThrow(filename);
  expect(fs.existsSync(target)).toBe(false);
  await expect(loadData()).rejects.toThrow(filename);
});

test('un fichier local invalide ne remplace pas la génération déjà en service', async () => {
  await loadData();
  const previous = state.searchIndexes.specialites;
  fs.writeFileSync(target, '60234100\tOK\ninvalid');
  await expect(loadData()).rejects.toThrow('ligne 2');
  expect(state.searchIndexes.specialites).toBe(previous);
  expect(state.corpus.conditions[0].condition).toBe('Test');
  expect(state.loadWarnings.has(filename)).toBe(true);
  fs.writeFileSync(target, files[filename]);
  await loadData();
  expect(state.loadWarnings.size).toBe(0);
});

test('un fichier MITM facultatif absent laisse le corpus principal disponible', async () => {
  jest.resetModules();
  jest.doMock('../src/config', () => ({
    ...jest.requireActual('../src/config'), dataDir: dir, loadHasAvis: false, loadMitm: true
  }));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await require('../src/services/dataLoader').loadData();
  const loaded = require('../src/services/bdpm/state');
  expect(loaded.corpus.specialites).toHaveLength(1);
  expect(loaded.searchIndexes.mitm).toBeNull();
  expect(loaded.loadWarnings.has('CIS_MITM.txt')).toBe(true);
});
