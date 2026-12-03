// Each registered attempt has one analyze job on the standard Linux runner.
export async function reconcileUsage(runs, fetchJobs, cache = new Map()) {
  const pending = Object.keys(runs).filter((key) => runs[key] === true && /^\d+:\d+$/.test(key));
  for (let offset = 0; offset < pending.length; offset += 4) {
    await Promise.all(pending.slice(offset, offset + 4).map(async (key) => {
      if (!cache.has(key)) {
        const [id, attempt] = key.split(':');
        const result = await fetchJobs(`/actions/runs/${id}/attempts/${attempt}/jobs`).catch(() => null);
        const job = result?.jobs?.find((item) => item.name === 'analyze');
        if (job?.status !== 'completed') return;
        const seconds = (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000;
        if (!Number.isFinite(seconds) || seconds < 0) return;
        cache.set(key, seconds);
      }
      runs[key] = cache.get(key);
    }));
  }
  let seconds = 0;
  let minutes = 0;
  let reserved = 0;
  for (const duration of Object.values(runs)) {
    if (Number.isFinite(duration) && duration >= 0) {
      seconds += duration;
      minutes += Math.ceil(duration / 60);
    } else {
      reserved += 10;
    }
  }
  return { seconds, minutes, reserved };
}
