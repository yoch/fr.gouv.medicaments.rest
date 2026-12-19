'use strict';

const fs = require('node:fs');
const { BDPM_TSV_COLUMNS } = require('./corpusSchemas');
const { BDPM_INDEX_SPECS } = require('../search/indexSpecs');

const MAX_RECORD_BYTES = 8 * 1024 * 1024;

class BdpmFormatError extends Error {}

// Le téléchargement valide sans matérialiser les objets. Le chargement applique
// les mêmes contrôles en une passe, y compris aux fichiers déjà présents.
async function streamBdpmTsv(filepath, type, onRecord) {
  const columns = BDPM_TSV_COLUMNS[type];
  const filename = BDPM_INDEX_SPECS[type].file;
  const cisIndex = columns.indexOf('cis');
  const urlIndex = columns.findIndex(key => key === 'lien_fi' || key === 'lien_ansm');
  let lineNumber = 1;
  let hasRows = false;

  function fail(reason) {
    throw new BdpmFormatError(`${filename}, ligne ${lineNumber} : ${reason}`);
  }

  function checkSize(line) {
    if (Buffer.byteLength(line) > MAX_RECORD_BYTES) fail('ligne supérieure à 8 Mio');
  }

  function emit(line) {
    checkSize(line);
    if (!line || (!line.includes('\t') && !line.trim())) return;
    if (line.includes('\ufffd') || line.includes('\0')) fail('encodage invalide');
    const fields = line.split('\t', columns.length + 1);
    if (fields.length !== columns.length) {
      let count = 1;
      for (let i = 0; i < line.length; i++) if (line[i] === '\t') count++;
      fail(columns.length + ' colonnes attendues, ' + count + (count === 1 ? ' reçue' : ' reçues'));
    }
    if (!/^\d{8}$/.test(fields[cisIndex].trim())) fail('code CIS invalide');
    if (urlIndex >= 0) {
      const url = fields[urlIndex].trim();
      if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) fail(`${columns[urlIndex]} invalide`);
    }
    hasRows = true;
    if (!onRecord) return;
    const record = {};
    for (let i = 0; i < fields.length; i++) {
      if (columns[i] !== null) record[columns[i]] = fields[i].trim();
    }
    onRecord(record);
  }

  let carry = '';
  let previousCR = false;
  for await (const chunk of fs.createReadStream(filepath, { encoding: 'utf8' })) {
    // Un CRLF à cheval sur deux blocs compte pour une seule ligne.
    const start = previousCR && chunk.startsWith('\n') ? 1 : 0;
    previousCR = chunk.endsWith('\r');
    const lines = chunk.slice(start).split(/\r\n?|\n/);
    lines[0] = carry + lines[0];
    carry = lines.pop();
    for (const line of lines) {
      emit(line);
      lineNumber++;
    }
    checkSize(carry);
  }
  if (carry) emit(carry);
  if (!hasRows) fail('fichier vide');
}

module.exports = { streamBdpmTsv, BdpmFormatError };
