'use strict';

const request = require('supertest');

describe('proxy inverse et erreurs HTTP', () => {
  const env = { ...process.env };
  let app;

  afterEach(() => {
    app?.locals.dispose();
    app = null;
    process.env = { ...env };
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

  it('laisse une application hôte fixer trust proxy', async () => {
    createFreshApp({ ENABLE_RATE_LIMIT: 'true', RATE_LIMIT_MAX: '10', TRUST_PROXY: '' });
    const host = require('express')();
    host.set('trust proxy', 'loopback');
    host.use(app);
    for (const ip of ['192.0.2.1', '192.0.2.2']) {
      const res = await request(host).get('/config').set('X-Forwarded-For', ip);
      expect(res.headers['ratelimit-remaining']).toBe('9');
    }
  });

  it('laisse une application hôte traiter les erreurs', async () => {
    const host = require('express')();
    host.use(createFreshApp());
    host.use((error, req, res, _next) => res.status(418).json({ hote: error.status }));
    const res = await request(host).post('/health').set('Content-Type', 'application/json').send('{oops');
    expect(res.status).toBe(418);
    expect(res.body).toEqual({ hote: 400 });
  });

  it('compte aussi les requêtes au corps invalide', async () => {
    createFreshApp({ ENABLE_RATE_LIMIT: 'true', RATE_LIMIT_MAX: '1' });
    app.use(require('../src/app').errorHandler);
    const send = () => request(app).post('/health').set('Content-Type', 'application/json').send('{oops');
    expect((await send()).status).toBe(400);
    expect((await send()).status).toBe(429);
  });

  it('répond en JSON aux requêtes mal formées, sans les journaliser', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    createFreshApp();
    app.use(require('../src/app').errorHandler);
    const badJson = await request(app).post('/health').set('Content-Type', 'application/json').send('{oops');
    const badUrl = await request(app).get('/api/medicaments/specialites/%E0%A4%A');
    for (const res of [badJson, badUrl]) {
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Bad Request' });
    }
    expect(log).not.toHaveBeenCalled();
  });

  // `%c` et `%d` sont des formats de console.error : le chemin ne doit pas en tenir lieu.
  it.each(['/boum/x', '/boum/%c3%a9', '/boum/%d0%b0'])('journalise une erreur interne sur %j sans en renvoyer le détail', async (url) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    createFreshApp();
    app.get('/boum/:id', () => { throw new Error('ENOENT /srv/secret'); });
    app.use(require('../src/app').errorHandler);
    const res = await request(app).get(url);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
    const logged = require('util').format(...log.mock.calls[0]);
    expect(logged).toContain(`GET ${url} :`);
    expect(logged).toContain('ENOENT /srv/secret');
  });
});
