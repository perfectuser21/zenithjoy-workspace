// Test the frozen Workflow bytes even when the global installation is older.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {workflowSources} from '../../foundation-host-bindings.mjs';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
export const {read:readWorkflow}=workflowSources(root,file=>readFileSync(join(root,file)));
