import { reconcileUsage } from './usage.js';

const branch = 'outlook-data';
const defaults = { allocation: 20, horizon: 90, profit: 2, loss: 10, lossAmount: null, sellFee: 0.1, dailyLimit: 4 };
const beijingDay = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
const decoded = (value) => new TextDecoder().decode(Uint8Array.from(atob(value), (char) => char.charCodeAt(0)));
const encoded = (value) => btoa(Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(''));
const active = (run) => run && run.status !== 'completed';

export async function connect(repository, token) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repository)) throw new Error('请填写「账号/私有仓库」');
  const base = `https://api.github.com/repos/${repository}`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' };
  async function gh(path, options = {}) {
    const response = await fetch(base + path, { ...options, headers, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000) });
    if (response.status === 404 && options.optional) return null;
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}。请检查仓库名、令牌权限及分支。`);
    return response.status === 204 ? null : response.json();
  }
  const info = await gh('');
  if (!info.private) throw new Error('请选择存放持仓和报告的私有仓库');
  const defaultBranch = info.default_branch;
  const prefix = '/actions/workflows/outlook.yml';
  const runPath = (id) => `/actions/runs/${id}`;
  const rememberKey = `spot-outlook:${info.id}:manual`;
  const contents = async (path, ref) => {
    const reply = await gh(`/contents/${path}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`, { optional: true });
    return reply ? { data: JSON.parse(decoded(reply.content)), sha: reply.sha } : { data: null, sha: null };
  };
  const getState = async () => (await contents('outlook/state.json', branch)).data ?? { history: [], runs: {}, deliveries: [] };
  const readReport = async (entry) => entry ? (await contents(entry.path, branch)).data : null;
  const durationCache = new Map();
  const usage = (state) => reconcileUsage(state.month === new Date().toISOString().slice(0, 7) ? state.runs : {}, gh, durationCache);

  async function getManual() {
    const id = localStorage.getItem(rememberKey);
    if (id && /^\d+$/.test(id)) {
      const run = await gh(runPath(id), { optional: true });
      if (active(run)) return run;
    }
    const recent = await gh(`${prefix}/runs?event=workflow_dispatch&per_page=20`, { optional: true });
    const runs = recent?.workflow_runs ?? [];
    const known = id && runs.find((run) => String(run.id) === id);
    return runs.find(active) ?? known ?? null;
  }

  async function status(run) {
    if (!run) return { configured: true, state: 'idle', busy: false };
    let state = run.status === 'completed' ? (run.conclusion === 'success' ? 'done' : 'failed') :
      run.status === 'in_progress' ? 'running' : 'queued';
    if (state === 'done' && !await readReport({ path: `outlook/reports/${run.id}-${run.run_attempt ?? 1}.json` })) state = 'skipped';
    return { configured: true, state, busy: active(run), runUrl: `https://github.com/${repository}/actions/runs/${run.id}` };
  }

  async function start() {
    const pending = await getManual();
    if (active(pending)) return status(pending);
    const submitted = Number(localStorage.getItem(`${rememberKey}:time`));
    if (Date.now() - submitted < 30_000) return { configured: true, state: 'unknown', busy: true };
    const { minutes, reserved } = await usage(await getState());
    if (minutes + reserved + 10 > 1500) throw new Error('本月已没有足够的分析分钟');
    localStorage.setItem(`${rememberKey}:time`, String(Date.now()));
    const result = await gh(`${prefix}/dispatches`, {
      method: 'POST', body: JSON.stringify({ ref: defaultBranch, inputs: { mode: 'analyze' }, return_run_details: true }),
    });
    if (result?.workflow_run_id) {
      localStorage.setItem(rememberKey, String(result.workflow_run_id));
      return status({ id: result.workflow_run_id, status: 'queued' });
    }
    return { configured: true, state: 'unknown', busy: true };
  }

  return async (path, options) => {
    if (path === 'analyze') {
      if (options?.method === 'POST') return navigator.locks ? navigator.locks.request(rememberKey, start) : start();
      const run = await getManual();
      const submitted = Number(localStorage.getItem(`${rememberKey}:time`));
      if (!run && Date.now() - submitted < 30_000) return { configured: true, state: 'unknown', busy: true };
      return status(run);
    }
    if (path === 'dashboard') {
      const [state, config] = await Promise.all([getState(), contents('preferences.json')]);
      const [entry] = state.history;
      const [latest, reviewed, fixture, runtime] = await Promise.all([
        readReport(entry), entry?.reviewed ? null : readReport(state.history.find((row) => row.reviewed)), readReport(state.fixture),
        usage(state),
      ]);
      return { settings: { ...defaults, ...config.data?.settings }, position: config.data?.position ?? null, revision: config.sha,
        latest, reviewed: entry?.reviewed ? latest : reviewed, fixture, history: state.history, runtime,
        deliveries: state.deliveries.filter((item) => item.day === beijingDay()) };
    }
    if (path === 'preferences') {
      const { revision, position, settings } = JSON.parse(options.body);
      const saved = await contents('preferences.json');
      if (revision !== saved.sha) throw new Error('表单已更新，请重新连接后再保存');
      const old = saved.data?.position;
      if (position) position.id = old && ['asset', 'cost', 'amount', 'date'].every((key) => old[key] === position[key]) ? old.id : crypto.randomUUID();
      return gh('/contents/preferences.json', { method: 'PUT', body: JSON.stringify({
        branch: defaultBranch, sha: revision || undefined, message: 'Update private outlook preferences [skip ci]',
        content: encoded(JSON.stringify({ settings, position }, null, 2)),
      }) });
    }
    if (path.startsWith('report?')) {
      const id = new URLSearchParams(path.split('?')[1]).get('id');
      const state = await getState();
      const entry = state.history.find((row) => row.id === id);
      if (entry) return readReport(entry);
      throw new Error('没有找到报告');
    }
    throw new Error('操作不支持');
  };
}
