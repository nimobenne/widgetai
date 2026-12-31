import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

// Minimal DOM boundary; run the actual dependency-free embed, with network calls replaced.
class Element {
  [key: string]: any;
  children: Element[] = [];
  dataset = {};
  className = '';
  value = '';
  textContent = '';
  attributes: Record<string, string> = {};
  listeners: Record<string, (event: unknown) => unknown> = {};
  style = { setProperty() {} };
  classList = { add: (..._values: string[]) => {}, remove: (..._values: string[]) => {}, toggle: () => {}, contains: () => false };
  constructor(readonly tagName: string) {}
  append(...nodes: Element[]) { this.children.push(...nodes); }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  addEventListener(name: string, fn: (event: unknown) => unknown) { this.listeners[name] = fn; }
  attachShadow() { const shadow = new Element('shadow'); this.shadowRoot = shadow; return shadow; }
  remove() { this.removed = true; }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  focus() {}
  dispatchEvent(event: Event) { (this.events ??= []).push(event.type); }
  reportValidity() { return true; }
  getBoundingClientRect() { return { top: 0 }; }
  querySelectorAll(selector?: string): Element[] {
    const descendants = this.children.filter(node => node instanceof Element).flatMap(node => [node, ...node.querySelectorAll()]);
    return selector === '.handoff' ? descendants.filter(node => node.className === 'handoff') : descendants;
  }
  async submit() { await this.listeners.submit({ preventDefault() {} }); }
}

async function widget(handoff: boolean, answered = false, handoffStatus = 200, lead = '', smallTalk = false, limited = false, configExtra: object = {}) {
  const elements: Element[] = [];
  const make = (tag: string) => { const element = new Element(tag); elements.push(element); return element; };
  const target = make('target');
  const requests: { url: string; body: any }[] = [];
  const script = { src: 'http://localhost/widget.js', dataset: { site: 'widgetai', mode: 'inline', target: '#demo', lead } };
  runInNewContext(await readFile('public/widget.js', 'utf8'), {
    document: { currentScript: script, querySelector: () => target, createElement: make, createElementNS: (_ns: string, tag: string) => make(tag), createTextNode: (text: string) => Object.assign(make('text'), { textContent: text }) },
    location: { href: 'http://localhost/demo', hostname: 'www.client.example' }, URL, CustomEvent,
    crypto: { randomUUID: () => 'test-session' }, CSS: { supports: () => true },
    sessionStorage: { getItem: () => null, setItem() {} }, localStorage: { getItem: () => null },
    window: { addEventListener() {}, innerWidth: 375, matchMedia: () => ({ matches: true }) },
    fetch: async (url: string, options?: RequestInit) => {
      requests.push({ url, body: options?.body ? JSON.parse(String(options.body)) : null });
      if (url.includes('/config')) return Response.json({ handoff, widgetToken: 'test-token', greeting: 'Hello', starters: [], ...configExtra });
      if (lead && url.endsWith(lead)) return Response.json({ ok: true });
      if (url.endsWith('/handoff')) return Response.json({ ok: handoffStatus === 200, message: 'Delivery unavailable' }, { status: handoffStatus });
      if (limited) return Response.json({ message: 'Taking a break', limited: true }, { status: 429 });
      return Response.json({ message: 'The site content does not cover that.', sources: [], answered, smallTalk });
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  const composer = elements.find(node => node.className === 'form')!;
  elements.find(node => node.attributes['aria-label'] === 'Your question')!.value = 'A public project question?';
  await composer.submit();
  await new Promise(resolve => setImmediate(resolve));
  return { elements, requests, form: elements.find(node => node.className === 'handoff') };
}

test('widget hides handoff when config disables it or a reply is answered', async () => {
  assert.equal((await widget(false)).form, undefined);
  assert.equal((await widget(true, true)).form, undefined);
});

test('unanswered widget form has labeled fields, bounded editable question and required consent', async () => {
  const { form } = await widget(true);
  assert.ok(form);
  const fields = form.children.filter(node => node.tagName === 'label');
  assert.deepEqual(fields.slice(0, 3).map(node => node.textContent), ['Email', 'Name (optional)', 'Question']);
  const [email, name, message] = fields.map(node => node.children[0]);
  assert.equal(email.required, true);
  assert.equal(email.maxLength, 254);
  assert.equal(name.maxLength, 100);
  assert.equal(message.maxLength, 1000);
  assert.equal(message.value, 'A public project question?');
  assert.equal(fields[3].children[0].required, true);
});

test('widget submits handoff separately from chat and clears personal fields after success', async () => {
  const { form, requests } = await widget(true);
  const fields = form!.children.filter(node => node.tagName === 'label');
  fields[0].children[0].value = 'visitor@example.com';
  fields[2].children[0].value = 'An edited public question?';
  fields[3].children[0].checked = true;
  await form!.submit();
  assert.deepEqual(requests.at(-1)?.body, { siteId: 'widgetai', sessionId: 'test-session', email: 'visitor@example.com', name: '', message: 'An edited public question?', consent: true });
  assert.equal(requests.filter(req => req.url.endsWith('/api/chat')).length, 1);
  assert.equal(form!.children.length, 1);
  assert.match(form!.children[0].textContent, /Sent to the site owner/);
});

test('widget shows retryable delivery errors and hides forms when the endpoint is unavailable', async () => {
  for (const status of [502, 503]) {
    const { form } = await widget(true, false, status);
    form!.children.find(node => node.textContent === 'Email')!.children[0].value = 'visitor@example.com';
    await form!.submit();
    if (status === 503) assert.equal(form!.hidden, true);
    else assert.match(form!.children.at(-1)!.textContent, /Delivery unavailable/);
  }
});

test('data-lead sends contact details only to the host site, and is offered at any time', async () => {
  const { elements, requests } = await widget(false, true, 200, '/api/subscribe');
  const leave = elements.find(node => node.className === 'leave')!;
  assert.equal(leave.hidden, false);
  leave.listeners.click({});
  const form = elements.find(node => node.className === 'handoff')!;
  const fields = form.children.filter(node => node.tagName === 'label');
  fields[0].children[0].value = 'visitor@example.com';
  fields[3].children[0].checked = true;
  await form.submit();
  assert.equal(requests.at(-1)?.url, 'http://localhost/api/subscribe');
  assert.deepEqual(requests.at(-1)?.body, { intent: 'chat', email: 'visitor@example.com', name: '', message: 'A public project question?', consent: true });
  assert.equal(requests.some(req => req.url.endsWith('/handoff')), false);
  assert.ok(elements.some(node => node.events?.includes('widgetai:lead')));
});

test('at the message cap the contact form opens with the question in it', async () => {
  const { form } = await widget(false, false, 200, '/api/subscribe', false, true);
  assert.equal(form!.children.find(node => node.textContent === 'Question')!.children[0].value, 'A public project question?');
  assert.equal((await widget(false, false, 200, '', false, true)).form, undefined);
});

test('small talk does not open the contact form', async () => {
  assert.equal((await widget(true, false, 200, '', true)).form, undefined);
});

test('the Hookwerk link shows under the chat box only when the site config turns it on', async () => {
  const links = async (hookwerkLink: boolean) => (await widget(false, true, 200, '', false, false, { hookwerkLink })).elements.filter(node => node.tagName === 'a');
  const on = (await links(true)).filter(node => node.textContent === 'Chat by Hookwerk');
  assert.equal(on.length, 1);
  assert.equal(on[0].href, 'https://hookwerk.ca/?utm_source=client.example&utm_medium=footer');
  assert.equal(on[0].target, '_blank');
  assert.equal(on[0].rel, 'noopener noreferrer');
  assert.deepEqual((await links(false)).map(node => node.textContent), ['Built with WidgetAI']);
});
