import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {foundationFixture} from './helpers/leadgen-foundation-fixture.mjs';
import {canonical} from '../leadgen-foundation/context.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('准备材料超过宿主输出上限时仍交付同一原件，二次写入不许替换', async t => {
  const {publishActivityAgentDossier}=await import('../qualification-agent-decision.mjs');
  const f = await foundationFixture('102',{publishedSnapshot:true});
  t.after(f.close);
  const video='7711111111111111111';
  const directory=path.join(f.root,'qualification-receipts',video);
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const dossier={scope:{video_id:video},transcript:'精确引文'.repeat(8000)};
  const prepared={status:'prepared',dossier,dossier_sha256:digest(canonical(dossier)),journal:{path:'fixture'}};
  const receipt=publishActivityAgentDossier({checker_evidence_root:f.root},prepared);
  assert.ok(JSON.stringify(receipt).length < 12000);
  assert.equal(receipt.dossier,undefined);
  const saved=fs.readFileSync(receipt.dossier_ref.path);
  assert.equal(digest(saved),receipt.dossier_ref.sha256);
  assert.deepEqual(JSON.parse(saved),dossier);
  assert.deepEqual(publishActivityAgentDossier({checker_evidence_root:f.root},prepared),receipt);
  assert.throws(()=>publishActivityAgentDossier({checker_evidence_root:f.root},{...prepared,dossier:{...dossier,transcript:'改写'}}),
    /QUALIFICATION_AGENT_DOSSIER_CHANGED/);
});
