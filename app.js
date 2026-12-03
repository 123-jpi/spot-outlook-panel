import { connect } from './github.js';

const select = (id) => document.getElementById(id);
const text = (id, value) => { select(id).textContent = value; };
const fmt = (n, suffix = '%') => typeof n === 'number' ? `${n.toFixed(2)}${suffix}` : '样本不足';
const date = (time) => new Date(time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
const form = select('preferences');
let data;
let formRevision;
let manualTimer;
let manualPolls = 0;
let githubApi;

async function api(path, options) {
  if (!githubApi) throw new Error('请先连接私有仓库');
  return githubApi(path, options);
}

function render(round, last) {
  const reviewed = round?.state === 'reviewed';
  const report = reviewed ? round : last;
  const review = report?.review;
  const fresh = reviewed && round.at + 14 * 3_600_000 > Date.now();
  text('status', fresh ? '已审核' : reviewed ? '历史审核' : round ? '审核未完成' : '等待首轮');
  const outlook = review?.pick ? `首选 ${review.pick}` : review?.watchPick ? `观察 ${review.watchPick}` : '继续观望';
  text('headline', fresh ? outlook : round && !reviewed && !last ? '本轮正式分析未完成' : '暂无当前首选');
  text('reason', fresh ? review.reason : round?.message || (review ? '以下为留档的判断。' : '首轮审核结果将在这里显示。'));
  const notes = report ? [
    `${fresh ? '本轮' : '历史'} · ${report.venue} · 比较期限 ${report.settings.horizon} 天 · 审核于 ${date(review.reviewedAt)}`,
    !fresh && `当时判断 · ${outlook} · ${review.reason}`,
    review.watchPick && '行情由 OKX 提供，币安可交易性待核实',
    `主要风险 · ${review.risk}`, `何时改判 · ${review.invalidation}`, report.fallbackReason && `行情切换 · ${report.fallbackReason}`,
  ] : [];
  select('facts').replaceChildren(...notes.filter(Boolean).map((note) => Object.assign(document.createElement('div'), { textContent: note })));

  const held = report?.revision === data.revision ? report.held : null;
  text('holding', data.position ? held ?
    `${held.asset} · ${fresh && held.executable ? '预计' : '参考'}净回款 ${fmt(held.net, ' USDT')} · ${fmt(held.roi)} · ${review.holdingReason}`
    : `${data.position.asset} · 等待当前持仓报价与审核` : '尚未登记持仓');
  const rows = (report?.candidates || []).map((row) => {
    const tr = document.createElement('tr');
    const outcome = row.historical;
    const scenarios = row.scenarios;
    const estimate = outcome?.median != null ? `${fmt(outcome.lower)} 至 ${fmt(outcome.upper)}（${outcome.samples} 段）` :
      scenarios ? `跌 5% 约 ${fmt(scenarios.drop5, ' USDT')} / 跌 10% 约 ${fmt(scenarios.drop10, ' USDT')}` : '样本不足';
    [row.asset + (row.history <= 90 ? ' · 观察' : ''), fmt(row.change30), fmt(row.change90), estimate, fmt(row.drawdown)]
      .forEach((value) => { tr.insertCell().textContent = value; });
    return tr;
  });
  select('rows').replaceChildren(...rows);
  text('coverage', report ? `候选 ${rows.length} 个 · 历史情景已估算费用${report.failures.length ? ` · 缺少有效行情 ${report.failures.length} 个` : ''}` : '暂无行情数据');
  text('macro', review?.marketContext || '');
  text('new-listings', review?.newListingNotes || '');
  const sources = (report?.news || []).filter((entry) => review.evidence.includes(entry.id)).map((entry) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    if (!entry.link.startsWith('https://')) return li;
    link.href = entry.link;
    link.textContent = `${entry.source} · ${entry.title} · ${date(entry.published)}`;
    li.append(link);
    return li;
  });
  if (report?.unavailable.length) sources.push(Object.assign(document.createElement('li'), { textContent: `本轮新闻源不可用 · ${report.unavailable.join('、')}` }));
  select('sources').replaceChildren(...sources);
}

async function load({ fillForm = true } = {}) {
  data = await api('dashboard');
  const viewing = select('history').value;
  if (!viewing) render(data.latest, data.reviewed);
  const { seconds, minutes, reserved } = data.runtime;
  const pending = reserved ? ` · 待核实作业预留 ${reserved} 分钟` : '';
  text('usage', `本月已完成作业 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒 · 按作业取整约 ${minutes} 分钟${pending} · 月预算 1,500 分钟 · 今日微信 ${data.deliveries.length} / ${data.settings.dailyLimit}`);
  const statuses = { accepted: '服务商已受理', pending: '等待结果', unknown: '送达未知', rejected: '服务商拒绝' };
  text('delivery', data.deliveries.length ? data.deliveries.map((entry) => statuses[entry.status]).join(' · ') : '今日暂无推送');
  const fixture = data.fixture;
  if (fixture) {
    const review = fixture.review;
    const result = fixture.state === 'reviewed' && review
      ? `${review.model} 已审核 · ${review.holdingReason}`
      : fixture.message || '审核未完成';
    select('delivery').append(document.createElement('br'), `最近一次模拟持仓测试 · ${date(fixture.at)} · ${result}`);
  }
  select('history').replaceChildren(new Option('最新一轮', ''),
    ...data.history.map((item) => new Option(`${date(item.at)} · ${item.pick || (item.reviewed ? '观望' : '审核未完成')}`, item.id)));
  if (!fillForm) {
    select('history').value = data.history.some((row) => row.id === viewing) ? viewing : '';
    if (viewing && !select('history').value) render(data.latest, data.reviewed);
    return;
  }
  formRevision = data.revision;
  for (const [key, value] of Object.entries(data.settings)) form.elements.namedItem(key).value = value ?? '';
  for (const key of ['asset', 'cost', 'amount']) form.elements.namedItem(key).value = data.position?.[key] ?? '';
  form.querySelector('button').disabled = false;
}

const manualStates = {
  dispatching: '正在提交到 GitHub', unknown: 'GitHub 接收状态待确认', queued: '已排队，等待前面的分析结束',
  running: '正在分析与审核', done: '分析完成', failed: '本轮未完成，请查看 GitHub 运行记录',
  expired: '提交状态未确认，请先查看 GitHub 运行列表', skipped: '本轮未生成审核，请检查 Actions 启用状态和用量',
};

function showManual(result) {
  select('analyze').disabled = !result.configured || result.busy;
  text('manual-status', result.error || (!result.configured ? '手动分析入口尚未配置' : manualStates[result.state] || ''));
  const link = select('manual-run');
  link.hidden = !result.runUrl;
  if (result.runUrl) link.href = result.runUrl;
  clearTimeout(manualTimer);
  if (result.busy) {
    if (manualPolls < 120) manualTimer = setTimeout(refreshManual, 5000);
    else text('manual-status', '任务仍在等待，刷新页面可继续查看状态');
  }
}

async function refreshManual() {
  try {
    manualPolls += 1;
    const state = await api('analyze');
    showManual(state);
    if (state.state === 'done' || state.state === 'failed') await load({ fillForm: false });
  } catch (error) {
    text('manual-status', error.message);
    if (manualPolls < 120) manualTimer = setTimeout(refreshManual, 5000);
  }
}

select('analyze').addEventListener('click', async () => {
  select('analyze').disabled = true;
  manualPolls = 0;
  clearTimeout(manualTimer);
  text('manual-status', '正在提交到 GitHub');
  try {
    showManual(await api('analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  } catch (error) {
    text('manual-status', error.message);
    select('analyze').disabled = false;
  }
});

select('history').addEventListener('change', async ({ target }) => {
  try {
    const value = target.value;
    const round = value ? await api(`report?id=${encodeURIComponent(value)}`) : data.latest;
    if (target.value === value) render(round, value ? null : data.reviewed);
  } catch (error) { text('status', error.message); }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  const formData = new FormData(form);
  const settings = Object.fromEntries(Object.keys(data.settings).map((key) =>
    [key, formData.get(key) === '' && key === 'lossAmount' ? null : Number(formData.get(key))]));
  const asset = formData.get('asset').trim().toUpperCase();
  const cost = Number(formData.get('cost'));
  const amount = Number(formData.get('amount'));
  const position = asset || cost || amount ? { asset, cost, amount, date: data.position?.asset === asset ? data.position.date : new Date().toISOString() } : null;
  try {
    await api('preferences', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings, position, revision: formRevision }) });
    await load();
    text('saved', '设置已保存');
  } catch (error) { text('saved', error.message); }
  finally { button.disabled = false; }
});

const login = select('github-login');
login.elements.namedItem('repository').value = localStorage.getItem('spot-outlook-repository') || '';
login.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = login.querySelector('button');
  button.disabled = true;
  clearTimeout(manualTimer);
  text('connection-status', '正在连接');
  const repo = login.elements.namedItem('repository').value.trim();
  const token = login.elements.namedItem('token').value.trim();
  login.elements.namedItem('token').value = '';
  try {
    githubApi = await connect(repo, token);
    localStorage.setItem('spot-outlook-repository', repo);
    await load();
    text('connection-status', '已连接');
    manualPolls = 0;
    await refreshManual();
  } catch (error) {
    text('connection-status', error.message);
  } finally { button.disabled = false; }
});

