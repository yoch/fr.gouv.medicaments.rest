'use strict';

const fs = require('node:fs');
const { Readable } = require('node:stream');
const { parse } = require('csv-parse/sync');
const { streamBdpmTsv } = require('../src/utils/streamBdpmTsv');
const { BDPM_SCHEMAS } = require('../src/utils/corpusSchemas');

function mockFile(chunks) {
  const stream = Readable.from(chunks, { objectMode: false });
  jest.spyOn(fs, 'createReadStream').mockImplementation((file, options) => stream.setEncoding(options.encoding));
  return stream;
}

afterEach(() => jest.restoreAllMocks());

test('préserve les colonnes BDPM, les accents et les lignes coupées entre blocs', async () => {
  const text = ' 12345678\t "comprimé" \r\n\r\n  \r\n45678901\t\r\n78901234\tA';
  const expected = parse(text, {
    columns: BDPM_SCHEMAS.conditions, delimiter: '\t', trim: true, quote: false, escape: false,
    skip_empty_lines: true
  });
  const bytes = Buffer.from(text);
  const cut = bytes.indexOf('é') + 1;
  const cr = bytes.indexOf('\r') + 1;
  mockFile([bytes.subarray(0, cut), bytes.subarray(cut, cr), bytes.subarray(cr)]);
  const rows = [];
  await streamBdpmTsv('test.txt', 'conditions', row => rows.push(row));
  expect(rows).toEqual(expected);
});

test('projette le lien MITM depuis la septième colonne sans exposer les champs intermédiaires', async () => {
  const url = 'https://example.org/fiche';
  mockFile(['64610621\tA02AH\tBICAFRES\tTitulaire\tExploitant\t05/10/2026\t' + url]);
  const rows = [];
  await streamBdpmTsv('test.txt', 'mitm', row => rows.push(row));
  expect(rows).toEqual([{ cis: '64610621', code_atc: 'A02AH', denomination: 'BICAFRES', lien_fi: url }]);
});

test.each([
  ['conditions', '', 'fichier vide'],
  ['conditions', ' \r\n \n', 'fichier vide'],
  ['conditions', '12345678;test', '2 colonnes attendues, 1 reçue'],
  ['conditions', '12345678\ttest\textra', '2 colonnes attendues, 3 reçues'],
  ['conditions', '12345678\tte\ufffdst', 'encodage invalide'],
  ['generiques', '1\tA\t1234\t1\t2', 'code CIS invalide'],
  ['mitm', '64610621\tA02AH\tA\tB\tC\tD\tTitulaire', 'lien_fi invalide'],
  ['ruptures', '64610621\t1\t2\t3\t4\t5\t6\tftp://test.fr', 'lien_ansm invalide']
])('rejette les données invalides de %s (%s)', async (type, text, message) => {
  mockFile([text]);
  await expect(streamBdpmTsv('test.txt', type)).rejects.toThrow(message);
});

test('numérote les lignes physiques même sur un CRLF coupé et une ligne vide', async () => {
  mockFile(['12345678\tTest\r', '\n\r\nX\tAutre']);
  await expect(streamBdpmTsv('test.txt', 'conditions')).rejects.toThrow('CIS_CPD_bdpm.txt, ligne 3');
});

test('refuse une ligne dépassant 8 Mio en UTF-8, même sans saut de ligne', async () => {
  const stream = mockFile(['é'.repeat(4 * 1024 * 1024), 'x']);
  const onRecord = jest.fn();
  await expect(streamBdpmTsv('test.txt', 'conditions', onRecord)).rejects.toThrow('8 Mio');
  expect(onRecord).not.toHaveBeenCalled();
  expect(stream.destroyed).toBe(true);
});
