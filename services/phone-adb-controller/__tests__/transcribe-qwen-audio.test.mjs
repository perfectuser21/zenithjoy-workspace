import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { transcribeAudio, parseTranscript, parseWords, resolveApiKey } from "../transcribe-qwen-audio.js";

// 0923修正: 响应形状是双层output嵌套(output.output.sentence.text),0923用真实TTS
// 音频对真实DashScope接口实测确认过(此前PR#1944的单层output.sentence[]是猜的,错的)。

test("parseTranscript: output.output.sentence.text 优先(标点完整)", () => {
  const resp = { output: { output: { sentence: { text: "怎么报名这个证书？" } } } };
  assert.equal(parseTranscript(resp), "怎么报名这个证书？");
});

test("parseTranscript: 没有sentence时退回output.output.text", () => {
  assert.equal(parseTranscript({ output: { output: { text: "整段文字" } } }), "整段文字");
});

test("parseTranscript: 空响应返回空字符串,不抛错", () => {
  assert.equal(parseTranscript({}), "");
  assert.equal(parseTranscript(null), "");
  assert.equal(parseTranscript({ output: {} }), "");
});

test("parseWords: 提取sentence.words(带begin_time/end_time毫秒时间戳)", () => {
  const resp = { output: { output: { sentence: { text: "你好", words: [{ text: "你", begin_time: 0, end_time: 200 }] } } } };
  assert.deepEqual(parseWords(resp), [{ text: "你", begin_time: 0, end_time: 200 }]);
});

test("parseWords: 没有words时返回空数组,不抛错", () => {
  assert.deepEqual(parseWords({}), []);
  assert.deepEqual(parseWords({ output: { output: { sentence: {} } } }), []);
});

test("resolveApiKey: 优先env.DASHSCOPE_API_KEY", () => {
  assert.equal(resolveApiKey({ DASHSCOPE_API_KEY: "sk-test-123" }), "sk-test-123");
});

test("resolveApiKey: env没有时读keyfile(注入路径,不碰真实~/.config)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dashscope-test-"));
  const keyfile = path.join(dir, "dashscope-api-key");
  fs.writeFileSync(keyfile, "sk-from-file\n");
  assert.equal(resolveApiKey({ DASHSCOPE_API_KEY_FILE: keyfile }), "sk-from-file");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("resolveApiKey: 哪里都读不到时返回空字符串(不抛错)", () => {
  assert.equal(resolveApiKey({ DASHSCOPE_API_KEY_FILE: "/tmp/definitely-not-exist-xyz" }), "");
});

test("resolveApiKey: 从受限权限的1Password缓存读取，不依赖旧目录", (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dashscope-cache-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, ".credentials"), { mode: 0o700 });
  const cache = path.join(home, ".credentials", "dashscope.env");
  fs.writeFileSync(cache, "export DASHSCOPE_API_KEY='sk-cache-test'\n", { mode: 0o600 });
  assert.equal(resolveApiKey({ HOME: home }), "sk-cache-test");
  fs.chmodSync(cache, 0o644);
  assert.equal(resolveApiKey({ HOME: home }), "");
  fs.rmSync(cache);
  const elsewhere = path.join(home, "elsewhere");
  fs.writeFileSync(elsewhere, "DASHSCOPE_API_KEY=sk-symlink-test\n", { mode: 0o600 });
  fs.symlinkSync(elsewhere, cache);
  assert.equal(resolveApiKey({ HOME: home }), "");
});

test("transcribeAudio: 使用正式缓存中的密钥调用转写入口", async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dashscope-transcribe-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, ".credentials"), { mode: 0o700 });
  fs.writeFileSync(path.join(home, ".credentials", "dashscope.env"), "DASHSCOPE_API_KEY=sk-fixture\n", { mode: 0o600 });
  const audio = path.join(home, "audio.wav");
  fs.writeFileSync(audio, Buffer.from("fixture"));
  let observed;
  const transcript = await transcribeAudio(audio, { env: { HOME: home }, httpPost: async (_url, _body, key) => {
    observed = key;
    return { output: { output: { sentence: { text: "测试转写" } } } };
  } });
  assert.equal(transcript, "测试转写");
  assert.equal(observed, "sk-fixture");
});

test("transcribeAudio: 不安全或重复的默认凭据不得调用外部服务", async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dashscope-reject-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, ".credentials"), { mode: 0o700 });
  const cache = path.join(home, ".credentials", "dashscope.env");
  const audio = path.join(home, "audio.wav");
  fs.writeFileSync(audio, Buffer.from("fixture"));
  let calls = 0;
  const httpPost = async () => { calls++; return {}; };
  fs.writeFileSync(cache, "DASHSCOPE_API_KEY=one\nDASHSCOPE_API_KEY=two\n", { mode: 0o600 });
  await assert.rejects(() => transcribeAudio(audio, { env: { HOME: home }, httpPost }), /找不到DASHSCOPE_API_KEY/);
  fs.writeFileSync(cache, "DASHSCOPE_API_KEY=one\n");
  fs.linkSync(cache, path.join(home, "hardlink"));
  await assert.rejects(() => transcribeAudio(audio, { env: { HOME: home }, httpPost }), /找不到DASHSCOPE_API_KEY/);
  assert.equal(calls, 0);
});

test("resolveApiKey: 拒绝凭据目录软链接及读取期间发生变化的缓存", (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dashscope-race-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = path.join(home, ".credentials");
  fs.mkdirSync(directory, { mode: 0o700 });
  const cache = path.join(directory, "dashscope.env");
  fs.writeFileSync(cache, "DASHSCOPE_API_KEY=initial\n", { mode: 0o600 });
  fs.renameSync(directory, path.join(home, "real-credentials"));
  fs.symlinkSync(path.join(home, "real-credentials"), directory);
  assert.equal(resolveApiKey({ HOME: home }), "");
  fs.unlinkSync(directory);
  fs.renameSync(path.join(home, "real-credentials"), directory);
  const original = fs.readSync;
  let changed = false;
  fs.readSync = function (...args) {
    if (!changed) { changed = true; fs.writeFileSync(cache, "DASHSCOPE_API_KEY=replaced\n"); }
    return original.apply(this, args);
  };
  try { assert.equal(resolveApiKey({ HOME: home }), ""); }
  finally { fs.readSync = original; }
  fs.writeFileSync(cache, "DASHSCOPE_API_KEY=initial\n");
  changed = false;
  fs.readSync = function (...args) {
    if (!changed) { changed = true; fs.writeFileSync(cache, "x".repeat(20000)); }
    return original.apply(this, args);
  };
  try { assert.equal(resolveApiKey({ HOME: home }), ""); }
  finally { fs.readSync = original; }
});

test("transcribeAudio: 必传parameters.format(0911真机实证:不传会UNSUPPORTED_FORMAT)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-test-"));
  const audioPath = path.join(dir, "a.wav");
  fs.writeFileSync(audioPath, Buffer.from("fake-audio-bytes"));
  let capturedBody = null;
  const httpPost = async (url, body) => {
    capturedBody = body;
    return { output: { output: { sentence: { text: "转写结果" } } } };
  };
  const text = await transcribeAudio(audioPath, { format: "wav", httpPost, apiKey: "sk-test" });
  assert.equal(text, "转写结果");
  assert.equal(capturedBody.parameters.format, "wav");
  assert.equal(capturedBody.model, "qwen-audio-3.0-asr-flash");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("transcribeAudio: 音频以data:audio/<format>;base64,<data>形式塞进messages内容(0923真机验证的正确端点/形状,不是专用ASR端点也不是裸base64)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-test-"));
  const audioPath = path.join(dir, "a.wav");
  fs.writeFileSync(audioPath, Buffer.from("fake-audio-bytes"));
  let capturedUrl = null, capturedBody = null;
  const httpPost = async (url, body) => {
    capturedUrl = url; capturedBody = body;
    return { output: { output: { sentence: { text: "ok" } } } };
  };
  await transcribeAudio(audioPath, { format: "wav", httpPost, apiKey: "sk-test" });
  assert.match(capturedUrl, /aigc\/multimodal-generation\/generation$/);
  const audioField = capturedBody.input.messages[0].content[0].audio;
  assert.match(audioField, /^data:audio\/wav;base64,/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("transcribeAudio: 转写结果为空时抛错,不静默返回空字符串", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-test-"));
  const audioPath = path.join(dir, "a.wav");
  fs.writeFileSync(audioPath, Buffer.from("x"));
  const httpPost = async () => ({ output: { output: {} } });
  await assert.rejects(() => transcribeAudio(audioPath, { httpPost, apiKey: "sk-test" }), /返回空转写/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("transcribeAudio: 空转写的错误带 emptyTranscript 标记(0929修复——调用方靠此区分'真没内容'和'调用失败')", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-test-"));
  const audioPath = path.join(dir, "a.wav");
  fs.writeFileSync(audioPath, Buffer.from("x"));
  const httpPost = async () => ({ output: { output: {} } });
  try {
    await transcribeAudio(audioPath, { httpPost, apiKey: "sk-test" });
    assert.fail("应该抛错");
  } catch (e) {
    assert.equal(e.emptyTranscript, true);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("transcribeAudio: 调用本身失败(网络异常)不带 emptyTranscript 标记", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-test-"));
  const audioPath = path.join(dir, "a.wav");
  fs.writeFileSync(audioPath, Buffer.from("x"));
  const httpPost = async () => { throw new Error("network timeout"); };
  try {
    await transcribeAudio(audioPath, { httpPost, apiKey: "sk-test" });
    assert.fail("应该抛错");
  } catch (e) {
    assert.notEqual(e.emptyTranscript, true);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("transcribeAudio: 找不到apiKey时抛错,不发请求", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-test-"));
  const audioPath = path.join(dir, "a.wav");
  fs.writeFileSync(audioPath, Buffer.from("x"));
  let called = false;
  const httpPost = async () => { called = true; return {}; };
  await assert.rejects(
    () => transcribeAudio(audioPath, { httpPost, env: { DASHSCOPE_API_KEY_FILE: "/tmp/nope-xyz" } }),
    /找不到DASHSCOPE_API_KEY/
  );
  assert.equal(called, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
