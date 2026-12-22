'use strict';
/* Telas de TV: gerar e cancelar os links que abrem o resumo do dia sem login. */
const $ = s => document.querySelector(s);
function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) { if (c == null || c === false) continue; n.append(c.nodeType ? c : document.createTextNode(String(c))); }
  return n;
}
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (e) { /* sem corpo */ }
  if (r.status === 401) location.replace('/login?expirou');
  if (!r.ok) throw new Error(j.error || 'Erro ' + r.status);
  return j;
}
const when = t => (t ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).replace(',', '') : 'nunca');
const full = p => location.origin + p;
const say = (text, ok) => { const e = $('#msg'); e.textContent = text; e.className = 'msg ' + (ok ? 'ok' : 'err'); if (ok) setTimeout(() => { if (e.textContent === text) e.textContent = ''; }, 4000); };
async function copy(text) {
  try { await navigator.clipboard.writeText(text); say('Link copiado.', true); }
  catch (e) { say('Não deu para copiar sozinho. Segure o dedo no link para copiar.', false); }
}

let pending = '';
async function load() {
  let list;
  try { list = await api('GET', '/api/tv-links'); }
  catch (e) { $('#fatal').hidden = false; $('#fatal').textContent = e.message; return; }
  const body = $('#list');
  if (!list.length) { body.replaceChildren(h('tr', {}, h('td', { colspan: 4, class: 'empty' }, 'Nenhuma tela ainda.'))); return; }
  body.replaceChildren(...list.map(x => h('tr', {},
    h('th', { scope: 'row' }, x.name),
    h('td', {}, when(x.createdAt)),
    h('td', {}, when(x.lastSeen)),
    h('td', {}, h('div', { class: 'acts' },
      h('button', { class: 'btn small', type: 'button', onclick: () => copy(full(x.path)) }, 'Copiar link'),
      h('a', { class: 'btn small', href: x.path, target: '_blank', rel: 'noopener' }, 'Abrir'),
      h('button', { class: 'btn small danger', type: 'button', onclick: e => cancel(x, e.currentTarget) }, pending === x.id ? 'Confirmar' : 'Cancelar link'))))));
}
/* Cancelar pede um segundo toque no mesmo botão (sem janela de confirmação). */
async function cancel(x, btn) {
  if (pending !== x.id) { pending = x.id; btn.textContent = 'Toque de novo para cancelar'; setTimeout(() => { if (pending === x.id) { pending = ''; load(); } }, 5000); return; }
  pending = '';
  try { await api('DELETE', '/api/tv-links/' + x.id); say('Link "' + x.name + '" cancelado. Essa TV para de mostrar o painel.', true); if ($('#fresh-url').dataset.id === x.id) $('#fresh').hidden = true; }
  catch (e) { say(e.message, false); }
  load();
}
$('#add').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const x = await api('POST', '/api/tv-links', { name: $('#name').value });
    $('#name').value = '';
    const url = full(x.path);
    $('#fresh-url').textContent = url; $('#fresh-url').dataset.id = x.id;
    $('#fresh-open').href = x.path; $('#fresh').hidden = false;
    say('Tela "' + x.name + '" criada.', true);
  } catch (err) { say(err.message, false); }
  load();
});
$('#fresh-copy').addEventListener('click', () => copy($('#fresh-url').textContent));
load();
