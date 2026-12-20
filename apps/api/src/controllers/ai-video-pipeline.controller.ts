import { Request, Response, NextFunction } from 'express';
import { AiVideoPipelineService } from '../services/ai-video-pipeline.service';
import { pipelineEvents } from '../services/ai-video-pipeline-events';

const svc = new AiVideoPipelineService();

export async function getJobRaw(id: string, licenseId: string) {
  return svc.getJob(id, licenseId);
}

export async function createJob(req: Request, res: Response, next: NextFunction) {
  try {
    const { local_path, topic, template_id, original_script, target_aspect } = req.body as {
      local_path?: string;
      topic?: string;
      template_id?: string;
      original_script?: string | null;
      target_aspect?: string | null;
    };
    if (!local_path) return res.status(400).json({ error: 'local_path required' });

    const licenseId = req.pipelineLicenseId;
    const job = await svc.createJob({
      srcVideo: local_path,
      srcLogo: null,
      topic: topic ?? null,
      templateId: template_id ?? null,
      licenseId,
      originalScript: original_script ?? null,
      targetAspect: target_aspect ?? null,
    });
    res.status(201).json({
      job: {
        id: job.id,
        status: job.status,
        original_script: job.original_script ?? null,
        target_aspect: job.target_aspect ?? null,
        detected_aspect: job.detected_aspect ?? null,
      },
    });
  } catch (err) { next(err); }
}

export async function getJob(req: Request, res: Response, next: NextFunction) {
  try {
    const job = await svc.getJob(req.params.id, req.pipelineLicenseId);
    if (!job) return res.status(404).json({ error: 'job not found' });
    res.json({
      ...job,
      detected_aspect: job.detected_aspect ?? null,
    });
  } catch (err) { next(err); }
}

export async function listJobs(req: Request, res: Response, next: NextFunction) {
  try {
    const licenseId = req.pipelineLicenseId;
    const status = req.query.status as string | undefined;
    if (status === 'pending') {
      // non-null licenseId = authenticated agent — strict isolation: only that license's jobs
      const jobs = await svc.listPending(licenseId);
      return res.json({ data: jobs });
    }
    if (status === 'processing') {
      const staleMinutes = parseInt(req.query.stale_minutes as string, 10);
      if (!isNaN(staleMinutes) && staleMinutes > 0) {
        const jobs = await svc.listStale(staleMinutes, licenseId);
        return res.json({ data: jobs });
      }
      return res.json({ data: [] });
    }
    // thin: only supports status=pending filter; other filters return empty as not-yet-implemented
    res.json({ data: [] });
  } catch (err) { next(err); }
}

export async function updateProgress(req: Request, res: Response, next: NextFunction) {
  try {
    const job = await svc.getJob(req.params.id, req.pipelineLicenseId);
    if (!job) return res.status(404).json({ error: 'job not found' });
    const { progress, status, detected_aspect } = req.body as { progress?: number; status?: string; detected_aspect?: string | null };
    const allowedStatuses = ['pending', 'processing', 'completed', 'failed'] as const;
    if (status !== undefined && !allowedStatuses.includes(status as typeof allowedStatuses[number])) {
      return res.status(400).json({ error: `invalid status: ${status}` });
    }
    const safeStatus = (status as typeof allowedStatuses[number]) ?? 'processing';
    const updated = await svc.updateStatus(req.params.id, {
      licenseId: req.pipelineLicenseId,
      status: safeStatus,
      progress: typeof progress === 'number' ? progress : job.progress,
      detectedAspect: detected_aspect,
    });
    const emitData = { id: updated.id, status: updated.status, progress: updated.progress, error: (updated as { error_msg?: string }).error_msg ?? undefined };
    const TERMINAL_PIPELINE = ['completed', 'failed'];
    pipelineEvents(req.pipelineLicenseId, updated.id).publish(emitData, TERMINAL_PIPELINE.includes(updated.status));
    res.json(updated);
  } catch (err) { next(err); }
}

export async function completeJob(req: Request, res: Response, next: NextFunction) {
  try {
    const job = await svc.getJob(req.params.id, req.pipelineLicenseId);
    if (!job) return res.status(404).json({ error: 'job not found' });
    const { output_dir, error_msg } = req.body as { output_dir?: string; error_msg?: string };
    const updated = await svc.updateStatus(req.params.id, {
      licenseId: req.pipelineLicenseId,
      status: error_msg ? 'failed' : 'completed',
      progress: error_msg ? job.progress : 100,
      outputDir: output_dir,
      errorMsg: error_msg,
    });
    pipelineEvents(req.pipelineLicenseId, updated.id).publish({ id: updated.id, status: updated.status, progress: updated.progress, error: error_msg ?? undefined, output_dir: updated.output_dir ?? undefined }, true);
    res.json(updated);
  } catch (err) { next(err); }
}
