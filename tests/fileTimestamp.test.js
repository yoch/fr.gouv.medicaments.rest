'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { mtimeIso } = require('../src/utils/fileTimestamp');

describe('mtimeIso', () => {
  test('tronque la fraction de milliseconde, comme Bun', () => {
    expect(mtimeIso({ mtimeMs: 1797690851335.6 })).toBe('2026-12-19T14:34:11.335Z');
    expect(mtimeIso({ mtimeMs: 1797690851335 })).toBe('2026-12-19T14:34:11.335Z');
  });

  test('lit la date de modification d\'un fichier réel', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtime-'));
    try {
      const file = path.join(dir, 'a.txt');
      fs.writeFileSync(file, 'x');
      const date = new Date('2026-12-19T14:34:11.335Z');
      fs.utimesSync(file, date, date);
      expect(mtimeIso(fs.statSync(file))).toBe('2026-12-19T14:34:11.335Z');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
