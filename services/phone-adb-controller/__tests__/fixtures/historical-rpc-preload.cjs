const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const { service, legacy, queries, videoId } = JSON.parse(process.env.ZJ_TEST_HISTORY_FIXTURE);
const originalRead = fs.readFileSync;
fs.readFileSync = function (file, ...args) {
  const original = String(file);
  if (original.endsWith('/deployment-manifest.json')) {
    return JSON.stringify({source_commit:'a'.repeat(40)});
  }
  const snapshot = original.startsWith(service) && path.join(legacy, original.slice(service.length));
  return originalRead.call(this, snapshot && fs.existsSync(snapshot) ? snapshot : file, ...args);
};
Module.syncBuiltinESMExports();

const originalLoad = Module._load;
Module._load = function (id, parent, ...args) {
  if (id !== './leadgen-db-connect.js') return originalLoad.call(this, id, parent, ...args);
  return {getPool:()=>({
    end:async()=>{},
    query:async sql=>{
      fs.appendFileSync(queries, JSON.stringify(sql)+'\n');
      if (sql.includes('SELECT video_id,video_url,title')) {
        return {rows:[{video_id:videoId,video_url:'https://v.douyin.com/current/',url_bindings:1,title:'actual'}]};
      }
      if (sql.includes('source_video_url=$2')) return {rows:[]};
      if (sql.includes('source_video=$2')) {
        return {rows:[{id:'11111111-1111-4111-8111-111111111111',douyin_id:'person123',comment_body:'完整正文',source_video_url:'https://v.douyin.com/old/'}]};
      }
      throw Error('UNEXPECTED_SQL');
    },
  })};
};
