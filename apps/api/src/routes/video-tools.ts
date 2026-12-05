import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { fromNodeHeaders } from 'better-auth/node';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { auth } from '../auth';
import { parseFlatDirectory } from '../staff-directory';
import { AliVideoProvider, AliVideoProviderError, type AliVideoTask, type WanVideoInput } from '../services/ali-video-provider';
import { isCosConfigured, type MaterialStorage } from '../services/material-storage';
import { ToApisImageProvider, type CreativeImageProvider } from '../services/creative-image-provider';
import { parseRemake, remakeAssets, compileRemake, type RemakeConfig } from '../services/wan-remake-workflow';
import { createVideoProjectsRouter } from './video-projects';
import { saveVideoResult, VideoResultInvalid, VideoResultUnavailable, videoResponseChunks, videoResultKey, videoResultUrlHasExpired, type VideoResultArchive } from '../services/video-result-storage';

type Kind = 'wan' | 'upscale';
interface Job extends AliVideoTask {
  id: string; kind: Kind; createdAt: string; taskId?: string; clientRequestId?: string;
  prompt?: string; lastPolledAt?: number; requestHash?: string; referenceHash?: string; remake?: RemakeConfig;
  result?: VideoResultArchive;
}
interface Asset { id: string; url: string; kind: 'image' | 'video'; name: string; width: number; height: number; duration: number; size: number; fps: number; createdAt: string }
interface UploadIntent { id: string; key: string; name: string; size: number; createdAt: string }
interface StaffRequest extends Request { videoStaffId?: string }
interface Options { provider?: AliVideoProvider; directory?: string; storage?: MaterialStorage; imageProvider?: CreativeImageProvider; imageFetch?: typeof fetch; resultFetch?: typeof fetch; resultWorkerIntervalMs?: number; resultWorkerSignal?: AbortSignal; resultRetryMs?: number }
interface ImageJob { id: string; status: 'pending'|'succeeded'|'failed'|'unknown'; createdAt: string; clientRequestId?: string; taskId?: string; asset?: Asset; error?: string; requestHash?: string }
const MAX_BYTES = 100 * 1024 * 1024;
const UPLOAD_INTENT_TTL_SECONDS = 7200;
const VIDEO_JOB_POLL_INTERVAL_MS = 14000;
const VIDEO_RESULT_RETRY_MS = 30000;
const VIDEO_RESULT_ACCESS_RETRY_WINDOW_MS = 5 * 60 * 1000;
const AUTO_ARCHIVE_AGE_MS = 24 * 60 * 60 * 1000;
const RESULT_UNAVAILABLE = '云端成片已不可用，暂时无法下载，请联系管理员核对原任务';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

async function inspectAsset(file: string, kind: Asset['kind'], timeout = 15000) {
  try {
    const output = await promisify(execFile)('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name,avg_frame_rate:format=duration,format_name', '-of', 'json', file], { timeout, maxBuffer: 16384 });
    const info = JSON.parse(output.stdout);
    const width = Number(info.streams?.[0]?.width), height = Number(info.streams?.[0]?.height), duration = Number(info.format?.duration ?? 0);
    const rate = String(info.streams?.[0]?.avg_frame_rate ?? '0/1').split('/').map(Number);
    const fps = rate[1] ? rate[0] / rate[1] : 0;
    if (kind === 'image' && !['png', 'mjpeg', 'webp'].includes(info.streams?.[0]?.codec_name)) return fail(400, '文件内容与图片类型不符');
    if (kind === 'video' && !/(mov|mp4|matroska|webm)/.test(info.format?.format_name ?? '')) return fail(400, '请上传有效的 MP4、MOV 或 WebM 视频');
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || (kind === 'video' && (!Number.isFinite(duration) || duration <= 0))) return fail(400, '无法读取素材尺寸或时长，请重新导出后上传');
    return { width, height, duration, fps };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fail(503, '视频检查服务尚未配置，请联系管理员');
    return fail(400, '无法读取素材，请上传有效的图片或视频');
  }
}

function publicUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8192) return fail(400, '请提供有效的素材地址');
  try {
    const u = new URL(value);
    const host = u.hostname.toLowerCase();
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password ||
      !host.includes('.') || host.includes(':') || host.startsWith('[') ||
      /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
      host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost') ||
      (u.port && !['80', '443'].includes(u.port))) return fail(400, '素材地址必须是公网 HTTP 或 HTTPS 地址');
    return u.href;
  } catch { return fail(400, '请提供有效的公网素材地址'); }
}

function view(job: Job) {
  const { id, kind, createdAt, prompt, remake } = job;
  const visible = { id, kind, createdAt, prompt, remake };
  if (job.status !== 'succeeded') return { ...visible, status: job.status, error: job.error };
  if (job.result?.state === 'ready') {
    return { ...visible, status: 'succeeded', videoUrl: `/api/video-tools/jobs/${encodeURIComponent(id)}/preview` };
  }
  if (job.result?.state === 'unavailable') return { ...visible, status: 'failed', resultStatus: 'unavailable', error: RESULT_UNAVAILABLE };
  return { ...visible, status: 'running', resultStatus: 'saving' };
}
async function load<T>(file: string, root: string): Promise<T | null> {
  const fullPath = resolve(file);
  if (!fullPath.startsWith(resolve(root) + sep)) return fail(400, '任务文件地址无效');
  try { return JSON.parse(await readFile(fullPath, 'utf8')) as T; }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; throw err; }
}

/** Staff-only API. Each staff account has its own durable task/asset directory. */
export function createVideoToolsRouter(options: Options = {}): Router {
  const router = Router();
  const provider = options.provider ?? new AliVideoProvider();
  const imageProvider = options.imageProvider ?? new ToApisImageProvider();
  const imageFetch = options.imageFetch ?? fetch;
  const directory = options.directory ?? process.env.VIDEO_TOOLS_DATA_DIR ?? resolve(process.cwd(), 'data/video-tools');
  async function save(file: string, body: unknown) {
    const fullPath = resolve(file);
    if (!fullPath.startsWith(resolve(directory) + sep)) return fail(400, '任务文件地址无效');
    await mkdir(resolve(fullPath, '..'), { recursive: true, mode: 0o700 });
    const temp = `${fullPath}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(body), { mode: 0o600 });
    await rename(temp, fullPath);
  }
  const locks = new Map<string, Promise<unknown>>();
  async function serialized<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    const queued = previous.then(() => gate);
    locks.set(key, queued);
    await previous;
    try { return await operation(); }
    finally { release(); if (locks.get(key) === queued) locks.delete(key); }
  }
  const ownerDir = (req: StaffRequest) => join(directory, hash(req.videoStaffId!));
  const jobFile = (ownerHash: string, id: string) => join(directory, ownerHash, `${id}.json`);
  const jobPath = (req: StaffRequest, id: string) => jobFile(hash(req.videoStaffId!), id);
  const jobLock = (ownerHash: string, id: string) => `job:${ownerHash}:${id}`;
  const resultTransfers = new Set<string>();
  const resultRetryMs = options.resultRetryMs ?? VIDEO_RESULT_RETRY_MS;
  const resultFetch = options.resultFetch ?? fetch;
  let storage = options.storage;
  const uploadsConfigured = () => Boolean(storage) || isCosConfigured();
  async function getStorage() {
    if (!uploadsConfigured()) return fail(503, '素材上传服务尚未配置，请联系管理员');
    if (!storage) { const { CosMaterialStorage } = await import('../services/material-storage-cos'); storage = new CosMaterialStorage(); }
    return storage;
  }
  const wrap = (handler: (req: StaffRequest, res: Response, next: NextFunction) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => { void handler(req, res, next).catch(next); };
  router.use(wrap(async (req, res, next) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session?.user?.id) return void res.status(401).json({ error: '登录已失效，请重新登录' });
    const staff = parseFlatDirectory(process.env);
    if (!staff.has(session.user.id) && !staff.has(session.user.email.toLowerCase())) return void res.status(403).json({ error: '需要员工账号权限' });
    req.videoStaffId = session.user.id;
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin) {
      const allowed = new Set([`${req.protocol}://${req.get('host')}`, process.env.BETTER_AUTH_URL, ...(process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? '').split(',')].filter(Boolean));
      let sameHost = false;
      try { const origin = new URL(req.headers.origin); sameHost = ['https:', 'http:'].includes(origin.protocol) && origin.host === req.get('host'); } catch { /* invalid origin is rejected */ }
      if (!sameHost && !allowed.has(req.headers.origin)) return void res.status(403).json({ error: '请求来源无效，请从本站操作' });
    }
    next();
  }));
  router.get('/config', (_req, res) => res.json({ ...provider.getConfiguration(), uploads: { configured: uploadsConfigured() } }));

  router.use(rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: true, legacyHeaders: false, message: { error: '请求过于频繁，请稍后重试' } }));
  const assetPath = (req: StaffRequest, id: string) => join(ownerDir(req), 'assets', `${id.replace(/[^a-zA-Z0-9-]/g, '')}.json`);
  const intentPath = (req: StaffRequest, id: string) => join(ownerDir(req), 'uploads', `${id.replace(/[^a-zA-Z0-9-]/g, '')}.json`);
  router.post('/uploads/presign', wrap(async (req, res) => {
    const { name, size } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\\/\0]/.test(name) || !/\.(png|jpe?g|webp|mp4|mov|webm)$/i.test(name)) return fail(400, '请选择 PNG、JPG、WebP 图片或 MP4、MOV、WebM 视频');
    if (!Number.isSafeInteger(size) || size <= 0) return fail(400, '请选择非空的有效文件');
    if (size > MAX_BYTES) return fail(413, '上传文件不能超过 100 MB');
    const objectStorage = await getStorage();
    const id = randomUUID();
    const intent: UploadIntent = { id, key: `video-tools/${hash(req.videoStaffId!)}/${id}${extname(name).toLowerCase()}`, name, size, createdAt: new Date().toISOString() };
    const uploadUrl = await objectStorage.presignPut(intent.key, UPLOAD_INTENT_TTL_SECONDS);
    await save(intentPath(req, id), intent);
    res.json({ id, uploadUrl });
  }));
  router.post('/uploads/:id/complete', wrap(async (req, res) => {
    if (!uuid.test(req.params.id)) return fail(404, '上传记录不存在或无权访问');
    await serialized(`upload:${req.videoStaffId}:${req.params.id}`, async () => {
      const intent = await load<UploadIntent>(intentPath(req, req.params.id), directory);
      if (!intent) return fail(404, '上传记录不存在或无权访问');
      const completed = await load<Asset>(assetPath(req, intent.id), directory);
      if (completed) { res.json(completed); return; }
      if (Date.now() - Date.parse(intent.createdAt) > UPLOAD_INTENT_TTL_SECONDS * 1000) return fail(410, '本次上传已过期，请重新选择文件上传');
      const objectStorage = await getStorage();
      let actual;
      try { actual = await objectStorage.headObject(intent.key); }
      catch { return fail(503, '暂时无法确认文件上传状态，请稍后重试'); }
      if (!actual || !Number.isSafeInteger(actual.sizeBytes) || actual.sizeBytes !== intent.size || actual.sizeBytes > MAX_BYTES) return fail(409, '文件尚未完整上传，请重试上传或稍后确认');
      // This URL is issued by server-side storage for the persisted intent key; no client URL is accepted.
      const source = new URL(await objectStorage.getSignedUrl(intent.key));
      if (source.protocol !== 'https:' || source.username || source.password || source.port || !/^[a-z0-9-]+\.cos\.[a-z0-9-]+\.myqcloud\.com$/.test(source.hostname)) return fail(503, '素材存储地址配置无效，请联系管理员');
      const temporaryFile = join(tmpdir(), `video-tools-complete-${randomUUID()}`);
      const deadline = Date.now() + 60000;
      const signal = AbortSignal.timeout(60000);
      try {
        const response = await fetch(source.href, { redirect: 'error', signal });
        if (!response.ok || !response.body) return fail(409, '暂时无法读取上传文件，请稍后重新确认');
        const advertised = response.headers.get('content-length');
        if (advertised && Number(advertised) !== intent.size) {
          await response.body.cancel();
          return fail(409, '文件大小与上传记录不符，请重新上传');
        }
        let bytes = 0;
        const limit = new Transform({ transform(chunk: Buffer, _encoding, next) {
          bytes += chunk.length;
          next(bytes > MAX_BYTES || bytes > intent.size ? Object.assign(new Error('文件大小与上传记录不符，请重新上传'), { status: 409 }) : null, chunk);
        } });
        await pipeline(Readable.fromWeb(response.body as never), limit, createWriteStream(temporaryFile, { mode: 0o600, flags: 'wx' }), { signal });
        if (bytes !== intent.size) return fail(409, '文件尚未完整上传，请重新上传');
        const kind = /\.(png|jpe?g|webp)$/i.test(intent.name) ? 'image' : 'video';
        const remaining = deadline - Date.now();
        if (remaining <= 0) return fail(504, '文件检查超时，请稍后重新确认，无需重复上传');
        const metadata = await inspectAsset(temporaryFile, kind, Math.min(15000, remaining));
        if (signal.aborted) return fail(504, '文件检查超时，请稍后重新确认，无需重复上传');
        const asset: Asset = { id: intent.id, url: await objectStorage.getSignedUrl(intent.key, 86400), kind, name: intent.name, ...metadata, size: intent.size, createdAt: new Date().toISOString() };
        await save(assetPath(req, intent.id), asset);
        res.json(asset);
      } catch (err) {
        if (signal.aborted || (err as Error).name === 'TimeoutError') return fail(504, '文件检查超时，请稍后重新确认，无需重复上传');
        if ((err as { status?: number }).status) throw err;
        return fail(503, '暂时无法读取上传文件，请稍后重新确认');
      } finally { await unlink(temporaryFile).catch(() => {}); }
    });
  }));
  const temporaryFiles = new WeakMap<Request, string>();
  const upload = multer({ storage: multer.diskStorage({ destination: tmpdir(), filename: (req, _file, cb) => {
    const filename = `video-tools-${randomUUID()}`;
    temporaryFiles.set(req, join(tmpdir(), filename));
    cb(null, filename);
  } }), limits: { fileSize: MAX_BYTES, files: 1 }, fileFilter: (_req, file, cb) => {
    const valid = /\.(png|jpe?g|webp|mp4|mov|webm)$/i.test(file.originalname);
    if (valid) cb(null, true);
    else cb(Object.assign(new Error('请选择 PNG、JPG、WebP 图片或 MP4、MOV、WebM 视频'), { status: 400 }));
  } });
  router.post('/uploads', upload.single('file'), wrap(async (req, res) => {
    const file = req.file;
    if (!file) return fail(400, '请选择需要上传的文件');
    const temporaryFile = temporaryFiles.get(req);
    if (!temporaryFile) return fail(500, '上传状态无效，请重试');
    try {
      if (!file.size) return fail(400, '不能上传空文件');
      const suffix = extname(file.originalname).toLowerCase();
      const kind = /\.(png|jpe?g|webp)$/.test(suffix) ? 'image' : 'video';
      const metadata = await inspectAsset(temporaryFile, kind);
      const objectId = randomUUID();
      const key = `video-tools/${hash(req.videoStaffId!)}/${objectId}${suffix}`;
      const objectStorage = await getStorage();
      await objectStorage.putObject({ key, filePath: temporaryFile, contentType: kind === 'video' ? (suffix === '.webm' ? 'video/webm' : suffix === '.mov' ? 'video/quicktime' : 'video/mp4') : suffix === '.png' ? 'image/png' : suffix === '.webp' ? 'image/webp' : 'image/jpeg' });
      const asset: Asset = { id: objectId, url: await objectStorage.getSignedUrl(key, 86400), kind, name: file.originalname, ...metadata, size: file.size, createdAt: new Date().toISOString() };
      await save(join(ownerDir(req), 'assets', `${objectId}.json`), asset);
      res.json(asset);
    } finally { await unlink(temporaryFile).catch(() => {}); temporaryFiles.delete(req); }
  }));

  const imageJobPath = (req: StaffRequest, id: string) => join(ownerDir(req), 'image-jobs', `${id}.json`);
  const imageView = (job: ImageJob) => ({ id:job.id, status:job.status, createdAt:job.createdAt, ...(job.asset ? {asset:job.asset} : {}), ...(job.error ? {error:job.error} : {}) });
  router.post('/image-jobs', wrap(async (req,res) => {
    const {prompt,clientRequestId}=req.body ?? {};
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 10000) return fail(400,'请填写图片提示词');
    if (clientRequestId !== undefined && (typeof clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(clientRequestId))) return fail(400,'提交标识无效');
    const requestHash=hash(JSON.stringify({prompt:prompt.trim()}));
    await serialized(`image-submit:${req.videoStaffId}`,async()=>{
      const folder=join(ownerDir(req),'image-jobs'); await mkdir(folder,{recursive:true,mode:0o700});
      const pending:ImageJob[]=[];
      for (const name of await readdir(folder)) {
        if (!name.endsWith('.json')) continue;
        const old=await load<ImageJob>(join(folder,name),directory);
        if (old && clientRequestId && old.clientRequestId===clientRequestId) {if (old.requestHash && old.requestHash!==requestHash) return fail(409,'参数已变化，请点击生成新版本');res.status(202).json(imageView(old.status==='succeeded' ? await refreshImageJob(req,old.id) : old));return;}
        if (old?.status==='pending') pending.push(old);
      }
      if (pending.length >= 2) {
        let active=0;
        for (const old of pending) if ((await refreshImageJob(req,old.id)).status==='pending') active++;
        if (active >= 2) return fail(429,'已有两个图片任务处理中，请等待完成');
      }
      if (!imageProvider.configured() || !uploadsConfigured()) return fail(503,'图片生成或素材存储尚未配置');
      const job:ImageJob={id:randomUUID(),status:'pending',createdAt:new Date().toISOString(),clientRequestId,requestHash};
      await save(imageJobPath(req,job.id),job);
      try {job.taskId=await imageProvider.submit(prompt.trim());}
      catch {job.status='unknown';job.error='图片提交状态无法确认，请联系管理员核对，避免重复计费';}
      await save(imageJobPath(req,job.id),job);res.status(202).json(imageView(job));
    });
  }));
  async function refreshImageJob(req:StaffRequest,id:string): Promise<ImageJob> {
    return serialized(`image-job:${req.videoStaffId}:${id}`,async()=>{
      const job=await load<ImageJob>(imageJobPath(req,id),directory);
      if (!job) return fail(404,'任务不存在或无权访问');
      if (job.status === 'succeeded' && job.asset && Date.now() - Date.parse(job.asset.createdAt) > 22 * 3600_000) {
        const match=/^generated\.(png|jpg|webp)$/.exec(job.asset.name);
        if (!match) return fail(502,'素材记录无效');
        const key=`video-tools/${hash(req.videoStaffId!)}/${job.id}.${match[1]}`;
        const objectStorage=await getStorage();
        job.asset.url=await objectStorage.getSignedUrl(key,86400);
        job.asset.createdAt=new Date().toISOString();
        await save(assetPath(req,job.id),job.asset);await save(imageJobPath(req,job.id),job);
      }
      if (job.status !== 'pending') return job;
      if (!job.taskId) {job.status='unknown';job.error='图片提交状态无法确认，请联系管理员核对';await save(imageJobPath(req,job.id),job);return job;}
      const result=await imageProvider.poll(job.taskId);
      if (result.status==='pending') return job;
      if (result.status==='failed') {job.status='failed';job.error='图片生成失败，请检查提示词后重试';await save(imageJobPath(req,job.id),job);return job;}
      let source:URL; try {source=new URL(result.url!);} catch {return fail(502,'图片结果地址无效');}
      if (source.protocol!=='https:' || !['files.toapis.com','files.toapis.xyz'].includes(source.hostname) || source.username || source.password || source.port) return fail(502,'图片结果地址无效');
      const file=join(tmpdir(),`creative-image-${randomUUID()}`);const signal=AbortSignal.timeout(60000);
      try {
        const response=await imageFetch(source.href,{redirect:'error',signal});
        if (!response.ok || !response.body) return fail(502,'图片结果下载失败，请稍后重试');
        const max=20*1024*1024; let size=0;
        const limit=new Transform({transform(chunk:Buffer,_encoding,next){size+=chunk.length;next(size>max?Object.assign(new Error('图片过大'),{status:502}):null,chunk);}});
        await pipeline(Readable.fromWeb(response.body as never),limit,createWriteStream(file,{mode:0o600,flags:'wx'}),{signal});
        if (!size) return fail(502,'图片结果为空');
        const metadata=await inspectAsset(file,'image');
        const signature=(await readFile(file)).subarray(0,12);
        const ext=signature.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'png':signature[0]===0xff && signature[1]===0xd8 && signature[2]===0xff?'jpg':signature.subarray(0,4).toString()==='RIFF' && signature.subarray(8,12).toString()==='WEBP'?'webp':null;
        if (!ext) return fail(502,'图片结果格式无效');
        const id=job.id;const key=`video-tools/${hash(req.videoStaffId!)}/${id}.${ext}`;const objectStorage=await getStorage();
        await objectStorage.putObject({key,filePath:file,contentType:ext==='jpg'?'image/jpeg':`image/${ext}`});
        job.asset={id,url:await objectStorage.getSignedUrl(key,86400),kind:'image',name:`generated.${ext}`,...metadata,size,createdAt:new Date().toISOString()};
        await save(assetPath(req,id),job.asset);job.status='succeeded';await save(imageJobPath(req,id),job);return job;
      } finally {await unlink(file).catch(()=>{});}
    });
  }
  router.get('/image-jobs',wrap(async(req,res)=>{
    await locks.get(`image-submit:${req.videoStaffId}`);
    const folder=join(ownerDir(req),'image-jobs');await mkdir(folder,{recursive:true,mode:0o700});
    const items=await Promise.all((await readdir(folder)).filter(name=>name.endsWith('.json') && uuid.test(name.slice(0,-5))).map(name=>load<ImageJob>(join(folder,name),directory)));
    res.json({jobs:items.filter((item):item is ImageJob=>item!==null).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,100).map(imageView)});
  }));
  router.get('/image-jobs/:id',wrap(async(req,res)=>{
    if (!uuid.test(req.params.id)) return fail(404,'任务不存在或无权访问');
    await locks.get(`image-submit:${req.videoStaffId}`);
    res.json(imageView(await refreshImageJob(req,req.params.id)));
  }));

  async function jobs(req: StaffRequest): Promise<Job[]> {
    await mkdir(ownerDir(req), { recursive: true, mode: 0o700 });
    const names = (await readdir(ownerDir(req))).filter(name => uuid.test(name.replace(/\.json$/, '')) && name.endsWith('.json'));
    const values = await Promise.all(names.map(name => load<Job>(join(ownerDir(req), name), directory)));
    return values.filter((j): j is Job => j !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async function ownedAsset(req: StaffRequest, url: string): Promise<Asset | null> {
    const assetDir = join(ownerDir(req), 'assets');
    let names: string[];
    try { names = await readdir(assetDir); } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; throw err; }
    for (const name of names) { const a = await load<Asset>(join(assetDir, name), directory); if (a?.url === url) return a; }
    return null;
  }
  function validate(body: Record<string, unknown>, editing = false): Kind {
    if (body.kind !== 'wan' && body.kind !== 'upscale') return fail(400, '请选择视频生成或视频超分');
    if (body.clientRequestId !== undefined && (typeof body.clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(body.clientRequestId))) return fail(400, '提交标识无效，请刷新后重试');
    if (body.kind === 'wan') {
      if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 10000) return fail(400, '请填写不超过 10000 字的提示词');
      if (!(editing && body.duration === -1) && body.duration !== undefined && (!Number.isInteger(body.duration) || Number(body.duration) < 2 || Number(body.duration) > 30)) return fail(400, '视频时长应为 2 至 30 秒');
      if (body.resolution !== undefined && !['480P', '720P', '1080P'].includes(String(body.resolution))) return fail(400, '请选择有效的分辨率');
      if (body.ratio !== undefined && !['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(String(body.ratio))) return fail(400, '请选择有效的画面比例');
      if (body.audio !== undefined && typeof body.audio !== 'boolean') return fail(400, '声音选项无效');
      const media = body.media ?? [];
      if (!Array.isArray(media) || media.length > 15) return fail(400, '参考素材过多');
      let images = 0, videos = 0;
      for (const m of media) {
        if (m?.type === 'reference_image') images++; else if (m?.type === 'reference_video') videos++; else return fail(400, '参考素材类型无效');
        publicUrl(m.url);
      }
      if (images > 10 || videos > 5) return fail(400, '最多支持 10 张图片和 5 段视频');
    } else {
      publicUrl(body.videoUrl);
      if (body.bitRate !== undefined && (!Number.isInteger(body.bitRate) || Number(body.bitRate) < 1 || Number(body.bitRate) > 20)) return fail(400, '输出码率应为 1 至 20 Mbps');
    }
    return body.kind;
  }
  router.post('/jobs', wrap(async (req, res) => {
    let body = req.body ?? {};
    const remake = body.remake === undefined ? undefined : parseRemake(body.remake);
    if (remake && body.kind !== 'wan') return fail(400, '复刻工作流使用 Wan 3.0');
    if (remake && (typeof body.clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(body.clientRequestId))) return fail(400, '请先点击生成新版本');
    const kind = remake ? 'wan' : validate(body);
    const requestHash=hash(JSON.stringify(remake ? {workflow:'wan-remake-v1',remake} : {kind,prompt:body.prompt,media:body.media,duration:body.duration,resolution:body.resolution,ratio:body.ratio,audio:body.audio,videoUrl:body.videoUrl,bitRate:body.bitRate}));
    // Signatures expire but the owned COS object identity remains its origin and path.
    const stableMedia=Array.isArray(body.media) ? body.media.map((item:{type?:string;url?:string})=>{
      try {const u=new URL(item.url || '');if (u.protocol==='https:' && /^[a-z0-9-]+\.cos\.[a-z0-9-]+\.myqcloud\.com$/.test(u.hostname)) return {...item,url:u.origin+u.pathname};} catch { /* validated above */ }
      return item;
    }) : body.media;
    const referenceHash=remake ? requestHash : hash(JSON.stringify({kind,prompt:body.prompt,media:stableMedia,duration:body.duration,resolution:body.resolution,ratio:body.ratio,audio:body.audio,videoUrl:body.videoUrl,bitRate:body.bitRate}));
    // Serialize per staff account: concurrent duplicate clicks share one provider submission.
    const owner = req.videoStaffId!;
    await serialized(`submit:${owner}`, async () => {
      const history = await jobs(req);
      const duplicate = body.clientRequestId && history.find(j => j.clientRequestId === body.clientRequestId);
      if (duplicate) { if (duplicate.referenceHash ? duplicate.referenceHash!==referenceHash : duplicate.requestHash && duplicate.requestHash!==requestHash) return fail(409, duplicate.referenceHash ? '参数已变化，请点击生成新版本' : '旧任务的参数或素材地址已变化，无法确认与原任务一致，请先核对历史记录再生成新版本'); res.status(202).json(view(duplicate)); return; }
      if (!provider.getConfiguration()[kind].configured) return fail(503, '服务尚未配置，请联系管理员');
      if (!uploadsConfigured()) throw new AliVideoProviderError('RESULT_STORAGE_UNCONFIGURED', '成片存储尚未配置，暂时无法提交新任务', 503);
      const active = history.filter(j => ['pending', 'running'].includes(j.status));
      const refreshed = await Promise.all(active.map(job => refreshJob(hash(req.videoStaffId!), job.id)));
      if (refreshed.filter(j => ['pending', 'running'].includes(j.status)).length >= 2) return fail(429, '已有两个任务处理中，请等待完成后再提交');
      if (remake) {
        const urls: string[] = [];
        for (const role of remakeAssets(remake)) {
          const asset = await load<Asset>(assetPath(req, role.id), directory);
          if (!asset || asset.kind !== role.kind) return fail(400, '请重新上传属于当前账号且类型正确的参考素材');
          const suffix = extname(asset.name).toLowerCase();
          if (!(role.kind === 'video' ? ['.mp4', '.mov'] : ['.png', '.jpg', '.jpeg', '.webp']).includes(suffix)) return fail(400, '参考素材格式无效，请重新上传');
          if (!Number.isFinite(Date.parse(asset.createdAt))) return fail(400, '参考素材记录无效，请重新上传');
          // Renew only server-owned object keys so saved workflows remain usable across days.
          if (Date.now() - Date.parse(asset.createdAt) > 22 * 3600_000) {
            asset.url = await (await getStorage()).getSignedUrl(`video-tools/${hash(req.videoStaffId!)}/${asset.id}${suffix}`, 86400);
            asset.createdAt = new Date().toISOString();
            await save(assetPath(req, asset.id), asset);
          }
          urls.push(asset.url);
        }
        body = { kind, clientRequestId: body.clientRequestId, ...compileRemake(remake, urls) };
        validate(body, true);
      }
      if (kind === 'wan') {
        let totalDuration = 0;
        for (const media of body.media ?? []) {
          const asset = await ownedAsset(req, media.url);
          if (!asset || (media.type === 'reference_image' ? asset.kind !== 'image' : asset.kind !== 'video')) return fail(400, '请重新上传属于当前账号的参考素材');
          if (Date.now() - Date.parse(asset.createdAt) > 23 * 3600_000) return fail(400, '参考素材已过期，请重新上传');
          if (asset.kind === 'image' && (asset.size > 20 * 1024 * 1024 || Math.min(asset.width,asset.height) < 240 || Math.max(asset.width,asset.height) > 8000 || Math.max(asset.width,asset.height) / Math.min(asset.width,asset.height) > 4)) return fail(400, '参考图片须小于 20 MB，边长为 240 至 8000 像素，长宽比不超过 4:1');
          if (asset.kind === 'video') {
            if (!/\.(mp4|mov)$/i.test(asset.name) || asset.fps < 16 || Math.min(asset.width,asset.height) < 240 || Math.max(asset.width,asset.height) > 4096 || Math.max(asset.width,asset.height) / Math.min(asset.width,asset.height) > 8) return fail(400, 'Wan 参考视频须为 MP4 或 MOV，至少 16 fps，边长为 240 至 4096 像素');
            if (asset.duration < 1 || asset.duration > 15) return fail(400, '单段参考视频须为 1 至 15 秒');
            totalDuration += asset.duration;
          }
        }
        if (totalDuration > 15 || (totalDuration && totalDuration + (body.duration ?? 5) > 30)) return fail(400, '参考视频合计不超过 15 秒，参考与生成时长合计不超过 30 秒');
      } else {
        const asset = await ownedAsset(req, body.videoUrl);
        // Public URLs are also accepted for existing company media; uploaded files get metadata validation.
        if (asset && (asset.kind !== 'video' || asset.width <= 360 || asset.height <= 360 || Math.max(asset.width,asset.height) >= 1920 || Math.min(asset.width,asset.height) >= 1080)) return fail(400, '超分视频尺寸须大于 360×360，且小于 1920×1080');
      }
      const job: Job = { id: randomUUID(), kind, status: 'pending', createdAt: new Date().toISOString(), clientRequestId: body.clientRequestId, requestHash, referenceHash, ...(kind === 'wan' ? { prompt: body.prompt.trim() } : {}), ...(remake ? {remake} : {}) };
      await save(jobPath(req, job.id), job);
      try {
        const submitted = kind === 'wan'
          ? await provider.submitWan({ prompt: body.prompt.trim(), media: body.media, duration: body.duration, resolution: body.resolution, ratio: body.ratio, audio: body.audio, promptExtend: remake ? false : undefined } as WanVideoInput)
          : await provider.submitUpscale({ videoUrl: body.videoUrl, bitRate: body.bitRate });
        job.taskId = submitted.taskId;
      } catch (err) {
        job.status = 'failed';
        job.error = err instanceof AliVideoProviderError ? err.message : '提交未能确认，请先检查任务记录，避免重复提交';
      }
      await save(jobPath(req, job.id), job);
      res.status(202).json(view(job));
    });
  }));
  router.get('/jobs', wrap(async (req, res) => {
    await locks.get(`submit:${req.videoStaffId}`);
    const ownerHash = hash(req.videoStaffId!);
    const history = (await jobs(req)).slice(0, 100);
    const current = await Promise.all(history.map(job => shouldRefresh(job, Date.now(), true)
      ? refreshJob(ownerHash, job.id)
      : job));
    res.json({ jobs: current.map(view) });
  }));

  function shouldRefresh(job: Job, now: number, requested = false): boolean {
    if (job.status === 'pending' || job.status === 'running') {
      return job.taskId ? now - (job.lastPolledAt ?? 0) >= VIDEO_JOB_POLL_INTERVAL_MS : requested;
    }
    return job.status === 'succeeded' && !job.result &&
      (requested || now - Date.parse(job.createdAt) <= AUTO_ARCHIVE_AGE_MS);
  }

  async function readJob(ownerHash: string, id: string): Promise<Job> {
    const job = await load<Job>(jobFile(ownerHash, id), directory);
    if (!job) return fail(404, '任务不存在或无权访问');
    return job;
  }

  async function refreshJob(ownerHash: string, id: string): Promise<Job> {
    const key = jobLock(ownerHash, id);
    if (resultTransfers.has(key)) return readJob(ownerHash, id);
    return serialized(key, async () => {
      const job = await readJob(ownerHash, id);
      if (!shouldRefresh(job, Date.now(), true)) return job;
      if (job.status !== 'succeeded') {
        if (!job.taskId) {
          if (Date.now() - Date.parse(job.createdAt) <= 120000) return job;
          job.status = 'unknown';
          job.error = '提交状态无法确认，请联系管理员核对，避免重复计费';
        } else {
          const snapshot = await provider.fetchTask(job.kind, job.taskId);
          Object.assign(job, snapshot, { lastPolledAt: Date.now() });
          if (snapshot.status !== 'succeeded') delete job.videoUrl;
          if (snapshot.status === 'succeeded' && !snapshot.videoUrl) {
            job.status = 'failed';
            job.error = '服务未返回视频结果，请联系管理员';
          }
        }
      }
      if (job.status === 'succeeded') {
        job.result = job.videoUrl ? { state: 'pending', retryAt: 0 } : { state: 'unavailable' };
      }
      await save(jobFile(ownerHash, id), job);
      return job;
    });
  }

  async function archiveJob(ownerHash: string, id: string) {
    const lock = jobLock(ownerHash, id);
    if (resultTransfers.has(lock)) return;
    resultTransfers.add(lock);
    try {
      await serialized(lock, async () => {
        const job = await readJob(ownerHash, id);
        if (job.status !== 'succeeded' || job.result?.state !== 'pending' || job.result.retryAt > Date.now()) return;
        const file = jobFile(ownerHash, id);
        const retryAt = Date.now() + resultRetryMs;
        const expectedBytes = job.result.expectedBytes;
        let providerUnavailableSince = job.result.providerUnavailableSince;
        let providerRejected = false;
        const archive = async (url: string | undefined) => saveVideoResult({
          storage: await getStorage(),
          key: videoResultKey(ownerHash, id),
          expectedBytes,
          recordSize: async size => {
            job.result = { state: 'pending', retryAt, expectedBytes: size };
            await save(file, job);
          },
          upstream: async () => {
            if (!url) throw new VideoResultUnavailable('No provider result URL');
            return provider.downloadResult(publicUrl(url));
          },
        });
        try {
          let sizeBytes: number;
          try {
            sizeBytes = await archive(job.videoUrl);
          } catch (error) {
            if (!(error instanceof VideoResultUnavailable)) throw error;
            providerRejected = true;
            providerUnavailableSince ??= Date.now();
            if (!job.taskId) throw error;
            const snapshot = await provider.fetchTask(job.kind, job.taskId);
            if (snapshot.status !== 'succeeded' || !snapshot.videoUrl || snapshot.videoUrl === job.videoUrl) throw error;
            job.videoUrl = snapshot.videoUrl;
            providerRejected = false;
            sizeBytes = await archive(snapshot.videoUrl);
          }
          job.result = { state: 'ready', sizeBytes };
          delete job.videoUrl;
        } catch (error) {
          if (error instanceof VideoResultUnavailable) {
            providerRejected = true;
            providerUnavailableSince ??= Date.now();
          }
          const now = Date.now();
          const accessRetryExhausted = providerRejected && (
            !job.videoUrl || videoResultUrlHasExpired(job.videoUrl, now) ||
            (providerUnavailableSince !== undefined && now - providerUnavailableSince >= VIDEO_RESULT_ACCESS_RETRY_WINDOW_MS)
          );
          if (error instanceof VideoResultInvalid || accessRetryExhausted) {
            job.result = { state: 'unavailable' };
          } else {
            const knownSize = job.result?.state === 'pending' ? job.result.expectedBytes : expectedBytes;
            job.result = { state: 'pending', retryAt: now + resultRetryMs, expectedBytes: knownSize, providerUnavailableSince };
          }
        }
        await save(file, job);
      });
    } finally {
      resultTransfers.delete(lock);
    }
  }

  async function sweepVideoJobs() {
    const now = Date.now();
    const polls: Array<{ ownerHash: string; id: string; due: number }> = [];
    const archives: typeof polls = [];
    const owners = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const owner of owners) {
      if (!owner.isDirectory() || !/^[a-f0-9]{64}$/.test(owner.name)) continue;
      const files = await readdir(join(directory, owner.name), { withFileTypes: true });
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue;
        const id = file.name.slice(0, -5);
        if (!uuid.test(id) || resultTransfers.has(jobLock(owner.name, id))) continue;
        const job = await load<Job>(jobFile(owner.name, id), directory).catch(() => null);
        if (!job || job.id !== id) continue;
        if (shouldRefresh(job, now)) {
          polls.push({ ownerHash: owner.name, id, due: job.lastPolledAt ?? Date.parse(job.createdAt) });
        } else if (job.status === 'succeeded' && job.result?.state === 'pending' && job.result.retryAt <= now) {
          archives.push({ ownerHash: owner.name, id, due: job.result.retryAt || Date.parse(job.createdAt) });
        }
      }
    }
    archives.sort((a, b) => a.due - b.due);
    for (const item of archives.slice(0, Math.max(0, 2 - resultTransfers.size))) {
      void archiveJob(item.ownerHash, item.id).catch(() => {
        console.error('[video-tools] Could not persist result archive', { jobId: item.id });
      });
    }
    polls.sort((a, b) => a.due - b.due);
    await Promise.all(polls.slice(0, 4).map(async item => {
      try { await refreshJob(item.ownerHash, item.id); }
      catch {
        const lock = jobLock(item.ownerHash, item.id);
        await serialized(lock, async () => {
          const job = await readJob(item.ownerHash, item.id);
          if (job.status !== 'pending' && job.status !== 'running') return;
          job.lastPolledAt = Date.now();
          await save(jobFile(item.ownerHash, item.id), job);
        });
      }
    }));
  }

  // The API compose files run one writer per environment with a separate durable job mount.
  // Share its job locks with HTTP reads, including when the browser closes.
  if (options.resultWorkerIntervalMs) {
    let sweeping = false;
    const timer = setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      void sweepVideoJobs().catch(() => {
        console.error('[video-tools] Could not scan durable video jobs');
      }).finally(() => { sweeping = false; });
    }, options.resultWorkerIntervalMs);
    timer.unref();
    if (options.resultWorkerSignal?.aborted) clearInterval(timer);
    else options.resultWorkerSignal?.addEventListener('abort', () => clearInterval(timer), { once: true });
  }

  async function getJob(req: StaffRequest) {
    if (!uuid.test(req.params.id)) return fail(404, '任务不存在或无权访问');
    await locks.get(`submit:${req.videoStaffId}`);
    return refreshJob(hash(req.videoStaffId!), req.params.id);
  }

  async function resultResponse(req: StaffRequest, job: Job, range?: string) {
    if (job.result?.state === 'unavailable') return fail(410, RESULT_UNAVAILABLE);
    if (job.result?.state !== 'ready') return fail(409, job.status === 'succeeded'
      ? '视频已生成，成片正在保存，请稍后下载'
      : '视频尚未生成成功，暂时无法下载');
    const key = videoResultKey(hash(req.videoStaffId!), job.id);
    const url = await (await getStorage()).getSignedUrl(key, 600);
    return resultFetch(url, {
      redirect: 'error', signal: AbortSignal.timeout(600000),
      ...(range ? { headers: { Range: range } } : {}),
    });
  }

  router.get('/jobs/:id', wrap(async (req, res) => res.json(view(await getJob(req)))));
  function serveResult(attachment: boolean) {
    return wrap(async (req, res) => {
      const job = await getJob(req);
      const range = req.get('Range');
      if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return fail(416, '视频读取范围无效');
      const upstream = await resultResponse(req, job, range);
      if (upstream.status === 416) {
        const contentRange = upstream.headers.get('Content-Range');
        if (contentRange) res.setHeader('Content-Range', contentRange);
        await upstream.body?.cancel().catch(() => undefined);
        return fail(416, '视频读取范围无效');
      }
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel().catch(() => undefined);
        return fail(502, '成片暂时无法读取，请稍后重试');
      }
      res.status(upstream.status === 206 ? 206 : 200);
      for (const header of ['Content-Length', 'Content-Range', 'Accept-Ranges']) {
        const value = upstream.headers.get(header);
        if (value) res.setHeader(header, value);
      }
      res.setHeader('Content-Type', 'video/mp4');
      if (attachment) res.setHeader('Content-Disposition', `attachment; filename="${job.kind}-${job.id}.mp4"`);
      res.setHeader('Cache-Control', 'private, no-store');
      await pipeline(videoResponseChunks(upstream.body), res);
    });
  }
  router.get('/jobs/:id/preview', serveResult(false));
  router.get('/jobs/:id/download', serveResult(true));
  // Business workflow uses the same authenticated staff ownership and durable assets as Wan jobs.
  router.use('/projects', createVideoProjectsRouter({
    directory,
    asset: async (req, id) => {
      if (!uuid.test(id)) return fail(404, '素材不存在或无权访问');
      const asset = await load<Asset>(assetPath(req, id), directory);
      if (!asset) return fail(404, '素材不存在或无权访问');
      const suffix = extname(asset.name).toLowerCase();
      asset.url = await (await getStorage()).getSignedUrl(`video-tools/${hash(req.videoStaffId!)}/${asset.id}${suffix}`, 86400);
      return asset;
    },
    store: async (req, file, name, metadata) => {
      const id = randomUUID(), objectStorage = await getStorage();
      const key = `video-tools/${hash(req.videoStaffId!)}/${id}.mp4`;
      await objectStorage.putObject({ key, filePath: file, contentType: 'video/mp4' });
      const asset: Asset = { id, name, kind: 'video', ...metadata, url: await objectStorage.getSignedUrl(key, 86400), createdAt: new Date().toISOString() };
      await save(assetPath(req, id), asset);
      return asset;
    },
    job: async (req, id) => { if (!uuid.test(id)) return fail(404, '任务不存在或无权访问'); const job=await refreshJob(hash(req.videoStaffId!),id);return {...view(job),clientRequestId:job.clientRequestId}; },
    findJob: async (req, clientRequestId) => {
      await locks.get(`submit:${req.videoStaffId}`);
      const existing = (await jobs(req)).find(job => job.clientRequestId === clientRequestId);
      if(!existing)return undefined;const job=await refreshJob(hash(req.videoStaffId!),existing.id);return {...view(job),clientRequestId:job.clientRequestId};
    },
    downloadResult: async (req, id) => {
      if (!uuid.test(id)) return fail(404, '任务不存在或无权访问');
      return resultResponse(req, await readJob(hash(req.videoStaffId!), id));
    },
    download: async url => {
      const source = new URL(url);
      if (source.protocol !== 'https:' || source.username || source.password || source.port || !/^[a-z0-9-]+\.cos\.[a-z0-9-]+\.myqcloud\.com$/.test(source.hostname)) return fail(503, '素材存储地址配置无效，请联系管理员');
      return fetch(source.href, { redirect: 'error', signal: AbortSignal.timeout(120000) });
    },
  }));

  router.use((err: Error & { status?: number; code?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : err.status ?? 500;
    const message = err.code === 'LIMIT_FILE_SIZE' ? '上传文件不能超过 100 MB' : status < 500 || err instanceof AliVideoProviderError ? err.message : '视频服务暂时不可用，请稍后重试';
    res.status(status).json({ error: message });
  });
  return router;
}
