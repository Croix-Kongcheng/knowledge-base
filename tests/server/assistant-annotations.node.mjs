import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createKnowledgeServer } from '../../server/index.mjs';

async function fixture(t, assistant = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'zhiyu-ai-annotations-'));
  const result = await createKnowledgeServer({ dataDir, assistant: { apiKey: '', ...assistant } });
  result.server.listen(0, '127.0.0.1'); await once(result.server, 'listening');
  t.after(async () => { result.server.closeAllConnections(); await new Promise(resolve => result.server.close(resolve)); await rm(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${result.server.address().port}`;
  const actor = () => {
    let cookie;
    const call = async (route, method = 'GET', body) => {
      const response = await fetch(`${base}${route}`, { method, headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      if (response.headers.get('content-type')?.startsWith('text/event-stream')) {
        const text = await response.text();
        return { status: response.status, events: text.split('\n\n').filter(e => e.startsWith('event:')).map(e => ({ type: e.split('\n')[0].slice(7), value: JSON.parse(e.split('\n')[1].slice(6)) })) };
      }
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    };
    return call;
  };
  const admin = actor(), alice = actor(), bob = actor(), guest = actor();
  const password = 'Isolated-ai-annotations-2026!';
  for (const [call, name] of [[alice, 'alice'], [bob, 'bob']]) assert.equal((await call('/api/auth/register', 'POST', { name, email: `${name}@ai-isolated.test`, password })).status, 201);
  const setup = JSON.parse(await readFile(path.join(dataDir, 'admin-setup.json'), 'utf8'));
  assert.equal((await admin('/api/auth/activate-admin', 'POST', { token: setup.token, password })).status, 200);
  return { ...result, actor, admin, alice, bob, guest };
}
const note = { id: 'ai-note', title: '原始笔记', path: '收件箱/原始笔记.md', content: '# 原始笔记\n\n值得保留的观点。\n\n[引用](#note/ai-note)', tags: [] };
const toolCall = (name, args) => ({ id: `call-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (content, tool_calls) => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }] }), { headers: { 'Content-Type': 'application/json' } });

function modelQueue() {
  const queue = [], requests = [];
  return { queue, requests, fetch: async (url, options) => {
    assert.equal(url.toString(), 'https://api.deepseek.com/chat/completions');
    const body = JSON.parse(options.body); requests.push(body);
    assert.equal(body.model, 'deepseek-flash'); assert.equal(body.stream, true);
    assert.ok(body.messages[0].content.includes('知识库'));
    assert.ok(queue.length, 'No unplanned paid/network model calls');
    const next = queue.shift(); return typeof next === 'function' ? next(body, options) : next;
  } };
}

test('annotations persist privately, survive note edits and enforce ownership and revisions', async t => {
  const f = await fixture(t);
  const original = (await f.alice('/api/notes', 'POST', { note })).body.note;
  const route = `/api/notes/${note.id}/annotations`;
  const draft = { kind: 'highlight', color: 'yellow', comment: '值得再次阅读', anchor: { quote: '值得保留的观点。', start: 0, end: 8, prefix: '', suffix: '' }, userId: 'forged-owner' };
  assert.equal((await f.guest(route)).status, 401);
  assert.equal((await f.guest(route, 'POST', draft)).status, 401);
  const created = await f.bob(route, 'POST', draft);
  assert.equal(created.status, 201); const annotation = created.body.annotation;
  assert.equal(annotation.userId, undefined);
  assert.equal((await f.alice(route)).body.annotations.length, 0);
  assert.equal((await f.admin(route)).body.annotations.length, 0);
  assert.equal((await f.bob(route)).body.annotations[0].comment, draft.comment);
  assert.equal((await f.alice(`${route}/${annotation.id}`, 'PATCH', { ...draft, revision: 1 })).status, 404);
  assert.equal((await f.alice(`${route}/${annotation.id}`, 'DELETE', { revision: 1 })).status, 404);
  assert.equal((await f.bob(`${route}/${annotation.id}`, 'PATCH', { ...draft, revision: 0 })).status, 409);
  assert.equal((await f.bob(route, 'POST', { ...draft, color: '<script>' })).status, 400);
  assert.equal((await f.bob(route, 'POST', { ...draft, anchor: { ...draft.anchor, end: 99 } })).status, 400);
  const updated = await f.bob(`${route}/${annotation.id}`, 'PATCH', { kind: 'underline', color: 'blue', comment: '蓝色下划线', revision: 1 });
  assert.equal(updated.status, 200); assert.equal(updated.body.annotation.revision, 2);
  assert.equal((await f.alice(`/api/notes/${note.id}`, 'PATCH', { note: { content: `新加前言\n\n${note.content}` }, revision: original.revision })).status, 200);
  const second = await createKnowledgeServer({ dataDir: f.dataDir, assistant: { apiKey: '' } });
  second.server.listen(0, '127.0.0.1'); await once(second.server, 'listening');
  await new Promise(resolve => second.server.close(resolve));
  const reloaded = (await f.bob(route)).body.annotations;
  assert.equal(reloaded[0].anchor.quote, draft.anchor.quote); assert.equal(reloaded[0].color, 'blue');
  assert.equal((await f.bob(`${route}/${annotation.id}`, 'DELETE', { revision: 1 })).status, 409);
  assert.equal((await f.bob(`${route}/${annotation.id}`, 'DELETE', { revision: 2 })).status, 200);
});

test('AI administrator edits all-library notes, remembers preferences, streams and keeps undo snapshots without granting member privileges', async t => {
  const model = modelQueue();
  const f = await fixture(t, { apiKey: 'private-key-never-returned', fetch: model.fetch });
  const original = (await f.alice('/api/notes', 'POST', { note })).body.note;
  assert.equal((await f.guest('/api/assistant')).status, 401);
  assert.equal((await f.guest('/api/assistant/chat', 'POST', { message: '整理' })).status, 401);
  model.queue.push(reply(null, [toolCall('read_note', { id: note.id })]), reply(null, [toolCall('update_note', { id: note.id, revision: 1, title: '整理后的笔记', path: '专题/整理后的笔记.md', edits: [{ old: '值得保留的观点。', new: '值得保留并实践的观点。' }] }), toolCall('remember', { key: '命名偏好', content: '使用简洁中文标题' })]), reply('已完成整理。'));
  const result = await f.admin('/api/assistant/chat', 'POST', { message: '整理这篇笔记并记住命名偏好', noteId: note.id, userId: original.ownerId });
  assert.equal(result.status, 200); assert.ok(result.events.some(e => e.type === 'delta'));
  const action = result.events.find(e => e.type === 'action').value;
  const changed = (await f.alice(`/api/notes/${note.id}`)).body.note;
  assert.equal(changed.title, '整理后的笔记'); assert.equal(changed.ownerId, original.ownerId); assert.equal(changed.id, original.id); assert.ok(changed.content.includes('值得保留并实践的观点。'));
  let state = (await f.admin('/api/assistant')).body;
  assert.equal(state.memory[0].content, '使用简洁中文标题'); assert.equal(state.messages.length, 2); assert.equal(state.actions.length, 1);
  assert.ok(!JSON.stringify(state).includes('private-key-never-returned'));
  assert.equal((await f.bob('/api/assistant')).body.memory.length, 0);
  assert.equal((await f.bob(`/api/assistant/actions/${action.id}/undo`, 'POST')).status, 404);
  assert.equal((await f.admin('/api/assistant/messages', 'DELETE')).status, 200);
  assert.equal((await f.admin('/api/assistant')).body.memory.length, 1);
  assert.equal((await f.admin(`/api/assistant/actions/${action.id}/undo`, 'POST')).status, 200);
  const restored = (await f.alice(`/api/notes/${note.id}`)).body.note;
  assert.equal(restored.content, original.content); assert.equal(restored.title, original.title); assert.equal(restored.path, original.path); assert.ok(restored.revision > changed.revision);
  assert.equal((await f.admin(`/api/notes/${note.id}`, 'PATCH', { note: { title: '常规接口不能越权' }, revision: restored.revision })).status, 403);
  model.queue.push(reply(null, [toolCall('read_note', { id: note.id })]), reply(null, [toolCall('update_note', { id: note.id, revision: restored.revision, content: '成员越权写入' })]), body => { assert.equal(JSON.parse(body.messages.at(-1).content).code, 'NOTE_READ_ONLY'); return reply('当前无权修改此笔记。'); });
  await f.bob('/api/assistant/chat', 'POST', { message: '改一下其他作者的笔记' });
  assert.equal((await f.alice(`/api/notes/${note.id}`)).body.note.content, original.content);
  model.queue.push(reply(null, [toolCall('read_note', { id: note.id })]), reply(null, [toolCall('update_note', { id: note.id, revision: restored.revision, edits: [{ old: '值得保留的观点。', new: '先由 AI 修改。' }] })]), reply('已修改。'));
  await f.admin('/api/assistant/chat', 'POST', { message: '修改观点' });
  state = (await f.admin('/api/assistant')).body;
  let current = (await f.alice(`/api/notes/${note.id}`)).body.note;
  assert.equal((await f.alice(`/api/notes/${note.id}`, 'PATCH', { note: { content: '作者刚刚做了新修改' }, revision: current.revision })).status, 200);
  assert.equal((await f.admin(`/api/assistant/actions/${state.actions[0].id}/undo`, 'POST')).status, 409);
  assert.equal((await f.alice(`/api/notes/${note.id}`)).body.note.content, '作者刚刚做了新修改');
  assert.equal(model.queue.length, 0);
});

test('folder moves are atomic, detect stale trees and collisions, and can be undone', async t => {
  const model = modelQueue(); const f = await fixture(t, { apiKey: 'test-key', fetch: model.fetch });
  await f.alice('/api/notes', 'POST', { note });
  await f.alice('/api/folders', 'POST', { parent: '', name: '收件箱' });
  await f.alice('/api/folders', 'POST', { parent: '收件箱', name: '空子目录' });
  model.queue.push(reply(null, [toolCall('list_library', {})]), reply(null, [toolCall('move_folder', { source: '收件箱', destination: '研究/资料' })]), reply('目录已整理。'));
  const result = await f.admin('/api/assistant/chat', 'POST', { message: '把收件箱移动到研究/资料' });
  const action = result.events.find(e => e.type === 'action').value;
  assert.equal((await f.alice(`/api/notes/${note.id}`)).body.note.path, '研究/资料/原始笔记.md');
  assert.ok((await f.alice('/api/notes/index')).body.folders.some(f => f.path === '研究/资料/空子目录'));
  assert.equal((await f.admin(`/api/assistant/actions/${action.id}/undo`, 'POST')).status, 200);
  assert.equal((await f.alice(`/api/notes/${note.id}`)).body.note.path, note.path);
  model.queue.push(reply(null, [toolCall('list_library', {})]), async () => {
    const n = (await f.alice(`/api/notes/${note.id}`)).body.note;
    await f.alice(`/api/notes/${note.id}`, 'PATCH', { note: { content: '人类并发编辑' }, revision: n.revision });
    return reply(null, [toolCall('move_folder', { source: '收件箱', destination: '新位置' })]);
  }, body => { assert.equal(JSON.parse(body.messages.at(-1).content).code, 'REVISION_CONFLICT'); return reply('目录已变化，保留最新修改。'); });
  await f.admin('/api/assistant/chat', 'POST', { message: '再移动目录' });
  assert.equal((await f.alice(`/api/notes/${note.id}`)).body.note.path, note.path);
  await f.bob('/api/notes', 'POST', { note: { ...note, id: 'collision', path: '目标/原始笔记.md' } });
  model.queue.push(reply(null, [toolCall('list_library', {})]), reply(null, [toolCall('move_folder', { source: '收件箱', destination: '目标' })]), body => { assert.ok(JSON.parse(body.messages.at(-1).content).error); return reply('目标存在，未覆盖。'); });
  await f.admin('/api/assistant/chat', 'POST', { message: '移动到目标' });
  assert.equal((await f.alice(`/api/notes/${note.id}`)).body.note.path, note.path);
});

test('missing config, malformed tool arguments, upstream errors and cancellation preserve completed changes and hide secrets', async t => {
  const model = modelQueue(); const f = await fixture(t, { apiKey: 'secret-no-echo', fetch: model.fetch });
  await f.alice('/api/notes', 'POST', { note });
  const noKey = await createKnowledgeServer({ dataDir: f.dataDir, assistant: { apiKey: '' } });
  noKey.server.listen(0, '127.0.0.1'); await once(noKey.server, 'listening');
  const status = await fetch(`http://127.0.0.1:${noKey.server.address().port}/api/health`); assert.equal(status.status, 200);
  await new Promise(resolve => noKey.server.close(resolve));
  model.queue.push(reply(null, [toolCall('read_note', { id: note.id })]), reply(null, [toolCall('update_note', { id: note.id, revision: 1, title: '已完成的修改' })]), new Response(JSON.stringify({ error: 'secret-no-echo' }), { status: 401 }));
  const failed = await f.admin('/api/assistant/chat', 'POST', { message: '修改后上游失败' });
  assert.ok(!JSON.stringify(failed).includes('secret-no-echo'));
  assert.ok(failed.events.some(e => e.type === 'error')); assert.equal(failed.events.at(-1).value.changed, true);
  assert.equal((await f.admin('/api/assistant')).body.actions.length, 1);
  assert.ok((await f.admin('/api/assistant')).body.messages.at(-1).content.includes('已完成的修改已保存'));
  let entered; const waiting = new Promise(resolve => { entered = resolve; });
  model.queue.push((_body, options) => new Promise((_resolve, reject) => { entered(); options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }); }));
  const running = f.admin('/api/assistant/chat', 'POST', { message: '需要等待的请求' });
  await waiting;
  assert.equal((await f.admin('/api/assistant/chat', 'POST', { message: '重复提交' })).status, 409);
  assert.equal((await f.admin('/api/assistant/messages', 'DELETE')).status, 409);
  assert.equal((await f.admin('/api/assistant/stop', 'POST')).status, 200);
  const stopped = await running; assert.ok(stopped.events.some(e => e.type === 'message' && e.value.content.includes('已停止')));
  assert.equal((await f.admin('/api/assistant')).body.busy, false);
});

test('unconfigured assistants refuse calls and real SSE tool fragments are assembled before execution', async t => {
  const noKey = await fixture(t);
  assert.equal((await noKey.admin('/api/assistant')).body.configured, false);
  assert.equal((await noKey.admin('/api/assistant/chat', 'POST', { message: '你好' })).status, 503);
  assert.equal((await noKey.admin('/api/assistant')).body.messages.length, 0);
  const model = modelQueue(); const f = await fixture(t, { apiKey: 'sse-test', fetch: model.fetch });
  await f.alice('/api/notes', 'POST', { note });
  const chunks = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'fragmented-call', function: { name: 'read_', arguments: '{"id":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'note', arguments: '"ai-note"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ];
  const streamText = chunks.map(value => `data: ${JSON.stringify(value)}\n\n`).join('') + 'data: [DONE]\n\n';
  const bytes = new TextEncoder().encode(streamText);
  model.queue.push(new Response(new ReadableStream({ start(controller) { for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.slice(at, at + 7)); controller.close(); } }), { headers: { 'Content-Type': 'text/event-stream' } }), body => {
    assert.equal(body.messages.at(-1).role, 'tool'); assert.equal(JSON.parse(body.messages.at(-1).content).id, note.id);
    return reply(null, [{ id: 'bad-args', type: 'function', function: { name: 'update_note', arguments: '{not-json}' } }]);
  }, body => { assert.equal(JSON.parse(body.messages.at(-1).content).code, 'TOOL_FAILED'); return reply('已阅读，未修改。'); });
  const result = await f.admin('/api/assistant/chat', 'POST', { message: '阅读笔记' });
  assert.equal(result.events.at(-1).value.changed, false);
  assert.equal((await f.alice(`/api/notes/${note.id}`)).body.note.revision, 1);
  assert.equal((await f.admin('/api/assistant')).body.actions.length, 0);
});

test('AI creates owned notes and folders, handles case-only renames and safely undoes a new note', async t => {
  const model = modelQueue(); const f = await fixture(t, { apiKey: 'create-test', fetch: model.fetch });
  model.queue.push(reply(null, [toolCall('create_folder', { path: 'AI/空目录' }), toolCall('create_note', { title: '工具创建的笔记', path: 'AI/新笔记.md', content: '新建正文', tags: ['新建'] })]), reply('已创建。'));
  const created = await f.bob('/api/assistant/chat', 'POST', { message: '创建笔记与目录' });
  assert.equal(created.events.filter(e => e.type === 'action').length, 2);
  let index = (await f.bob('/api/notes/index')).body;
  const saved = index.notes.find(n => n.title === '工具创建的笔记');
  assert.ok(saved); assert.equal(saved.revision, 1); assert.equal(saved.category, 'AI');
  model.queue.push(reply(null, [toolCall('list_library', {})]), reply(null, [toolCall('move_folder', { source: 'AI', destination: 'ai' })]), reply('已更正目录大小写。'));
  const renamed = await f.bob('/api/assistant/chat', 'POST', { message: '将 AI 改成 ai' });
  const action = renamed.events.find(e => e.type === 'action').value;
  index = (await f.bob('/api/notes/index')).body;
  assert.equal(index.notes[0].path, 'ai/新笔记.md'); assert.equal(index.folders[0].path, 'ai/空目录');
  assert.equal((await f.bob(`/api/assistant/actions/${action.id}/undo`, 'POST')).status, 200);
  assert.equal((await f.bob(`/api/notes/${saved.id}`)).body.note.path, 'AI/新笔记.md');
  model.queue.push(reply(null, [toolCall('create_note', { title: '可撤销', path: '临时/可撤销.md', content: '独立新笔记' })]), reply('已新建。'));
  const fresh = await f.bob('/api/assistant/chat', 'POST', { message: '新建独立笔记' });
  const newAction = fresh.events.find(e => e.type === 'action').value;
  assert.equal((await f.bob(`/api/assistant/actions/${newAction.id}/undo`, 'POST')).status, 200);
  assert.ok(!(await f.bob('/api/notes/index')).body.notes.some(n => n.title === '可撤销'));
  model.queue.push(reply(null, [toolCall('create_note', { title: '冲突笔记', path: 'AI/新笔记.md', content: '不要覆盖' })]), body => { assert.equal(JSON.parse(body.messages.at(-1).content).code, 'NOTE_PATH_EXISTS'); return reply('重名，未创建。'); });
  await f.bob('/api/assistant/chat', 'POST', { message: '创建重复文件' });
  assert.equal((await f.bob(`/api/notes/${saved.id}`)).body.note.content, '新建正文');
});
