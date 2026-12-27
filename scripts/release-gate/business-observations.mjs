import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function draftPoint(profile, salt) {
  return {
    version: profile.config_version,
    subject: fingerprint([salt, [profile.tenant_id, profile.company_id]]),
    owner: fingerprint([salt, profile.config_owner]),
  };
}

const count = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const fields = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export async function readTopics(getData) {
  const path = '/api/content-factory/topics';
  const { total, items } = await getData(path + '?limit=1');
  if (!count(total) || !Array.isArray(items) || items.length !== Math.min(total, 1)) throw Error('选题列表不完整');
  if (!total) return { total };
  const salt = randomUUID();
  const measure = ({ id, title, status }) => {
    if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
        typeof title !== 'string' || !title.trim() || typeof status !== 'string' || !status.trim()) throw Error('选题字段不完整');
    return fingerprint([salt, [id, title, status]]);
  };
  const list = measure(items[0]);
  const detail = measure(await getData(path + '/' + items[0].id));
  if (list !== detail) throw Error('选题列表与详情不一致');
  return { total, list, detail };
}

function validPoint(point) {
  return fields(point, ['version', 'subject', 'owner']) && count(point.version) && digest(point.subject) && digest(point.owner);
}

export function validateObservations({ schema, target, staging, observations }) {
  const api = target === 'api';
  const names = api ? ['api'] : ['api', 'dashboard'];
  const extra = api ? ['conflict_status', 'daily_limit', 'source_count', 'outreach'] : ['ui'];
  if (schema !== 2 || (!api && target !== 'dashboard') ||
      !fields(observations, ['before', 'after', 'anonymous_status', 'session_status', 'draft', 'topics', ...extra])) {
    throw Error('业务观测字段不符');
  }
  const { before, after, anonymous_status, session_status, draft, topics, ui } = observations;
  if (!fields(before, names) || !isDeepStrictEqual(before, after) || !names.every(name =>
    typeof before[name] === 'string' && /^[a-f0-9]{40}$/.test(before[name]) && before[name] === staging?.[name]?.sha)) {
    throw Error('业务观测版本不符');
  }
  if (session_status !== 200 || !(anonymous_status === 401 || (!api && anonymous_status === 403))) throw Error('登录或权限观测不符');
  if (!fields(draft, ['baseline', 'saved', 'restored', ...(api ? ['after_conflict'] : [])]) ||
      !Object.values(draft).every(validPoint)) throw Error('草稿观测字段不符');
  const { baseline, saved, restored } = draft;
  if (saved.subject !== baseline.subject || restored.subject !== baseline.subject ||
      saved.version !== baseline.version + 1 || restored.version !== saved.version + 1 ||
      saved.owner === baseline.owner || restored.owner !== baseline.owner) throw Error('草稿保存或恢复观测不符');
  if (api) {
    if (observations.conflict_status !== 409 || !isDeepStrictEqual(draft.after_conflict, saved) ||
        !count(observations.daily_limit) || observations.source_count !== 0 || observations.outreach !== null) {
      throw Error('API 冲突或配置观测不符');
    }
  } else if (!fields(ui, ['version', 'summary_owner', 'detail_owner']) || ui.version !== saved.version ||
             ui.summary_owner !== saved.owner || ui.detail_owner !== saved.owner) throw Error('界面刷新与草稿读回不符');
  if (!count(topics?.total) || !(topics.total === 0 ? fields(topics, ['total']) :
    fields(topics, ['total', 'list', 'detail']) && digest(topics.list) && topics.list === topics.detail)) {
    throw Error('选题列表与详情观测不符');
  }
  return observations;
}
