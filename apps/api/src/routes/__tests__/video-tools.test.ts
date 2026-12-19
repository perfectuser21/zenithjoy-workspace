import express from 'express';
import request from 'supertest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVideoToolsRouter } from '../video-tools';
import { InMemoryMaterialStorage } from '../../services/material-storage';

vi.mock('../../auth', () => ({ auth: { api: { getSession: async ({headers}: {headers: Headers}) => {
  const id = headers.get('cookie')?.match(/user=([^;]+)/)?.[1];
  return id ? {user:{id,email:`${id}@example.com`}} : null;
} } } }));

const completedVideo = Uint8Array.from(Buffer.concat([
  Buffer.from([0,0,0,20]), Buffer.from('ftypisom'), Buffer.alloc(4), Buffer.from('isomcompleted-video'),
]));

describe('video tools API smoke: staff upload, submit, resume and download', () => {
  let directory: string;
  let state: 'pending' | 'succeeded' | 'failed';
  let submissions: number;
  const downloadResult=vi.fn<(url:string)=>Promise<Response>>(async()=>new Response(completedVideo));
  let storage: InMemoryMaterialStorage;
  let worker: AbortController;
  const makeApp = (resultWorkerIntervalMs?: number, configuredStorage = true) => {
    const provider = {
      getConfiguration: () => ({wan:{configured:true,missing:[]},upscale:{configured:true,missing:[]}}),
      submitWan: async () => { submissions++; return {taskId:`task-${submissions}`}; },
      submitUpscale: async () => { submissions++; return {taskId:`upscale-${submissions}`}; },
      fetchTask: async () => ({status:state,...(state==='succeeded'?{videoUrl:'https://media.example.com/result.mp4'}:{}),...(state==='failed'?{error:'生成失败，请检查素材'}:{})}),
      downloadResult,
    };
    const app = express();
    app.use(express.json());
    app.use('/api/video-tools', createVideoToolsRouter({provider: provider as never,directory,storage:configuredStorage ? storage : undefined,resultWorkerIntervalMs,resultWorkerSignal:worker.signal,resultRetryMs:20,
      resultFetch: async input => {
        const stored = storage.read(new URL(input.toString()).hostname + new URL(input.toString()).pathname);
        return stored ? new Response(Uint8Array.from(stored)) : new Response(null,{status:404});
      } }));
    return app;
  };
  beforeEach(async()=>{
    directory=await mkdtemp(join(tmpdir(),'video-tools-test-'));
    state='pending';submissions=0;
    storage=new InMemoryMaterialStorage();
    worker=new AbortController();
    downloadResult.mockReset();downloadResult.mockImplementation(async()=>new Response(completedVideo));
    vi.stubEnv('STAFF_EMAILS','alice@example.com,bob@example.com');
  });
  afterEach(async()=>{worker.abort();vi.unstubAllEnvs();await rm(directory,{recursive:true,force:true});});

  it('rejects anonymous users and forged staff identity headers before creating paid tasks',async()=>{
    const app=makeApp();
    expect((await request(app).post('/api/video-tools/jobs').set('X-User-Email','alice@example.com').send({kind:'wan',prompt:'海边日落'})).status).toBe(401);
    expect((await request(app).post('/api/video-tools/jobs').set('Cookie','user=outsider').send({kind:'wan',prompt:'海边日落'})).status).toBe(403);
    expect(submissions).toBe(0);
  });
  it('does not submit paid work if private result storage is unconfigured',async()=>{
    vi.stubEnv('COS_BUCKET','');
    const response=await request(makeApp(undefined,false)).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'wan',prompt:'海边日落'});
    expect(response.status).toBe(503);
    expect(response.body.error).toContain('成片存储');
    expect(submissions).toBe(0);
  });
  it('archives an upscale while the browser is closed and serves it after provider expiry only to its owner',async()=>{
    const archiveStored = storage.putObject.bind(storage);
    let releaseArchive = () => {};
    const archiveCanFinish = new Promise<void>(resolve => { releaseArchive = resolve; });
    vi.spyOn(storage, 'putObject').mockImplementationOnce(async input => {
      await archiveStored(input);
      await archiveCanFinish;
    });
    const app=makeApp(20);
    const created=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'upscale',videoUrl:'https://source.example.com/video.mp4'});
    const route=`/api/video-tools/jobs/${created.body.id}`;
    try {
      expect((await request(app).get(`${route}/download`).set('Cookie','user=bob')).status).toBe(404);
      expect(downloadResult).not.toHaveBeenCalled();
      state='succeeded';
      await vi.waitFor(()=>expect(storage.size()).toBe(1));
      expect((await request(makeApp()).get(`${route}/download`).set('Cookie','user=alice')).status).toBe(409);
    } finally {
      releaseArchive();
    }
    const owner = createHash('sha256').update('alice').digest('hex');
    const jobFile = join(directory, owner, `${created.body.id}.json`);
    await vi.waitFor(async () => {
      const saved = JSON.parse(await readFile(jobFile, 'utf8'));
      expect(saved.result?.state).toBe('ready');
    });
    downloadResult.mockResolvedValue(new Response(null,{status:403}));
    const restarted=makeApp();
    const result=await request(restarted).get(`${route}/download?download=1`).set('Cookie','user=alice');
    expect(result.status).toBe(200);
    expect(result.headers['content-disposition']).toContain('attachment');
    expect(Buffer.from(result.body)).toEqual(Buffer.from(completedVideo));
    expect((await request(restarted).get(`${route}/preview`)).status).toBe(401);
    expect((await request(restarted).get(`${route}/preview`).set('Cookie','user=bob')).status).toBe(404);
    expect((await request(restarted).get(route).set('Cookie','user=alice')).body.videoUrl).toBe(`${route}/preview`);
    expect(downloadResult).toHaveBeenCalledExactlyOnceWith('https://media.example.com/result.mp4');
    expect(submissions).toBe(1);
  });
  it('keeps a completed job in saving until verified storage is available and retries the archive without charging again',async()=>{
    const app=makeApp(20);
    vi.spyOn(storage,'putObject').mockRejectedValueOnce(new Error('temporarily offline'));
    const created=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'upscale',videoUrl:'https://source.example.com/video.mp4'});
    const route=`/api/video-tools/jobs/${created.body.id}`;
    state='succeeded';
    const saving=await request(app).get(route).set('Cookie','user=alice');
    expect(saving.body).toMatchObject({status:'running',resultStatus:'saving'});
    expect(saving.body.videoUrl).toBeUndefined();
    await vi.waitFor(async()=>expect((await request(app).get(route).set('Cookie','user=alice')).body.status).toBe('succeeded'));
    expect(submissions).toBe(1);
    expect(storage.putObject).toHaveBeenCalledTimes(2);
    expect(storage.putObject).toHaveBeenLastCalledWith(expect.objectContaining({acl:'private'}));
    expect(storage.size()).toBe(1);
  });

  it('retries a transient access rejection when the provider returns the same result URL',async()=>{
    const app=makeApp(20);
    downloadResult.mockResolvedValueOnce(new Response(null,{status:403}));
    const created=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'upscale',videoUrl:'https://source.example.com/video.mp4'});
    const route=`/api/video-tools/jobs/${created.body.id}`;
    state='succeeded';
    await vi.waitFor(async()=>expect((await request(app).get(route).set('Cookie','user=alice')).body.status).toBe('succeeded'));
    expect(downloadResult).toHaveBeenCalledTimes(2);
    expect(submissions).toBe(1);
    expect(storage.size()).toBe(1);
  });

  it('reports an unavailable result when repeated access denials outlast the retry window',async()=>{
    const app=makeApp(20);
    downloadResult.mockImplementation(async()=>new Response(null,{status:403}));
    const created=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'upscale',videoUrl:'https://source.example.com/video.mp4'});
    const route=`/api/video-tools/jobs/${created.body.id}`;
    const owner=createHash('sha256').update('alice').digest('hex');
    const jobFile=join(directory,owner,`${created.body.id}.json`);
    state='succeeded';
    await vi.waitFor(async()=>{
      const job=JSON.parse(await readFile(jobFile,'utf8'));
      expect(job.result?.providerUnavailableSince).toEqual(expect.any(Number));
    });
    const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+5*60*1000+1000);
    try {
      await vi.waitFor(async()=>{
        const status=await request(app).get(route).set('Cookie','user=alice');
        expect(status.body).toMatchObject({status:'failed',resultStatus:'unavailable'});
      });
      expect((await request(app).get(`${route}/download`).set('Cookie','user=alice')).status).toBe(410);
    } finally {
      clock.mockRestore();
    }
    expect(submissions).toBe(1);
    expect(storage.size()).toBe(0);
  });

  it('adopts a verified upload after a restart without fetching the expired result again',async()=>{
    const app=makeApp(20);
    let verificationLost=false;
    const originalHead=storage.headObject.bind(storage);
    vi.spyOn(storage,'headObject').mockImplementation(async key=>{
      const head=await originalHead(key);
      if (head && !verificationLost) { verificationLost=true;throw new Error('response lost after upload'); }
      return head;
    });
    const created=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'wan',prompt:'海边日落'});
    const route=`/api/video-tools/jobs/${created.body.id}`;
    state='succeeded';
    await vi.waitFor(()=>expect(verificationLost).toBe(true));
    worker.abort();
    worker=new AbortController();
    downloadResult.mockResolvedValue(new Response(null,{status:403}));
    const restarted=makeApp(20);
    await vi.waitFor(async()=>expect((await request(restarted).get(route).set('Cookie','user=alice')).body.status).toBe('succeeded'));
    expect(downloadResult).toHaveBeenCalledTimes(1);
    expect(submissions).toBe(1);
  });

  it('submits once and recovers the same task after a server restart without resubmitting',async()=>{
    const body={kind:'wan',prompt:'海边日落',resolution:'480P',duration:2,clientRequestId:'one-click'};
    const app=makeApp();
    const created=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send(body);
    expect(created.status).toBe(202);
    expect(created.body).toMatchObject({kind:'wan',status:'pending'});
    const again=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send(body);
    expect(again.body.id).toBe(created.body.id);
    expect(submissions).toBe(1);
    state='succeeded';
    const restarted=makeApp(20);
    const resumed=await request(restarted).get('/api/video-tools/jobs').set('Cookie','user=alice');
    expect(resumed.body.jobs.map((j:{id:string})=>j.id)).toContain(created.body.id);
    await vi.waitFor(()=>expect(storage.size()).toBe(1));
    const result=await request(makeApp()).get(`/api/video-tools/jobs/${created.body.id}`).set('Cookie','user=alice');
    expect(result.body).toMatchObject({status:'succeeded',videoUrl:`/api/video-tools/jobs/${created.body.id}/preview`});
  });
  it('serializes simultaneous duplicate submissions to avoid charging twice',async()=>{
    const app=makeApp();
    const body={kind:'wan',prompt:'海边日落',clientRequestId:'parallel-click'};
    const responses=await Promise.all([1,2].map(()=>request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send(body)));
    expect(responses.map(r=>r.status)).toEqual([202,202]);
    expect(responses[0].body.id).toBe(responses[1].body.id);
    expect(submissions).toBe(1);
  });
  it('refreshes completed provider tasks before deciding whether the active task limit is full',async()=>{
    const app=makeApp();
    for(const prompt of ['first','second']) expect((await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'wan',prompt})).status).toBe(202);
    const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+20000);
    state='succeeded';
    try { expect((await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'wan',prompt:'third'})).status).toBe(202); }
    finally {clock.mockRestore();}
    expect(submissions).toBe(3);
  });
  it('does not expose another staff member’s tasks',async()=>{
    const app=makeApp();
    const created=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'wan',prompt:'海边日落'});
    expect((await request(app).get(`/api/video-tools/jobs/${created.body.id}`).set('Cookie','user=bob')).status).toBe(404);
    expect((await request(app).get('/api/video-tools/jobs').set('Cookie','user=bob')).body.jobs).toEqual([]);
  });
  it('returns real failures without presenting an input video as a successful result',async()=>{
    const app=makeApp();
    const created=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').send({kind:'upscale',videoUrl:'https://media.example.com/source.mp4'});
    expect(created.status).toBe(202);
    state='failed';
    const result=await request(app).get(`/api/video-tools/jobs/${created.body.id}`).set('Cookie','user=alice');
    expect(result.body.status).toBe('failed');
    expect(result.body.error).toContain('失败');
    expect(result.body.videoUrl).toBeUndefined();
    expect((await request(app).get(`/api/video-tools/jobs/${created.body.id}/download`).set('Cookie','user=alice')).status).toBe(409);
  });
  it.each([{kind:'wan',prompt:''},{kind:'wan',prompt:'test',duration:31},{kind:'upscale',videoUrl:'http://127.0.0.1/video.mp4'},{kind:'upscale',videoUrl:'file:///etc/passwd'}])('rejects invalid input before submitting ($kind)',async body=>{
    expect((await request(makeApp()).post('/api/video-tools/jobs').set('Cookie','user=alice').send(body)).status).toBe(400);
    expect(submissions).toBe(0);
  });
  it('rejects cross-origin paid submissions and oversized or unsupported uploads',async()=>{
    const app=makeApp();
    const attack=await request(app).post('/api/video-tools/jobs').set('Cookie','user=alice').set('Origin','https://untrusted.example').send({kind:'wan',prompt:'海边日落'});
    expect(attack.status).toBe(403);
    const upload=await request(app).post('/api/video-tools/uploads').set('Cookie','user=alice').attach('file',Buffer.from('hello'),'program.exe');
    expect(upload.status).toBe(400);
    expect(submissions).toBe(0);
  });
});
