'use strict';

const fs = require('node:fs');

const MAX_RECORD_BYTES = 8 * 1024 * 1024;

// Les fichiers BDPM n'utilisent ni guillemets de protection ni échappement.
// Une seule attente par bloc. Le flux UTF-8 préserve les caractères coupés.
async function streamBdpmTsv(filepath, columns, onRecord) {
  function checkSize(line) {
    if (Buffer.byteLength(line) > MAX_RECORD_BYTES) throw new Error('Ligne BDPM supérieure à 8 Mio');
  }

  function emit(line) {
    checkSize(line);
    if (!line || (!line.includes('\t') && !line.trim())) return;
    const fields = line.split('\t', columns.length);
    const record = {};
    for (let i = 0; i < fields.length; i++) record[columns[i]] = fields[i].trim();
    onRecord(record);
  }

  let carry = '';
  for await (const chunk of fs.createReadStream(filepath, { encoding: 'utf8' })) {
    const lines = chunk.split(/\r\n?|\n/);
    lines[0] = carry + lines[0];
    carry = lines.pop();
    checkSize(carry);
    for (const line of lines) emit(line);
  }
  if (carry) emit(carry);
}

module.exports = { streamBdpmTsv };
