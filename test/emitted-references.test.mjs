// SPDX-License-Identifier: MIT
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile } from '../src/compiler.js';
import { SURFACES } from '../src/types.js';

const VARIABLE = /(?<![\w-])--[A-Za-z][\w-]*/g;
const names = (source, pattern) => [...new Set([...source.matchAll(pattern)].map((match) => match[1] ?? match[0]))];

// Opening tag of the first JSX element, the only place a variable reaches every descendant from.
function rootTag(source) {
  return source.match(/return \(\s*(<\w+[\s\S]*?[^=]>)\n/)?.[1] ?? '';
}

// Everything an emitted component points at that the emitted files do not provide.
function danglingReferences(component, tokens) {
  const code = component.replace(/\/\*[\s\S]*?\*\//g, '');
  const [imports, body] = [code.match(/^import .*$/gm) ?? [], code.replace(/^import .*$/gm, '')];
  const defined = names(rootTag(body), /"(--[A-Za-z][\w-]*)":/g);
  const tokenKeys = names(tokens, /^  (\w+):/gm);
  const imported = imports.flatMap((line) => line.match(/^import (?:\* as )?(.+) from /)[1].replace(/[{}\s]/g, '').split(','));
  return [
    ...names(body, VARIABLE).filter((name) => !defined.includes(name)).map((name) => `undefined variable ${name}`),
    ...names(body, /\btokens\.(\w+)/g).filter((key) => !tokenKeys.includes(key)).map((key) => `undefined token tokens.${key}`),
    ...imported.filter((name) => !new RegExp(`\\b${name}\\.\\w`).test(body)).map((name) => `unused import ${name}`),
  ];
}

describe('emitted references', () => {
  test('every surface defines the variables and tokens it uses and uses what it imports', async () => {
    const out = mkdtempSync(join(tmpdir(), 'mobbin-references-'));
    await compile({ out });
    const problems = [];
    for (const dir of [out, 'generated']) {
      for (const { slug } of Object.values(SURFACES)) {
        const [component, tokens] = ['Component.tsx', 'tokens.ts'].map((file) => readFileSync(join(dir, slug, file), 'utf8'));
        assert.match(component, /var\(--primary\)/, slug);
        for (const problem of danglingReferences(component, tokens)) problems.push(`${dir === out ? 'fresh' : dir}/${slug}: ${problem}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('--primary carries the primary colour written to tokens.ts', () => {
    for (const { slug } of Object.values(SURFACES)) {
      const component = readFileSync(join('generated', slug, 'Component.tsx'), 'utf8');
      const tokens = readFileSync(join('generated', slug, 'tokens.ts'), 'utf8');
      assert.match(rootTag(component), /"--primary": tokens\.primary\b/, slug);
      assert.match(tokens, /^  primary: "#[0-9A-Fa-f]{6}",$/m, slug);
    }
  });

  test('the check reports undefined variables, undefined tokens and unused imports', () => {
    const tokens = 'export const tokens = {\n  primary: "#111111",\n} as const;\n';
    const component = (root, child) => `/** --comment */\nimport * as React from "react";\nimport { tokens } from "./tokens";\n\nexport function X() {\n  return (\n    ${root}\n      ${child}\n    </main>\n  );\n}\n`;
    const root = '<main style={{ "--primary": tokens.primary } as React.CSSProperties}>';
    assert.deepEqual(danglingReferences(component(root, '<p className="bg-[var(--primary)]" />'), tokens), []);
    assert.deepEqual(danglingReferences(component(root, '<p className="bg-(--accent)" />'), tokens), ['undefined variable --accent']);
    assert.deepEqual(danglingReferences(component(root.replace('tokens.primary', 'tokens.brand'), '<p />'), tokens), ['undefined token tokens.brand']);
    // Defined on a child only: the rest of the tree cannot see it.
    assert.deepEqual(danglingReferences(component('<main className="ring-[var(--primary)]">', '<p style={{ "--primary": "#111111" }} />'), tokens), [
      'undefined variable --primary', 'unused import React', 'unused import tokens',
    ]);
  });
});
