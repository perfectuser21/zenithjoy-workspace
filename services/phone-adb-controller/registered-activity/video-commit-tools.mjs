import {createDataProvider} from './data-provider.mjs';
import {invokeVideoEvidence,videoEvidenceKinds} from './video-evidence-tools.mjs';

export const invokeCapability=createDataProvider(videoEvidenceKinds,request=>invokeVideoEvidence(request));
