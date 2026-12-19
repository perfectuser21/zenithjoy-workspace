import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import express from 'express';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import request from 'supertest';
// Only session lookup is an isolated identity boundary. Router, service and SQL are real.
const session = vi.hoisted(() => ({ activeOrg: null as string | null }));
vi.mock('../../../src/auth',()=>({auth:{api:{getSession:async({headers}:{headers:Headers})=>
 headers.get('cookie')==='session=member' ? {user:{id:'member'},session} : null}}}));
import pool from '../../../src/db/connection';
import pipeline from '../../../src/routes/ai-video-pipeline';
import aiVideo from '../../../src/routes/ai-video';
import { AiVideoPipelineService } from '../../../src/services/ai-video-pipeline.service';
const app=express();app.use(express.json());app.use('/api/ai-video/jobs',pipeline);app.use('/api/ai-video-pipeline',pipeline);app.use('/api/ai-video',aiVideo);
app.use((err:any,_req:any,res:any,_next:any)=>res.status(500).json({error:err.message}));
const ids:Record<string,string>={};
beforeAll(async()=>{
 if(!process.env.DATABASE_HOST?.startsWith('/tmp/zj-media-'))throw new Error('requires disposable media PostgreSQL harness');
 await pool.query(`CREATE SCHEMA IF NOT EXISTS zenithjoy;
 CREATE TABLE IF NOT EXISTS zenithjoy.licenses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),license_key text,status text);
 ALTER TABLE zenithjoy.licenses ADD COLUMN IF NOT EXISTS tenant_id uuid;
 ALTER TABLE zenithjoy.licenses ADD COLUMN IF NOT EXISTS expires_at timestamptz;
 CREATE TABLE zenithjoy.ai_video_generations(id varchar(255) PRIMARY KEY);
 CREATE TABLE zenithjoy.ai_video_pipeline_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),status text DEFAULT 'pending',progress int DEFAULT 0,src_video text,src_logo text,topic text,template_id text,license_id uuid,original_script text,target_aspect text,detected_aspect text,step15_orientation text,step15_confidence float,step15_reasoning text,result_url text,output_dir text,error_msg text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());`);
 for(const who of ['a','b'])ids[who]=(await pool.query("INSERT INTO zenithjoy.licenses(license_key,status,tenant_id,expires_at) VALUES($1,'active',gen_random_uuid(),now()+interval '1 day') RETURNING id",[who])).rows[0].id;
});
afterAll(async()=>pool.end());
const create=async(key?:string)=>{
 const r=request(app).post('/api/ai-video/jobs').send({local_path:'/tmp/input.mp4',original_script:'原文',target_aspect:'9:16'});
 if(key)r.set('Authorization',`Bearer ${key}`);
 const result=await r;expect(result.status).toBe(201);return result.body.job.id as string;
};
describe('real HTTP + PostgreSQL pipeline lifecycle and isolation',()=>{
 it('拒绝跨组织读写、匿名读写和无效许可证创建，不能改变原任务',async()=>{
  const id=await create('a');
  const path='/api/ai-video-pipeline/'+id;
  expect((await request(app).get(path).set('Authorization','Bearer b')).status).toBe(404);
  expect((await request(app).get(path)).status).toBe(401);
  expect((await request(app).patch(path+'/progress').set('Authorization','Bearer b').send({progress:91})).status).toBe(404);
  expect((await request(app).put(path+'/complete').set('Authorization','Bearer b').send({output_dir:'bad'})).status).toBe(404);
  expect((await request(app).get(path+'/sse').set('Authorization','Bearer b').timeout(2000)).status).toBe(404);
  for(const action of ['analyze-transcript','design','compose-html','bgm','compose-template','detect-frame-orientation','transcribe']){
   expect((await request(app).post(path+'/'+action).set('Authorization','Bearer b').send({})).status).toBe(404);
  }
  expect((await request(app).post('/api/ai-video-pipeline').set('Authorization','Bearer invalid').send({local_path:'bad'})).status).toBe(401);
  expect((await pool.query('SELECT status, progress,output_dir FROM zenithjoy.ai_video_pipeline_jobs WHERE id=$1',[id])).rows[0]).toEqual({status:'pending',progress:0,output_dir:null});
  expect((await pool.query("SELECT * FROM zenithjoy.ai_video_pipeline_jobs WHERE src_video='bad'")).rows).toHaveLength(0);
 });
 it('真实成员关系限定创建和读取，切换后旧 SSE 不再接收完成事件',async()=>{
  await pool.query(`CREATE TABLE zenithjoy.tenant_members(feishu_user_id text, tenant_id uuid, role text);
   INSERT INTO zenithjoy.tenant_members SELECT 'member',tenant_id,'member' FROM zenithjoy.licenses WHERE license_key IN ('a','b')`);
  const orgs=Object.fromEntries((await pool.query("SELECT license_key,tenant_id FROM zenithjoy.licenses")).rows.map(row=>[row.license_key,row.tenant_id]));
  const createFromSession=()=>request(app).post('/api/ai-video/jobs').set('Cookie','session=member').send({local_path:'owned',tenant_id:orgs.b});
  expect((await createFromSession()).status).toBe(409);
  session.activeOrg=orgs.a;
  expect((await createFromSession().set('Authorization','Bearer b')).status).toBe(403);
  const result=await createFromSession();
  expect(result.status).toBe(201);
  const id=result.body.job.id;
  expect((await pool.query('SELECT license_id FROM zenithjoy.ai_video_pipeline_jobs WHERE id=$1',[id])).rows[0].license_id).toBe(ids.a);
  const server=createServer(app);
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  try{
   const response=await fetch(`http://127.0.0.1:${(server.address()as any).port}/api/ai-video/jobs/${id}/sse`,{headers:{Cookie:'session=member'},signal:AbortSignal.timeout(5000)});
   expect(response.status).toBe(200);
   const events=response.text();
   session.activeOrg=orgs.b;
   expect((await request(app).get('/api/ai-video/jobs/'+id).set('Cookie','session=member')).status).toBe(404);
   expect((await request(app).put('/api/ai-video/jobs/'+id+'/complete').set('Authorization','Bearer a').send({output_dir:'private'})).status).toBe(200);
   const output=await events;
   expect(output).toContain('pending');
   expect(output).not.toContain('private');
   expect(output).not.toContain('completed');
  }finally{session.activeOrg=null;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
 });
 it('吊销、失效、无组织凭据不可创建或读取',async()=>{
  const id=await create('a');
  for(const clause of ["status='revoked'","expires_at=now()-interval '1 hour'","tenant_id=null"]){
   await pool.query(`UPDATE zenithjoy.licenses SET ${clause} WHERE license_key='a'`);
   expect((await request(app).get('/api/ai-video/jobs/'+id).set('Authorization','Bearer a')).status).toBe(401);
   expect((await request(app).post('/api/ai-video/jobs').set('Authorization','Bearer a').send({local_path:'bad'})).status).toBe(401);
   await pool.query("UPDATE zenithjoy.licenses SET status='active',expires_at=now()+interval '1 day',tenant_id=coalesce(tenant_id,gen_random_uuid()) WHERE license_key='a'");
  }
 });
 it('round trips the current .job envelope and fields through SQL and HTTP',async()=>{
  const id=await create('a');const result=await request(app).get(`/api/ai-video/jobs/${id}`).set('Authorization','Bearer a');
  expect(result.status).toBe(200);expect(result.body).toMatchObject({id,original_script:'原文',target_aspect:'9:16',detected_aspect:null,license_id:ids.a});
  expect(result.body).not.toHaveProperty('raw_script');expect(result.body).not.toHaveProperty('originalScript');
 });
 it.each(['current','flat-envelope','false-completion'])('executes the real local smoke against disposable HTTP/SQL and rejects %s response drift',async(mode)=>{
  const boundary=express();boundary.use(express.json());
  if(mode==='flat-envelope')boundary.use((req,res,next)=>{if(req.method==='POST'&&req.path==='/api/ai-video-pipeline'){const json=res.json.bind(res);res.json=((body:any)=>json(body.job??body))as any;}next();});
  if(mode==='false-completion')boundary.put('/api/ai-video-pipeline/:id/complete',(_req,res)=>res.json({status:'pending',progress:0}));
  boundary.use(app);const server=createServer(boundary);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const existing=(await pool.query("SELECT id FROM zenithjoy.ai_video_pipeline_jobs WHERE topic='isolated CI contract'")).rows.map((row:any)=>row.id);
  try{
   const env={...process.env,BASE_URL:`http://127.0.0.1:${(server.address()as any).port}`,SMOKE_SCRATCH_API:'1',LICENSE:'a'};
   const run=promisify(execFile)('bash',[fileURLToPath(new URL('../../../../../.github/workflows/scripts/smoke/ai-video-pipeline-local-smoke.sh',import.meta.url))],{env,timeout:12000});
   if(mode==='current'){
    expect((await run).stdout).toContain('PASS: disposable local pipeline');
    const rows=(await pool.query("SELECT * FROM zenithjoy.ai_video_pipeline_jobs WHERE topic='isolated CI contract' AND NOT(id=ANY($1::uuid[]))",[existing])).rows;
    expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({status:'completed',progress:100,license_id:ids.a,original_script:'CI source script',target_aspect:'9:16',output_dir:'/tmp/ci-pipeline-output'});
   }else await expect(run).rejects.toMatchObject({code:1});
  }finally{
   await pool.query("DELETE FROM zenithjoy.ai_video_pipeline_jobs WHERE topic='isolated CI contract' AND NOT(id=ANY($1::uuid[]))",[existing]);
   server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
  }
 });
 it('returns exact separate pending sets for two licenses and anonymous compatibility',async()=>{
  await pool.query('TRUNCATE zenithjoy.ai_video_pipeline_jobs');
  const a=await create('a'),b=await create('b'),anonymous=(await new AiVideoPipelineService().createJob({srcVideo:'old',srcLogo:null,topic:null})).id;
  expect((await new AiVideoPipelineService().listPending(null)).map(j=>j.id)).toEqual([anonymous]);
  expect((await request(app).get('/api/ai-video/jobs?status=pending')).status).toBe(401);
  for(const [key,expected]of [['a',a],['b',b]]){
   const r=request(app).get('/api/ai-video/jobs?status=pending');if(key)r.set('Authorization',`Bearer ${key}`);
   const result=await r;expect(result.status).toBe(200);expect(result.body.data.map((j:any)=>j.id)).toEqual([expected]);
  }
 });
 it('never lets invalid credentials fall through to unlicensed pending jobs',async()=>{
  const r=await request(app).get('/api/ai-video/jobs?status=pending').set('Authorization','Bearer invalid');expect(r.status).toBe(401);
 });
 it('returns only the calling license stale jobs, excludes fresh/other-license jobs',async()=>{
  await pool.query('TRUNCATE zenithjoy.ai_video_pipeline_jobs');
  const a=await create('a'),b=await create('b'),fresh=await create('a'),anonymous=(await new AiVideoPipelineService().createJob({srcVideo:'old',srcLogo:null,topic:null})).id;
  await pool.query("UPDATE zenithjoy.ai_video_pipeline_jobs SET status='processing',updated_at=now()-interval '10 minutes' WHERE id=ANY($1::uuid[])",[[a,b,anonymous]]);
  await pool.query("UPDATE zenithjoy.ai_video_pipeline_jobs SET status='processing' WHERE id=$1",[fresh]);
  expect((await new AiVideoPipelineService().listStale(5,null)).map(j=>j.id)).toEqual([anonymous]);
  expect((await request(app).get('/api/ai-video/jobs?status=processing&stale_minutes=5')).status).toBe(401);
  for(const[key,expected]of [['a',a],['b',b]]){
   const r=request(app).get('/api/ai-video/jobs?status=processing&stale_minutes=5');if(key)r.set('Authorization',`Bearer ${key}`);
   const result=await r;expect(result.status).toBe(200);expect(result.body.data.map((j:any)=>j.id)).toEqual([expected]);
  }
  expect((await request(app).get('/api/ai-video/jobs?status=processing').set('Authorization','Bearer a')).body.data).toEqual([]);
 });
 it('persists progress, aspect and terminal completion',async()=>{
  const id=await create('a');
  expect((await request(app).patch(`/api/ai-video/jobs/${id}/progress`).set('Authorization','Bearer a').send({progress:25,status:'processing',detected_aspect:'16:9'})).status).toBe(200);
  expect((await request(app).put(`/api/ai-video/jobs/${id}/complete`).set('Authorization','Bearer a').send({output_dir:'/tmp/output'})).body).toMatchObject({status:'completed',progress:100,detected_aspect:'16:9',output_dir:'/tmp/output'});
  expect((await pool.query('SELECT status FROM zenithjoy.ai_video_pipeline_jobs WHERE id=$1',[id])).rows[0].status).toBe('completed');
 });
 it('persists orientation fields with the current service and actual PostgreSQL types',async()=>{
  const id=await create('a');await new AiVideoPipelineService().updateStatus(id,{licenseId:ids.a,step15Orientation:'cw90',step15Confidence:0.87,step15Reasoning:'sideways face'});
  expect((await request(app).get(`/api/ai-video/jobs/${id}`).set('Authorization','Bearer a')).body).toMatchObject({step15_orientation:'cw90',step15_confidence:0.87,step15_reasoning:'sideways face'});
 });
 it('streams the persisted local output directory on actual completion',async()=>{
  const id=await create('a');const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  try{
   const response=await fetch(`http://127.0.0.1:${(server.address()as any).port}/api/ai-video/jobs/${id}/sse`,{headers:{Authorization:"Bearer a"}});expect(response.status).toBe(200);
   const events=response.text();await request(app).put(`/api/ai-video/jobs/${id}/complete`).set('Authorization','Bearer a').send({output_dir:'/tmp/real-local-output'});
   const lines=(await events).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));
   expect(lines.at(-1)).toMatchObject({status:'completed',output_dir:'/tmp/real-local-output'});
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
 });
 it('SSE rejects malformed pipeline UUID, returns unknown IDs as exact 404, and forwards DB failures',async()=>{
  expect((await request(app).get('/api/ai-video/jobs/not-a-uuid/sse').set('Authorization','Bearer a').timeout(2000)).status).toBe(400);
  expect((await request(app).get('/api/ai-video/jobs/00000000-0000-4000-8000-000000000000/sse').set('Authorization','Bearer a')).status).toBe(404);
  expect((await request(app).get('/api/ai-video/task/job-local-unknown/sse')).status).toBe(404);
  const query=vi.spyOn(pool,'query').mockRejectedValueOnce(new Error('isolated database failure'));
  expect((await request(app).get('/api/ai-video/jobs/00000000-0000-4000-8000-000000000000/sse').set('Authorization','Bearer a').timeout(2000)).status).toBe(500);query.mockRestore();
  const query2=vi.spyOn(pool,'query').mockRejectedValueOnce(new Error('isolated database failure'));
  expect((await request(app).get('/api/ai-video/task/job-local-unknown/sse').timeout(2000)).status).toBe(500);query2.mockRestore();
 });
 it('does not invent a successful task if PostgreSQL refuses the insert',async()=>{
  const query=vi.spyOn(pool,'query').mockRejectedValueOnce(Object.assign(new Error('connection refused'),{code:'ECONNREFUSED'}));
  await expect(new AiVideoPipelineService().createJob({srcVideo:'/tmp/input.mp4',srcLogo:null,topic:null})).rejects.toMatchObject({code:'ECONNREFUSED'});query.mockRestore();
 });
});
