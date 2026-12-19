// transcribe-qwen-audio.js —— 视频音频转写(DashScope qwen-audio-3.0-asr-flash)
//
// 0911真机实证(memory: handoff_0911_leadgen_realmachine_probe_gate8_gate11_shipped):
// 用TTS合成已知文案做ground truth,对比转写结果——业务关键词9/9全对,6.3分钟长稿字级
// 准确率89.8%,3倍速直接送不降速不分片(降速慢2.9倍、计费贵3倍,准确率跟3x一样)。
//
// 0923修正: 本文件早前(PR#1944)按自己猜的接口写(专用ASR端点/api/v1/services/audio/
// asr/transcription,直传裸base64)——真机实测报错"url error"(该端点要真实URL,不接受
// 内联音频数据)。真正跑通过的实现其实早就存在:0911那次真机验证用的是
// ~/.local/asr-tools/transcribe-gemini.mjs(在xian-m4上,从没进过这个仓库的git),
// 走的是**多模态生成端点**(aigc/multimodal-generation/generation),音频以
// data:audio/<format>;base64,<data> 的URI形式塞进messages.content,不是专用ASR端点、
// 也不需要任何对象存储中转。0923用真实TTS音频重新验证过一遍,转写100%准确。
// 本次把这份已验证的正确实现搬进本仓库(此前它只活在M4本地,从没进过版本控制)。
"use strict";
const fs = require("fs");
const path = require("path");

const ENDPOINT = "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation";
const MODEL = "qwen-audio-3.0-asr-flash";

function resolveApiKey(env = process.env) {
  if (env.DASHSCOPE_API_KEY) return env.DASHSCOPE_API_KEY;
  if (env.DASHSCOPE_API_KEY_FILE) {
    try { return fs.readFileSync(env.DASHSCOPE_API_KEY_FILE, "utf8").trim(); } catch { return ""; }
  }
  if (!env.HOME) return "";
  let fd, dirFd;
  try {
    const home = path.resolve(env.HOME), directory = path.join(home, ".credentials"), file = path.join(directory, "dashscope.env");
    const homeStat = fs.lstatSync(home), dirStat = fs.lstatSync(directory);
    if (home !== env.HOME || homeStat.isSymbolicLink() || !homeStat.isDirectory() || homeStat.uid !== process.getuid() || (homeStat.mode & 0o022) || fs.realpathSync(home) !== home || dirStat.isSymbolicLink() || !dirStat.isDirectory() || dirStat.uid !== process.getuid() || (dirStat.mode & 0o077)) return "";
    dirFd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    const openedDir = fs.fstatSync(dirFd);
    if (openedDir.dev !== dirStat.dev || openedDir.ino !== dirStat.ino) return "";
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const info = fs.fstatSync(fd, { bigint: true });
    if (!info.isFile() || info.uid !== BigInt(process.getuid()) || info.nlink !== 1n || (info.mode & 0o777n) !== 0o600n || info.size > 16384n) return "";
    const buffer = Buffer.alloc(16385);
    let length = 0, count;
    while (length < buffer.length && (count = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0) length += count;
    const after = fs.fstatSync(fd, { bigint: true }), named = fs.lstatSync(file, { bigint: true }), dirAfter = fs.lstatSync(directory), homeAfter = fs.lstatSync(home);
    const stable = (a, b) => ["dev", "ino", "uid", "nlink", "mode", "size", "mtimeNs", "ctimeNs"].every(k => a[k] === b[k]);
    if (length > 16384 || BigInt(length) !== info.size || !stable(info, after) || !stable(after, named) || dirAfter.isSymbolicLink() || dirAfter.dev !== openedDir.dev || dirAfter.ino !== openedDir.ino || dirAfter.uid !== dirStat.uid || (dirAfter.mode & 0o077) || homeAfter.isSymbolicLink() || homeAfter.dev !== homeStat.dev || homeAfter.ino !== homeStat.ino || homeAfter.uid !== homeStat.uid || (homeAfter.mode & 0o022)) return "";
    const data = buffer.subarray(0, length).toString("utf8");
    const entries = [...data.matchAll(/^\s*(?:export\s+)?DASHSCOPE_API_KEY\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#\r\n]+))\s*$/gm)];
    return entries.length === 1 ? (entries[0][1] ?? entries[0][2] ?? entries[0][3]) : "";
  } catch {
    return "";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (dirFd !== undefined) fs.closeSync(dirFd);
  }
}

// 响应形状是双层output嵌套(output.output.sentence.text),0923真实调用实测确认。
// sentence.text标点完整,优先用它;没有sentence时退回output.output.text。
function parseTranscript(resp) {
  const outer = resp && resp.output;
  const inner = outer && outer.output;
  if (!inner) return "";
  const sentence = inner.sentence;
  if (sentence && typeof sentence.text === "string" && sentence.text) return sentence.text;
  if (typeof inner.text === "string") return inner.text;
  return "";
}

// words[]时间戳(begin_time/end_time,毫秒),供未来钩子定位用——当前judge-video.js
// 只需要纯文本,这里保留原始结构以防后续需要,不在transcribeAudio的返回值里强解析。
function parseWords(resp) {
  const inner = resp && resp.output && resp.output.output;
  const sentence = inner && inner.sentence;
  return Array.isArray(sentence && sentence.words) ? sentence.words : [];
}

async function defaultHttpPost(url, body, apiKey) {
  const r = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}

// audioPath: 本地音频文件路径(harvest-keyword.sh配合douyin-phone-adb的
// record-start/record-stop/record-extract-audio产出,3倍速录屏后提取的16k音频,
// 本文件不负责录制这一步,只负责把已提取好的音频文件转写成文字)。
async function transcribeAudio(audioPath, { format = "wav", httpPost = defaultHttpPost, apiKey, env } = {}) {
  const key = apiKey || resolveApiKey(env);
  if (!key) throw new Error("transcribeAudio: 找不到DASHSCOPE_API_KEY或受保护的凭据缓存");
  const audioB64 = fs.readFileSync(audioPath).toString("base64");
  const body = {
    model: MODEL,
    input: { messages: [{ role: "user", content: [{ audio: `data:audio/${format};base64,${audioB64}` }] }] },
    parameters: { format }, // 必填,缺了报UNSUPPORTED_FORMAT: format is empty
  };
  const resp = await httpPost(ENDPOINT, body, key);
  const text = parseTranscript(resp);
  if (!text) {
    // 0929修复(DoD审计发现,用户拍板): 空转写(通常是死寂音频/静音)跟"调用本身失败"(网络/
    // 超时/鉴权)是两类不同性质的问题——前者是"这段音频真的没内容"，该直接判rejected；
    // 后者是"没判成"，该留pending下一轮重试。之前两者都throw同一种Error，调用方(judge-video.js)
    // 分不清，一律当成"没判成"留pending，死寂音频会无限期占着pending队列重试到天荒地老。
    // 加 emptyTranscript 标记让调用方能可靠区分，不靠脆弱的错误文案字符串匹配。
    const err = new Error("transcribeAudio: DashScope返回空转写(可能是死寂/静音音频),raw=" + JSON.stringify(resp).slice(0, 200));
    err.emptyTranscript = true;
    throw err;
  }
  return text;
}

module.exports = { transcribeAudio, parseTranscript, parseWords, resolveApiKey, MODEL, ENDPOINT };
