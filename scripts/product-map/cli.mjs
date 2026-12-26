#!/usr/bin/env node
/**
 * cli.mjs — Product Map CLI
 *
 * 用法:
 *   node scripts/product-map/cli.mjs validate   — schema + 关系校验
 *   node scripts/product-map/cli.mjs generate   — 生成 JSON + MD 投影
 *   node scripts/product-map/cli.mjs check      — 漂移检测
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadAndValidateProductMap,
  validateRelations,
  validateSmokeFiles,
  canonicalize,
  canonicalJson,
  productMapDigest,
  renderProductMapMarkdown,
} from './lib.mjs';
import { loadContractsFromDisk, validateContracts, contractsDigest } from './contracts-lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const GENERATED_DIR = resolve(REPO_ROOT, 'product-map/generated');
const JSON_OUT = resolve(GENERATED_DIR, 'product-map.json');
const MD_OUT = resolve(GENERATED_DIR, 'product-map.md');
const CONTRACTS_OUT = resolve(GENERATED_DIR, 'contracts.json');

// 主干活动契约（决策 3240824c）与能力地图同处同校验：validate/generate/check 一并跑
function contractsState() {
  const ctx = loadContractsFromDisk(REPO_ROOT);
  return { errors: validateContracts(ctx), digest: contractsDigest(ctx) };
}
const contractsJson = (digest) => JSON.stringify(digest, null, 2) + '\n';

const [,, command, ...options] = process.argv;

async function cmdValidate() {
  const { map, errors } = await loadAndValidateProductMap();
  if (errors.length > 0) {
    console.error('FAIL: Schema validation errors:');
    for (const e of errors) console.error(' ', e);
    process.exit(1);
  }

  const relErrors = validateRelations(map);
  if (relErrors.length > 0) {
    console.error('FAIL: Relation validation errors:');
    for (const e of relErrors) console.error(' ', e);
    process.exit(1);
  }

  const contracts = contractsState();
  if (contracts.errors.length > 0) {
    console.error('FAIL: Activity contract errors:');
    for (const e of contracts.errors) console.error(' ', e);
    process.exit(1);
  }

  console.log('PASS: product-map.yaml and activity contracts are valid');
}

async function cmdGenerate() {
  const { map, errors } = await loadAndValidateProductMap();
  if (errors.length > 0) {
    console.error('FAIL: Cannot generate — schema errors:');
    for (const e of errors) console.error(' ', e);
    process.exit(1);
  }

  const relErrors = validateRelations(map);
  if (relErrors.length > 0) {
    console.error('FAIL: Cannot generate — relation errors:');
    for (const e of relErrors) console.error(' ', e);
    process.exit(1);
  }

  const digest = productMapDigest(map);
  const canonical = canonicalize(map);

  // Build output JSON
  const outputJson = {
    ...canonical,
    digest,
  };

  if (!existsSync(GENERATED_DIR)) {
    mkdirSync(GENERATED_DIR, { recursive: true });
  }

  const contracts = contractsState();
  if (contracts.errors.length > 0) {
    console.error('FAIL: Cannot generate — activity contract errors:');
    for (const e of contracts.errors) console.error(' ', e);
    process.exit(1);
  }

  writeFileSync(JSON_OUT, JSON.stringify(outputJson, null, 2) + '\n', 'utf8');
  writeFileSync(MD_OUT, renderProductMapMarkdown(map, digest), 'utf8');
  writeFileSync(CONTRACTS_OUT, contractsJson(contracts.digest), 'utf8');

  console.log(`PASS: generated product-map.json, product-map.md and contracts.json (digest: ${digest.slice(0, 8)}...)`);
}

async function cmdCheckJson() {
  const errors = [];
  let map = null;
  let currentDigest = null;
  let generatedJson = null;

  try {
    const result = await loadAndValidateProductMap();
    map = result.map;
    if (result.errors.length > 0) {
      errors.push('product-map.yaml has schema errors', ...result.errors.map(String));
    } else {
      currentDigest = productMapDigest(map);
    }
  } catch (error) {
    errors.push(`Unable to read product-map.yaml: ${error.message}`);
  }

  if (!existsSync(JSON_OUT)) {
    errors.push('product-map/generated/product-map.json does not exist. Run npm run product-map:generate first.');
  } else {
    try {
      generatedJson = JSON.parse(readFileSync(JSON_OUT, 'utf8'));
    } catch (error) {
      errors.push(`Unable to parse product-map/generated/product-map.json: ${error.message}`);
    }
  }

  if (generatedJson && currentDigest && generatedJson.digest !== currentDigest) {
    errors.push(`Generated JSON digest ${String(generatedJson.digest)} does not match current YAML digest ${currentDigest}`);
  }

  if (currentDigest && existsSync(MD_OUT)) {
    try {
      if (!readFileSync(MD_OUT, 'utf8').includes(currentDigest)) {
        errors.push('product-map.md does not contain current digest');
      }
    } catch (error) {
      errors.push(`Unable to read product-map.md: ${error.message}`);
    }
  }

  if (map) {
    const smokeResult = validateSmokeFiles(map, REPO_ROOT);
    errors.push(...smokeResult.errors.map(String));
  }

  // 主干活动契约（决策 3240824c）：与文本模式 check 校验同一组东西，contracts.json 漂移不能被 --json 静默放行
  try {
    const contracts = contractsState();
    if (contracts.errors.length > 0) {
      errors.push(...contracts.errors.map(String));
    } else if (!existsSync(CONTRACTS_OUT) || readFileSync(CONTRACTS_OUT, 'utf8') !== contractsJson(contracts.digest)) {
      errors.push('product-map/generated/contracts.json 与当前契约哈希不符。Run npm run product-map:generate.');
    }
  } catch (error) {
    errors.push(`Unable to check activity contracts: ${error.message}`);
  }

  console.log(JSON.stringify({ ok: errors.length === 0, errors }));
  if (errors.length > 0) process.exitCode = 1;
}

async function cmdCheck() {
  if (!existsSync(JSON_OUT)) {
    console.error('FAIL: drift — product-map/generated/product-map.json does not exist. Run npm run product-map:generate first.');
    process.exit(1);
  }

  const { map, errors } = await loadAndValidateProductMap();
  if (errors.length > 0) {
    console.error('FAIL: mismatch — product-map.yaml has schema errors');
    process.exit(1);
  }

  const currentDigest = productMapDigest(map);
  const generatedJson = JSON.parse(readFileSync(JSON_OUT, 'utf8'));

  if (generatedJson.digest !== currentDigest) {
    console.error(`FAIL: drift detected — generated digest ${generatedJson.digest.slice(0, 8)} does not match current YAML digest ${currentDigest.slice(0, 8)}`);
    console.error('Run npm run product-map:generate to update the generated files.');
    process.exit(1);
  }

  // Also verify the MD file contains the digest
  if (existsSync(MD_OUT)) {
    const mdContent = readFileSync(MD_OUT, 'utf8');
    if (!mdContent.includes(currentDigest)) {
      console.error(`FAIL: mismatch — product-map.md does not contain current digest`);
      process.exit(1);
    }
  }

  const smokeResult = validateSmokeFiles(map, REPO_ROOT);
  if (!smokeResult.ok) {
    console.error('FAIL: smoke_files 校验未通过:');
    for (const e of smokeResult.errors) console.error(' ', e);
    process.exit(1);
  }

  const contracts = contractsState();
  if (contracts.errors.length > 0) {
    console.error('FAIL: activity contract errors:');
    for (const e of contracts.errors) console.error(' ', e);
    process.exit(1);
  }
  if (!existsSync(CONTRACTS_OUT) || readFileSync(CONTRACTS_OUT, 'utf8') !== contractsJson(contracts.digest)) {
    console.error('FAIL: drift — product-map/generated/contracts.json 与当前契约哈希不符。Run npm run product-map:generate.');
    process.exit(1);
  }

  console.log(`PASS: no drift — generated files match current product-map.yaml (digest: ${currentDigest.slice(0, 8)}...)`);
}

switch (command) {
  case 'skill-candidate': {
    const { runCandidateCli } = await import('./workflow-skill-candidate.mjs');
    await runCandidateCli(REPO_ROOT, options);
    break;
  }
  case 'validate':
    await cmdValidate();
    break;
  case 'generate':
    await cmdGenerate();
    break;
  case 'check':
    if (options.includes('--json')) {
      await cmdCheckJson();
    } else {
      await cmdCheck();
    }
    break;
  default:
    console.error(`Unknown command: ${command}`);
    console.error('Usage: node scripts/product-map/cli.mjs [validate|generate|check|skill-candidate]');
    process.exit(1);
}
