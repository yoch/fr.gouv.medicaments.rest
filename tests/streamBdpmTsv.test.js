'use strict';

const fs = require('node:fs');
const { Readable } = require('node:stream');
const { parse } = require('csv-parse/sync');
const { streamBdpmTsv } = require('../src/utils/streamBdpmTsv');

const columns = ['cis', 'nom', 'forme'];

function mockFile(chunks) {
  const stream = Readable.from(chunks, { objectMode: false });
  jest.spyOn(fs, 'createReadStream').mockImplementation((file, options) => stream.setEncoding(options.encoding));
  return stream;
}

afterEach(() => jest.restoreAllMocks());

test('préserve les colonnes BDPM, les accents et les lignes coupées entre blocs', async () => {
  const text = ' 123\t "comprimé" \t \r\n\r\n  \r\n\t\t\r\n456\tgel\r\n789\tA\tB\textra';
  const expected = parse(text, {
    columns, delimiter: '\t', trim: true, quote: false, escape: false,
    skip_empty_lines: true, relax_column_count: true
  });
  const bytes = Buffer.from(text);
  const cut = bytes.indexOf('é') + 1;
  const cr = bytes.indexOf('\r') + 1;
  mockFile([bytes.subarray(0, cut), bytes.subarray(cut, cr), bytes.subarray(cr)]);
  const rows = [];
  await streamBdpmTsv('test.txt', columns, row => rows.push(row));
  expect(rows).toEqual(expected);
});

test('refuse une ligne dépassant 8 Mio en UTF-8, même sans saut de ligne', async () => {
  const stream = mockFile(['é'.repeat(4 * 1024 * 1024), 'x']);
  const onRecord = jest.fn();
  await expect(streamBdpmTsv('test.txt', columns, onRecord)).rejects.toThrow('8 Mio');
  expect(onRecord).not.toHaveBeenCalled();
  expect(stream.destroyed).toBe(true);
});
