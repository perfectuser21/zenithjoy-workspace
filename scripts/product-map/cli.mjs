#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadContractsFromDisk, validateContracts, contractsDigest } from './contracts-lib.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONTRACTS_OUT = resolve(REPO_ROOT, 'product-map/generated/contracts.json');

function runContracts(command) {
  const ctx = loadContractsFromDisk(REPO_ROOT);
  const errors = validateContracts(ctx);
  if (errors.length || command === 'validate') return errors;

  const expected = JSON.stringify(contractsDigest(ctx), null, 2) + '\n';
  if (command === 'generate') {
    mkdirSync(dirname(CONTRACTS_OUT), { recursive: true });
    writeFileSync(CONTRACTS_OUT, expected);
  } else if (!existsSync(CONTRACTS_OUT) || readFileSync(CONTRACTS_OUT, 'utf8') !== expected) {
    errors.push('drift: product-map/generated/contracts.json 缺失或与当前合同不符。请运行 node scripts/product-map/cli.mjs generate。');
  }
  return errors;
}

const [,, command, ...options] = process.argv;
if (command === 'skill-candidate') {
  const { runCandidateCli } = await import('./workflow-skill-candidate.mjs');
  await runCandidateCli(REPO_ROOT, options);
} else if (['validate', 'generate', 'check'].includes(command)) {
  let errors;
  try {
    errors = runContracts(command);
  } catch (error) {
    errors = [error.message];
  }
  const ok = errors.length === 0;
  if (command === 'check' && options.includes('--json')) {
    console.log(JSON.stringify({ ok, errors }));
  } else if (ok) {
    console.log(`PASS: workflow contracts ${command}`);
  } else {
    for (const error of errors) console.error('FAIL:', error);
  }
  if (!ok) process.exitCode = 1;
} else {
  console.error('Usage: node scripts/product-map/cli.mjs [validate|generate|check|skill-candidate]');
  process.exitCode = 1;
}
