import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { articleWithHtml, findHtmlNode } from '../src/html-document.js';
import { partialMessage } from '../server/model-client.js';
import { AIConversationMessageSchema, aiEditTargets, buildAIEdit, createAIReference } from '../src/ai-edit.js';
import { postStream } from '../src/api.js';

test('HTML 自动修改接口：选区、全文、主动定位、多轮延续与目标校验', { timeout: 20_000 }, async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const directory = await mkdtemp(path.join(tmpdir(), 'wechat-html-test-'));
  const socket = net.createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const bootstrap = path.join(directory, 'bootstrap.mjs');
  await writeFile(bootstrap, `
    const originalFetch = globalThis.fetch;
    const attempts = new Map();
    globalThis.fetch = async (url, options) => {
      if (!String(url).startsWith('https://html-test.invalid/')) return originalFetch(url, options);
      const body = JSON.parse(options.body);
      const input = JSON.parse(body.input ? body.input[1].content[0].text : body.messages[1].content);
      const prompt = input.prompt || input.designPrompt || input.topic || '';
      const failure = /^upstream-(401|429|500|503)/.exec(prompt);
      if (failure) {
        const count = (attempts.get(prompt) || 0) + 1;
        attempts.set(prompt, count);
        return Response.json({error:{code:prompt.includes('price') ? 'model_price_error' : 'fixture_error'}}, {status:count === 1 ? Number(failure[1]) : 599});
      }
      if (prompt.startsWith('timeout-')) throw Object.assign(new Error('fixture timeout'), {name:'TimeoutError'});
      if (prompt === 'chat-fallback') {
        if (body.input) {
          const count = (attempts.get(prompt) || 0) + 1;
          attempts.set(prompt, count);
          return Response.json({error:{message:'unsupported endpoint'}}, {status:count === 1 ? 404 : 401});
        }
        return Response.json({choices:[{message:{content:JSON.stringify({message:'兼容接口可用',operations:[]})}}]});
      }
      if (input.topic?.startsWith('length-')) {
        if (!JSON.stringify(body).includes('正文目标1200字，允许1020至1380字')) throw new Error('Missing length rule');
        const chars = input.topic === 'length-revise' && input.revision?.actualBodyChars === 600 ? 1200 : 600;
        const blocks = Array.from({ length: chars / 300 }, () => ({type:'paragraph',runs:[{text:'字'.repeat(300)}]}));
        return Response.json({output_text:JSON.stringify({title:'字数',summary:'字数测试',blocks})});
      }
      if (input.topic?.startsWith('vision-generate')) {
        const content = body.input[1].content;
        const images = content.filter(item => item.type === 'input_image');
        if (input.topic.includes('unsupported') && images.length) return Response.json({error:{message:'image input is not supported by this model'}}, {status:400});
        if (!input.topic.includes('unsupported') && (images.length !== 1 || input.visibleImageAssetIds?.[0] !== input.imageAssetIds[0] || !content.some(item => item.type === 'input_text' && item.text === '素材图片 1（assetId：' + input.imageAssetIds[0] + '）'))) throw new Error('Missing generation image');
        const paragraph = {type:'paragraph',runs:[{text:'绿色的草地在阳光下延展，空气清新。'.repeat(6)}]};
        return Response.json({output_text:JSON.stringify({title:'草地',summary:'一片草地',blocks:[paragraph,{type:'imageCard',assetId:input.imageAssetIds[0],caption:images.length ? '一片绿色草地' : undefined},paragraph]})});
      }
      if (input.prompt === 'stream-responses' || input.prompt === 'stream-chat') {
        if (!body.stream) throw new Error('Missing stream flag');
        const chat = input.prompt === 'stream-chat';
        if (chat && body.input) return Response.json({error:{message:'unsupported endpoint'}}, {status:404});
        const output = JSON.stringify({message:'流式“说明”\\n第二行',operations:[]});
        const parts = [output.slice(0, 12), output.slice(12)];
        const events = chat
          ? [...parts.map(content => ({choices:[{delta:{content}}]})), {choices:[{delta:{}}],usage:{prompt_tokens:10,completion_tokens:5}}]
          : [...parts.map(delta => ({type:'response.output_text.delta',delta})), {type:'response.completed',response:{usage:{input_tokens:10,output_tokens:5}}}];
        const bytes = new TextEncoder().encode(events.map(event => 'data: ' + JSON.stringify(event) + '\\n\\n').join('') + 'data: [DONE]\\n\\n');
        return new Response(new ReadableStream({ start(stream) { for (let i = 0; i < bytes.length; i += 7) stream.enqueue(bytes.slice(i, i + 7)); stream.close(); } }), {headers:{'Content-Type':'text/event-stream'}});
      }
      if (input.prompt === 'stream-rejected') return body.stream ? Response.json({error:{message:'stream is not allowed'}}, {status:400}) : Response.json({output_text:JSON.stringify({message:'已回退非流式',operations:[]})});
      if (input.prompt === 'stream-failed') return new Response('data: ' + JSON.stringify({type:'response.failed',response:{error:{code:'server_error',message:'boom'}}}) + '\\n\\n', {headers:{'Content-Type':'text/event-stream'}});
      if (input.content) {
        if (input.designPrompt === 'layout-invalid-json') return Response.json({output_text:'not json'});
        const design = {version:1,name:'简约线条',description:'清晰的章节与留白',page:{backgroundColor:'#FFFFFF',color:'#26332F',fontFamily:'sans',fontSize:16,lineHeight:1.9,paragraphGap:18,paddingX:16},rules:{},nodes:input.content.map(item => ({type:'content',ref:item.ref}))};
        if (input.designPrompt === 'layout-incomplete') design.nodes.pop();
        if (input.designPrompt === 'layout-small-line-height' || (input.designPrompt === 'layout-retry' && !input.previousValidationError)) design.rules.title = {lineHeight:1.2};
        return Response.json({output_text:JSON.stringify(design)});
      }
      if (['找出预算原文并告诉我内容', '解释附件内容，不要修改', '告诉我第1处改了什么', '先告诉我怎么改，不要动正文'].includes(input.prompt)) {
        const system = body.input[0].content[0].text;
        if (!system.includes('仅查找、回答、建议或按要求在对话里拟稿时，operations 必须为 []') || !system.includes('本轮未开启联网搜索')) throw new Error('Missing conversation rules');
        let message;
        if (input.prompt === '找出预算原文并告诉我内容') {
          const text = input.article.html || input.article.blocks.map(block => block.runs?.map(run => run.text).join('') || '').join('');
          if (!text.includes('年度预算为42万元，用于设备更新。')) throw new Error('Missing full article text');
          message = '预算段落原文：年度预算为42万元，用于设备更新。';
        } else if (input.prompt === '解释附件内容，不要修改') {
          if (input.attachments?.[0].text !== '年度预算为42万元，用于设备更新。') throw new Error('Missing document context');
          message = '附件说明本年度安排42万元预算，支出用途是更新设备。';
        } else if (input.prompt === '告诉我第1处改了什么') {
          if (input.pendingChanges?.[0].before !== '16px' || input.pendingChanges[0].after !== '8px' || input.conversation.at(-1)?.status !== 'pending') throw new Error('Missing pending change context');
          message = '第1处将页面内边距从16px改为8px，增加正文空间；方案仍待应用。';
        } else message = '建议把“用于设备更新”改为“用于更新设备”，表达更直接。';
        return Response.json({output_text:JSON.stringify({message,operations:[]})});
      }
      if (!input.article.html || !body.input[0].content[0].text.includes('article.html')) throw new Error('Missing HTML model context');
      if ('scope' in input) throw new Error('Manual scope must not be sent');
      if ('layoutDesign' in input.article || input.article.blocks.some(block => block.runs || block.text.length > 40)) throw new Error('HTML article must send block outline only');
      if (input.prompt === 'insert-attachment') {
        const image = input.insertableImages?.[0];
        const content = body.input[1].content;
        if (!image?.width || !content.some(item => item.type === 'input_text' && item.text.includes(image.assetId)) || !content.some(item => item.type === 'input_image')) throw new Error('Missing insertable image');
        return Response.json({output_text:JSON.stringify({message:'已插入附件图片',operations:[{type:'setHtml',intent:'content',html:input.article.html + '<img data-asset-id="' + image.assetId + '" alt="附件图">'}]})});
      }
      if (input.prompt === 'describe-reference') {
        const content = body.input[1].content;
        const assetId = input.visibleReferenceImages?.[0];
        if (!assetId || input.references[0].assetId !== assetId || !content.some(item => item.type === 'input_text' && item.text.startsWith('引用图片：') && item.text.includes(assetId)) || !content.some(item => item.type === 'input_image' && item.image_url.startsWith('data:image/jpeg;base64,'))) throw new Error('Missing referenced image');
        return Response.json({output_text:JSON.stringify({message:'图中是一片绿色',operations:[]})});
      }
      if (input.prompt === 'ambiguous') return Response.json({output_text:JSON.stringify({message:'需要调整哪一段？',operations:[]})});
      if (input.prompt === 'garbage') return Response.json({output_text:'not json'});
      if (input.prompt === 'unsupported-styles' && !input.previousValidationError) return Response.json({output_text:JSON.stringify({message:'调整样式',operations:[{type:'setHtml',html:input.article.html.replace('padding:16px;', 'padding:8px;display:grid;')}]})});
      if (input.prompt === 'unsupported-styles' && input.previousValidationError) return Response.json({output_text:JSON.stringify({message:'改用合规样式',operations:[{type:'setHtml',html:input.article.html.replace('padding:16px;', 'padding:8px;')}]})});
      if (input.prompt === 'unsupported-fallback' && input.previousValidationError) return Response.json({output_text:'not json'});
      if (input.prompt === 'unsupported-fallback') return Response.json({output_text:JSON.stringify({message:'调整样式',operations:[{type:'setHtml',html:input.article.html.replace('padding:16px;', 'padding:8px;display:grid;')}]})});
      if (input.prompt === 'slow') await new Promise(resolve => setTimeout(resolve, 300));
      const operation = input.prompt === 'selection'
        ? {type:'replaceHtml', referenceId:input.references[0].id, html:'<strong style="color:#26332F;">选中文字</strong>'}
        : input.prompt === 'locate'
        ? {type:'replaceHtml', nodeId:'target', html:'<p style="margin:0 0 4px;">保留选中文字结尾</p>'}
        : input.prompt === 'followup'
        ? {type:'replaceHtml', nodeId:input.conversation.at(-1).targets[0].slice(5), startOffset:input.conversation[0].references[0].startOffset, endOffset:input.conversation[0].references[0].endOffset, html:'<strong>选中文字</strong>'}
        : input.prompt === 'invalid-target'
        ? {type:'replaceHtml', nodeId:'nonexistent', html:'<p>错误区域</p>'}
        : {type:'setHtml',html:input.prompt === 'content-guard' ? input.article.html.replace('选中文字','擅自改写') : input.article.html.replace('padding:16px;', 'padding:8px;')};
      return Response.json({output_text:JSON.stringify({message:'待确认方案',operations:[operation]})});
    };
    await import(${JSON.stringify(pathToFileURL(path.join(root, 'server/index.js')).href)});
  `);
  const child = spawn(process.execPath, [bootstrap], { cwd: root, env: { ...process.env, PORT: String(port), AI_BASE_URL: 'https://html-test.invalid/v1', AI_API_KEY: 'test-only', AI_MODEL: 'fixture', AI_API_STYLE: 'auto', AI_TIMEOUT_MS: '2000', RATE_EDIT_PER_MIN: '100', RATE_GENERATE_PER_MIN: '100', ASSET_DIR: path.join(directory, 'assets') }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Test API did not start')), 8000);
      child.stdout.on('data', chunk => { if (String(chunk).includes('server listening')) { clearTimeout(timer); resolve(); } });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Test API exited: ${code}`)); });
    });
    const now = new Date().toISOString();
    const article = articleWithHtml({ schemaVersion: 1, id: 'api-test', mode: 'create', title: '', summary: '', blocks: [], templateId: 'T01', settings: {}, createdAt: now, updatedAt: now }, '<section data-node-id="page" style="color:#26332F;background-color:#FFFFFF;padding:16px;"><p data-node-id="target">保留选中文字结尾</p><p>其他段落</p></section>');
    const reference = createAIReference(article, { kind: 'text', keys: ['html:target'], text: '选中文字', startOffset: 2, endOffset: 6 });
    const request = async (prompt, { headers, ...options } = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/articles/edit`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ article, prompt, references: [reference], ...options }) });
      return { status: response.status, data: await response.json() };
    };
    const design = async prompt => {
      const response = await fetch(`http://127.0.0.1:${port}/api/articles/design`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({article,mode:'prompt',prompt}) });
      return {status:response.status,data:await response.json()};
    };
    const designed = await design('layout-success');
    assert.equal(designed.status, 200);
    assert.equal(designed.data.design.name, '简约线条');
    const repairedDesign = await design('layout-retry');
    assert.equal(repairedDesign.status, 200);
    assert.equal(repairedDesign.data.meta.retried, true);
    for (const [prompt, reason] of [['layout-incomplete', /必须按原顺序引用全部内容/], ['layout-small-line-height', /rules.title.lineHeight.*1\.5/], ['layout-invalid-json', /AI 返回的版式不是完整有效的 JSON/]]) {
      const failedDesign = await design(prompt);
      assert.equal(failedDesign.status, 502);
      assert.equal(failedDesign.data.error.code, 'AI_DESIGN_FAILED');
      assert.match(failedDesign.data.error.message, reason);
      assert.match(failedDesign.data.error.message, /当前排版已保留/);
    }
    const full = await request('layout');
    assert.equal(full.status, 200);
    assert.match(buildAIEdit(article, full.data.operations).html, /padding:8px/);
    const repairedStyles = await request('unsupported-styles', { references: [] });
    assert.equal(repairedStyles.status, 200);
    assert.equal(repairedStyles.data.meta.retried, true);
    assert.match(buildAIEdit(article, repairedStyles.data.operations).html, /padding:8px/);
    assert.doesNotMatch(buildAIEdit(article, repairedStyles.data.operations).html, /display:grid/);
    const ignoredStyles = await request('unsupported-fallback', { references: [] });
    assert.equal(ignoredStyles.status, 200);
    assert.match(ignoredStyles.data.message, /已忽略公众号不支持的样式.*display:grid/);
    const selection = await request('selection');
    assert.equal(selection.status, 200);
    assert.match(buildAIEdit(article, selection.data.operations, { references: [reference] }).html, /<strong/);
    const local = await request('locate', { references: [] });
    assert.equal(local.status, 200);
    const current = buildAIEdit(article, local.data.operations);
    assert.match(findHtmlNode(current.html, 'target').attribs.style, /margin:0 0 4px/);
    const messages = [AIConversationMessageSchema.parse({ role: 'user', text: '选中文字加粗', references: [reference] }), { role: 'assistant', text: '调整对应段落', targets: aiEditTargets(local.data.operations), status: 'applied' }];
    const followup = await request('followup', { article: current, references: [], messages });
    assert.equal(followup.status, 200);
    assert.match(buildAIEdit(current, followup.data.operations).html, /<strong/);
    const readingArticle = articleWithHtml(article, '<p>' + '预算说明的前置内容。'.repeat(10) + '年度预算为42万元，用于设备更新。</p>');
    const pendingArticle = buildAIEdit(article, full.data.operations);
    for (const [prompt, options, answer] of [
      ['找出预算原文并告诉我内容', { article: readingArticle }, '预算段落原文：年度预算为42万元，用于设备更新。'],
      ['找出预算原文并告诉我内容', { article: { ...readingArticle, html: undefined } }, '预算段落原文：年度预算为42万元，用于设备更新。'],
      ['解释附件内容，不要修改', { attachments: [{ kind: 'document', name: '预算.txt', text: '年度预算为42万元，用于设备更新。' }] }, '附件说明本年度安排42万元预算，支出用途是更新设备。'],
      ['告诉我第1处改了什么', { article: pendingArticle, messages: [{ role: 'assistant', text: full.data.message, status: 'pending', targets: ['article'] }], pendingChanges: [{ index: 1, key: 'html:page', label: '页面内边距', before: '16px', after: '8px' }] }, '第1处将页面内边距从16px改为8px，增加正文空间；方案仍待应用。'],
      ['先告诉我怎么改，不要动正文', {}, '建议把“用于设备更新”改为“用于更新设备”，表达更直接。'],
    ]) {
      const result = await request(prompt, { references: [], ...options });
      assert.equal(result.status, 200);
      assert.equal(result.data.message, answer);
      assert.deepEqual(result.data.operations, []);
      assert.deepEqual(result.data.changes, []);
      const source = options.article || article;
      assert.deepEqual(buildAIEdit(source, result.data.operations), source);
    }
    const invalidTarget = (await request('invalid-target', { references: [] })).data.error;
    assert.equal(invalidTarget.code, 'AI_EDIT_FAILED');
    assert.match(invalidTarget.message, /修改目标不存在/);
    const guarded = (await request('content-guard')).data.error;
    assert.equal(guarded.code, 'AI_EDIT_FAILED');
    assert.match(guarded.message, /排版修改必须保留原文/);
    assert.equal((await request('garbage', { references: [] })).data.error.message, '修改方案未通过内容或版式检查，原稿已保留，请重试');
    const concurrent = await Promise.all(Array.from({ length: 3 }, () => request('slow')));
    assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 200, 429]);
    assert.match(concurrent.find(result => result.status === 429).data.error.message, /已有生成任务进行中/);
    const differentSources = await Promise.all(Array.from({ length: 3 }, (_, i) => request('slow', { headers: { 'X-Forwarded-For': `192.0.2.${i + 1}` } })));
    assert.deepEqual(differentSources.map(result => result.status), [200, 200, 200]);
    const form = new FormData();
    form.append('file', new Blob([await sharp({ create: { width: 4, height: 3, channels: 3, background: '#99bda1' } }).png().toBuffer()], { type: 'image/png' }), 'photo.png');
    const { attachment } = await (await fetch(`http://127.0.0.1:${port}/api/articles/edit/attachments`, { method: 'POST', body: form })).json();
    assert.deepEqual([attachment.width, attachment.height], [4, 3]);
    const inserted = await request('insert-attachment', { references: [], attachments: [{ kind: 'image', name: attachment.name, assetId: attachment.assetId }] });
    assert.equal(inserted.status, 200);
    assert.match(buildAIEdit(article, inserted.data.operations, { assetIds: [attachment.assetId] }).html, new RegExp(attachment.assetId));
    assert.equal((await request('insert-attachment', { references: [] })).data.error.code, 'AI_EDIT_FAILED');
    const imageForm = new FormData();
    imageForm.append('file', new Blob([await sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#99bda1' } }).png().toBuffer()], { type: 'image/png' }), 'photo.png');
    const { asset } = await (await fetch(`http://127.0.0.1:${port}/api/assets`, { method: 'POST', body: imageForm })).json();
    const withImage = articleWithHtml(article, `<section data-node-id="page"><p data-node-id="target">保留选中文字结尾</p><img data-node-id="pic" data-asset-id="${asset.id}" alt="现场照片"></section>`);
    const imageReference = createAIReference(withImage, { kind: 'image', keys: ['html:pic'], text: '现场照片' });
    assert.equal(imageReference.assetId, asset.id);
    const { snapshot, ...sentReference } = imageReference;
    const described = await request('describe-reference', { article: withImage, references: [sentReference] });
    assert.equal(described.status, 200);
    assert.equal(described.data.message, '图中是一片绿色');
    const { assetId, ...withoutImage } = sentReference;
    assert.equal((await request('describe-reference', { article: withImage, references: [withoutImage] })).data.error.code, 'AI_EDIT_FAILED');
    for (const topic of ['vision-generate', 'vision-generate-unsupported']) {
      const response = await fetch(`http://127.0.0.1:${port}/api/articles/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic, targetLength: 600, assetIds: [asset.id] }) });
      const generated = await response.json();
      assert.equal(response.status, 200);
      assert.equal(generated.article.blocks[1].assetId, asset.id);
      assert.equal(generated.article.blocks[1].caption, topic.includes('unsupported') ? undefined : '一片绿色草地');
      assert.equal(generated.meta.visionSkipped, topic.includes('unsupported') || undefined);
    }
    const generate = body => fetch(`http://127.0.0.1:${port}/api/articles/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await (await generate({ topic: 'length-revise', targetLength: 5000 })).json()).error.code, 'INVALID_SETTINGS');
    assert.equal((await (await generate({ topic: 'length-revise', targetLength: 1200.5 })).json()).error.code, 'INVALID_SETTINGS');
    const revised = await (await generate({ topic: 'length-revise', targetLength: 1200 })).json();
    assert.deepEqual([revised.article.settings.targetLength, revised.meta.length.actual, revised.meta.length.within, revised.meta.retried], [1200, 1200, true, true]);
    const missed = await (await generate({ topic: 'length-miss', targetLength: 1200 })).json();
    assert.deepEqual([missed.meta.length.actual, missed.meta.length.within], [600, false]);
    const ambiguous = await request('ambiguous', { references: [] });
    assert.equal(ambiguous.status, 200);
    assert.deepEqual(ambiguous.data.operations, []);
    const stream = async (prompt, options = {}) => {
      const events = [];
      const data = await postStream('http://127.0.0.1:' + port + '/api/articles/edit', { article, prompt, references: [], ...options }, { onEvent: event => events.push(event) }).catch(error => ({ failure: error }));
      return { data, events };
    };
    for (const prompt of ['stream-responses', 'stream-chat']) {
      const { data, events } = await stream(prompt, { aiProvider: 'personal', aiConfig: { baseUrl: 'https://html-test.invalid/v1', apiKey: 'test-only', model: prompt } });
      assert.equal(data.message, '流式“说明”\n第二行');
      assert.deepEqual([data.meta.usage.inputTokens, data.meta.usage.outputTokens], [10, 5]);
      assert.ok(events.length >= 1 && events.every(event => event.type === 'progress' && event.chars > 0));
    }
    assert.equal((await stream('layout')).data.operations[0].type, 'setHtml');
    assert.equal((await stream('stream-rejected')).data.message, '已回退非流式');
    assert.deepEqual((await stream('unsupported-styles')).events.map(event => event.type), ['retry']);
    assert.equal((await stream('stream-failed')).data.failure.code, 'AI_UPSTREAM_ERROR');
    assert.equal((await stream('')).data.failure.code, 'INVALID_EDIT_INPUT');
    assert.equal(partialMessage('{"message":"第一行\\n第二行\\u4e'), '第一行\n第二行');
    assert.equal(partialMessage('{"message":"引号\\"结束'), '引号"结束');
    assert.equal(partialMessage('{"operations":[]'), '');
    for (const route of ['generate', 'design', 'edit']) {
      for (const scenario of ['401', '429', '503', '500-price', 'timeout']) {
        const prompt = scenario === 'timeout' ? `timeout-${route}` : `upstream-${scenario}-${route}`;
        const body = route === 'generate' ? { topic: prompt } : route === 'design' ? { article, mode: 'prompt', prompt } : { article, prompt };
        const response = await fetch(`http://127.0.0.1:${port}/api/articles/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const { error } = await response.json();
        assert.equal(response.status, scenario === 'timeout' ? 504 : 502);
        assert.equal(error.code, scenario === 'timeout' ? 'AI_TIMEOUT' : scenario.includes('price') ? 'AI_UPSTREAM_CONFIG_ERROR' : 'AI_UPSTREAM_ERROR');
        if (/^\d+$/.test(scenario)) assert.match(error.message, new RegExp(`HTTP ${scenario}`));
      }
    }
    const aiConfig = { baseUrl: 'https://html-test.invalid/v1', apiKey: 'test-only', model: 'chat-only' };
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await request('chat-fallback', { aiProvider: 'personal', aiConfig });
      assert.equal(result.status, 200);
      assert.equal(result.data.message, '兼容接口可用');
    }
  } finally {
    if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    const resolved = path.resolve(directory);
    assert.ok(resolved.startsWith(path.resolve(tmpdir()) + path.sep + 'wechat-html-test-'));
    await rm(resolved, { recursive: true, force: true });
  }
});
