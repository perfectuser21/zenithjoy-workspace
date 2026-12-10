import {openWorkflowResources as openRegisteredResources} from './workflow-resources.mjs';

export function openWorkflowResources(args, dependencies) {
  return openRegisteredResources({...args, activityChecks:false}, dependencies);
}
