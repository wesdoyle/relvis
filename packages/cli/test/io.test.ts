import { describe, it, expect } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from '@verdant/core';
import { readDocument, writeDocument } from '../src/io.ts';

const tiny = parseDocument(JSON.parse(readFileSync(new URL('../../core/fixtures/tiny.json', import.meta.url), 'utf8')));
const tempDir = () => mkdtempSync(join(tmpdir(), 'verdant-io-'));

describe('writeDocument', () => {
  it('writes a document that reads back, leaving no temporary file', () => {
    const dir = tempDir();
    const path = join(dir, 'schema.json');
    writeDocument(path, tiny);
    expect(readDocument(path)).toEqual(tiny);
    expect(readdirSync(dir)).toEqual(['schema.json']);
  });
  it('replaces an existing file in place', () => {
    const dir = tempDir();
    const path = join(dir, 'schema.json');
    writeFileSync(path, 'stale');
    writeDocument(path, tiny);
    expect(readDocument(path).catalog.database.name).toBe('tiny');
    expect(readdirSync(dir)).toEqual(['schema.json']);
  });
  it('a failing write leaves no temporary file behind', () => {
    const dir = tempDir();
    const locked = join(dir, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    try {
      expect(() => writeDocument(join(locked, 'schema.json'), tiny)).toThrow();
      expect(readdirSync(locked)).toEqual([]);
    } finally { chmodSync(locked, 0o700); }
  });
  it('a missing target directory is an error, not a stray file elsewhere', () => {
    const dir = tempDir();
    expect(() => writeDocument(join(dir, 'missing', 'schema.json'), tiny)).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
});
