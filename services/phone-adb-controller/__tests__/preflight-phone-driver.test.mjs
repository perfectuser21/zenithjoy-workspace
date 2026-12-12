import {preflightTestPython} from './helpers/preflight-test-python.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('new preflight PNG validation rejects intact signatures with corrupted CRC or truncated image rows',async()=>{
 const {assertPreflightPng}=await import('../png-validation.mjs');
 const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082','hex');assert.deepEqual(assertPreflightPng(png),{width:1,height:1});const bad=Buffer.from(png);bad[48]^=1;assert.throws(()=>assertPreflightPng(bad),/PREFLIGHT_PNG_INVALID/);
});

test('PNG chunk type high bits cannot alias IHDR after recomputing a valid CRC',async()=>{
 const {assertPreflightPng}=await import('../png-validation.mjs'),{spawnSync}=await import('node:child_process');
 const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082','hex');
 const p=spawnSync(preflightTestPython,['-I','-S','-c',"import sys,zlib,struct;p=bytearray(sys.stdin.buffer.read());p[12]=0xc9;p[29:33]=struct.pack('>I',zlib.crc32(p[12:29]));sys.stdout.buffer.write(p)"],{input:png});assert.equal(p.status,0);assert.throws(()=>assertPreflightPng(p.stdout),/PREFLIGHT_PNG_INVALID/);
});
test('a valid tiny PNG cannot stand in for the bound native profile dimensions',async()=>{
 const {assertPreflightPng}=await import('../png-validation.mjs'),png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082','hex');
 assert.throws(()=>assertPreflightPng(png,{width:720,height:1280}),/PREFLIGHT_PNG_DIMENSIONS/);assert.deepEqual(assertPreflightPng(png,{width:1,height:1}),{width:1,height:1});
});
