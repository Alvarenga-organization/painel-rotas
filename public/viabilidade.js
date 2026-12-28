'use strict';
/* Viabilidade das cargas da aba Planejar: a van deve sair? o pedido deste cliente compensa?
   Só cálculo, com o custo operacional da viagem (sem custo administrativo). Usado no navegador e nos testes. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Viab = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const has = x => typeof x === 'number' && isFinite(x);
  const val = x => (has(x) ? x : 0);
  const META = 10; // lucro mínimo (% da venda) quando o campo está vazio
  const meta = c => (has(c.meta) ? c.meta : META);
  const kmlOf = (c, id) => (c.kml || {})[id];
  const dayKey = l => l.vehicleId + '@' + l.date;
  /* O que falta preencher para dar para calcular a carga deste veículo. */
  function missing(c, vehicleId) { const m = []; if (!(c.fuel > 0)) m.push('combustível'); if (!(kmlOf(c, vehicleId) > 0)) m.push('consumo'); return m; }

  /* Equipe que vai na van: diária e salário por dia de cada funcionário ligado a ela. */
  const crew = (c, vehicleId) => (c.staff || []).filter(s => s.vehicleId === vehicleId);
  const crewDay = (c, vehicleId) => crew(c, vehicleId).reduce((t, s) => t + val(s.daily) + val(s.wage), 0);
  /* Custos ainda vazios desta van: contam como zero, então o lucro aparece maior do que é. */
  function blanks(c, vehicleId) {
    const out = [], team = crew(c, vehicleId);
    if (!has(c.wear)) out.push('desgaste');
    if (!team.length) out.push('funcionário nesta van');
    for (const s of team) { if (!has(s.daily)) out.push('diária de ' + s.name); if (!has(s.wage)) out.push('salário de ' + s.name); }
    if (!has(c.toll)) out.push('pedágio');
    return out;
  }
  /* trips: viagens da van no dia (dividem o custo da equipe). */
  function load(l, c, cap, trips) {
    const miss = missing(c, l.vehicleId);
    if (miss.length) return { level: 'none', reason: 'custos', missing: miss };
    const noData = l.items.filter(i => !has(i.sale) || !has(i.cmv));
    if (noData.length) return { level: 'none', reason: 'pedidos', noData: noData.map(i => i.client) };
    const tax = val(c.tax) / 100, m = meta(c) / 100, fuelKm = c.fuel / kmlOf(c, l.vehicleId), perKm = fuelKm + val(c.wear);
    const sum = f => l.items.reduce((t, i) => t + f(i), 0);
    const boxes = sum(i => i.boxes), sale = sum(i => i.sale), margin = sum(i => i.sale - i.cmv - i.sale * tax);
    const fuel = l.kmx * fuelKm, wear = l.kmx * val(c.wear), team = crewDay(c, l.vehicleId) / Math.max(1, trips), toll = val(c.toll);
    const cost = fuel + wear + team + toll, profit = margin - cost, over = boxes > cap;
    const min = margin > 0 ? Math.ceil(cost / (margin / boxes) - 1e-9) : null;
    /* Custo de a van sair, fora os desvios: dividido pelas caixas. */
    const shared = (l.kmx - sum(i => i.detour)) * perKm + team + toll, alone = l.items.length === 1;
    const items = l.items.map(i => {
      const after = i.sale - i.cmv - i.sale * tax - i.detour * perKm, p = after - shared * i.boxes / boxes;
      const low = p < i.sale * m;
      const level = p < 0 ? (alone || after < 0 ? 'bad' : 'warn') : low ? 'warn' : 'ok';
      const why = level === 'ok' ? '' : level === 'bad' ? (alone ? 'Sozinho, não paga a saída da van.' : 'Não paga nem o desvio até o cliente.')
        : p < 0 ? 'Paga o desvio, mas não a parte dele na viagem. Só vale junto de outros.' : 'Paga a entrega, mas sobra menos que o lucro mínimo.';
      return { key: i.key, profit: p, level, why };
    });
    return { level: over || profit < 0 ? 'bad' : profit < sale * m ? 'warn' : 'ok', over, boxes, sale, margin, fuel, wear, team, toll, cost, profit, min, items };
  }
  function all(loads, c, cap) {
    const n = new Map(); loads.forEach(l => n.set(dayKey(l), (n.get(dayKey(l)) || 0) + 1));
    return loads.map(l => load(l, c, cap, n.get(dayKey(l))));
  }
  const total = rs => rs.reduce((t, r) => t + (r.profit || 0), 0);
  /* Para cada carga que não é viável, a junção com outra carga que mais aumenta o lucro da proposta (ou null).
     joins vem do servidor: { from, to, kmx, items } já com a rota refeita, só quando cabe na van e na jornada. */
  function suggest(loads, joins, c, cap) {
    const rs = all(loads, c, cap), base = total(rs);
    return loads.map((l, i) => {
      if (!['warn', 'bad'].includes(rs[i].level) || rs[i].over) return null;
      let best = null;
      for (const j of joins || []) {
        if (j.from !== i || rs[j.to].level === 'none') continue;
        const next = loads.map((x, k) => (k === j.to ? { ...x, kmx: j.kmx, items: j.items } : x)).filter((x, k) => k !== i);
        const gain = total(all(next, c, cap)) - base;
        if (gain >= 1 && (!best || gain > best.gain)) best = { to: j.to, gain };
      }
      return best;
    });
  }
  return { load, all, total, suggest, missing, blanks, crew, meta, META };
});
