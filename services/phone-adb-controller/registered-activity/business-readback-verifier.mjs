// businessReadback 仅由受信宿主在撤权后通过私有 IPC 提供。
export function verifyWorkflowDelivery({ run, result, businessReadback: receipt }) {
  if (!run || typeof run.task_id !== 'string' || typeof run.run_id !== 'string' ||
      result?.status !== 'completed' || result.task_id !== run.task_id || result.run_id !== run.run_id ||
      receipt?.verified !== true || receipt.task_id !== run.task_id || receipt.run_id !== run.run_id ||
      Object.keys(receipt).length !== 4 || !Array.isArray(receipt.evidence) || receipt.evidence.length !== 1) {
    return { verified: false };
  }
  const [evidence] = receipt.evidence;
  if (!evidence || Object.keys(evidence).length !== 1 || typeof evidence.ref !== 'string' ||
      !/^business-readback:sha256:[0-9a-f]{64}$/.test(evidence.ref)) {
    return { verified: false };
  }
  return { verified: true, evidence: [{ ref: evidence.ref }] };
}
