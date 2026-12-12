import {cpSync,writeFileSync} from 'node:fs';
import {join,relative} from 'node:path';

export function copyPreflightInventory(sourceUrl,root){
 const sourceRoot=sourceUrl,asrOnly=new Set(['commander/skills','leadgen-authorization-intent.mjs','activity-upstream-source.mjs','leadgen-foundation','asr-protocol.mjs','asr-private-cos.mjs','asr-cos-http.mjs','asr-cos-dependencies.mjs','asr-cos-sdk-lock.json','qualification-artifacts.mjs','qualification-artifacts.py','qualification-agent-candidate.mjs','qualification-agent-decision.mjs','qualification-agent-overlay.mjs','leadgen-agent-score.js','profile-card-link.py','profile-card-link.sh','profile-card-link-evidence.js','commander/.admission.lock','activity-103-tool-host.py','activity-103-checker-repair.mjs','standalone-scoring-tools.mjs','standalone-collection-tools.mjs','standalone-comment-observer.mjs','workflow-101-manifest-budget.mjs','activity-host-pg.mjs','activity-host-tools.py','activity-host-104.mjs','activity-104-context.mjs','activity-104-runtime.mjs','activity-104-transport.py','activity-104-state.mjs','activity-104-state-wiring.mjs','recording-progress.py','activity-native-facts.mjs','activity-native-identity.py','activity-tool-result.py','device-epoch-fence-yuesheng-execution.mjs','device-epoch-fence-yuesheng-host-reads.mjs','device-epoch-fence-yuesheng-issuer.mjs','device-epoch-fence-yuesheng-local-lock.mjs','device-epoch-fence-yuesheng-migration.mjs','device-epoch-fence-yuesheng-plan.mjs','device-epoch-fence-yuesheng-readback.mjs','yuesheng-adb-daemon-binding.py']);
 cpSync(sourceRoot,root,{recursive:true,filter:p=>!asrOnly.has(relative(sourceRoot.pathname,p))&&!p.split('/').some(x=>['__tests__','node_modules','__pycache__','_dependencies'].includes(x))});
}
export function addSyntheticReview(root){
 const reviewPath='config/native-phone-reviews/fixture-public-code.md';writeFileSync(join(root,reviewPath),'SYNTHETIC ROM FOR LOOPBACK TEST ONLY');
}
