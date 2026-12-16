/**
 * Coverage for FolderPanel's schema-validation glyph column (see core.js:
 * checkSchemaValidationAsync and Panels.jsx's private validationIndicator
 * helper). Rendered indirectly through FolderPanel itself, same approach as
 * panels.folder-highlight.test.js — validationIndicator isn't exported
 * (neither is its sibling remoteIndicator), so this asserts on the actual
 * rendered glyph character and ANSI color escape rather than calling it
 * directly.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { useTempEnv } from './helpers/env.js';
import { importJsx } from './helpers/compileJsx.js';

useTempEnv();
process.env.FORCE_COLOR = '1';

const React = (await import('react')).default;
const { render } = await import('ink-testing-library');
const { FolderPanel } = await importJsx(fileURLToPath(new URL('../src/Panels.jsx', import.meta.url)));

const GREEN  = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED    = '\x1b[31m';
const GRAY   = '\x1b[90m';

const folders = [
  { name: 'temp-local-inserts-devtest', totalItems: 3, isActive: true, lastUpdated: null, types: [] },
];

function renderWith(schemaResult) {
  const schemaValidation = schemaResult ? new Map([['temp-local-inserts-devtest', schemaResult]]) : new Map();
  return render(
    React.createElement(FolderPanel, {
      folders,
      selectedIdx: 0,
      onSelect: () => {},
      height: 10,
      isFocused: false,
      remoteStatus: new Map(),
      schemaValidation,
      selectedNames: new Set(),
    }),
  ).lastFrame();
}

describe('FolderPanel validation glyph', () => {
  test('no entry yet: "~" in gray', () => {
    const frame = renderWith(null);
    assert.match(frame, /~/);
    assert.ok(frame.includes(GRAY));
  });

  test('checking: "~" in gray', () => {
    const frame = renderWith({ status: 'checking' });
    assert.match(frame, /~/);
    assert.ok(frame.includes(GRAY));
  });

  test('stale: "↻" in yellow', () => {
    const frame = renderWith({ status: 'stale', version: { sha: 'abc1234', dirty: false }, errors: [] });
    assert.match(frame, /↻/);
    assert.ok(frame.includes(YELLOW));
  });

  test('ok: "✓" in green', () => {
    const frame = renderWith({ status: 'ok', version: { sha: 'abc1234', dirty: false }, errors: [] });
    assert.match(frame, /✓/);
    assert.ok(frame.includes(GREEN));
  });

  test('error: "✗" in red', () => {
    const frame = renderWith({ status: 'error', version: { sha: 'abc1234', dirty: false }, errors: [{ message: 'bad' }] });
    assert.match(frame, /✗/);
    assert.ok(frame.includes(RED));
  });
});
