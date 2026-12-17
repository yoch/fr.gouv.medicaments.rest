'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit, MemoryStore } = require('express-rate-limit');
const path = require('path');
const swaggerUi = require('swagger-ui-express');

const { version } = require('../package.json');
const config = require('./config');
const bdpm = require('./services/bdpm/state');
const { getMetadata } = require('./services/dataLoader');
const { getRuntimeConfig } = require('./runtimeConfig');
const { memoryUsageMb } = require('./utils/processMemory');
const medicamentRoutes = require('./routes/medicaments');
const veterinaireRoutes = require('./routes/veterinaires');
const swaggerSpecs = require('./swagger');

function healthHandler(req, res) {
  const metadata = getMetadata();
  const { pretty } = req.query;

  const responseData = {
    status: 'ok',
    version,
    message: 'API des médicaments française',
    attribution: 'base de données publique des médicaments - gouv.fr',
    metadata: {
      last_updated: metadata.last_updated,
      source: metadata.source
    },
    memory: memoryUsageMb(),
    reload_strategy: config.reloadStrategy,
    uptime_seconds: Math.floor(process.uptime())
  };

  if (bdpm.downloadWarnings.size || bdpm.loadWarnings.size) {
    responseData.bdpm_warnings = Object.fromEntries([...bdpm.loadWarnings, ...bdpm.downloadWarnings]);
  }

  if (pretty === 'true' || pretty === '1') {
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.send(JSON.stringify(responseData, null, 2));
  } else {
    res.json(responseData);
  }
}

function createApp() {
  const app = express();
  let store = null;
  // Le MemoryStore du rate limiter garde un timer : à appeler quand l'app est abandonnée.
  app.locals.dispose = () => {
    store?.shutdown();
    store = null;
  };

  if (config.trustProxy !== false) {
    app.set('trust proxy', config.trustProxy);
  }

  app.use(cors());
  app.use(express.json({ limit: '16kb' }));
  app.use(helmet());

  if (config.enableRateLimit) {
    store = new MemoryStore();
    const limiter = rateLimit({
      store,
      windowMs: config.rateLimitWindowMs,
      max: config.rateLimitMax,
      standardHeaders: true,
      legacyHeaders: false,
      message: {
        status: 429,
        error: 'Too Many Requests',
        message: 'Vous avez dépassé la limite de requêtes autorisée. Veuillez réessayer plus tard.'
      }
    });

    app.use(limiter);
  }

  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpecs));
  app.get('/api-docs.json', (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.send(swaggerSpecs);
  });

  app.use('/api/medicaments', medicamentRoutes);
  app.use('/api/veterinaires', veterinaireRoutes);

  app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/index.html'));
  });

  app.get('/health', healthHandler);
  app.get('/config', (req, res) => {
    res.json(getRuntimeConfig());
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
      ? err.status
      : 500;
    if (status >= 500) {
      console.error('❌ Erreur HTTP non gérée:', err?.message || err);
    }
    res.status(status).json({
      error: status >= 500 ? 'Erreur interne du serveur' : (err?.message || 'Requête invalide')
    });
  });

  return app;
}

module.exports = { createApp };
