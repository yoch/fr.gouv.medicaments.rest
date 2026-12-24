'use strict';

const request = require('supertest');

describe('proxy inverse et erreurs HTTP', () => {
  const env = { ...process.env };
  let app;

  afterEach(() => {
    app?.locals.dispose();
    app = null;
    process.env = { ...env };
    jest.dontMock('../src/runtimeConfig');
    jest.restoreAllMocks();
    jest.resetModules();
  });

  function createFreshApp(overrides = {}) {
    jest.resetModules();
    process.env = { ...env, ...overrides };
    app = require('../src/app').createApp();
    return app;
  }

  async function remaining(clientIp) {
    const res = await request(app).get('/config').set('X-Forwarded-For', clientIp);
    return Number(res.headers['ratelimit-remaining']);
  }

  it('compte les requêtes par client derrière un proxy local', async () => {
    createFreshApp({ ENABLE_RATE_LIMIT: 'true', RATE_LIMIT_MAX: '10', TRUST_PROXY: 'loopback' });
    expect(await remaining('192.0.2.1')).toBe(9);
    expect(await remaining('192.0.2.1')).toBe(8);
    expect(await remaining('192.0.2.2')).toBe(9);
    // Apache ajoute l'adresse réelle à la fin : celle qu'un client met devant est ignorée.
    expect(await remaining('203.0.113.9, 192.0.2.1')).toBe(7);
  });

  it('ignore X-Forwarded-For par défaut', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    createFreshApp({ ENABLE_RATE_LIMIT: 'true', RATE_LIMIT_MAX: '10', TRUST_PROXY: '' });
    expect(await remaining('192.0.2.1')).toBe(9);
    expect(await remaining('192.0.2.2')).toBe(8);
  });

  it.each([['', false], ['false', false], ['0', false], ['2', 2], ['loopback, 10.0.0.0/8', 'loopback, 10.0.0.0/8']])(
    'lit TRUST_PROXY=%j',
    (raw, expected) => {
      expect(createFreshApp({ TRUST_PROXY: raw }).get('trust proxy')).toBe(expected);
    }
  );

  it.each(['true', 'pas-une-adresse'])('refuse TRUST_PROXY=%s au démarrage', (raw) => {
    expect(() => createFreshApp({ TRUST_PROXY: raw })).toThrow();
  });

  it('répond en JSON aux requêtes mal formées, sans les journaliser', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    createFreshApp();
    const badJson = await request(app).post('/health').set('Content-Type', 'application/json').send('{oops');
    const badUrl = await request(app).get('/api/medicaments/specialites/%E0%A4%A');
    for (const res of [badJson, badUrl]) {
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Bad Request' });
    }
    expect(log).not.toHaveBeenCalled();
  });

  it('journalise une erreur interne sans en renvoyer le détail', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.resetModules();
    const failure = new Error('ENOENT /srv/secret');
    jest.doMock('../src/runtimeConfig', () => ({ getRuntimeConfig() { throw failure; } }));
    app = require('../src/app').createApp();
    const res = await request(app).get('/config');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
    expect(log).toHaveBeenCalledWith('Erreur non gérée sur GET /config :', failure);
  });
});
