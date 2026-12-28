'use strict';
/* Teste de ponta a ponta com serviços de mapa simulados (não usa a internet). */
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const assert = require('assert');

const hav = (a, b) => { const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r; const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2; return 2 * 6371000 * Math.asin(Math.sqrt(s)); };
function hash(s) { let x = 7; for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; }

const CEPS = {
  '13346250': { city: 'Indaiatuba', state: 'SP', street: 'Rua Antonio Martiliano de Campos', neighborhood: 'Jardim Alice', location: { coordinates: { latitude: '-23.1', longitude: '-47.2' } } },
  '79953076': { city: 'Itaquiraí', state: 'MS', street: 'Rua Nelson Touro Cavaleiro', neighborhood: 'Residencial Cidade Jardim' },
  '86430000': { city: 'Ibaiti', state: 'PR', street: '', neighborhood: '', location: { coordinates: { latitude: '-23.85', longitude: '-50.19' } } }
};
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('Content-Type', 'application/json');
  fake.qlog = fake.qlog || []; fake.glog = fake.glog || [];
  let mc;
  if ((mc = u.pathname.match(/^\/cep\/(\d+)$/))) { fake.cepCalls = (fake.cepCalls || 0) + 1; const c = CEPS[mc[1]]; if (!c) { res.statusCode = 404; return res.end('{}'); } return res.end(JSON.stringify(c)); }
  if (/^\/viacep\//.test(u.pathname)) return res.end('{"erro":"true"}');
  if (u.pathname === '/photon/api/') {
    fake.photonCalls = (fake.photonCalls || 0) + 1; fake.lastPhoton = u.searchParams.get('q');
    if (/Erro Digitado/i.test(fake.lastPhoton)) return res.end(JSON.stringify({ features: [
      { geometry: { coordinates: [-50.21, -22.79] }, properties: { name: 'Rua Erro Digitado Certa', city: 'Palmital', state: 'São Paulo', countrycode: 'BR', osm_key: 'highway' } },
      { geometry: { coordinates: [-40.0, -10.0] }, properties: { name: 'Rua Erro Digitado Certa', city: 'Outra Cidade', state: 'Bahia', countrycode: 'BR', osm_key: 'highway' } }] }));
    return res.end('{"features":[]}');
  }
  if (u.pathname === '/google') {
    const address = u.searchParams.get('address'), comp = u.searchParams.get('components'); fake.glog.push({ address, comp, key: u.searchParams.get('key') });
    if (/Negada/i.test(address)) return res.end(JSON.stringify({ status: 'REQUEST_DENIED', error_message: 'chave' }));
    if (/Zero/i.test(address)) return res.end(JSON.stringify({ status: 'ZERO_RESULTS', results: [] }));
    return res.end(JSON.stringify({ status: 'OK', results: [{ formatted_address: address + ' (google)', geometry: { location: { lat: -23.2, lng: -47.3 }, location_type: /Aprox/i.test(address) ? 'GEOMETRIC_CENTER' : 'ROOFTOP' }, address_components: [{ long_name: 'Indaiatuba', short_name: 'Indaiatuba', types: ['locality'] }, { long_name: 'São Paulo', short_name: 'SP', types: ['administrative_area_level_1'] }] }] }));
  }
  if (u.pathname === '/search') {
    const q = u.searchParams.get('q'); fake.geoCalls = (fake.geoCalls || 0) + 1;
    fake.qlog.push(q === null ? JSON.stringify(Object.fromEntries(u.searchParams)) : q);
    const all = fake.qlog[fake.qlog.length - 1];
    if (/Instavel/i.test(all) && (fake.instavel = (fake.instavel || 0) + 1) <= 4) { res.statusCode = 503; return res.end('[]'); }
    if (/Sempre Fora/i.test(all)) { fake.foraCalls = (fake.foraCalls || 0) + 1; res.statusCode = 503; return res.end('[]'); }
    if (q && /Duas Cidades/i.test(q)) return res.end(JSON.stringify([
      { display_name: 'Rua Duas Cidades, Itápolis, SP', lat: '-21.6', lon: '-48.8', address: { city: 'Itápolis', state: 'São Paulo' } },
      { display_name: 'Rua Duas Cidades, Palmital, MG', lat: '-19.8', lon: '-43.9', address: { city: 'Palmital', state: 'Minas Gerais' } },
      { display_name: 'Rua Duas Cidades, Palmital, SP', lat: '-22.79', lon: '-50.21', address: { city: 'Palmital', state: 'São Paulo' } }]));
    if (q && /Erro Digitado/i.test(q)) return res.end('[]');
    if (q && /Teste Estado/i.test(q)) return res.end(JSON.stringify([
      { display_name: 'Rua Teste Estado, 10, SP', lat: '-23.0', lon: '-46.0', address: { state: 'São Paulo', postcode: '12345-000' } },
      { display_name: 'Rua Teste Estado, 10, MS', lat: '-20.0', lon: '-54.0', address: { state: 'Mato Grosso do Sul', postcode: '79953-100' } }]));
    if (q === null) { // busca estruturada
      fake.lastStruct = Object.fromEntries(u.searchParams);
      const street = u.searchParams.get('street') || '';
      if (!/Estranha/i.test(street)) return res.end('[]');
      return res.end(JSON.stringify([{ display_name: street + ', ' + u.searchParams.get('city') + ', ' + (u.searchParams.get('state') || '') + ' (estruturado)', lat: '-19.93', lon: '-44.05' }]));
    }
    if (/Estranha/i.test(q)) return res.end('[]');
    if (/inexistente/i.test(q) || /Fantasma, \d+/i.test(q)) return res.end('[]');
    const x = hash(q);
    return res.end(JSON.stringify([{ display_name: q + ' (simulado)', lat: String(-19.9 + (x % 1000) / 10000), lon: String(-44.0 + ((x >> 8) % 1000) / 10000) }]));
  }
  const m = u.pathname.match(/^\/route\/v1\/driving\/(.+)$/);
  if (m) {
    const pts = m[1].split(';').map(p => p.split(',').map(Number)); // lng,lat
    const legs = []; for (let i = 1; i < pts.length; i++) { const d = hav([pts[i - 1][1], pts[i - 1][0]], [pts[i][1], pts[i][0]]) * 1.2; legs.push({ distance: d, duration: d / 8 }); }
    return res.end(JSON.stringify({ code: 'Ok', routes: [{ distance: legs.reduce((s, l) => s + l.distance, 0), duration: legs.reduce((s, l) => s + l.duration, 0), geometry: { type: 'LineString', coordinates: pts }, legs }] }));
  }
  const mm = u.pathname.match(/^\/match\/v1\/driving\/(.+)$/);
  if (mm) {
    // encaixe simulado: cada ponto 0,0001° ao norte, e o caminho pela "rua" faz uma curva no meio
    fake.matchCalls = (fake.matchCalls || 0) + 1;
    const pts = mm[1].split(';').map(p => p.split(',').map(Number)), on = pts.map(([lng, lat]) => [lng, lat + 0.0001]);
    if (pts.length > 10) { res.statusCode = 400; return res.end(JSON.stringify({ code: 'TooBig', message: 'Too many trace coordinates' })); }
    if (pts.some(([lng]) => lng === -51)) { res.statusCode = 400; return res.end(JSON.stringify({ code: 'NoMatch', message: 'Could not match the trace.' })); }
    const legs = []; for (let i = 1; i < on.length; i++) { const a = on[i - 1], b = on[i], mid = [(a[0] + b[0]) / 2 + 0.001, (a[1] + b[1]) / 2]; legs.push({ distance: hav([a[1], a[0]], [b[1], b[0]]) * 1.1, steps: [{ geometry: { coordinates: [a, mid] } }, { geometry: { coordinates: [mid, b] } }] }); }
    return res.end(JSON.stringify({ code: 'Ok', tracepoints: on.map((c, i) => ({ location: c, matchings_index: 0, waypoint_index: i })), matchings: [{ legs }] }));
  }
  const mtab = u.pathname.match(/^\/table\/v1\/driving\/(.+)$/);
  if (mtab) {
    fake.tableCalls = (fake.tableCalls || 0) + 1;
    if (fake.tableFail) { res.statusCode = 500; return res.end('{}'); }
    const pts = mtab[1].split(';').map(p => p.split(',').map(Number)), distances = pts.map(a => pts.map(b => hav([a[1], a[0]], [b[1], b[0]]) * 1.2));
    return res.end(JSON.stringify({ code: 'Ok', distances, durations: distances.map(r => r.map(x => x / 12)) }));
  }
  if (u.pathname === '/a3') {
    fake.a3auth = req.headers.authorization;
    if (fake.a3status) { res.statusCode = fake.a3status; return res.end('{}'); }
    return res.end(JSON.stringify(fake.a3 || []));
  }
  if (/^\/esri\/tile\//.test(u.pathname)) {
    fake.esriLog = (fake.esriLog || []).concat(req.url);
    if (fake.esriBad) return res.end('{"error":{"code":498}}');
    if (/\/tile\/18\//.test(u.pathname)) { res.statusCode = 404; return res.end('{}'); }
    res.setHeader('Content-Type', 'image/jpeg'); return res.end('ESRI');
  }
  if (/^\/tomtom\/map\//.test(u.pathname)) {
    fake.satLog = (fake.satLog || []).concat(req.url);
    if (fake.satDenied) { res.statusCode = 403; return res.end('{}'); }
    res.setHeader('Content-Type', /sat/.test(u.pathname) ? 'image/jpeg' : 'image/png'); return res.end('IMAGEM');
  }
  let mt;
  if ((mt = u.pathname.match(/^\/tomtom\/search\/2\/geocode\/(.+)\.json$/))) {
    const q = decodeURIComponent(mt[1]); fake.ttlog = (fake.ttlog || []).concat({ q, key: u.searchParams.get('key'), country: u.searchParams.get('countrySet') });
    if (/Chave Ruim/i.test(q)) { res.statusCode = 403; return res.end('{}'); }
    if (fake.ttDown) { res.statusCode = 500; return res.end('{}'); }
    const addr = (type, city, number) => ({ type, position: { lat: -22.79, lon: -50.2 }, matchConfidence: { score: 0.9 }, address: { freeformAddress: q + ' (tomtom)', municipality: city, countrySubdivisionCode: 'SP', countrySubdivisionName: 'São Paulo', postalCode: '19970-000', streetNumber: number } });
    if (/Exata/i.test(q)) return res.end(JSON.stringify({ results: [addr('Geography', 'Palmital', ''), addr('Point Address', 'Palmital', '100')] }));
    if (/So Rua/i.test(q)) return res.end(JSON.stringify({ results: [addr('Street', 'Palmital', '')] }));
    if (/Depois/i.test(q)) return res.end(JSON.stringify({ results: [addr('Point Address', 'Palmital', '9')] }));
    if (/Outra Cidade/i.test(q)) return res.end(JSON.stringify({ results: [addr('Point Address', 'Assis', '7')] }));
    return res.end('{"results":[]}');
  }
  if (u.pathname === '/ors/optimization' && req.method === 'POST') {
    let raw = ''; req.on('data', c => { raw += c; });
    req.on('end', () => {
      const b = JSON.parse(raw); fake.orsLog = (fake.orsLog || []).concat({ body: b, auth: req.headers.authorization });
      if (fake.orsFail) { res.statusCode = 500; return res.end('{}'); }
      const routes = b.vehicles.map(v => ({ vehicle: v.id, steps: [{ type: 'start' }] }));
      b.jobs.slice().reverse().forEach((j, i) => routes[i % routes.length].steps.push({ type: 'job', job: j.id }));
      res.end(JSON.stringify({ code: 0, routes }));
    });
    return;
  }
  res.statusCode = 404; res.end('{}');
});

const wait = ms => new Promise(r => setTimeout(r, ms));
/* Nos testes, as chamadas aos servidores entram com o administrador; rawFetch vai sem login. */
process.env.USUARIOS_INICIAIS = 'Chefe:segredo-teste; Ana:senha-da-ana:HJK4B56';
const rawFetch = globalThis.fetch, cookies = new Map();
const loginAt = async (origin, login, password) => { const r = await rawFetch(origin + '/api/login', { method: 'POST', body: JSON.stringify({ login, password }) }); return { status: r.status, body: await r.json(), raw: r.headers.get('set-cookie') || '', cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const fetch = async (url, opt = {}) => {
  const u = new URL(url); if (u.pathname === '/healthz') return rawFetch(url, opt);
  if (!cookies.has(u.origin)) cookies.set(u.origin, loginAt(u.origin, 'Chefe', 'segredo-teste').then(x => x.cookie));
  return rawFetch(url, { ...opt, headers: { Cookie: await cookies.get(u.origin), ...(opt.headers || {}) } });
};
(async () => {
  await new Promise(r => fake.listen(0, r));
  const fport = fake.address().port, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotas-'));
  const port = 3900 + Math.floor(Math.random() * 90), base = 'http://localhost:' + port;
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: port, DATA_DIR: dir, GEO_GAP_MS: '0', GEO_RETRY_MS: '0', GEO_REQUEUE_MS: '200', PHOTON_URL: 'http://localhost:' + fport + '/photon', NOMINATIM_URL: 'http://localhost:' + fport, OSRM_URL: 'http://localhost:' + fport, CEP_URL: 'http://localhost:' + fport + '/cep', VIACEP_URL: 'http://localhost:' + fport + '/viacep' }, stdio: ['ignore', 'inherit', 'inherit']
  });
  const auth = {};
  const call = async (method, p, body, headers = auth) => {
    const r = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
    return { status: r.status, body: j };
  };
  const ok = (name) => console.log('  ok  ' + name);
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(base + '/healthz'); break; } catch (e) { await wait(100); } }

    for (const [m, p] of [['GET', '/api/state'], ['GET', '/api/events'], ['GET', '/api/users'], ['POST', '/api/plan'], ['GET', '/api/driver/' + 'a'.repeat(24)]]) assert.strictEqual((await rawFetch(base + p, { method: m })).status, 401, p);
    for (const p of ['/', '/app.js', '/m/' + 'a'.repeat(24), '/motorista.html']) { const x = await rawFetch(base + p, { redirect: 'manual' }); assert.strictEqual(x.status, 302, p); assert.match(x.headers.get('location'), /^\/login/); }
    assert.strictEqual((await rawFetch(base + '/login')).status, 200); ok('sem login não abre nada');
    for (const f of ['/favicon.svg', '/favicon.ico', '/apple-touch-icon.png', '/manifest.webmanifest', '/sw.js', '/pwa.js', '/offline.html', '/marca/icone-192.png', '/marca/icone-512.png']) { const fr = await rawFetch(base + f); assert.strictEqual(fr.status, 200, f); }
    assert.strictEqual((await rawFetch(base + '/style.css', { redirect: 'manual' })).status, 302, 'só a marca abre sem login'); { const mf = await (await rawFetch(base + '/manifest.webmanifest')).json(); assert.strictEqual(mf.display, 'standalone'); assert.ok(mf.icons.some(i => i.sizes === '192x192') && mf.icons.some(i => i.purpose === 'maskable')); }
    ok('ícones da marca e app (PWA) abrem sem login');
    assert.strictEqual((await loginAt(base, 'Chefe', 'errada')).status, 401); assert.strictEqual((await loginAt(base, 'ninguem', 'errada')).status, 401); ok('senha errada é recusada');
    assert.strictEqual((await call('GET', '/api/state')).status, 200); ok('senha certa entra');
    const l1 = await loginAt(base, ' chéfe', 'segredo-teste'); assert.strictEqual(l1.status, 200); assert.strictEqual(l1.body.home, '/'); assert.match(l1.raw, /HttpOnly; SameSite=Lax; Max-Age=604800$/);
    assert.match((await rawFetch(base + '/api/login', { method: 'POST', headers: { 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ login: 'Chefe', password: 'segredo-teste' }) })).headers.get('set-cookie'), /; Secure$/); ok('acesso vale 7 dias, em cookie que a página não lê');
    assert.strictEqual((await loginAt(base, 'Ana', 'senha-da-ana')).status, 403); ok('motorista sem veículo cadastrado não entra');
    const trav = await fetch(base + '/..%2fserver.js', { headers: auth }); assert.notStrictEqual(trav.status, 200); ok('bloqueia acesso fora da pasta pública');
    const hdr = await fetch(base + '/', { headers: auth }); assert.notStrictEqual(hdr.headers.get('referrer-policy'), 'no-referrer'); ok('envia o referenciador exigido pelos mapas do OpenStreetMap');
    const idx = await call('GET', '/'); assert.strictEqual(idx.status, 200); assert.match(idx.body, /RASTRO/); ok('serve a página inicial');

    let r = await call('PUT', '/api/settings', { depotAddress: 'Av. Central, 100, Centro', suffix: 'Contagem - MG' });
    assert.strictEqual(r.status, 200); assert.ok(r.body.depot && Math.abs(r.body.depot.lat + 19.9) < 0.2); ok('depósito localizado');

    r = await call('POST', '/api/vehicles', { name: 'Van 1', plate: 'abc1d23', driver: 'Carlos' });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.body.plate, 'ABC1D23'); const v1 = r.body;
    r = await call('POST', '/api/vehicles', { name: 'Van 2', plate: 'HJK4B56', driver: 'Marina' }); const v2 = r.body;
    assert.strictEqual((await call('POST', '/api/vehicles', { name: '' })).status, 400); ok('cadastro de veículos (e valida nome vazio)');
    r = await call('PATCH', '/api/vehicles/' + v2.id, { driver: 'Marina Souza' }); assert.strictEqual(r.body.driver, 'Marina Souza'); ok('edição de veículo');

    r = await call('GET', '/api/geocode?q=' + encodeURIComponent('Rua das Flores, 240, Centro'));
    assert.strictEqual(r.status, 200); assert.ok(r.body.results.length === 1 && /Contagem, MG/.test(r.body.results[0].label)); ok('busca de endereço (usa cidade padrão)');
    r = await call('GET', '/api/geocode?q=' + encodeURIComponent('Rua Fantasma, 55, Centro'));
    assert.ok(r.body.results.length === 1 && r.body.results[0].approx === true); ok('busca cai para a rua quando o número não existe');
    r = await call('GET', '/api/geocode?q=' + encodeURIComponent('Rua Estranha 10, Bairro Novo'));
    assert.ok(r.body.results.length === 1 && /estruturado/.test(r.body.results[0].label) && r.body.results[0].approx === false);
    assert.strictEqual(fake.lastStruct.state, 'Minas Gerais'); assert.strictEqual(fake.lastStruct.city, 'Contagem'); assert.strictEqual(fake.lastStruct.street, '10 Rua Estranha'); ok('busca acha endereço sem vírgula antes do número usando cidade e estado');
    r = await call('PUT', '/api/settings', { depotAddress: 'Depósito marcado', depotLat: -19.9, depotLng: -44.0, depotLabel: 'Depósito marcado' });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.depot.lat, -19.9); ok('depósito definido pelo ponto marcado no mapa');

    const gq = async q => (await call('GET', '/api/geocode?q=' + encodeURIComponent(q))).body.results;
    let pc = fake.photonCalls || 0, res2 = await gq('rua duas cidades 10 palmital');
    assert.deepStrictEqual(res2.map(x => x.label), ['Rua Duas Cidades, Palmital, MG', 'Rua Duas Cidades, Palmital, SP']);
    ok('busca manual descarta rua de mesmo nome em cidade não digitada e ordena pela distância do depósito');
    res2 = await gq('Rua Duas Cidades, 10, Palmital - SP');
    assert.deepStrictEqual(res2.map(x => x.label), ['Rua Duas Cidades, Palmital, SP']); ok('busca manual respeita a UF digitada');
    res2 = await gq('Rua Erro Digitado 15, Palmital SP');
    assert.ok(fake.photonCalls > pc && !/15/.test(fake.lastPhoton)); assert.strictEqual(res2.length, 1);
    assert.match(res2[0].label, /Rua Erro Digitado Certa.*Palmital/); assert.strictEqual(res2[0].approx, true); ok('sem resultado na busca principal, usa o Photon (sem o número) e filtra pela cidade');
    res2 = await gq('CEP 13346-250');
    assert.ok(res2.length >= 1 && /Antonio Martiliano/.test(res2[0].label)); assert.ok(fake.qlog.some(x => /Martiliano/.test(x) && /Indaiatuba/.test(x))); ok('CEP sozinho: busca a rua e a cidade do CEP');
    await gq('R. Pres. Vargas, 200, Palmital SP');
    assert.ok(fake.qlog.some(x => /Rua Presidente Vargas, 200/.test(x))); ok('abreviações na busca manual (R., Pres.)');
    assert.strictEqual((await call('GET', '/api/geocode?q=ab')).status, 400); ok('busca curta é recusada');

    const dep = (await call('GET', '/api/state')).body.depot;
    r = await call('GET', '/api/route?from=' + dep.lat + ',' + dep.lng + '&to=-19.85,-43.95');
    assert.strictEqual(r.status, 200); assert.ok(r.body.distanceM > 1000 && r.body.geometry.length >= 2); ok('rota de prévia pelas ruas');

    r = await call('POST', '/api/deliveries', { client: 'Farmácia Vida', address: 'Av. Brasil, 845', priority: 'alta', lat: -19.88, lng: -43.99, label: 'Av. Brasil' });
    assert.strictEqual(r.body.geoStatus, 'ok'); ok('entrega com ponto escolhido na busca');
    r = await call('POST', '/api/deliveries', { client: 'Padaria', address: 'Rua das Acácias, 12, Bairro Novo' });
    assert.strictEqual(r.status, 201); ok('entrega só com endereço digitado');
    assert.strictEqual((await call('POST', '/api/deliveries', { client: 'x', address: '' })).status, 400); ok('endereço vazio é recusado');

    const rows = [];
    for (let i = 1; i <= 10; i++) rows.push({ client: 'Cliente ' + i, address: 'Rua Teste ' + i + ', ' + (100 + i) + ', Bairro ' + (i % 4), priority: i % 5 === 0 ? 'alta' : 'normal', notes: 'obs ' + i });
    rows.push({ client: 'Sem local', address: 'Rua Inexistente 999' }, { client: 'Aprox', address: 'Rua Fantasma, 77, Centro' }, { client: 'Vazio', address: '' });
    r = await call('POST', '/api/deliveries/import', { rows });
    assert.deepStrictEqual([r.body.created, r.body.skipped], [12, 1]); ok('importação de 13 linhas (1 ignorada por falta de endereço)');
    for (let i = 0; i < 50; i++) { if ((await call('GET', '/api/state')).body.geoPending === 0) break; await wait(100); }
    let st = (await call('GET', '/api/state')).body;
    assert.strictEqual(st.geoPending, 0);
    assert.strictEqual(st.deliveries.filter(d => d.geoStatus === 'falhou').length, 1);
    assert.strictEqual(st.deliveries.find(d => d.client === 'Aprox').approx, true); ok('localização em segundo plano (1 não encontrado, 1 aproximado)');

    r = await call('PATCH', '/api/deliveries/' + st.deliveries.find(d => d.client === 'Sem local').id, { address: 'Rua Real, 10', lat: -19.87, lng: -43.97, label: 'Rua Real' });
    assert.strictEqual(r.body.geoStatus, 'ok'); ok('correção manual de endereço não localizado');

    r = await call('POST', '/api/optimize');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.vehicles, 2); assert.ok(r.body.stops >= 13);
    st = (await call('GET', '/api/state')).body;
    const planned = st.deliveries.filter(d => d.status === 'pendente' && d.geoStatus === 'ok');
    assert.ok(planned.every(d => d.vehicleId && d.order > 0 && d.etaMin > 0)); 
    const per = [v1.id, v2.id].map(id => planned.filter(d => d.vehicleId === id).length); assert.ok(Math.abs(per[0] - per[1]) <= 1);
    for (const id of [v1.id, v2.id]) { const o = planned.filter(d => d.vehicleId === id).map(d => d.order).sort((a, b) => a - b); assert.deepStrictEqual(o, o.map((_, i) => i + 1)); }
    const routes = (await call('GET', '/api/routes')).body; assert.ok(routes[v1.id].geometry.length > 2 && routes[v2.id].distanceM > 0);
    assert.ok(r.body.optimizedKm <= r.body.baselineKm * 1.05); ok('otimização divide as paradas, numera e calcula rotas (' + per.join('+') + ' paradas, ' + r.body.optimizedKm.toFixed(1) + ' km vs ' + r.body.baselineKm.toFixed(1) + ' km)');
    const alta = planned.filter(d => d.priority === 'alta' && d.vehicleId === v1.id).length + planned.filter(d => d.priority === 'alta' && d.vehicleId === v2.id).length;
    assert.ok(alta >= 3); ok('prioridades altas entram na rota');

    // motorista
    const tok = (await call('GET', '/api/state')).body.vehicles.find(v => v.id === v1.id).token;
    assert.strictEqual((await fetch(base + '/m/' + tok)).status, 200); ok('administrador abre a página de um motorista');
    r = await call('GET', '/api/driver/' + tok, null, {});
    assert.strictEqual(r.status, 200); assert.ok(r.body.stops.length > 0 && !('token' in r.body.vehicle)); ok('motorista vê só as próprias paradas');
    assert.strictEqual((await call('GET', '/api/driver/' + 'a'.repeat(24), null, {})).status, 404); ok('link inválido é recusado');
    // jornada: KM inicial, encerrar com KM final, reabrir
    {
      const D = (pth, b) => call('POST', '/api/driver/' + tok + '/' + pth, b, {});
      let g = (await call('GET', '/api/driver/' + tok, null, {})).body; assert.strictEqual(g.shift, null); assert.ok(Array.isArray(g.checks) && g.checks.length);
      assert.strictEqual((await D('shift-end', { km: 100 })).status, 400, 'encerrar sem iniciar');
      assert.strictEqual((await D('shift-start', { km: 'abc' })).status, 400, 'KM inválido');
      assert.strictEqual((await D('shift-start', { date: '2020-01-01', km: 100 })).status, 400, 'só hoje');
      let rs = await D('shift-start', { km: 48230, checks: [g.checks[0], 'inventado'] }); assert.strictEqual(rs.status, 200); assert.deepStrictEqual(rs.body.shift.checks, [g.checks[0]]);
      const t0 = rs.body.shift.startAt; rs = await D('shift-start', { km: 48231 }); assert.strictEqual(rs.body.shift.kmStart, 48231); assert.strictEqual(rs.body.shift.startAt, t0, 'repetir só corrige o KM');
      assert.strictEqual((await D('shift-end', { km: 48000 })).status, 400, 'final menor que inicial'); assert.strictEqual((await D('shift-end', { km: 60000 })).status, 400, 'mais de 3.000 km');
      rs = await D('shift-end', { km: 48326 }); assert.strictEqual(rs.status, 200); assert.ok(rs.body.shift.endAt);
      assert.strictEqual((await D('shift-start', { km: 48400 })).status, 400, 'dia encerrado não reinicia');
      assert.ok((await call('GET', '/api/state')).body.shifts[v1.id + '@' + (await call('GET', '/api/driver/' + tok, null, {})).body.today].kmEnd === 48326, 'escritório vê a jornada');
      assert.strictEqual((await D('shift-reopen', {})).status, 200); g = (await call('GET', '/api/driver/' + tok, null, {})).body; assert.ok(g.shift.startAt && !g.shift.endAt && !g.shift.kmEnd);
      // dia seguinte: último KM vira referência e não aceita menor
      const amanha = new Date(Date.parse(g.today + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
      await D('shift-end', { km: 48330 }); const g2 = (await call('GET', '/api/driver/' + tok + '?date=' + amanha, null, {})).body;
      assert.deepStrictEqual(g2.lastKm, { day: g.today, km: 48330 });
      await D('shift-reopen', {});
    }
    ok('jornada do motorista: KM inicial, encerrar com KM final, reabrir, último KM como referência');
    assert.strictEqual((await call('POST', '/api/driver/' + tok + '/position', { lat: 999, lng: 0 }, {})).status, 400); ok('posição inválida é recusada');
    assert.strictEqual((await call('POST', '/api/driver/' + tok + '/position', { lat: -19.9, lng: -44.0 }, {})).status, 200);
    st = (await call('GET', '/api/state')).body; const sv = st.vehicles.find(v => v.id === v1.id);
    assert.strictEqual(sv.status, 'em_rota'); assert.strictEqual(sv.lat, -19.9); ok('GPS do motorista atualiza a posição do veículo');
    const first = r.body.stops.filter(s => s.status === 'pendente')[0];
    assert.strictEqual((await call('POST', '/api/driver/' + tok + '/deliver', { id: first.id }, {})).status, 200);
    const other = st.deliveries.find(d => d.vehicleId === v2.id);
    assert.strictEqual((await call('POST', '/api/driver/' + tok + '/deliver', { id: other.id }, {})).status, 404); ok('motorista registra entrega e não mexe em entrega de outro veículo');
    assert.strictEqual((await call('GET', '/api/driver/' + tok, null, {})).body.stops.find(s => s.id === first.id).status, 'entregue');

    // tempo real (SSE)
    const ev = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('SSE sem evento')), 4000); let buf = ''; const ac = new AbortController();
      fetch(base + '/api/events', { headers: auth, signal: ac.signal }).then(async resp => {
        const rd = resp.body.getReader(); const dec = new TextDecoder(); let sawState = 0;
        for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value);
          if ((buf.match(/event: state/g) || []).length >= 1 && !sawState) { sawState = 1; call('POST', '/api/driver/' + tok + '/position', { lat: -19.91, lng: -44.01 }, {}); }
          if ((buf.match(/event: state/g) || []).length >= 2) { clearTimeout(t); ac.abort(); resolve(buf); return; } }
      }).catch(e => { if (e.name !== 'AbortError') reject(e); });
    });
    assert.match(ev, /-19\.91/); ok('painel recebe a posição do veículo em tempo real (SSE)');

    // cadastro de clientes
    const waitGeo = async () => { for (let i = 0; i < 60; i++) { if ((await call('GET', '/api/state')).body.geoPending === 0) return; await wait(100); } };
    r = await call('POST', '/api/clients/import', { rows: [
      { code: '1001', client: 'Mercado São João', address: 'Rua Alfa 10, Centro', notes: 'portão azul' },
      { code: '1002', client: 'Açougue Boi Gordo', address: 'Rua Beta 20, Centro' },
      { code: '2001', client: 'Padaria Pão Quente', address: 'Rua Gama 30, Centro' },
      { code: '', client: 'Sem endereço', address: '' }] });
    assert.deepStrictEqual([r.body.created, r.body.updated, r.body.skipped], [3, 0, 1]); ok('importação de clientes (3 cadastrados, 1 sem endereço ignorado)');
    await waitGeo();
    r = await call('POST', '/api/clients/import', { rows: [{ code: '1001', client: 'Mercado São João Ltda', address: 'Rua Alfa 10, Centro' }] });
    assert.deepStrictEqual([r.body.created, r.body.updated], [0, 1]);
    assert.strictEqual((await call('GET', '/api/state')).body.clientCount, 3); ok('reimportar atualiza pelo código, sem duplicar');
    const sr = async q => (await call('GET', '/api/clients/search?q=' + encodeURIComponent(q))).body.results;
    let hits = await sr('1001'); assert.strictEqual(hits[0].code, '1001'); assert.strictEqual(hits[0].name, 'Mercado São João Ltda'); ok('sugestão por código exato vem primeiro');
    hits = await sr('100'); assert.deepStrictEqual(hits.map(x => x.code).sort(), ['1001', '1002']); ok('sugestão por início do código');
    hits = await sr('acougue'); assert.strictEqual(hits[0].name, 'Açougue Boi Gordo'); ok('sugestão por nome ignora acentos e maiúsculas');
    hits = await sr('quente'); assert.strictEqual(hits[0].code, '2001'); ok('sugestão por palavra do meio do nome');
    assert.strictEqual((await sr('zzzz')).length, 0); ok('sem resultado quando nada combina');
    const cl = (await sr('1002'))[0]; assert.strictEqual(cl.geoStatus, 'ok');
    r = await call('POST', '/api/deliveries', { client: cl.name, address: cl.address, clientId: cl.id, lat: cl.lat, lng: cl.lng, label: cl.label });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.body.clientId, cl.id); assert.strictEqual(r.body.code, '1002'); assert.strictEqual(r.body.geoStatus, 'ok'); ok('entrega criada a partir do cliente sugerido');
    r = await call('POST', '/api/deliveries', { client: cl.name, address: cl.address, clientId: cl.id });
    assert.strictEqual(r.status, 409); ok('mesmo cliente duas vezes no dia é recusado');
    assert.strictEqual((await sr('1002'))[0].inRoute, true); ok('sugestão avisa quando o cliente já está na rota');
    r = await call('POST', '/api/clients/import', { rows: [{ code: '3001', client: 'Loja Delta', address: 'Rua Delta 5, Centro' }], alsoDeliver: true });
    assert.strictEqual(r.body.delivered, 1); await waitGeo();
    st = (await call('GET', '/api/state')).body; const dd = st.deliveries.find(d => d.code === '3001');
    assert.ok(dd && dd.geoStatus === 'ok' && dd.lat != null); ok('importar já incluindo na rota de hoje (localização copiada do cliente)');

    // planilha real: endereço sem cidade, CEP completo ou cortado, nome com número na frente
    r = await call('PUT', '/api/settings', { suffix: 'Contagem - MG' });
    const xrows = [
      { code: '5001', client: '30.201.654 FULANO TESTE (BETO)', street: 'RUA ANTONIO MARTILIANO DE CAMPOS,438', bairro: 'JARDIM ALICE', cep: '13346250' },
      { code: '5002', client: 'BELTRANO COM 05912589943', street: 'AV. PROF. FRANCISCO MORATO, 2203 APT.31', bairro: 'BUTANTAM', cep: '055133' },
      { code: '5003', client: 'CICLANO ESTADO', street: 'RUA TESTE ESTADO, 10', bairro: 'CENTRO', cep: '79953076' },
      { code: '5004', client: 'SEM RUA', street: ' ,', bairro: '', cep: '86430000' },
      { code: '5005', client: 'NAO EXISTE', street: 'RUA INEXISTENTE 5', bairro: 'JARDIM X', cep: '04321100' },
      { code: '285', client: 'CARGA TOTAL - LEO', street: '', bairro: '', cep: '' }];
    fake.qlog.length = 0;
    r = await call('POST', '/api/clients/import', { rows: xrows });
    assert.deepStrictEqual([r.body.created, r.body.skipped], [5, 1]); assert.deepStrictEqual(r.body.skippedNames, ['CARGA TOTAL - LEO']); ok('linha sem endereço nem CEP é ignorada e avisada pelo nome');
    await waitGeo(); await wait(300);
    const get5 = async q => (await sr(q))[0];
    let c1 = await get5('5001');
    assert.strictEqual(c1.name, 'FULANO TESTE (BETO)'); ok('número de cadastro na frente do nome é removido');
    assert.strictEqual((await get5('5002')).name, 'BELTRANO COM'); ok('CPF no fim do nome é removido');
    assert.strictEqual(c1.address, 'Rua Antonio Martiliano de Campos, 438 · Jardim Alice · Indaiatuba/SP'); ok('endereço limpo com cidade e estado vindos do CEP');
    assert.ok(fake.qlog.some(x => x.includes('"street":"438 Rua Antonio Martiliano de Campos"') && x.includes('"city":"Indaiatuba"') && x.includes('"state":"São Paulo"'))); ok('busca usa rua, número, cidade e estado do CEP');
    assert.ok(!fake.qlog.some(x => /Contagem/.test(x) && /Martiliano|Francisco Morato|Teste Estado/.test(x))); ok('cidade padrão não é misturada quando o CEP já diz onde fica');
    assert.ok(fake.qlog.some(x => /Francisco Morato, 2203/.test(x) && /São Paulo/.test(x)) && !fake.qlog.some(x => /APT/i.test(x))); ok('CEP cortado ainda indica o estado; complemento (APT) é descartado');
    const c3 = (await call('GET', '/api/clients/search?q=5003')).body.results[0];
    assert.ok(Math.abs(c3.lat + 20.0) < 0.01); ok('entre dois resultados escolhe o do estado do CEP');
    const c4 = (await call('GET', '/api/clients/search?q=5004')).body.results[0];
    assert.strictEqual(c4.geoStatus, 'ok'); assert.strictEqual(c4.geoSource, 'cep'); assert.strictEqual(c4.approx, true); ok('cliente só com CEP completo usa a posição do CEP, marcada como aproximada');
    const fl = (await call('GET', '/api/clients/failed')).body;
    assert.strictEqual(fl.total, 1); assert.strictEqual(fl.clients[0].code, '5005'); ok('cliente não localizado aparece na lista de falhas');
    r = await call('PATCH', '/api/clients/' + fl.clients[0].id, { lat: -19.95, lng: -44.05 });
    assert.strictEqual(r.status, 200); assert.strictEqual((await call('GET', '/api/clients/failed')).body.total, 0);
    const c5 = (await call('GET', '/api/clients/search?q=5005')).body.results[0]; assert.strictEqual(c5.geoSource, 'manual'); ok('ponto marcado à mão fica salvo no cadastro');
    r = await call('POST', '/api/clients/import', { rows: xrows.slice(0, 5) });
    assert.deepStrictEqual([r.body.created, r.body.updated], [0, 5]); const before = fake.geoCalls; await wait(400); assert.strictEqual(fake.geoCalls, before);
    assert.strictEqual((await get5('5005')).geoSource, 'manual'); ok('reimportar a mesma planilha não refaz buscas nem apaga o ponto marcado');
    fake.cepCalls = 0; r = await call('POST', '/api/clients/import', { rows: [{ code: '5006', client: 'OUTRO', street: 'RUA BETA 20', bairro: 'CENTRO', cep: '13346250' }] }); await waitGeo();
    assert.strictEqual(fake.cepCalls || 0, 0); ok('consulta de CEP repetida vem da memória');
    r = await call('PATCH', '/api/clients/' + c5.id, { street: 'RUA TESTE ESTADO, 12', cep: '79953076' }); await waitGeo(); await wait(300);
    assert.ok(Math.abs((await get5('5005')).lat + 20.0) < 0.01); ok('corrigir o endereço de um cliente busca de novo');

    r = await call('POST', '/api/clients/import', { rows: [
      { code: '7001', client: 'Cliente Instavel', street: 'Rua Instavel 10', city: 'Contagem', uf: 'MG' },
      { code: '7002', client: 'Cliente Fora', street: 'Rua Sempre Fora 20', city: 'Contagem', uf: 'MG' }] });
    for (let i = 0; i < 100 && (await call('GET', '/api/state')).body.geoPending; i++) await wait(100);
    const ci = (await call('GET', '/api/clients/search?q=7001')).body.results[0];
    assert.strictEqual(ci.geoStatus, 'ok'); assert.ok(fake.instavel >= 5); ok('serviço de busca falhando por um tempo: espera, tenta de novo e localiza o cliente');
    const cf = (await call('GET', '/api/clients/failed')).body.clients.find(x => x.code === '7002');
    assert.ok(cf && /indisponível/.test(cf.error)); assert.strictEqual(fake.foraCalls, 9); ok('serviço sempre fora: desiste após 3 rodadas de 3 tentativas e avisa');

    // motorista monta a rota e lança pedidos
    const dv = (a, b) => call(b === undefined ? 'GET' : 'POST', '/api/driver/' + tok + (a ? '/' + a : ''), b, {});
    r = await call('POST', '/api/clients/import', { rows: [{ code: '7001', client: 'Bar do Zé', address: 'Rua Epsilon 70, Centro' }, { code: '7002', client: 'Lanchonete Boa', address: 'Rua Zeta 80, Centro' }] });
    await waitGeo();
    r = await dv('clients?q=7001'); assert.strictEqual(r.status, 200); const ze = r.body.results.find(c => c.code === '7001');
    assert.ok(ze && !ze.inMyRoute && !ze.inOtherRoute); ok('motorista busca clientes do cadastro');
    assert.strictEqual((await dv('stop', { clientId: ze.id })).status, 201);
    assert.strictEqual((await dv('stop', { clientId: ze.id })).status, 409); ok('motorista inclui cliente na rota (e não duplica)');
    assert.strictEqual((await dv('stop', { client: 'Cliente Avulso', address: '' })).status, 400);
    r = await dv('stop', { client: 'Cliente Avulso', address: 'Rua Eta 90, Centro' }); assert.strictEqual(r.status, 201); const avulso = r.body.id;
    for (let i = 0; i < 40; i++) { const s = (await dv('')).body.stops.find(x => x.id === avulso); if (s.geoStatus === 'ok') break; await wait(100); }
    let me = (await dv('')).body, myPend = me.stops.filter(s => s.status === 'pendente');
    assert.deepStrictEqual(myPend.slice(-2).map(s => s.client), ['Bar do Zé', 'Cliente Avulso']);
    assert.ok(myPend.slice(-2).every(s => s.canRemove) && me.stops.find(s => s.id === avulso).geoStatus === 'ok'); ok('motorista inclui cliente sem cadastro (endereço localizado)');
    assert.strictEqual((await dv('stop-move', { id: avulso, dir: -1 })).status, 200);
    me = (await dv('')).body; myPend = me.stops.filter(s => s.status === 'pendente');
    assert.deepStrictEqual(myPend.slice(-2).map(s => s.client), ['Cliente Avulso', 'Bar do Zé']);
    assert.deepStrictEqual(me.stops.map(s => s.order), me.stops.map((_, i) => i + 1)); ok('motorista muda a ordem das paradas');
    const dispatcherStop = myPend.find(s => !s.canRemove);
    if (dispatcherStop) { assert.strictEqual((await dv('stop-remove', { id: dispatcherStop.id })).status, 403); ok('motorista não retira parada definida pelo despachante'); }
    await wait(600);
    let rts = (await call('GET', '/api/routes')).body; assert.ok(rts[v1.id] && rts[v1.id].byDriver && rts[v1.id].distanceM > 0); ok('rota do motorista é traçada e aparece no painel');
    const drvBefore = (await dv('')).body.stops.map(s => s.id + ':' + s.order).join();
    r = await call('POST', '/api/optimize'); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.vehicles, 1);
    assert.strictEqual((await dv('')).body.stops.map(s => s.id + ':' + s.order).join(), drvBefore);
    rts = (await call('GET', '/api/routes')).body; assert.ok(rts[v1.id] && rts[v2.id]); ok('"Otimizar rotas" respeita a rota montada pelo motorista');
    // motorista otimiza a própria rota: embaralha, otimiza e confere que não piorou
    const pendIds = () => dv('').then(x => x.body.stops.filter(s => s.status === 'pendente'));
    let pl = await pendIds(); assert.ok(pl.length >= 3);
    for (let k = 0; k < 3; k++) await dv('stop-move', { id: pl[pl.length - 1].id, dir: -1 });
    r = await dv('optimize', {}); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.stops >= 2 && r.body.afterKm <= r.body.beforeKm + 1e-9);
    me = (await dv('')).body;
    assert.deepStrictEqual(me.stops.map(s => s.order), me.stops.map((_, i) => i + 1));
    assert.ok(me.stops.filter(s => s.status === 'entregue').every((s, i) => s.order === i + 1)); ok('motorista otimiza a própria rota (' + r.body.beforeKm.toFixed(1) + ' km → ' + r.body.afterKm.toFixed(1) + ' km)');
    st = (await call('GET', '/api/state')).body; assert.ok(st.deliveries.filter(d => d.vehicleId === v1.id && d.status === 'pendente').every(d => d.byDriver));
    r = await call('POST', '/api/optimize'); assert.strictEqual(r.body.vehicles, 1); ok('rota otimizada pelo motorista fica com ele');
    assert.strictEqual((await call('POST', '/api/driver/' + v2.token + '/optimize', {}, {})).status, 200); ok('outro motorista também otimiza a própria rota');
    // painel inclui entrega na rota montada pelo motorista
    assert.strictEqual((await call('POST', '/api/deliveries', { client: 'Do Painel', address: 'Rua Theta 5, Centro', vehicleId: 'f'.repeat(24) })).status, 400);
    r = await call('POST', '/api/deliveries', { client: 'Do Painel', address: 'Rua Theta 5, Centro', lat: -19.95, lng: -44.05, vehicleId: v1.id });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body)); const painelId = r.body.id;
    me = (await dv('')).body; myPend = me.stops.filter(s => s.status === 'pendente');
    assert.strictEqual(myPend[myPend.length - 1].id, painelId); assert.ok(!myPend[myPend.length - 1].canRemove);
    assert.deepStrictEqual(me.stops.map(s => s.order), me.stops.map((_, i) => i + 1));
    st = (await call('GET', '/api/state')).body; assert.ok(st.deliveries.find(d => d.id === painelId).byDriver);
    await wait(600); rts = (await call('GET', '/api/routes')).body; assert.ok(rts[v1.id] && rts[v1.id].geometry.length >= 2);
    await call('POST', '/api/optimize'); // os dois veículos estão com rota do motorista: não muda nada
    assert.strictEqual((await call('GET', '/api/state')).body.deliveries.find(d => d.id === painelId).vehicleId, v1.id); ok('painel inclui entrega no fim da rota montada pelo motorista');
    r = await call('POST', '/api/deliveries', { client: 'Sem Geo Ainda', address: 'Rua Iota 6, Centro', vehicleId: v1.id }); assert.strictEqual(r.status, 201);
    const semGeo = r.body.id;
    for (let i = 0; i < 40; i++) { const s = (await dv('')).body.stops.find(x => x.id === semGeo); if (s && s.geoStatus === 'ok') break; await wait(100); }
    assert.strictEqual((await dv('')).body.stops.find(x => x.id === semGeo).geoStatus, 'ok'); ok('entrega do painel sem coordenadas entra na rota e é localizada');
    assert.strictEqual((await call('PATCH', '/api/deliveries/' + semGeo, { vehicleId: v2.id })).status, 200);
    assert.ok(!(await dv('')).body.stops.some(s => s.id === semGeo));
    assert.ok((await call('GET', '/api/driver/' + v2.token, null, {})).body.stops.some(s => s.id === semGeo)); ok('painel move entrega para a rota de outro veículo');
    assert.strictEqual((await call('PATCH', '/api/deliveries/' + semGeo, { vehicleId: '' })).status, 200);
    assert.ok(!(await call('GET', '/api/driver/' + v2.token, null, {})).body.stops.some(s => s.id === semGeo)); ok('painel retira entrega da rota');
    assert.strictEqual((await call('DELETE', '/api/deliveries/' + painelId)).status, 200);
    assert.ok((await dv('order', { items: [] })).status >= 400); ok('lançamento de pedidos foi removido');
    assert.strictEqual((await dv('stop-remove', { id: avulso })).status, 200);
    assert.ok(!(await dv('')).body.stops.some(s => s.id === avulso)); ok('motorista retira parada que incluiu');

    // ---------- planejamento por dia ----------
    const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    st = (await call('GET', '/api/state')).body;
    const today = st.today, tomorrow = addDays(today, 1), after = addDays(today, 2);
    assert.match(today, /^\d{4}-\d{2}-\d{2}$/); assert.ok(st.deliveries.every(d => d.date === today)); ok('entregas sem data entram no dia de hoje');
    const snapToday = () => call('GET', '/api/state').then(x => x.body.deliveries.filter(d => d.date === today).map(d => d.id + ':' + d.vehicleId + ':' + d.order).sort().join());
    const snapBefore = await snapToday();
    const mk = (n, date) => call('POST', '/api/deliveries', { client: 'Amanhã ' + n, address: 'Rua Plan ' + n, lat: -19.9 + n / 100, lng: -44.0 + n / 100, date });
    for (let i = 1; i <= 4; i++) assert.strictEqual((await mk(i, tomorrow)).status, 201);
    r = await mk(5, after); const dAfter = r.body.id; assert.strictEqual(r.body.date, after);
    r = await call('POST', '/api/optimize', { date: tomorrow }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.stops, 4); assert.strictEqual(r.body.date, tomorrow);
    st = (await call('GET', '/api/state')).body;
    assert.ok(st.deliveries.filter(d => d.date === tomorrow).every(d => d.vehicleId && d.order > 0));
    assert.strictEqual(st.deliveries.find(d => d.id === dAfter).vehicleId, null);
    assert.strictEqual(await snapToday(), snapBefore); ok('"Otimizar rotas" roteiriza só as entregas do dia escolhido');
    let rt1 = (await call('GET', '/api/routes?date=' + tomorrow)).body, rt0 = (await call('GET', '/api/routes?date=' + today)).body;
    assert.ok(Object.keys(rt1).length >= 1 && rt0[v1.id]); assert.deepStrictEqual((await call('GET', '/api/routes')).body, rt0); ok('rotas guardadas por dia (sem data = hoje)');
    const tmr = st.deliveries.filter(d => d.date === tomorrow);
    r = await call('PATCH', '/api/deliveries/' + tmr[0].id, { date: after }); assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.date, after); assert.strictEqual(r.body.vehicleId, null); ok('mudar o dia tira a entrega da rota do dia antigo');
    r = await call('POST', '/api/deliveries/move', { ids: [tmr[1].id, tmr[2].id], date: after }); assert.strictEqual(r.body.moved, 2);
    st = (await call('GET', '/api/state')).body; assert.strictEqual(st.deliveries.filter(d => d.date === after).length, 4);
    assert.deepStrictEqual(st.deliveries.filter(d => d.date === tomorrow && d.vehicleId).map(d => d.order), [1]); ok('planejamento move várias entregas de dia e renumera a rota que ficou');

    // ---------- entregas do dia: situação registrada pelo motorista ----------
    r = await dv('stop', { clientId: ze.id, date: tomorrow }); assert.strictEqual(r.status, 201); const zeTomorrow = r.body.id;
    assert.strictEqual((await dv('stop', { clientId: ze.id, date: addDays(today, -1) })).status, 400); ok('motorista inclui cliente em dia futuro, não no passado');
    r = await call('GET', '/api/driver/' + tok + '?date=' + tomorrow, null, {}); assert.strictEqual(r.body.date, tomorrow);
    assert.ok(r.body.stops.some(s => s.id === zeTomorrow) && r.body.stops.length < (await dv('')).body.stops.length + 5);
    me = (await dv('')).body; assert.strictEqual(me.date, today); assert.ok(!me.stops.some(s => s.id === zeTomorrow)); ok('motorista vê as entregas do dia escolhido (padrão: hoje)');
    assert.strictEqual((await dv('status', { id: zeTomorrow, status: 'entregue' })).status, 400); ok('entrega de dia futuro não pode ser registrada');
    let open = me.stops.filter(s => s.status === 'pendente'); assert.ok(open.length >= 3, 'paradas abertas: ' + open.length);
    assert.strictEqual((await dv('status', { id: open[0].id, status: 'em_andamento' })).status, 200);
    assert.strictEqual((await dv('status', { id: open[1].id, status: 'em_andamento' })).status, 200);
    me = (await dv('')).body;
    assert.strictEqual(me.stops.find(s => s.id === open[0].id).status, 'pendente'); assert.strictEqual(me.stops.find(s => s.id === open[1].id).status, 'em_andamento'); ok('uma entrega em andamento por vez');
    assert.strictEqual((await dv('status', { id: open[1].id, status: 'nao_entregue' })).status, 400);
    assert.strictEqual((await dv('status', { id: open[1].id, status: 'nao_entregue', reason: 'Outro' })).status, 400);
    assert.strictEqual((await dv('status', { id: open[1].id, status: 'nao_entregue', reason: 'Cliente ausente', note: 'portão fechado' })).status, 200);
    assert.strictEqual((await dv('status', { id: open[0].id, status: 'entregue' })).status, 200);
    me = (await dv('')).body; const nok = me.stops.find(s => s.id === open[1].id);
    assert.deepStrictEqual([nok.status, nok.failReason, nok.failNote], ['nao_entregue', 'Cliente ausente', 'portão fechado']);
    assert.ok(me.stops.find(s => s.id === open[0].id).deliveredAt > 0); ok('motorista registra entregue e não entregue (motivo obrigatório)');
    assert.strictEqual((await dv('status', { id: open[0].id, status: 'pendente' })).status, 200);
    assert.strictEqual((await dv('')).body.stops.find(s => s.id === open[0].id).status, 'pendente');
    assert.strictEqual((await dv('status', { id: open[0].id, status: 'entregue' })).status, 200); ok('motorista desfaz um registro feito por engano');
    assert.strictEqual((await dv('deliver', { id: open[2].id })).status, 200);
    assert.strictEqual((await dv('')).body.stops.find(s => s.id === open[2].id).status, 'entregue'); ok('botão antigo "Entreguei" continua funcionando');
    assert.strictEqual((await call('PATCH', '/api/deliveries/' + open[0].id, { date: tomorrow })).status, 400);
    assert.strictEqual((await call('PATCH', '/api/deliveries/' + open[0].id, { vehicleId: v2.id })).status, 400);
    r = await call('POST', '/api/deliveries/move', { ids: [open[0].id], date: tomorrow }); assert.strictEqual(r.body.moved, 0); ok('entrega concluída não muda de dia nem de veículo');

    // ---------- planejado x realizado ----------
    const rep = async (f, t) => (await call('GET', '/api/report?from=' + f + '&to=' + t)).body;
    st = (await call('GET', '/api/state')).body;
    const todays = st.deliveries.filter(d => d.date === today);
    let rp = await rep(today, after);
    assert.strictEqual(rp.days.length, 3); assert.strictEqual(rp.days[0].planned, todays.length);
    assert.strictEqual(rp.days[0].delivered, todays.filter(d => d.status === 'entregue').length);
    assert.strictEqual(rp.days[0].failed, 1); assert.strictEqual(rp.days[0].open, todays.filter(d => d.status === 'pendente' || d.status === 'em_andamento').length);
    assert.strictEqual(rp.total.planned, rp.days.reduce((t, d) => t + d.planned, 0));
    assert.deepStrictEqual(rp.reasons, [{ reason: 'Cliente ausente', count: 1 }]);
    assert.ok(rp.vehicles.some(v => v.id === v1.id && v.delivered >= 2)); ok('planejado x realizado por dia, por veículo e por motivo');
    assert.strictEqual((await call('GET', '/api/report?from=' + today + '&to=' + addDays(today, 200))).status, 400); ok('relatório limita o período');

    // ---------- enviar não entregues para o dia seguinte ----------
    const v1Left = (await dv('')).body.stops.filter(s => s.status === 'pendente' || s.status === 'em_andamento' || s.status === 'nao_entregue');
    r = await dv('carry', { date: today }); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.sent, v1Left.length); assert.strictEqual(r.body.next, tomorrow);
    me = (await dv('')).body;
    assert.ok(me.stops.every(s => s.status === 'entregue' || (s.status === 'nao_entregue' && s.rescheduled)));
    st = (await call('GET', '/api/state')).body;
    const copies = st.deliveries.filter(d => d.date === tomorrow && d.rescheduledFrom);
    assert.ok(copies.length >= v1Left.length - 1 && copies.every(d => d.status === 'pendente' && d.vehicleId === v1.id));
    assert.strictEqual(st.deliveries.filter(d => d.date === tomorrow && d.clientId === ze.id).length, 1); ok('motorista envia o que não entregou para amanhã (histórico de hoje fica como não entregue)');
    rp = await rep(today, today);
    assert.strictEqual(rp.days[0].planned, todays.length); assert.ok(rp.reasons.some(x => x.reason === 'Reagendada'));
    assert.strictEqual((await dv('carry', { date: today })).body.sent, 0); ok('reenviar não duplica');
    const v2Left = st.deliveries.filter(d => d.date === today && d.vehicleId === v2.id && (d.status === 'pendente' || d.status === 'em_andamento')).length;
    r = await call('POST', '/api/day/carry-over', { date: today }); assert.strictEqual(r.status, 200); assert.ok(r.body.sent >= v2Left);
    assert.strictEqual((await call('POST', '/api/day/carry-over', { date: after })).status, 400); ok('painel envia não entregues de todos os veículos (só de hoje para trás)');
    st = (await call('GET', '/api/state')).body;
    const histToday = st.deliveries.filter(d => d.date === today).length, openTomorrow = st.deliveries.filter(d => d.date === tomorrow && d.status === 'pendente').length;
    r = await call('POST', '/api/day/delete-open', { date: tomorrow }); assert.strictEqual(r.body.deleted, openTomorrow);
    st = (await call('GET', '/api/state')).body;
    assert.strictEqual(st.deliveries.filter(d => d.date === tomorrow).length, 0); assert.strictEqual(st.deliveries.filter(d => d.date === today).length, histToday);
    assert.ok(st.deliveries.filter(d => d.date === today && d.rescheduledTo).length === 0); ok('excluir pendentes do dia não toca no histórico');

    // ---------- clientes no mapa e telefone ----------
    r = await call('POST', '/api/clients/import', { rows: [{ code: '7001', client: 'Bar do Zé', street: 'Rua Epsilon 70', bairro: 'Centro', phone: '(31) 99999-1234 / 3333-4444' }] });
    assert.strictEqual(r.body.updated, 1);
    r = await call('GET', '/api/clients/map?date=' + today); assert.strictEqual(r.status, 200);
    const zm = r.body.clients.find(c => c.code === '7001');
    assert.ok(zm && zm.phone === '(31) 99999-1234 / 3333-4444' && zm.inDay === true && zm.lat != null); assert.ok(r.body.total >= r.body.clients.length); ok('mapa de clientes com telefone e marcação de quem está no dia');
    assert.strictEqual((await dv('')).body.stops.find(s => s.code === '7001').phone, '(31) 99999-1234 / 3333-4444'); ok('motorista vê o telefone do cliente');
    r = await call('POST', '/api/deliveries', { clientId: zm.id, client: zm.name, address: zm.address, date: after }); assert.strictEqual(r.status, 201); assert.strictEqual(r.body.geoStatus, 'ok');
    assert.strictEqual((await call('POST', '/api/deliveries', { clientId: zm.id, client: zm.name, address: zm.address, date: after })).status, 409); ok('incluir cliente do mapa nas entregas de um dia (sem duplicar no mesmo dia)');
    // Google (opcional)
    const gport = port + 100, gdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotasg-'));
    const gsrv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: gport, DATA_DIR: gdir, GEO_GAP_MS: '0', GOOGLE_MAPS_KEY: 'CHAVE-TESTE', PHOTON_URL: '', GOOGLE_GEOCODE_URL: 'http://localhost:' + fport + '/google', CEP_URL: 'http://localhost:' + fport + '/cep', VIACEP_URL: 'http://localhost:' + fport + '/viacep' }, stdio: ['ignore', 'ignore', 'inherit'] });
    try {
      const gb = 'http://localhost:' + gport; for (let i = 0; i < 50; i++) { try { await fetch(gb + '/healthz'); break; } catch (e) { await wait(100); } }
      const gcall = (m, p2, b) => fetch(gb + p2, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(x => x.json());
      await gcall('POST', '/api/clients/import', { rows: [
        { code: '1', client: 'G1', street: 'RUA ANTONIO MARTILIANO DE CAMPOS,438', bairro: 'JARDIM ALICE', cep: '13346250' },
        { code: '2', client: 'G2', street: 'RUA ZERO 5', bairro: 'X', cep: '' },
        { code: '3', client: 'G3', street: 'RUA APROX 9', bairro: 'X', cep: '' }] });
      let gs; for (let i = 0; i < 60; i++) { gs = await gcall('GET', '/api/state'); if (!gs.geoPending) break; await wait(100); }
      const g1 = (await gcall('GET', '/api/clients/search?q=1')).results.find(x => x.code === '1'), g3 = (await gcall('GET', '/api/clients/search?q=3')).results.find(x => x.code === '3');
      assert.strictEqual(g1.geoSource, 'google'); assert.strictEqual(g1.approx, false); assert.strictEqual(g3.approx, true);
      assert.ok(fake.glog.some(x => x.comp === 'country:BR|postal_code:13346-250' && x.key === 'CHAVE-TESTE' && /438/.test(x.address))); ok('com chave do Google: usa o Google, com CEP e número, e marca posição aproximada');
      assert.strictEqual(gs.clientFailed, 1); ok('Google sem resultado vira cliente não localizado');
      await gcall('POST', '/api/clients/import', { rows: [{ code: '4', client: 'G4', street: 'RUA NEGADA 1', bairro: 'X', cep: '' }] }); await wait(500);
      const gf = (await gcall('GET', '/api/clients/failed')).clients.find(x => x.code === '4'); assert.match(gf.error, /Chave do Google recusada/); ok('chave do Google recusada gera mensagem clara');
    } finally { gsrv.kill(); }

    // TomTom, OpenRouteService e posição aprendida nas entregas
    const tport = port + 300, tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotast-')), F = 'http://localhost:' + fport;
    const tsrv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: tport, DATA_DIR: tdir, GEO_GAP_MS: '0', GEO_RETRY_MS: '0', TOMTOM_API_KEY: 'TT-TESTE', TOMTOM_URL: F + '/tomtom', TOMTOM_GAP_MS: '0', ORS_API_KEY: 'ORS-TESTE', ORS_URL: F + '/ors', PHOTON_URL: '', NOMINATIM_URL: F, OSRM_URL: F, CEP_URL: F + '/cep', VIACEP_URL: F + '/viacep' }, stdio: ['ignore', 'ignore', 'inherit'] });
    try {
      const tb = 'http://localhost:' + tport; for (let i = 0; i < 50; i++) { try { await fetch(tb + '/healthz'); break; } catch (e) { await wait(100); } }
      const tcall = async (m, p2, b) => { const x = await fetch(tb + p2, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: x.status, body: await x.json() }; };
      await tcall('PUT', '/api/settings', { depotAddress: 'Depósito', depotLat: -22.8, depotLng: -50.22, depotLabel: 'Depósito' });
      const row = (code, client, street) => ({ code, client, street, bairro: 'Centro', cep: '19970000', city: 'Palmital', uf: 'SP' });
      await tcall('POST', '/api/clients/import', { rows: [row('T1', 'Exata', 'RUA EXATA 100'), row('T2', 'So Rua', 'RUA SO RUA 5'), row('T3', 'Outra', 'RUA OUTRA CIDADE 7'), row('T4', 'Ruim', 'RUA CHAVE RUIM 1')] });
      for (let i = 0; i < 80; i++) { if (!(await tcall('GET', '/api/state')).body.geoPending) break; await wait(100); }
      const tc = async code => (await tcall('GET', '/api/clients/search?q=' + code)).body.results.find(x => x.code === code);
      const t1 = await tc('T1'), t2 = await tc('T2'), t3 = await tc('T3');
      assert.strictEqual(t1.geoSource, 'tomtom'); assert.strictEqual(t1.approx, false); assert.ok(Math.abs(t1.lat + 22.79) < 1e-6);
      assert.strictEqual(t2.geoSource, 'tomtom'); assert.strictEqual(t2.approx, true);
      assert.ok(fake.ttlog.length >= 4 && fake.ttlog.every(x => x.key === 'TT-TESTE' && x.country === 'BR')); ok('com chave do TomTom: número exato vira posição certa, só a rua fica aproximada');
      assert.strictEqual(t3.geoSource, 'osm'); ok('resultado do TomTom em outra cidade é descartado e o OpenStreetMap assume');
      assert.match((await tcall('GET', '/api/clients/failed')).body.clients.find(x => x.code === 'T4').error, /Chave do TomTom recusada/); ok('chave do TomTom recusada gera mensagem clara');

      const va = (await tcall('POST', '/api/vehicles', { name: 'Carro 1' })).body, vb = (await tcall('POST', '/api/vehicles', { name: 'Carro 2' })).body;
      const dl = {};
      for (const c of [t1, t2, t3]) dl[c.code] = (await tcall('POST', '/api/deliveries', { clientId: c.id, client: c.name, address: c.address })).body.id;
      let o = await tcall('POST', '/api/optimize', {});
      assert.strictEqual(o.status, 200); assert.strictEqual(o.body.engine, 'ors');
      const lastOrs = fake.orsLog[fake.orsLog.length - 1];
      assert.strictEqual(lastOrs.auth, 'ORS-TESTE'); assert.strictEqual(lastOrs.body.jobs.length, 3); assert.deepStrictEqual(lastOrs.body.vehicles.map(v => v.capacity[0]), [2, 2]);
      let tst = (await tcall('GET', '/api/state')).body;
      assert.ok(Object.values(dl).every(id => { const d = tst.deliveries.find(x => x.id === id); return d.vehicleId && d.order > 0; }));
      assert.ok([va.id, vb.id].every(id => tst.deliveries.some(d => d.vehicleId === id))); ok('otimização pelo OpenRouteService divide as entregas entre os dois carros');
      fake.orsFail = true; o = await tcall('POST', '/api/optimize', {}); fake.orsFail = false;
      assert.strictEqual(o.status, 200); assert.strictEqual(o.body.engine, 'local'); assert.match(o.body.engineError, /500/); ok('OpenRouteService fora do ar: usa o cálculo local e avisa');

      const ttok = tst.vehicles.find(v => v.id === va.id).token, yest = addDays(tst.today, -1);
      let sat = await fetch(tb + '/tiles/sat/15/11700/18500'); assert.strictEqual(sat.status, 200); assert.strictEqual(sat.headers.get('content-type'), 'image/jpeg'); assert.strictEqual(await sat.text(), 'IMAGEM');
      assert.strictEqual((await fetch(tb + '/tiles/rotulos/15/11700/18500')).status, 200); assert.match(fake.satLog[0], /\/map\/1\/tile\/sat\/main\/15\/11700\/18500\.jpg\?key=/); assert.match(fake.satLog[1], /labels\/main/);
      for (const p of ['sat/25/1/1', 'sat/2/9/1', 'x/1/1/1', 'sat/1/1/..%2f..']) assert.strictEqual((await fetch(tb + '/tiles/' + p)).status, 404, p);
      assert.strictEqual((await rawFetch(tb + '/tiles/sat/1/1/1', { redirect: 'manual' })).status, 302); assert.strictEqual((await tcall('GET', '/api/state')).body.satellite, 'tomtom');
      fake.satDenied = true; sat = await fetch(tb + '/tiles/sat/1/1/1'); fake.satDenied = false; assert.strictEqual(sat.status, 502); assert.match((await sat.json()).error, /Map Display API/); ok('satélite passa pelo servidor sem mostrar a chave e avisa se ela não libera imagens');
      const tdv = (a, b) => fetch(tb + '/api/driver/' + ttok + '/' + a, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(x => x.status);
      await tcall('PATCH', '/api/deliveries/' + dl.T2, { vehicleId: va.id });
      assert.strictEqual(await tdv('position', { lat: -22.785, lng: -50.205, acc: 10 }), 200);
      assert.strictEqual(await tdv('deliver', { id: dl.T2 }), 200);
      assert.strictEqual((await tc('T2')).geoSource, 'tomtom'); // uma entrega só não basta
      const y2 = (await tcall('POST', '/api/deliveries', { clientId: t2.id, client: t2.name, address: t2.address, date: yest, vehicleId: va.id })).body.id;
      await tdv('position', { lat: -22.78510, lng: -50.20505, acc: 12 });
      assert.strictEqual(await tdv('deliver', { id: y2 }), 200);
      const l2 = await tc('T2');
      assert.strictEqual(l2.geoSource, 'entrega'); assert.strictEqual(l2.approx, false); assert.ok(Math.abs(l2.lat + 22.78505) < 1e-5 && Math.abs(l2.lng + 50.205025) < 1e-5);
      ok('duas entregas em dias diferentes no mesmo ponto corrigem a posição do cliente');
      await tcall('PATCH', '/api/deliveries/' + dl.T1, { vehicleId: va.id });
      const y1 = (await tcall('POST', '/api/deliveries', { clientId: t1.id, client: t1.name, address: t1.address, date: yest, vehicleId: va.id })).body.id;
      await tdv('position', { lat: -22.8, lng: -50.22, acc: 5 }); await tdv('deliver', { id: dl.T1 }); await tdv('deliver', { id: y1 });
      assert.strictEqual((await tc('T1')).geoSource, 'tomtom'); ok('"Entreguei" tocado no depósito não muda a posição do cliente');
      await tcall('PATCH', '/api/clients/' + t3.id, { lat: -22.7, lng: -50.1 });
      const y3 = (await tcall('POST', '/api/deliveries', { clientId: t3.id, client: t3.name, address: t3.address, date: yest, vehicleId: va.id })).body.id;
      await tcall('PATCH', '/api/deliveries/' + dl.T3, { vehicleId: va.id });
      await tdv('position', { lat: -22.701, lng: -50.101, acc: 5 }); await tdv('deliver', { id: dl.T3 }); await tdv('deliver', { id: y3 });
      const l3 = await tc('T3'); assert.strictEqual(l3.geoSource, 'manual'); assert.strictEqual(l3.lat, -22.7); ok('ponto marcado à mão no painel nunca é trocado');

      // Relocalizar com o TomTom
      fake.ttDown = true;
      await tcall('POST', '/api/clients/import', { rows: [row('T5', 'Depois', 'RUA DEPOIS 9')] });
      for (let i = 0; i < 80; i++) { if (!(await tcall('GET', '/api/state')).body.geoPending) break; await wait(100); }
      fake.ttDown = false;
      const t5 = await tc('T5'); assert.strictEqual(t5.geoSource, 'osm'); ok('TomTom fora do ar na importação: o OpenStreetMap localiza');
      const d5 = (await tcall('POST', '/api/deliveries', { clientId: t5.id, client: t5.name, address: t5.address })).body.id;
      let rs = (await tcall('GET', '/api/state')).body;
      assert.strictEqual(rs.tomtom, true); assert.strictEqual(rs.relocLeft, 2); // T4 (não localizado) e T5 (OpenStreetMap)
      const relocDone = async () => { for (let i = 0; i < 80; i++) { const b = (await tcall('GET', '/api/state')).body; if (!b.reloc.running && b.reloc.finishedAt) return b; await wait(100); } throw new Error('relocalização não terminou'); };
      assert.strictEqual((await tcall('POST', '/api/clients/relocate', {})).body.total, 2);
      rs = await relocDone();
      assert.match(rs.reloc.stopped, /Chave do TomTom recusada/); assert.strictEqual((await tc('T5')).geoSource, 'osm'); ok('relocalização para e avisa quando a chave é recusada');
      await tcall('DELETE', '/api/clients/' + (await tcall('GET', '/api/clients/failed')).body.clients.find(x => x.code === 'T4').id);
      assert.strictEqual((await tcall('POST', '/api/clients/relocate', {})).body.total, 1);
      rs = await relocDone();
      const l5 = await tc('T5');
      assert.strictEqual(l5.geoSource, 'tomtom'); assert.strictEqual(l5.approx, false); assert.ok(Math.abs(l5.lat + 22.79) < 1e-6);
      assert.strictEqual(rs.reloc.improved, 1); assert.strictEqual(rs.reloc.exact, 1); assert.strictEqual(rs.relocLeft, 0);
      assert.ok(Math.abs(rs.deliveries.find(d => d.id === d5).lat + 22.79) < 1e-6); ok('"Relocalizar com o TomTom" troca a posição pelo número exato e move a entrega aberta');
      assert.strictEqual((await tcall('POST', '/api/clients/relocate', {})).body.total, 0);
      assert.strictEqual((await tc('T3')).geoSource, 'manual'); assert.strictEqual((await tc('T2')).geoSource, 'entrega'); ok('relocalizar não mexe em pontos marcados à mão nem confirmados nas entregas');
    } finally { tsrv.kill(); }

    // vários depósitos: cada carga sai do depósito escolhido
    const dport = port + 400, F2 = 'http://localhost:' + fport;
    const startSrv = (pt, extra) => spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: pt, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'rotasd-')), GEO_GAP_MS: '0', PHOTON_URL: '', NOMINATIM_URL: F2, OSRM_URL: F2, CEP_URL: F2 + '/cep', VIACEP_URL: F2 + '/viacep', ...extra }, stdio: ['ignore', 'ignore', 'inherit'] });
    const dsrv = startSrv(dport, {}), osrv = startSrv(dport + 1, { ORS_API_KEY: 'ORS-TESTE', ORS_URL: F2 + '/ors' });
    try {
      const mk = async pt => {
        const b = 'http://localhost:' + pt; for (let i = 0; i < 50; i++) { try { await fetch(b + '/healthz'); break; } catch (e) { await wait(100); } }
        return async (m, p2, body) => { const x = await fetch(b + p2, { method: m, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: x.status, body: await x.json() }; };
      };
      const setup = async dc => {
        await dc('PUT', '/api/settings', { depotAddress: 'Matriz', depotLat: -22.8, depotLng: -50.2, depotLabel: 'Matriz' });
        const B = (await dc('POST', '/api/depots', { name: 'Filial Assis', address: 'Filial', lat: -22.0, lng: -49.0 })).body;
        const st0 = (await dc('GET', '/api/state')).body, A = st0.depots[0];
        const w1 = (await dc('POST', '/api/vehicles', { name: 'V1' })).body, w2 = (await dc('POST', '/api/vehicles', { name: 'V2', depotId: B.id })).body;
        for (let i = 0; i < 3; i++) {
          await dc('POST', '/api/deliveries', { client: 'Perto A' + i, address: 'A' + i, lat: -22.8 + i * 0.01, lng: -50.21, label: 'A' + i });
          await dc('POST', '/api/deliveries', { client: 'Perto B' + i, address: 'B' + i, lat: -22.0 + i * 0.01, lng: -49.01, label: 'B' + i });
        }
        return { A, B, w1, w2, st0 };
      };
      const dc = await mk(dport), { A, B, w1, w2, st0 } = await setup(dc);
      assert.strictEqual(st0.depots.length, 2); assert.strictEqual(st0.depot.id, A.id); assert.strictEqual((await dc('POST', '/api/depots', { name: 'Sem endereço' })).status, 400); ok('cadastro de mais de um depósito');
      assert.strictEqual((await dc('POST', '/api/vehicles', { name: 'X', depotId: 'ffff' })).status, 400); ok('depósito padrão do veículo precisa existir');
      let r2 = await dc('POST', '/api/optimize', {}); assert.strictEqual(r2.status, 200, JSON.stringify(r2.body)); assert.strictEqual(r2.body.depots, 2);
      let ds = (await dc('GET', '/api/state')).body.deliveries;
      assert.ok(ds.filter(d => /Perto A/.test(d.client)).every(d => d.vehicleId === w1.id)); assert.ok(ds.filter(d => /Perto B/.test(d.client)).every(d => d.vehicleId === w2.id));
      let rts = (await dc('GET', '/api/routes')).body;
      assert.deepStrictEqual(rts[w2.id].geometry[0], [B.lat, B.lng]); assert.deepStrictEqual(rts[w2.id].geometry.slice(-1)[0], [B.lat, B.lng]);
      assert.deepStrictEqual(rts[w1.id].geometry[0], [A.lat, A.lng]); ok('otimizar: cada veículo leva as entregas perto do seu depósito e sai e volta para ele');
      const t0 = st0.today;
      assert.strictEqual((await dc('PUT', '/api/loads', { vehicleId: w1.id, date: t0, depotId: B.id })).status, 200);
      for (let i = 0; i < 30; i++) { rts = (await dc('GET', '/api/routes')).body; if (rts[w1.id] && rts[w1.id].geometry[0][0] === B.lat) break; await wait(100); }
      assert.deepStrictEqual(rts[w1.id].geometry[0], [B.lat, B.lng]); assert.strictEqual((await dc('GET', '/api/state')).body.loadDepots[w1.id + '@' + t0], B.id); ok('painel escolhe o depósito de saída da carga do dia e a rota é refeita');
      assert.strictEqual((await dc('PUT', '/api/loads', { vehicleId: w1.id, date: '2020-01-01', depotId: B.id })).status, 400); ok('não muda o depósito de um dia que já passou');
      const tk1 = (await dc('GET', '/api/state')).body.vehicles.find(v => v.id === w1.id).token;
      let dv1 = (await dc('GET', '/api/driver/' + tk1)).body;
      assert.strictEqual(dv1.depot.id, B.id); assert.strictEqual(dv1.depots.length, 2); assert.strictEqual(dv1.depotChosen, true);
      assert.strictEqual((await dc('POST', '/api/driver/' + tk1 + '/depot', { date: t0, depotId: A.id })).status, 200);
      dv1 = (await dc('GET', '/api/driver/' + tk1)).body; assert.strictEqual(dv1.depot.id, A.id); assert.strictEqual(dv1.depotChosen, false);
      assert.strictEqual((await dc('POST', '/api/driver/' + tk1 + '/depot', { date: '2020-01-01', depotId: B.id })).status, 400);
      assert.strictEqual((await dc('POST', '/api/driver/' + tk1 + '/depot', { date: t0, depotId: 'ffff' })).status, 400); ok('motorista escolhe o depósito de onde sai a carga');
      const tk2 = (await dc('GET', '/api/state')).body.vehicles.find(v => v.id === w2.id).token;
      assert.strictEqual((await dc('GET', '/api/driver/' + tk2)).body.depot.id, B.id);
      assert.strictEqual((await dc('PATCH', '/api/depots/' + B.id, { main: true })).status, 200); assert.strictEqual((await dc('GET', '/api/state')).body.depot.id, B.id);
      assert.strictEqual((await dc('DELETE', '/api/depots/' + B.id)).status, 200);
      const st2 = (await dc('GET', '/api/state')).body;
      assert.strictEqual(st2.depots.length, 1); assert.strictEqual(st2.vehicles.find(v => v.id === w2.id).depotId, ''); assert.strictEqual((await dc('GET', '/api/driver/' + tk2)).body.depot.id, A.id); ok('remover um depósito devolve os veículos ao principal');

      const oc = await mk(dport + 1), o = await setup(oc), n0 = (fake.orsLog || []).length;
      assert.strictEqual((await oc('POST', '/api/optimize', {})).body.engine, 'ors');
      const ob = fake.orsLog[n0].body; assert.deepStrictEqual(ob.vehicles.map(v => v.end), [[o.A.lng, o.A.lat], [o.B.lng, o.B.lat]]); ok('OpenRouteService recebe o depósito de cada veículo');
    } finally { dsrv.kill(); osrv.kill(); }

    // rastreador A3
    const A3 = require('../rastreador.js');
    assert.strictEqual(A3.cleanToken(' Bearer "abc123" '), 'abc123');
    assert.strictEqual(A3.parseDate('17-12-2026 09:07:50'), Date.parse('2026-12-17T12:07:50Z'));
    const pr = A3.parseResponse({ dados: [{ DataGps: '17-12-2026 09:07:50', Placa: 'DZA-2450', ignicao: 'Ligada', latitude: '-22.5', longitude: '-051.393888', localizacao: 'Rua X', velocidade: '46 km/h' }, { Placa: 'XXX', latitude: '', longitude: '', DataGps: '' }] }, Date.parse('2026-12-17T13:00:00Z'));
    assert.strictEqual(pr.size, 1); assert.deepStrictEqual(pr.get('DZA2450'), { lat: -22.5, lng: -51.393888, at: Date.parse('2026-12-17T12:07:50Z'), speed: 46, ignition: true, address: 'Rua X' }); ok('rastreador: converte os dados da A3');
    const gps = (min = 0) => { const s = new Date(Date.now() - min * 60000 - 3 * 3600000).toISOString(); return s.slice(8, 10) + '-' + s.slice(5, 7) + '-' + s.slice(0, 4) + ' ' + s.slice(11, 19); };
    const rec = (lat, lng, o = {}) => ({ DataGps: gps(o.min), Placa: 'TKH3I61', ignicao: o.ign || 'Ligada', latitude: String(lat), longitude: String(lng), localizacao: 'Rua Y', velocidade: (o.kmh || 0) + ' km/h' });
    const adir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotasa-')), aport = port + 600;
    fake.a3 = [rec(-22.70, -50.10, { ign: 'Desligada', min: 300 }), { ...rec(-10, -40), Placa: 'OUT0000' }];
    const asrv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: aport, DATA_DIR: adir, A3_TOKEN: '"tok3n"', A3_URL: 'http://localhost:' + fport + '/a3', A3_EVERY_MS: '150', OSRM_URL: 'http://localhost:' + fport, NOMINATIM_URL: 'http://localhost:' + fport, PHOTON_URL: '' }, stdio: ['ignore', 'ignore', 'ignore'] });
    try {
      const ab = 'http://localhost:' + aport;
      const ac = async (m, p, b) => { const x = await fetch(ab + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: x.status, body: await x.json() }; };
      for (let i = 0; i < 50; i++) { try { await fetch(ab + '/healthz'); break; } catch (e) { await wait(100); } }
      await ac('POST', '/api/depots', { name: 'Matriz', lat: -22.785, lng: -50.205 });
      const av = (await ac('POST', '/api/vehicles', { name: 'VAN JOÃO', plate: 'tkh-3i61' })).body, other = (await ac('POST', '/api/vehicles', { name: 'Sem rastreador', plate: 'ZZZ9Z99', kind: 'caminhao' })).body;
      assert.strictEqual(av.kind, 'van'); assert.strictEqual(other.kind, 'caminhao'); assert.strictEqual((await ac('PATCH', '/api/vehicles/' + other.id, { kind: 'xx' })).body.kind, 'caminhao');
      assert.deepStrictEqual(['Ligada', 'Desligada', 'ON', 'off', '1', '0', true, false, ''].map(A3.parseIgnition), [true, false, true, false, true, false, true, false, null]); ok('tipo do veículo (van ou caminhão) e leitura da ignição');
      const veh = async () => (await ac('GET', '/api/state')).body.vehicles.find(v => v.id === av.id);
      await wait(400);
      let v = await veh(); assert.strictEqual(fake.a3auth, 'Bearer tok3n');
      assert.strictEqual(v.lat, -22.70); assert.strictEqual(v.posSource, 'rastreador'); assert.strictEqual(v.tracker.ignition, false);
      const st0 = (await ac('GET', '/api/state')).body; assert.ok(st0.tracker.on && st0.tracker.ok); assert.ok(!JSON.stringify(st0).includes('tok3n')); assert.ok(!st0.vehicles.find(x => x.id === other.id).tracker); ok('rastreador: liga pela placa e não expõe o token');
      // estacionado longe do depósito antes de carregar: a rota sai do depósito
      const start = async () => { await wait(900); return (await ac('GET', '/api/routes')).body[av.id].geometry[0]; };
      const d1 = (await ac('POST', '/api/deliveries', { client: 'A', address: 'Rua A', lat: -22.79, lng: -50.21, vehicleId: av.id })).body;
      assert.deepStrictEqual(await start(), [-22.785, -50.205]); ok('rastreador: carro parado fora antes de carregar não muda a saída do depósito');
      // celular compartilhando não substitui o rastreador com sinal
      assert.strictEqual((await ac('POST', '/api/driver/' + av.token + '/position', { lat: -23, lng: -51, acc: 10 })).status, 200);
      assert.strictEqual((await veh()).lat, -22.70); assert.strictEqual((await ac('GET', '/api/driver/' + av.token)).body.vehicle.tracked, true); ok('rastreador com sinal vale mais que o celular');
      // passou no depósito e saiu: a rota continua de onde ele está
      fake.a3 = [rec(-22.785, -50.205)]; await wait(400); fake.a3 = [rec(-22.80, -50.22, { kmh: 46 })]; await wait(400);
      v = await veh(); assert.strictEqual(v.tracker.speed, 46);
      await ac('POST', '/api/deliveries', { client: 'B', address: 'Rua B', lat: -22.81, lng: -50.23, vehicleId: av.id });
      assert.deepStrictEqual(await start(), [-22.80, -50.22]); ok('rastreador: depois de sair do depósito, a rota parte de onde o veículo está');
      const hs = (await ac('GET', '/api/history?vehicle=' + av.id)).body;
      /* Perto da meia-noite, parte dos pontos de teste (horários de alguns minutos atrás) cai no dia anterior. */
      const prevDay = new Date(Date.parse(hs.day + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
      const hy = (await ac('GET', '/api/history?vehicle=' + av.id + '&date=' + prevDay)).body;
      hs.points = [...hy.points, ...hs.points];
      assert.ok(hs.points.length >= 3, 'pontos gravados'); assert.ok(hs.points.every((p, i) => i === 0 || p[0] >= hs.points[i - 1][0]));
      assert.ok(hs.points.some(p => Math.abs(p[1] + 22.80) < 0.001 && p[3] === 46)); assert.ok(hs.since === hs.day || hs.since === prevDay);
      assert.ok(hs.planSaved, 'plano guardado na saída'); assert.strictEqual(hs.plan.stops[0].id, d1.id); assert.ok(hs.plan.start > 0);
      assert.strictEqual((await ac('GET', '/api/history?vehicle=nao-existe')).status, 404);
      assert.ok(fs.readdirSync(path.join(adir, 'historico')).some(f => f.startsWith('pos-TKH3I61-')));
      {
        const t0 = Date.parse('2026-01-05T10:00:00-03:00'), line = (m, lat, lng, v) => JSON.stringify([t0 + m * 30000, lat, lng, v, 1]);
        fs.writeFileSync(path.join(adir, 'historico', 'pos-TKH3I61-2026-01-05.jsonl'), [line(0, -22.78, -50.20, 0), line(1, -22.78, -50.21, 50), line(2, -22.78, -50.22, 52), line(3, -22.78, -50.23, 48), line(4, -22.78, -50.23, 0)].join('\n') + '\n');
        const before = fake.matchCalls || 0;
        const hm = (await ac('GET', '/api/history?vehicle=' + av.id + '&date=2026-01-05')).body;
        assert.strictEqual(hm.points.length, 5); assert.ok(fake.matchCalls > before, 'chamou o encaixe');
        assert.strictEqual(hm.points[2][1], -22.7799, 'ponto andando vai para a rua'); assert.strictEqual(hm.points[0][1], -22.78, 'parado fica onde está');
        assert.ok(Array.isArray(hm.points[2][5]) && hm.points[2][5].length === 3, 'caminho pela rua desde o ponto anterior');
        const calls = fake.matchCalls; await ac('GET', '/api/history?vehicle=' + av.id + '&date=2026-01-05'); assert.strictEqual(fake.matchCalls, calls, 'guardado em memória');
        const T = require('../public/trajeto.js'), cp = T.clean(hm.points);
        assert.ok(cp[2].path && T.at(cp, cp[1].t + 15000).lng !== (cp[1].lng + cp[2].lng) / 2, 'o veículo anda pela curva');
        assert.ok(cp[4].km > T.km(cp[0], cp[4]), 'distância pelo caminho da rua');
        // dia longo: vários pedidos pequenos (o OSRM público recusa mais de 10 pontos), e um trecho sem rua fica em linha reta
        const lines = [line(0, -22.70, -50.10, 0)];
        for (let m = 1; m <= 25; m++) lines.push(line(m, -22.70, -50.10 - m * 0.01, 60));
        lines.push(line(26, -22.70, -51, 60), line(27, -22.70, -50.10 - 27 * 0.01, 60));
        fs.writeFileSync(path.join(adir, 'historico', 'pos-TKH3I61-2026-01-06.jsonl'), lines.join('\n') + '\n');
        const c0 = fake.matchCalls, hl = (await ac('GET', '/api/history?vehicle=' + av.id + '&date=2026-01-06')).body;
        assert.ok(fake.matchCalls - c0 >= 3, 'em partes'); assert.ok(hl.points.slice(1, 26).every(p => p[1] === -22.6999), 'todos os pontos andando encaixados');
        // período de dia e hora a dia e hora, atravessando a meia-noite
        const at = s => Date.parse(s + ':00-03:00'), pl = (t, lng) => JSON.stringify([at(t), -22.70, lng, 0, 1]);
        fs.writeFileSync(path.join(adir, 'historico', 'pos-TKH3I61-2026-01-07.jsonl'), [pl('2026-01-07T22:00', -50.1), pl('2026-01-07T23:30', -50.1), pl('2026-01-07T23:50', -50.1)].join('\n') + '\n');
        fs.writeFileSync(path.join(adir, 'historico', 'pos-TKH3I61-2026-01-08.jsonl'), [pl('2026-01-08T00:10', -50.1), pl('2026-01-08T01:00', -50.1), pl('2026-01-08T03:00', -50.1)].join('\n') + '\n');
        const hr = (await ac('GET', '/api/history?vehicle=' + av.id + '&from=2026-01-07T23:00&to=2026-01-08T01:00')).body;
        assert.deepStrictEqual(hr.days, ['2026-01-07', '2026-01-08']); assert.strictEqual(hr.plans.length, 2);
        assert.deepStrictEqual(hr.points.map(p => p[0]), [at('2026-01-07T23:30'), at('2026-01-07T23:50'), at('2026-01-08T00:10'), at('2026-01-08T01:00')], 'só os pontos do período, dos dois dias, em ordem');
        const bad = q => ac('GET', '/api/history?vehicle=' + av.id + q).then(r => r.status);
        assert.strictEqual(await bad('&from=2026-01-01T00:00&to=2026-01-04T00:02'), 400, 'mais de 3 dias');
        assert.strictEqual(await bad('&from=2026-01-05T10:00&to=2026-01-05T09:00'), 400, 'fim antes do início');
        assert.strictEqual(await bad('&from=ontem&to=2026-01-05T09:00'), 400, 'formato inválido');
        assert.strictEqual(await bad('&from=2026-01-02T08:00&to=2026-01-05T08:00'), 200, '3 dias certinhos');
        ok('histórico: período de dia e hora até dia e hora, no máximo 3 dias');
      } ok('histórico: grava as posições e guarda o plano quando o veículo sai do depósito');
      {
        const w0 = (await ac('GET', '/api/whatsapp')).body; assert.strictEqual(w0.status, 'desligado'); assert.strictEqual(w0.config.speed.limit, 80);
        assert.strictEqual((await ac('PUT', '/api/whatsapp/config', { recipients: [{ name: 'Eric', phone: '12' }] })).status, 400);
        const w1 = (await ac('PUT', '/api/whatsapp/config', { recipients: [{ name: 'Eric', phone: '(18) 99712-3456' }], speed: { limit: 90, on: false } })).body;
        assert.strictEqual(w1.recipients[0].phone, '5518997123456'); assert.strictEqual(w1.speed.limit, 90); assert.strictEqual(w1.speed.on, false); assert.strictEqual(w1.stop.min, 15);
        assert.strictEqual((await ac('POST', '/api/whatsapp/test')).status, 400, 'sem número conectado');
        assert.strictEqual((await ac('POST', '/api/whatsapp/simulate')).status, 400, 'simular sem número conectado');
        const st = (await ac('GET', '/api/state')).body; assert.ok(!JSON.stringify(st).includes('5518997123456'), 'números não vão para o estado');
        ok('alertas no WhatsApp: configuração e lista de quem recebe');
      } ok('histórico: trajeto encaixado nas ruas (OSRM match)');
      // rastreador sem sinal há 40 min com ignição ligada: vale o celular
      fake.a3 = [rec(-22.80, -50.22, { kmh: 30, min: 40 })]; await wait(400);
      assert.strictEqual((await veh()).posSource, 'celular'); ok('rastreador sem sinal: usa o celular');
      // token recusado
      fake.a3status = 401; await wait(700);
      assert.match((await ac('GET', '/api/state')).body.tracker.error, /Token recusado/); ok('rastreador: avisa quando o token é recusado');
      assert.strictEqual((await ac('POST', '/api/driver/' + av.token + '/deliver', { id: d1.id })).status, 200);
      fake.a3status = 0;
    } finally { asrv.kill(); }

    {
    // alertas: regras e texto, sem enviar nada
    const AL = require('../alertas.js'), { normPhone } = require('../whatsapp.js');
    assert.strictEqual(normPhone('(18) 99712-3456'), '5518997123456'); assert.strictEqual(normPhone('+55 18 3322-1100'), '551833221100'); assert.strictEqual(normPhone('123'), '');
    const cfg = AL.cleanConfig({ speed: { limit: 80 }, stop: { min: 15 }, depart: { time: '08:30' } });
    assert.strictEqual(AL.cleanConfig({ speed: { limit: 999 }, depart: { time: '25:00' } }).speed.limit, 150); assert.strictEqual(AL.cleanConfig({ depart: { time: '25:00' } }).depart.time, '08:30');
    const A = AL.createAlerts(), v = { id: 'v1', name: 'Caminhão do Lucas', plate: 'FPY1A32' }, t0 = Date.parse('2026-12-21T21:07:00-03:00');
    const pos = (min, lat, lng, speed, ign = true) => ({ at: t0 + min * 60000, lat, lng, speed, ignition: ign, address: '' });
    const ctx = { depots: [{ lat: -23.4161, lng: -47.0621 }], deliveries: [{ lat: -23.50, lng: -46.78 }] };
    let out = A.onPosition(cfg, v, pos(0, -23.36, -47.47, 98), ctx, t0);
    assert.strictEqual(out.length, 1); assert.ok(/98 km\/h às 21:07, limite para van: 80 km\/h/.test(out[0].text) && /FPY1A32/.test(out[0].text) && /maps\.google\.com\/\?q=-23\.36000,-47\.47000/.test(out[0].text));
    assert.strictEqual(A.onPosition(cfg, v, pos(5, -23.35, -47.50, 99), ctx, t0 + 5 * 60000).length, 0, 'espera 15 min');
    assert.strictEqual(A.onPosition(cfg, v, pos(16, -23.34, -47.53, 90), ctx, t0 + 16 * 60000).length, 1);
    assert.strictEqual(A.onPosition(cfg, v, pos(0, -23.36, -47.47, 98), ctx, t0 + 20 * 60000).length, 0, 'posição velha não alerta');
    // limite por tipo e por veículo
    const ck = AL.cleanConfig({ speed: { limit: 80, byKind: { caminhao: 70 }, byVehicle: { t1: 60, 'x y': 50 } } });
    assert.deepStrictEqual([ck.speed.byKind.caminhao, ck.speed.byVehicle.t1, ck.speed.byVehicle['x y']], [70, 60, undefined]);
    assert.strictEqual(AL.cleanConfig({ speed: { byVehicle: { t1: null } } }, ck).speed.byVehicle.t1, undefined, 'em branco volta para o do tipo');
    assert.strictEqual(AL.cleanConfig({ speed: { limit: 85 } }, ck).speed.byKind.caminhao, 70, 'mudar a van não mexe no caminhão');
    const tr = { id: 't2', name: 'TRUCK', plate: 'AAA1A11', kind: 'caminhao' }, tr1 = { ...tr, id: 't1' };
    assert.deepStrictEqual([AL.speedLimit(ck, v).limit, AL.speedLimit(ck, tr).limit, AL.speedLimit(ck, tr1).limit], [80, 70, 60]);
    const A2 = AL.createAlerts();
    assert.strictEqual(A2.onPosition(ck, tr, pos(0, -23.36, -47.47, 75), ctx, t0).length, 1, 'caminhão a 75 com limite 70 avisa');
    assert.ok(/limite para caminhão: 70 km\/h/.test(A2.onPosition(ck, { ...tr, id: 't3' }, pos(0, -23.36, -47.47, 72), ctx, t0)[0].text));
    assert.strictEqual(A2.onPosition(ck, { id: 'v9', name: 'VAN' }, pos(0, -23.36, -47.47, 75), ctx, t0).length, 0, 'van a 75 com limite 80 não avisa');
    assert.ok(/limite deste veículo: 60/.test(A2.onPosition(ck, tr1, pos(0, -23.36, -47.47, 65), ctx, t0)[0].text));
    ok('alerta de velocidade: limite por tipo (van x caminhão) e limite próprio por veículo');
    // cercas: entrou/saiu, só fora do horário, tempo dentro, para quem vale
    {
      const MIN = 60000;
      const sq = [[-22.80, -50.22], [-22.80, -50.20], [-22.78, -50.20], [-22.78, -50.22]];
      assert.ok(AL.insidePoly({ lat: -22.79, lng: -50.21 }, sq) && !AL.insidePoly({ lat: -22.77, lng: -50.21 }, sq));
      const F = { id: 'f1', name: 'Depósito', pts: sq, vehicles: [], rules: { in: true, out: true, hours: false, stay: true }, h1: '07:00', h2: '18:00', stay: 30 };
      const A3x = AL.createAlerts(), tv = { id: 'fv', name: 'LUCAS', plate: 'TKH3I61', kind: 'caminhao' }, T = Date.parse('2026-12-22T10:00:00-03:00');
      const at = (min, lat, sp = 40) => ({ at: T + min * MIN, lat, lng: -50.21, speed: sp, ignition: true, address: '' });
      const run = (min, lat, f = F, v = tv) => A3x.onPosition({ ...cfg, speed: { ...cfg.speed, on: false }, stop: { ...cfg.stop, on: false } }, v, at(min, lat), { fences: [f] }, T + min * MIN).filter(x => x.kind === 'cerca');
      assert.strictEqual(run(0, -22.79).length, 0, 'primeira posição só marca');
      const o = run(1, -22.77); assert.strictEqual(o.length, 1); assert.ok(/Saiu de Depósito às 10:01/.test(o[0].text) && !o[0].urgent);
      assert.ok(/Entrou em Depósito/.test(run(2, -22.79)[0].text));
      assert.strictEqual(run(20, -22.79).length, 0); assert.ok(/há 30 min/.test(run(32, -22.79)[0].text), 'tempo dentro'); assert.strictEqual(run(40, -22.79).length, 0, 'uma vez só');
      const night = { ...F, id: 'f2', rules: { in: false, out: true, hours: true, stay: false } }, B = AL.createAlerts();
      const rn = (min, lat, base) => B.onPosition({ ...cfg, speed: { ...cfg.speed, on: false }, stop: { ...cfg.stop, on: false } }, tv, { ...at(min, lat), at: base + min * MIN }, { fences: [night] }, base + min * MIN).filter(x => x.kind === 'cerca');
      rn(0, -22.79, T); assert.strictEqual(rn(1, -22.77, T).length, 0, 'saiu no expediente: nada');
      const N = Date.parse('2026-12-22T23:00:00-03:00'); rn(2, -22.79, N); const nn = rn(3, -22.77, N);
      assert.strictEqual(nn.length, 1); assert.ok(nn[0].urgent && /fora do horário/.test(nn[0].text), 'à noite avisa e passa pelo silêncio');
      assert.ok(AL.fenceFor({ vehicles: ['@caminhao'] }, tv) && !AL.fenceFor({ vehicles: ['@van'] }, tv) && !AL.fenceFor({ vehicles: ['outro'] }, tv) && AL.fenceFor({ vehicles: [] }, tv));
    }
    ok('cercas: entrou, saiu, tempo dentro, só fora do horário e para quem vale');
    // parada longe de tudo: avisa uma vez depois de 15 min; no cliente ou no depósito não avisa
    for (let m = 20; m <= 34; m++) assert.strictEqual(A.onPosition(cfg, v, pos(m, -23.30, -47.60, 0), ctx, t0 + m * 60000).length, 0);
    out = A.onPosition(cfg, v, pos(35, -23.30, -47.60, 0), ctx, t0 + 35 * 60000); assert.strictEqual(out.length, 1); assert.ok(/Parado há 15 min, desde 21:27/.test(out[0].text));
    assert.strictEqual(A.onPosition(cfg, v, pos(50, -23.30, -47.60, 0), ctx, t0 + 50 * 60000).length, 0, 'uma vez por parada');
    const w = { id: 'v2', name: 'Van', plate: '' };
    for (let m = 0; m <= 40; m += 5) assert.strictEqual(A.onPosition(cfg, w, pos(m, -23.50, -46.78, 0), ctx, t0 + m * 60000).length, 0, 'parado no cliente');
    // não saiu: só depois do horário, uma vez por dia, não no domingo
    const mon = Date.parse('2026-12-21T08:29:00-03:00'), list = [{ vehicle: v, departed: false, deliveries: 12 }, { vehicle: w, departed: true, deliveries: 3 }];
    assert.strictEqual(A.onMinute(cfg, list, mon).length, 0);
    out = A.onMinute(cfg, list, mon + 60000); assert.strictEqual(out.length, 1); assert.ok(/Ainda no depósito às 08:30\n12 entregas programadas/.test(out[0].text));
    assert.strictEqual(A.onMinute(cfg, list, mon + 120000).length, 0);
    assert.strictEqual(A.onMinute(cfg, list, Date.parse('2026-12-20T09:00:00-03:00')).length, 0, 'domingo');
    assert.ok(AL.inQuiet(cfg, Date.parse('2026-12-21T23:00:00-03:00')) && !AL.inQuiet(cfg, Date.parse('2026-12-21T10:00:00-03:00')));
    const sim = AL.simulate(cfg, [{ vehicle: v, rec: { lat: -23.3, lng: -47.5, speed: 87, ignition: true, address: 'Rod. Castello Branco' }, deliveries: 0 }, { vehicle: w, rec: { lat: -22.79, lng: -50.22, speed: 0, ignition: false }, deliveries: 7 }], t0);
    assert.deepStrictEqual(sim.map(x => x.kind), ['velocidade', 'parada', 'nao_saiu']); assert.ok(sim.every(x => x.text.startsWith('*[SIMULAÇÃO - TESTE]*')));
    assert.ok(/92 km\/h/.test(sim[0].text) && /Caminhão do Lucas/.test(sim[0].text) && /Van/.test(sim[1].text)); assert.strictEqual(AL.simulate(cfg, [], t0).length, 0);
    // no silêncio: registra uma vez, mas não segura o envio para quando o silêncio acabar
    const Q = AL.createAlerts(), q0 = t0;
    assert.strictEqual(Q.onPosition(cfg, v, pos(0, -23.36, -47.47, 98), ctx, q0, true).length, 1, 'registra no silêncio');
    assert.strictEqual(Q.onPosition(cfg, v, pos(2, -23.36, -47.48, 97), ctx, q0 + 2 * 60000, true).length, 0, 'não repete o registro');
    assert.strictEqual(Q.onPosition(cfg, v, pos(3, -23.36, -47.49, 96), ctx, q0 + 3 * 60000, false).length, 1, 'silêncio acabou: envia na hora');
    assert.strictEqual(Q.onPosition(cfg, v, pos(5, -23.36, -47.50, 96), ctx, q0 + 5 * 60000, false).length, 0, 'depois volta aos 15 min');
    ok('alertas: velocidade, parada fora do plano, veículo que não saiu e horário de silêncio');
    }

    {
    // trajeto gravado: paradas, saída e volta, projetado x realizado
    const T = require('../public/trajeto.js');
    const t0 = Date.parse('2026-12-21T10:00:00Z'), dep = { lat: -22.785, lng: -50.205 }, cli = { lat: -22.80, lng: -50.30 };
    const pts = [], add = (min, p, v, ign = 1) => pts.push([t0 + min * 60000, p.lat, p.lng, v, ign]);
    add(0, dep, 0); add(5, dep, 0);
    for (let i = 1; i <= 10; i++) add(5 + i, { lat: dep.lat + (cli.lat - dep.lat) * i / 10, lng: dep.lng + (cli.lng - dep.lng) * i / 10 }, i === 5 ? 92 : 60);
    add(16, cli, 0); add(20, cli, 0, 0); add(30, cli, 0, 0);
    add(31, { lat: -22.70, lng: -50.30 }, 300); // salto impossível do GPS
    for (let i = 1; i <= 10; i++) add(31 + i, { lat: cli.lat + (dep.lat - cli.lat) * i / 10, lng: cli.lng + (dep.lng - cli.lng) * i / 10 }, i === 10 ? 0 : 55);
    add(50, dep, 0, 0);
    const A = T.analyze({ points: pts, depots: [{ ...dep, id: 'D' }], deliveries: [{ id: 'x', client: 'Loja', ...cli, status: 'entregue' }],
      plan: { start: null, distanceM: 20000, durationS: 2400, stops: [{ id: 'x', client: 'Loja', ...cli, etaMin: 9 }, { id: 'y', client: 'Outra', lat: -22.9, lng: -50.4, etaMin: 30 }] } });
    assert.strictEqual(A.pts.length, pts.length - 1, 'descarta o salto');
    assert.strictEqual(A.departAt, t0 + 5 * 60000); assert.strictEqual(A.backAt, t0 + 41 * 60000);
    const sc = A.stops.find(x => x.kind === 'cliente'); assert.strictEqual(sc.name, 'Loja'); assert.strictEqual(Math.round(sc.min), 16); assert.strictEqual(sc.ignMin, 4);
    assert.strictEqual(A.planned[0].planAt, t0 + 14 * 60000); assert.strictEqual(A.planned[0].realAt, t0 + 16 * 60000); assert.strictEqual(A.missed.length, 1);
    assert.ok(Math.abs(A.realKm - 2 * T.km(dep, cli)) < 0.05, 'ida e volta');
    const st = T.stats(A.pts, A.pts[0].t, A.pts[A.pts.length - 1].t, 80);
    assert.strictEqual(st.vmax, 92); assert.strictEqual(st.alerts, 1); assert.ok(Math.abs(st.idle - 19) < 0.01, 'parado ligado: 6 + 9 min no depósito e 4 no cliente');
    ok('trajeto: acha paradas, saída e volta, e compara com o plano');
    }

    {
    // planejamento da semana pelo relatório de pedidos
    const Pedidos = require('../public/pedidos.js');
    const line = (y, ...c) => c.map(([x, s]) => ({ x, y, s }));
    const ped = (y, n, dt, cli, rows) => [...line(y, [31, n], [74, dt], [130, cli.split(' ')[0]], [160, cli.split(' ').slice(1).join(' ')], [336, 'SÃO PAULO'], [423, '1.000,00'], [467, 'DEP'], [593, '0']), ...line(y - 5, [40, 'Código'], [84, 'Descrição do produto'], [395, 'Quantidade']),
      ...rows.flatMap(([c, d, q, dev], i) => line(y - 10 - i * 5, [40, c], [84, d], [417, q], [474, '80,00'], [513, '1.000,00'], [597, dev || '0,00']))];
    const head = y => [...line(y + 5, [185, 'Pedidos de Venda Não faturados de: 01/12/2026 a: 17/12/2026']), ...line(y, [31, 'Pedido'], [74, 'Data'], [130, 'Cliente'], [336, 'Vendedor'], [440, 'Total'])];
    const pr1 = Pedidos.parse([[...head(500), ...ped(480, '9001', '09/12/2026', '71-LOJA TESTE (ANA)', [['1', 'DOCE ESPETO 2X35X90G', '1.200,00'], ['53', 'DOCE BARRA 20X360G', '10,00', '4,00']]), ...ped(440, '9002', '16/12/2026', '72-OUTRA LOJA 123', [])],
      [...head(500), ...line(480, [40, '5'], [84, 'GRANEL 100X90G'], [417, '5,00'], [474, '1,00'], [513, '5,00'], [597, '0,00']), ...line(100, [30, 'Quantidade de pedidos'], [130, '2'], [200, 'A vista']), ...line(90, [30, 'Quantidade vendida'], [130, '1.215,00'], [200, 'Quantidade devolvida'], [300, '4,00'])]]);
    assert.deepStrictEqual(pr1.orders.map(o => [o.number, o.date, o.code, o.client, o.boxes]), [['9001', '2026-12-09', '71', 'LOJA TESTE (ANA)', 1206], ['9002', '2026-12-16', '72', 'OUTRA LOJA 123', 5]]);
    assert.deepStrictEqual(pr1.reported, { orders: 2, boxes: 1211 }); ok('relatório do ERP: lê pedidos, junta itens que passam de página e desconta devolução');
    assert.ok(pr1.orders.every(o => o.cmv === null && o.sale !== null && o.billed === ''));
    /* Relatório "Geral": traz CMV e data de faturamento, e termina com um resumo por produto que não é item de pedido. */
    const gHead = y => line(y, [31, 'Pedido'], [74, 'Data'], [130, 'Cliente'], [336, 'Vendedor'], [440, 'Total'], [467, 'Retirado por'], [618, 'Faturado em'], [680, 'Empresa'], [741, 'CMV'], [776, 'Margem']);
    const gOrd = (y, n, cli, total, bill) => line(y, [31, n], [74, '09/12/2026'], [130, cli], [336, 'SÃO PAULO'], [423, total], [467, 'DEP'], [593, '0'], ...(bill ? [[618, bill]] : []), [680, '2'], [725, '1.800,0'], [776, '30,0000']);
    const gIt = (y, c, q, unit, tot, dev, cmv) => line(y, [40, c], [84, 'DOCE 2X35X90G'], [417, q], [474, unit], [513, tot], [597, dev], [630, cmv]);
    const pr2 = Pedidos.parse([[...gHead(500), ...gOrd(480, '9101', '81-LOJA A', '2.340,00', ''), ...gIt(470, '1', '30,00', '78,00', '2.340,00', '0,00', '1.800,00'), ...gOrd(450, '9102', '82-LOJA B', '1.000,00', '21/12/2026'), ...gIt(440, '1', '10,00', '100,00', '1.000,00', '2,00', '700,00'),
      ...line(420, [30, 'Quantidade de pedidos'], [130, '2']), ...line(410, [30, 'Quantidade vendida'], [130, '40,00'], [200, 'Quantidade devolvida'], [300, '2,00'])],
      [...line(500, [30, '2026'], [60, 'DOCE FALEX 30X200G 31'], [300, '158,000'], [360, '67,00'], [420, '10.586,00'], [480, '0,00'])]]);
    assert.deepStrictEqual(pr2.orders.map(o => [o.number, o.boxes, o.sale, o.cmv, o.billed]), [['9101', 30, 2340, 1800, ''], ['9102', 8, 800, 560, '2026-12-21']]);
    assert.strictEqual(pr2.boxes, pr2.reported.boxes); ok('relatório geral do ERP: lê venda, CMV e faturamento, e não confunde o resumo de produtos com item de pedido');

    /* viabilidade: a van deve sair? o pedido compensa? */
    const Viab = require('../public/viabilidade.js');
    const cst = { fuel: 6, wear: 0.4, toll: 20, tax: null, meta: null, kml: { v1: 10, v2: 10 }, staff: [{ name: 'Ana', vehicleId: 'v1', daily: 60, wage: 140 }, { name: 'Bia', vehicleId: 'v1', daily: 40, wage: 60 }, { name: 'Caio', vehicleId: 'v2', daily: 100, wage: 200 }, { name: 'Dora', vehicleId: '', daily: 999, wage: 999 }] };
    const vi = (key, boxes, sale, cmv, detour) => ({ key, client: key, boxes, sale, cmv, detour });
    const lA = { vehicleId: 'v1', date: '2026-12-29', kmx: 100, items: [vi('a', 100, 8000, 6000, 20), vi('b', 200, 16000, 12000, 30)] };
    const lB = { vehicleId: 'v2', date: '2026-12-29', kmx: 90, items: [vi('c', 10, 800, 600, 90)] };
    const vr = Viab.all([lA, lB], cst, 420);
    assert.strictEqual(Math.round(vr[0].cost), 420); assert.strictEqual(Math.round(vr[0].profit), 5580); assert.strictEqual(vr[0].min, 21); assert.strictEqual(vr[0].level, 'ok');
    assert.ok(Math.abs(vr[0].items.reduce((t, i) => t + i.profit, 0) - vr[0].profit) < 1e-6);
    assert.strictEqual(vr[1].level, 'bad'); assert.strictEqual(vr[1].items[0].level, 'bad'); assert.ok(vr[1].min > 10); assert.ok(Math.abs(vr[1].items[0].profit - vr[1].profit) < 1e-6); ok('viabilidade: lucro, mínimo de caixas e a parte de cada pedido somam o lucro da viagem');
    assert.strictEqual(Viab.all([{ ...lA, items: [vi('a', 100, 8000, 6000, 20), vi('d', 10, 800, 790, 50)] }], cst, 420)[0].items[1].level, 'bad');
    assert.strictEqual(Viab.all([{ ...lA, items: [vi('a', 100, 8000, 6000, 20), vi('d', 40, 800, 760, 5)] }], cst, 420)[0].items[1].level, 'warn');
    assert.strictEqual(Viab.all([lA], cst, 250)[0].level, 'bad'); assert.strictEqual(Viab.all([lA], { ...cst, meta: 30 }, 420)[0].level, 'warn'); assert.ok(Viab.all([lA], { ...cst, tax: 10 }, 420)[0].profit < vr[0].profit - 2399);
    assert.strictEqual(Viab.all([lA, { ...lA }], cst, 420)[0].team, 150); ok('viabilidade: atenção, inviável, capacidade, impostos e equipe dividida entre as viagens do dia');
    assert.deepStrictEqual(Viab.all([lA], { ...cst, fuel: null, kml: {} }, 420)[0].missing, ['combustível', 'consumo']); assert.strictEqual(Viab.all([{ ...lA, items: [vi('a', 1, 10, null, 1)] }], cst, 420)[0].reason, 'pedidos'); ok('viabilidade: sem custos ou sem CMV não inventa resultado');
    assert.deepStrictEqual(Viab.blanks(cst, 'v1'), []); assert.deepStrictEqual(Viab.blanks({ ...cst, toll: null, staff: [{ name: 'Ana', vehicleId: 'v1', daily: 0, wage: null }] }, 'v1'), ['salário de Ana', 'pedágio']); assert.deepStrictEqual(Viab.blanks({ ...cst, staff: [] }, 'v1'), ['funcionário nesta van']); ok('viabilidade: soma a equipe de cada van e avisa o que ainda está vazio');
    const tip = Viab.suggest([lA, lB], [{ from: 1, to: 0, kmx: 130, items: [...lA.items, vi('c', 10, 800, 600, 30)] }], cst, 420);
    assert.strictEqual(tip[0], null); assert.strictEqual(tip[1].to, 0); assert.strictEqual(Math.round(tip[1].gain), 380); ok('viabilidade: sugere juntar a carga que não compensa quando o lucro aumenta');

    const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotasp-')), pport = port + 700;
    const pc = (i, lat, lng, o = {}) => ({ id: 'c' + i.toString(16).padStart(4, '0'), code: String(i), name: 'CLIENTE NUMERO ' + i, address: 'Rua ' + i, notes: '', lat, lng, geoStatus: 'ok', approx: false, city: 'X', bairro: '', ...o });
    fs.writeFileSync(path.join(pdir, 'data.json'), JSON.stringify({
      vehicles: [{ id: 'aa01', name: 'Van A', driver: 'RUI MOTTA', token: 'a'.repeat(24), active: true, kind: 'van', status: 'livre' }, { id: 'aa02', name: 'Van B', token: 'b'.repeat(24), active: true, kind: 'van', status: 'livre' }],
      depots: [{ id: 'dd01', name: 'Matriz', address: 'M', lat: -23.4, lng: -47.0, label: 'M' }], deliveries: [],
      clients: [...Array.from({ length: 16 }, (_, i) => pc(i + 1, -23.4 - (i % 4) * 0.02 - (i > 7 ? 0.3 : 0), -46.8 + (i % 3) * 0.02)), pc(50, -11.8, -55.5), pc(51, null, null, { geoStatus: 'falhou' }), pc(52, -23.5, -46.9, { name: 'FULANO BELTRANO' })]
    }));
    const psrv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: pport, DATA_DIR: pdir, A3_TOKEN: '', OSRM_URL: 'http://localhost:' + fport, NOMINATIM_URL: 'http://localhost:' + fport, PHOTON_URL: '' }, stdio: ['ignore', 'ignore', 'ignore'] });
    try {
      const pb = 'http://localhost:' + pport, pa = async (m, p, b) => { const x = await fetch(pb + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: x.status, body: await x.json() }; };
      for (let i = 0; i < 50; i++) { try { await fetch(pb + '/healthz'); break; } catch (e) { await wait(100); } }
      const t0 = (await pa('GET', '/api/state')).body.today, plus = k => { const d = new Date(t0 + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
      const od = (n, code, boxes, client) => ({ number: String(n), date: '2026-12-09', code: String(code), client: client || 'CLIENTE NUMERO ' + code, boxes });
      const orders = [...Array.from({ length: 16 }, (_, i) => od(100 + i, i + 1, 100)), od(200, 1, 5), od(300, 50, 70), od(301, 51, 10), od(302, 99, 20), od(303, 52, 10, 'OUTRO NOME QUALQUER')];
      const body = { orders, vans: ['aa01', 'aa02'], days: [plus(1), plus(2)], cap: 420, tripsPerDay: 2, workH: 10, stopMin: 10, maxKm: 200 };
      let q = (await pa('POST', '/api/plan', body)).body;
      assert.strictEqual(q.loads.length, 4); assert.strictEqual(q.totals.boxes, 1615); assert.ok(q.loads.every(l => l.boxes <= 420 && l.pct >= 80 && l.level === 'ok' && l.free === 420 - l.boxes));
      assert.ok(q.loads.every(l => l.date === plus(1))); assert.deepStrictEqual(q.loads.map(l => l.vehicleId + l.trip), ['aa011', 'aa012', 'aa021', 'aa022']);
      assert.strictEqual(q.loads.flatMap(l => l.items).find(i => i.code === '1').boxes, 105); ok('planejar: menor número de viagens, sem passar da capacidade, com duas viagens por van no dia');
      assert.deepStrictEqual(q.pending.map(p => p.code).sort(), ['50', '51', '99']); assert.match(q.pending.find(p => p.code === '50').reason, /Fora do alcance/); assert.strictEqual(q.warnings.length, 1); ok('planejar: separa cliente sem cadastro, sem localização ou longe demais e avisa nome diferente');
      {
        const vp = (await pa('POST', '/api/plan', { ...body, vans: ['aa01', 'aa02'], days: [plus(1)], orders: [{ ...od(500, 1, 300), sale: 24000, cmv: 18000 }, { ...od(501, 2, 100), sale: 8000, cmv: 6000 }, { ...od(502, 3, 100), sale: 8000, cmv: 6000 }, { ...od(503, 4, 900), sale: 90000, cmv: 45000 }] })).body;
        const its = vp.loads.flatMap(l => l.items).concat(vp.left); assert.strictEqual(Math.round(its.reduce((t, i) => t + i.sale, 0)), 130000); assert.strictEqual(Math.round(its.reduce((t, i) => t + i.cmv, 0)), 75000);
        for (const l of vp.loads) { assert.ok(l.items.reduce((t, i) => t + i.detour, 0) <= l.kmx + 1e-6); if (l.items.length === 1) assert.ok(Math.abs(l.items[0].detour - l.kmx) < 1e-6); }
        assert.ok(vp.joins.every(j => j.from !== j.to && j.items.reduce((t, i) => t + i.boxes, 0) <= 420));
        const two = { ...body, days: [plus(1)], orders: [od(500, 1, 100), od(501, 2, 100)] }, kk = (await pa('POST', '/api/plan', two)).body.loads.flatMap(l => l.items.map(i => i.key));
        const sp = (await pa('POST', '/api/plan', { ...two, loads: [{ vehicleId: 'aa01', date: plus(1), trip: 1, keys: [kk[0]] }, { vehicleId: 'aa02', date: plus(1), trip: 1, keys: [kk[1]] }] })).body;
        assert.deepStrictEqual(sp.joins.map(j => [j.from, j.to, j.items.length]), [[0, 1, 2], [1, 0, 2]]); assert.strictEqual(sp.loads[0].items[0].sale, null); ok('planejar: divide venda e CMV entre as cargas, mede o desvio e calcula as junções possíveis');
        assert.strictEqual((await pa('GET', '/api/plan/costs')).body.fuel, null);
        const put = await pa('PUT', '/api/plan/costs', { fuel: 6.5, toll: 24, kml: { aa01: 9, zz: 5 } }); assert.strictEqual(put.status, 200);
        assert.deepStrictEqual((await pa('PUT', '/api/plan/costs', { toll: null })).body, { fuel: 6.5, wear: null, toll: null, tax: null, meta: null, kml: { aa01: 9 }, staff: (await pa('GET', '/api/plan/costs')).body.staff });
        assert.strictEqual((await pa('PUT', '/api/plan/costs', { fuel: -1 })).status, 400); assert.ok(!('planCosts' in (await pa('GET', '/api/state')).body));
        let st = (await pa('GET', '/api/plan/costs')).body.staff; assert.deepStrictEqual(st.map(({ id, ...x }) => x), [{ name: 'Rui Motta', role: 'motorista', vehicleId: 'aa01', daily: null, wage: null }]);
        st = (await pa('POST', '/api/plan/staff', { name: 'Lia', role: 'auxiliar' })).body.staff; assert.strictEqual(st.length, 2);
        st = (await pa('PUT', '/api/plan/staff/' + st[1].id, { daily: 80.5, vehicleId: 'aa01' })).body.staff; assert.deepStrictEqual([st[1].daily, st[1].wage, st[1].vehicleId, st[1].role], [80.5, null, 'aa01', 'auxiliar']);
        assert.strictEqual((await pa('PUT', '/api/plan/staff/' + st[1].id, { wage: -5 })).status, 400); assert.strictEqual((await pa('POST', '/api/plan/staff', { name: ' ' })).status, 400); assert.strictEqual((await pa('PUT', '/api/plan/staff/nada', {})).status, 404);
        assert.strictEqual((await pa('DELETE', '/api/plan/staff/' + st[1].id)).body.staff.length, 1); assert.ok(!('staff' in (await pa('GET', '/api/state')).body)); ok('funcionários: motoristas da frota entram sozinhos, com valores vazios; cadastra, muda e exclui');
        await pa('POST', '/api/users', { login: 'Olheiro', password: 'senha-olheiro', role: 'consulta' });
        for (const [who, pw] of [['Olheiro', 'senha-olheiro'], ['Ana', 'senha-da-ana']]) { const lg = await loginAt(pb, who, pw); if (who === 'Olheiro') assert.strictEqual(lg.status, 200); assert.ok([401, 403].includes((await rawFetch(pb + '/api/plan/costs', { headers: { Cookie: lg.cookie } })).status)); }
        ok('custos da viagem: guardados, validados e só para o administrador');
      }
      const big = (await pa('POST', '/api/plan', { ...body, orders: [od(400, 2, 900)] })).body; assert.deepStrictEqual(big.loads.map(l => l.boxes).sort(), [420, 420, 60].sort()); assert.ok(big.loads.some(l => l.level === 'bad')); ok('planejar: pedido maior que a van é dividido, e carga muito vazia não é recomendada');
      const long = (await pa('POST', '/api/plan', { ...body, workH: 2, days: [plus(1)] })).body; assert.ok(long.loads.some(l => /jornada/.test(l.why.join()))); ok('planejar: avisa quando o dia da van passa da jornada');
      const few = (await pa('POST', '/api/plan', { ...body, vans: ['aa01'], days: [plus(1)] })).body; assert.strictEqual(few.loads.length, 2); assert.ok(few.left.length > 0); ok('planejar: o que não cabe nos dias escolhidos fica listado');
      fake.tableFail = true; const est = (await pa('POST', '/api/plan', { ...body, orders: orders.slice(0, 5) })).body; fake.tableFail = false; assert.strictEqual(est.estimated, true); ok('planejar: sem o serviço de ruas, estima em linha reta');
      const mvKey = q.loads[0].items[0].key, mv = (await pa('POST', '/api/plan', { ...body, loads: q.loads.map(l => ({ vehicleId: l.vehicleId, date: l.date, trip: l.trip, keys: l.items.map(i => i.key).filter(k => k !== mvKey) })) })).body;
      assert.strictEqual(mv.left.length, 1); assert.strictEqual(mv.left[0].key, mvKey); ok('planejar: ajuste à mão refaz as contas');
      const send = { loads: q.loads.map(l => ({ vehicleId: l.vehicleId, date: l.date, trip: l.trip, items: l.items })) };
      let ap = await pa('POST', '/api/plan/apply', send); assert.strictEqual(ap.status, 200); assert.strictEqual(ap.body.created, 17);
      assert.strictEqual((await pa('POST', '/api/plan/apply', send)).status, 409); ok('planejar: envia para o painel uma vez só');
      await wait(900);
      const ds = (await pa('GET', '/api/state')).body.deliveries.filter(d => d.vehicleId === 'aa01').sort((a, b) => a.order - b.order);
      assert.deepStrictEqual(ds.map(d => d.trip), ds.map(d => d.trip).slice().sort()); assert.ok(ds.every((d, i) => d.order === i + 1 && d.boxes > 0 && d.etaMin !== null));
      const geo = (await pa('GET', '/api/routes?date=' + plus(1))).body.aa01.geometry; assert.strictEqual(geo.filter(p => p[0] === -23.4 && p[1] === -47).length, 3); ok('rota com duas viagens volta ao depósito para carregar');
      assert.strictEqual((await pa('POST', '/api/optimize', { date: plus(1) })).status, 400); ok('"Otimizar rotas" não desmonta as cargas planejadas');
      const e1 = ds.filter(d => d.trip === 1).pop(); assert.strictEqual((await pa('POST', '/api/driver/' + 'a'.repeat(24) + '/stop-move', { id: e1.id, dir: 1 })).status, 400); ok('motorista não mistura paradas de viagens diferentes');
      q = (await pa('POST', '/api/plan', body)).body; assert.strictEqual(q.loads.length, 0); assert.strictEqual(q.already.length, 18);
      q = (await pa('POST', '/api/plan', { ...body, days: [plus(2)], replan: true })).body; assert.strictEqual(q.loads.length, 4);
      ap = await pa('POST', '/api/plan/apply', { replan: true, loads: q.loads }); assert.strictEqual(ap.body.replaced, 17);
      const after = (await pa('GET', '/api/state')).body.deliveries; assert.strictEqual(after.length, 17); assert.ok(after.every(d => d.date === plus(2))); ok('planejar: pedido já no painel não duplica, e dá para replanejar');
    } finally { psrv.kill(); }
    }

    // cadastro de clientes à mão
    {
      const geoDone = async id => { for (let i = 0; i < 60; i++) { const x = (await call('GET', '/api/clients/' + id)).body; if (x.geoStatus !== 'pendente') return x; await wait(100); } throw new Error('não localizou'); };
      assert.strictEqual((await call('POST', '/api/clients', { name: '' })).status, 400); assert.strictEqual((await call('POST', '/api/clients', { name: 'Sem endereço' })).status, 400);
      assert.strictEqual((await call('POST', '/api/clients', { name: 'X', street: 'Rua A, 1', cep: '123' })).status, 400); assert.strictEqual((await call('POST', '/api/clients', { name: 'X', street: 'Rua A, 1', uf: 'XX' })).status, 400);
      let n = await call('POST', '/api/clients', { code: 'M900', name: 'Mercado Manual 33', street: 'Rua das Palmeiras, 50', bairro: 'Centro', city: 'Contagem', uf: 'mg', phone: '(31) 99999-0000', notes: 'Fundos' });
      assert.strictEqual(n.status, 201, JSON.stringify(n.body)); assert.strictEqual(n.body.name, 'Mercado Manual 33'); const c1 = await geoDone(n.body.id); assert.strictEqual(c1.geoStatus, 'ok'); assert.match(c1.address, /Palmeiras, 50.*Contagem\/MG/);
      n = await call('POST', '/api/clients', { code: 'm900', name: 'Outro', street: 'Rua B, 2' }); assert.strictEqual(n.status, 409); assert.match(n.body.error, /Mercado Manual/); ok('cadastra cliente à mão, localiza e recusa código repetido');
      let l = (await call('GET', '/api/clients/list?q=M900')).body; assert.strictEqual(l.total, 1); l = (await call('GET', '/api/clients/list?limit=2')).body; assert.ok(l.total > 2 && l.clients.length === 2);
      const day9 = (await call('GET', '/api/state')).body.today, dl = (await call('POST', '/api/deliveries', { clientId: c1.id, client: c1.name, address: c1.address, notes: c1.notes, date: day9 })).body;
      const dOf = async () => (await call('GET', '/api/state')).body.deliveries.find(x => x.id === dl.id);
      const put = b => call('PUT', '/api/clients/' + c1.id, { ...c1, ...b, lat: undefined, lng: undefined });
      assert.strictEqual((await put({ name: 'Mercado Novo', notes: 'Portão azul' })).body.geoStatus, 'ok'); let d9 = await dOf(); assert.strictEqual(d9.client, 'Mercado Novo'); assert.strictEqual(d9.notes, 'Portão azul'); assert.strictEqual(d9.lat, c1.lat); ok('mudar só o nome não mexe na posição e atualiza a entrega aberta');
      assert.strictEqual((await put({ name: 'Mercado Novo', street: 'Avenida Outra, 700' })).body.geoStatus, 'pendente'); const c2 = await geoDone(c1.id); await wait(100); d9 = await dOf(); assert.notStrictEqual(c2.lat, c1.lat); assert.strictEqual(d9.lat, c2.lat); assert.match(d9.address, /Outra, 700/); ok('mudar o endereço localiza de novo e leva a entrega junto');
      let k = await call('PUT', '/api/clients/' + c1.id, { ...c2, lat: -19.95, lng: -44.05 }); assert.strictEqual(k.body.geoSource, 'manual'); assert.strictEqual((await dOf()).lat, -19.95);
      k = await call('PUT', '/api/clients/' + c1.id, { ...k.body, lat: undefined, lng: undefined, street: 'Avenida Outra, 702', keepPoint: true }); assert.strictEqual(k.body.lat, -19.95); assert.strictEqual(k.body.geoStatus, 'ok'); ok('ponto marcado no mapa pode ser mantido ao mudar o endereço');
      const imp = r => call('POST', '/api/clients/import', { rows: [{ code: 'M900', client: 'NOME DA PLANILHA', bairro: 'Centro', city: 'Contagem', uf: 'MG', ...r }] });
      await imp({ street: 'Rua Velha, 1' }); let i9 = (await call('GET', '/api/clients/' + c1.id)).body; assert.strictEqual(i9.name, 'Mercado Novo'); assert.match(i9.address, /Outra, 702/);
      await imp({ street: 'Rua Velha, 1' }); i9 = (await call('GET', '/api/clients/' + c1.id)).body; assert.match(i9.address, /Outra, 702/);
      await imp({ street: 'Rua Nova da Planilha, 9' }); i9 = await geoDone(c1.id); assert.match(i9.address, /Nova da Planilha, 9/); ok('reimportar a planilha não desfaz a edição, a menos que o endereço mude nela');
      const cp = await call('GET', '/api/cep/13346250'); assert.strictEqual(cp.body.city, 'Indaiatuba'); assert.strictEqual((await call('GET', '/api/cep/00000001')).status, 404); ok('CEP preenche o endereço');
      assert.strictEqual((await call('DELETE', '/api/clients/' + c1.id)).status, 200); assert.strictEqual((await call('GET', '/api/clients/' + c1.id)).status, 404); await call('DELETE', '/api/deliveries/' + dl.id);
    }

    // usuários
    {
      const ana = await loginAt(base, 'ANA', 'senha-da-ana'), C = { Cookie: ana.cookie }; assert.strictEqual(ana.body.home, '/m/' + v2.token);
      const as = (p, o = {}) => rawFetch(base + p, { redirect: 'manual', ...o, headers: { ...C, ...(o.headers || {}) } });
      assert.strictEqual((await as('/m/' + v2.token)).status, 200); assert.strictEqual((await as('/api/driver/' + v2.token)).status, 200);
      assert.strictEqual((await as('/')).headers.get('location'), '/m/' + v2.token); assert.strictEqual((await as('/m/' + tok)).headers.get('location'), '/m/' + v2.token);
      for (const p of ['/api/state', '/api/events', '/api/users', '/api/clients/map', '/api/driver/' + tok]) assert.strictEqual((await as(p)).status, 403, p);
      assert.strictEqual((await as('/app.js')).status, 302); ok('motorista só vê o próprio veículo');
      let us = (await call('GET', '/api/users')).body; assert.ok(!/hash|salt/.test(JSON.stringify(us))); const uAna = us.users.find(u => u.login === 'Ana'), uChefe = us.users.find(u => u.login === 'Chefe');
      assert.strictEqual((await call('POST', '/api/users', { login: 'Beto', password: '123', role: 'motorista', vehicleId: v1.id })).status, 400);
      assert.strictEqual((await call('POST', '/api/users', { login: 'aná', password: 'senha-grande', role: 'motorista', vehicleId: v1.id })).status, 409);
      const beto = await call('POST', '/api/users', { login: 'Beto', password: 'senha-do-beto', role: 'motorista', vehicleId: v1.id }); assert.strictEqual(beto.status, 201);
      assert.strictEqual((await loginAt(base, 'beto', 'senha-do-beto')).body.home, '/m/' + tok); ok('administrador cria usuário; login repetido e senha curta são recusados');
      assert.strictEqual((await call('PATCH', '/api/users/' + uAna.id, { password: 'outra-senha-ana' })).status, 200); assert.strictEqual((await as('/api/driver/' + v2.token)).status, 401);
      assert.strictEqual((await loginAt(base, 'Ana', 'senha-da-ana')).status, 401); const ana2 = await loginAt(base, 'Ana', 'outra-senha-ana'); assert.strictEqual(ana2.status, 200); ok('trocar a senha derruba os acessos abertos');
      assert.strictEqual((await call('PATCH', '/api/users/' + uAna.id, { active: false })).status, 200); assert.strictEqual((await rawFetch(base + '/api/me', { headers: { Cookie: ana2.cookie } })).status, 401); assert.strictEqual((await loginAt(base, 'Ana', 'outra-senha-ana')).status, 401); ok('usuário bloqueado não entra');
      assert.strictEqual((await call('PATCH', '/api/users/' + uChefe.id, { role: 'motorista', vehicleId: v1.id })).status, 400); assert.strictEqual((await call('DELETE', '/api/users/' + uChefe.id)).status, 400); ok('o único administrador não pode ser removido nem rebaixado');
      const b2 = await loginAt(base, 'Beto', 'senha-do-beto'); await rawFetch(base + '/api/logout', { method: 'POST', headers: { Cookie: b2.cookie } }); assert.strictEqual((await rawFetch(base + '/api/me', { headers: { Cookie: b2.cookie } })).status, 401); ok('sair encerra o acesso');
      const burst = await Promise.all(Array.from({ length: 12 }, () => loginAt(base, 'Beto', 'chute'))); assert.ok(burst.filter(x => x.status === 401).length <= 5 && burst.some(x => x.status === 429)); assert.strictEqual((await loginAt(base, 'Beto', 'senha-do-beto')).status, 429); ok('muitas senhas erradas travam o login por um tempo');
      // consulta: vê, mas não altera nada
      assert.strictEqual((await call('POST', '/api/users', { login: 'Visita', password: 'senha-visita', role: 'consulta', vehicleId: v1.id })).status, 201);
      const vis = await loginAt(base, 'visita', 'senha-visita'); assert.strictEqual(vis.body.home, '/');
      const vf = (m, p, b) => rawFetch(base + p, { method: m, redirect: 'manual', headers: { Cookie: vis.cookie }, body: b ? JSON.stringify(b) : undefined });
      assert.strictEqual((await vf('GET', '/')).status, 200);
      for (const p of ['/api/state', '/api/routes', '/api/clients/map', '/api/clients/search?q=a', '/api/report?from=2026-01-01&to=2026-01-02', '/api/deliveries?from=2026-01-01&to=2026-01-02']) assert.strictEqual((await vf('GET', p)).status, 200, p);
      const vs = await (await vf('GET', '/api/state')).json(); assert.strictEqual(vs.readOnly, true); assert.ok(vs.vehicles.length && vs.vehicles.every(v => v.token === undefined)); assert.ok(!JSON.stringify(vs).includes(tok));
      const before = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), writes = [...new Set([...before.matchAll(/p === '(\/api\/[a-z/-]+)' && m === '(POST|PUT|PATCH|DELETE)'/g)].map(x => x[2] + ' ' + x[1]))]; assert.ok(writes.length >= 15);
      const snap = JSON.stringify((await call('GET', '/api/state')).body.deliveries);
      for (const w of writes.concat('PATCH /api/vehicles/' + v1.id, 'DELETE /api/vehicles/' + v1.id, 'DELETE /api/deliveries/' + first.id, 'PATCH /api/users/' + uChefe.id, 'GET /api/users', 'GET /api/clients/list', 'PUT /api/clients/abc', 'GET /api/geocode?q=rua', 'GET /api/driver/' + tok, 'POST /api/driver/' + tok + '/deliver', 'POST /api/driver/' + tok + '/depot')) { const [m, p] = w.split(' '); assert.strictEqual((await vf(m, p, m === 'GET' ? null : {})).status, 403, w); }
      assert.strictEqual(JSON.stringify((await call('GET', '/api/state')).body.deliveries), snap); assert.strictEqual((await vf('GET', '/m/' + tok)).headers.get('location'), '/'); ok('usuário de consulta vê o painel e não consegue alterar nada (' + writes.length + ' ações testadas)');
      // tela de TV: link com código, sem login, só leitura do resumo; consulta não cria; cancelar derruba na hora
      assert.strictEqual((await vf('POST', '/api/tv-links', { name: 'X' })).status, 403); assert.strictEqual((await vf('GET', '/api/tv-links')).status, 403);
      const tvl = (await call('POST', '/api/tv-links', { name: 'TV da expedição' })).body; assert.match(tvl.path, /^\/tv\/[a-f0-9]{48}$/); assert.strictEqual(tvl.key, undefined);
      assert.strictEqual((await call('GET', '/api/tv-links')).body[0].name, 'TV da expedição');
      const tvPage = await rawFetch(base + tvl.path, { redirect: 'manual' }); assert.strictEqual(tvPage.status, 200); assert.match(await tvPage.text(), /Rastro na TV/);
      for (const f of ['/tv.js', '/tv.css']) assert.strictEqual((await rawFetch(base + f, { redirect: 'manual' })).status, 200, f);
      const tvRes = await rawFetch(base + '/api/tv/' + tvl.path.slice(4)); assert.strictEqual(tvRes.status, 200); const tvTxt = await tvRes.text(), tvd = JSON.parse(tvTxt);
      assert.ok(tvd.kpis && typeof tvd.kpis.total === 'number' && Array.isArray(tvd.vehicles) && Array.isArray(tvd.events) && tvd.vehicles.length);
      assert.ok(!tvTxt.includes(tok) && !/"token"|"phone"|recipients|password/.test(tvTxt), 'nada de link de motorista, telefones ou senhas');
      assert.strictEqual((await rawFetch(base + '/api/tv/' + 'a'.repeat(48))).status, 404); assert.strictEqual((await rawFetch(base + '/tv/' + 'a'.repeat(48), { redirect: 'manual' })).status, 404);
      assert.strictEqual((await rawFetch(base + '/api/tv/' + tvl.path.slice(4) + 'x', { redirect: 'manual' })).status, 401, 'código mal formado cai no login');
      assert.strictEqual((await call('DELETE', '/api/tv-links/' + tvl.id)).status, 200); assert.strictEqual((await rawFetch(base + '/api/tv/' + tvl.path.slice(4))).status, 404);
      ok('tela de TV: link sem login, só o resumo do dia, e cancelar derruba na hora');
      // cercas pela API: cria, valida, aparece no estado, consulta não altera
      const sqp = [[-22.80, -50.22], [-22.80, -50.20], [-22.78, -50.20]];
      assert.strictEqual((await call('POST', '/api/fences', { name: 'X', pts: [[1, 2], [3, 4]] })).status, 400, 'menos de 3 pontos');
      assert.strictEqual((await call('POST', '/api/fences', { name: 'X', pts: [[1, 2], [3, 4], ['a', 5]] })).status, 400, 'ponto inválido');
      const fc = (await call('POST', '/api/fences', { name: 'Depósito', pts: sqp, vehicles: [v1.id, 'naoexiste', '@caminhao'], rules: { in: true, out: false }, color: '#d4351c' })).body;
      assert.ok(fc.id && fc.name === 'Depósito' && fc.color === '#d4351c' && fc.rules.in && !fc.rules.out); assert.deepStrictEqual(fc.vehicles, [v1.id, '@caminhao']);
      assert.ok((await call('GET', '/api/state')).body.fences.some(f => f.id === fc.id));
      assert.ok((await (await vf('GET', '/api/state')).json()).fences.some(f => f.id === fc.id), 'consulta vê as cercas');
      assert.strictEqual((await vf('PUT', '/api/fences/' + fc.id, { name: 'Z' })).status, 403); assert.strictEqual((await vf('DELETE', '/api/fences/' + fc.id)).status, 403);
      assert.strictEqual((await call('PUT', '/api/fences/' + fc.id, { on: false, name: 'Pátio' })).body.name, 'Pátio');
      assert.strictEqual((await call('DELETE', '/api/fences/' + fc.id)).status, 200); assert.ok(!(await call('GET', '/api/state')).body.fences.length);
      ok('cercas pela API: cria, valida, edita, exclui; consulta só vê');
      {
        const ac = new AbortController(), rs = await rawFetch(base + '/api/events', { headers: { Cookie: vis.cookie }, signal: ac.signal }), rd = rs.body.getReader(), dec = new TextDecoder(); let buf = '';
        const until = async n => { while ((buf.match(/event: state/g) || []).length < n) buf += dec.decode((await rd.read()).value); };
        await until(1); await call('PATCH', '/api/vehicles/' + v1.id, { driver: 'Carlos' }); await until(2); await wait(100); ac.abort(); assert.ok(!buf.includes(tok)); ok('consulta acompanha ao vivo sem receber o link dos motoristas');
      }

      // acesso vencido, e os usuários continuam depois de reiniciar
      const udir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotasu-')), uport = port + 800, ub = 'http://localhost:' + uport;
      const run = env => spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: uport, DATA_DIR: udir, ...env }, stdio: ['ignore', 'ignore', 'ignore'] });
      const up = async () => { for (let i = 0; i < 80; i++) { try { await rawFetch(ub + '/healthz'); return; } catch (e) { await wait(100); } } }, stop = x => new Promise(r => { x.on('exit', r); x.kill(); });
      const me = c => rawFetch(ub + '/api/me', { headers: { Cookie: c } }).then(x => x.status), uf = path.join(udir, 'data.json');
      let usrv = run({}); await up(); const c1 = (await loginAt(ub, 'Chefe', 'segredo-teste')).cookie; await stop(usrv);
      usrv = run({ USUARIOS_INICIAIS: 'Chefe:mudou-no-env' }); await up(); assert.strictEqual(await me(c1), 200); assert.strictEqual((await loginAt(ub, 'Chefe', 'mudou-no-env')).status, 401); await stop(usrv); ok('reiniciar o app não derruba o acesso nem recria usuários');
      const raw = fs.readFileSync(uf, 'utf8'); assert.ok(!raw.includes('segredo-teste') && !raw.includes(c1.split('=')[1])); ok('senha e código de acesso não ficam gravados');
      const saved2 = JSON.parse(raw); for (const x of Object.values(saved2.sessions)) { assert.ok(Math.abs(x.exp - Date.now() - 7 * 864e5) < 60000); x.exp = Date.now() - 1000; } fs.writeFileSync(uf, JSON.stringify(saved2));
      usrv = run({ REDEFINIR_SENHA: 'chefe:senha-recuperada' }); await up(); assert.strictEqual(await me(c1), 401); ok('depois de 7 dias pede login de novo');
      assert.strictEqual((await loginAt(ub, 'Chefe', 'senha-recuperada')).status, 200); await stop(usrv); ok('senha esquecida é redefinida pela variável REDEFINIR_SENHA');
    }

    // satélite da Esri, com a TomTom de reserva
    {
      const edir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotase-')), eport = port + 900, eb = 'http://localhost:' + eport;
      const esrv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: eport, DATA_DIR: edir, ESRI_API_KEY: 'CHAVE-ESRI', ESRI_URL: 'http://localhost:' + fport + '/esri', TOMTOM_API_KEY: 'TT', TOMTOM_URL: 'http://localhost:' + fport + '/tomtom' }, stdio: ['ignore', 'ignore', 'ignore'] });
      try {
        for (let i = 0; i < 50; i++) { try { await rawFetch(eb + '/healthz'); break; } catch (e) { await wait(100); } }
        const g = async p => (await fetch(eb + p)).text();
        const st = await g('/api/state'); assert.ok(st.includes('"satellite":"esri"') && !st.includes('CHAVE-ESRI'));
        assert.strictEqual(await g('/tiles/sat/15/11700/18500'), 'ESRI'); assert.match(fake.esriLog[0], /\/tile\/15\/18500\/11700\?blankTile=false&token=CHAVE-ESRI/);
        assert.strictEqual(await g('/tiles/sat/18/1/1'), 'IMAGEM'); assert.strictEqual(await g('/tiles/sat/15/1/1'), 'ESRI'); assert.strictEqual(await g('/tiles/rotulos/15/1/1'), 'IMAGEM');
        fake.esriBad = true; assert.strictEqual(await g('/tiles/sat/14/1/1'), 'IMAGEM'); const n = fake.esriLog.length; assert.strictEqual(await g('/tiles/sat/14/1/2'), 'IMAGEM'); assert.strictEqual(fake.esriLog.length, n); ok('satélite da Esri; sem foto no ponto ou com a chave recusada, usa a TomTom');
      } finally { esrv.kill(); }
    }

    // persistência
    await wait(500); const saved = JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'));
    assert.ok(saved.vehicles.length === 2 && saved.deliveries.length >= 14); ok('dados gravados em disco');

    assert.strictEqual((await call('POST', '/api/clear-day')).status, 404); ok('"Limpar o dia" que apagava o histórico foi substituído');

    // dados gravados por versões anteriores (sem data nas entregas, rotas por veículo)
    const mdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotasm-')), mport = port + 200;
    fs.writeFileSync(path.join(mdir, 'data.json'), JSON.stringify({
      vehicles: [{ id: 'aa11', name: 'Velha', token: 'b'.repeat(24), active: true, status: 'livre' }], clients: [], depot: { address: 'D', lat: -19.9, lng: -44 }, settings: { suffix: '' }, geocache: {}, cepcache: {},
      deliveries: [{ id: 'd1', client: 'Antiga', address: 'Rua A', status: 'pendente', geoStatus: 'ok', lat: -19.9, lng: -44, vehicleId: 'aa11', order: 1, createdAt: 1 },
        { id: 'd2', client: 'Entregue', address: 'Rua B', status: 'entregue', deliveredAt: Date.now(), geoStatus: 'ok', lat: -19.8, lng: -44, vehicleId: 'aa11', order: 2, createdAt: 2 }],
      routes: { aa11: { geometry: [[-19.9, -44], [-19.8, -44]], distanceM: 1000, durationS: 60 } }, summary: { baselineKm: 2, optimizedKm: 1, stops: 1, vehicles: 1, at: 1 }
    }));
    const msrv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: mport, DATA_DIR: mdir, OSRM_URL: 'http://localhost:' + fport }, stdio: ['ignore', 'ignore', 'inherit'] });
    try {
      const mb = 'http://localhost:' + mport; for (let i = 0; i < 50; i++) { try { await fetch(mb + '/healthz'); break; } catch (e) { await wait(100); } }
      const ms = await (await fetch(mb + '/api/state')).json();
      assert.ok(ms.deliveries.length === 2 && ms.deliveries.every(d => d.date === ms.today));
      const mr = await (await fetch(mb + '/api/routes')).json(); assert.ok(mr.aa11 && mr.aa11.distanceM === 1000);
      assert.strictEqual(ms.summary.date, ms.today); assert.strictEqual(ms.vehicles[0].kind, 'caminhao');
      assert.ok(ms.depots.length === 1 && ms.depots[0].lat === -19.9 && ms.depot.id === ms.depots[0].id); ok('depósito único da versão anterior vira o depósito principal');
      const md = await (await fetch(mb + '/api/driver/' + 'b'.repeat(24))).json(); assert.strictEqual(md.stops.length, 2); ok('dados antigos continuam valendo: entregas e rota entram no dia de hoje');
    } finally { msrv.kill(); }
    console.log('\nTodos os testes passaram.');
    process.exitCode = 0;
  } catch (e) { console.error('\nFALHOU:', e.stack); process.exitCode = 1; }
  finally { srv.kill(); fake.close(); }
})();
