'use strict';
/* Trajeto gravado do rastreador: limpa os pontos, acha as paradas, a saída e a volta ao depósito,
   e compara com o plano do dia (projetado x realizado). Usado na página de histórico e nos testes. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Trajeto = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const R = Math.PI / 180;
  const km = (a, b) => { const dLat = (b.lat - a.lat) * R, dLng = (b.lng - a.lng) * R; const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.sin(dLng / 2) ** 2; return 2 * 6371 * Math.asin(Math.sqrt(s)); };
  const MIN = 60000;
  const pathKm = path => { let d = 0; for (let i = 1; i < path.length; i++) d += km(path[i - 1], path[i]); return d; };
  /* Ponto a uma fração f (0 a 1) do comprimento do caminho. */
  function along(path, f) {
    const total = pathKm(path);
    if (!(total > 0)) return path[path.length - 1];
    let goal = total * Math.min(1, Math.max(0, f));
    for (let i = 1; i < path.length; i++) {
      const d = km(path[i - 1], path[i]);
      if (goal <= d && d > 0) { const g = goal / d; return { lat: path[i - 1].lat + (path[i].lat - path[i - 1].lat) * g, lng: path[i - 1].lng + (path[i].lng - path[i - 1].lng) * g }; }
      goal -= d;
    }
    return path[path.length - 1];
  }
  const STOP_MIN = 3;        // parado por pelo menos 3 min conta como parada
  const STOP_KM = 0.12;      // e sem sair de um raio de 120 m
  const DEPOT_KM = 0.3;
  const CLIENT_KM = 0.2;
  const GAP_MIN = 5;         // andando: intervalos maiores sem ponto não contam
  const IDLE_GAP_MIN = 30;   // parado: o rastreador manda menos pontos, então aceita intervalos maiores

  /* [t, lat, lng, vel, ign] -> pontos em ordem, sem saltos impossíveis do GPS. */
  function clean(raw) {
    const out = [];
    let prevKept = false;
    for (const r of raw || []) {
      const p = { t: Number(r[0]), lat: Number(r[1]), lng: Number(r[2]), v: Math.max(0, Number(r[3]) || 0), ign: r[4] == null ? null : !!r[4] };
      if (!Number.isFinite(p.t) || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) { prevKept = false; continue; }
      const q = out[out.length - 1];
      if (q) {
        if (p.t <= q.t) { prevKept = false; continue; }
        const h = (p.t - q.t) / 3600000;
        if (h < 0.2 && km(q, p) / h > 180) { prevKept = false; continue; }
      }
      /* Caminho pela rua desde o ponto anterior (vem do servidor); só vale se o anterior não foi descartado. */
      if (prevKept && Array.isArray(r[5]) && r[5].length > 1) p.path = r[5].map(c => ({ lat: Number(c[0]), lng: Number(c[1]) }));
      out.push(p);
      prevKept = true;
    }
    let acc = 0;
    out.forEach((p, i) => { if (i) { const q = out[i - 1], d = p.path ? pathKm(p.path) : km(q, p); if (p.v > 0 || q.v > 0 || d > 0.3) acc += d; } p.km = acc; });
    return out;
  }

  function findStops(pts) {
    const stops = [];
    let i = 0;
    while (i < pts.length) {
      if (pts[i].v > 0) { i++; continue; }
      let j = i;
      while (j + 1 < pts.length && pts[j + 1].v === 0 && km(pts[i], pts[j + 1]) <= STOP_KM) j++;
      const end = j + 1 < pts.length ? pts[j + 1].t : pts[j].t;
      if ((end - pts[i].t) / MIN >= STOP_MIN) {
        let ignMin = 0;
        for (let k = i; k <= j; k++) { const nt = k + 1 < pts.length ? pts[k + 1].t : pts[k].t; if (pts[k].ign) ignMin += Math.min(nt - pts[k].t, IDLE_GAP_MIN * MIN) / MIN; }
        stops.push({ t: pts[i].t, end, lat: pts[i].lat, lng: pts[i].lng, min: (end - pts[i].t) / MIN, ignMin: Math.round(ignMin) });
      }
      i = j + 1;
    }
    return stops;
  }

  function analyze(data) {
    const pts = clean(data.points);
    const depots = (data.depots || []).filter(d => Number.isFinite(d.lat) && Number.isFinite(d.lng));
    const nearDepot = p => depots.some(d => km(p, d) <= DEPOT_KM);
    const dels = (data.deliveries || []).filter(d => Number.isFinite(d.lat) && Number.isFinite(d.lng));
    const plan = data.plan || null, planIds = new Set(plan ? plan.stops.map(s => s.id) : []);
    const stops = findStops(pts);
    /* Nome de cada parada: depósito, cliente do dia (o mais perto, até 200 m) ou fora do plano. */
    for (const s of stops) {
      if (nearDepot(s)) { s.kind = 'deposito'; s.name = 'Depósito'; continue; }
      let best = null, bd = CLIENT_KM;
      for (const d of dels) { const x = km(s, d); if (x <= bd) { bd = x; best = d; } }
      if (best) { s.kind = 'cliente'; s.deliveryId = best.id; s.name = best.client + (best.code ? ' (' + best.code + ')' : ''); s.planned = planIds.has(best.id); }
      else { s.kind = 'fora'; s.name = 'Parada fora do plano'; }
    }
    /* Saída: o primeiro ponto fora do depósito depois de ter estado nele; sem passar no depósito, o primeiro movimento. */
    let departAt = null;
    for (let i = 1; i < pts.length; i++) if (nearDepot(pts[i - 1]) && !nearDepot(pts[i])) { departAt = pts[i - 1].t; break; }
    if (departAt === null) { const mv = pts.find(p => p.v > 0); departAt = mv ? mv.t : null; }
    /* Volta: a última parada no depósito depois da saída, sem visita a cliente depois dela. */
    let backAt = null;
    if (departAt !== null) {
      const last = stops.filter(s => s.t > departAt);
      const lastDepot = [...last].reverse().find(s => s.kind === 'deposito');
      if (lastDepot && !last.some(s => s.t > lastDepot.t && s.kind !== 'deposito')) backAt = lastDepot.t;
      else if (pts.length && nearDepot(pts[pts.length - 1])) {
        let k = pts.length - 1;
        while (k > 0 && nearDepot(pts[k - 1])) k--;
        if (pts[k].t > departAt && !last.some(s => s.t > pts[k].t && s.kind !== 'deposito')) backAt = pts[k].t;
      }
    }
    /* Projetado: horário de cada parada = saída + tempo previsto pelo painel. */
    const start = plan ? (plan.start || departAt) : null;
    const planned = plan ? plan.stops.map(p => {
      const st = stops.find(s => s.deliveryId === p.id);
      const del = dels.find(d => d.id === p.id) || {};
      return { ...p, planAt: start !== null && p.etaMin != null ? start + p.etaMin * MIN : null, realAt: st ? st.t : (del.deliveredAt || del.failedAt || null), stop: st || null, status: del.status || '' };
    }) : [];
    for (const s of stops) { const p = planned.find(x => x.stop === s); if (p) s.planAt = p.planAt; }
    const kmAt = t => { if (!pts.length || t <= pts[0].t) return 0; let lo = 0, hi = pts.length - 1; if (t >= pts[hi].t) return pts[hi].km; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m].t <= t) lo = m; else hi = m; } return pts[lo].km; };
    const realKm = departAt === null ? null : kmAt(backAt || Infinity) - kmAt(departAt);
    const delivered = dels.filter(d => d.status === 'entregue').length;
    return {
      pts, stops, departAt, backAt, start, planned, realKm, delivered, kmAt,
      plannedKm: plan && plan.distanceM != null ? plan.distanceM / 1000 : null,
      plannedBack: start !== null && plan && plan.durationS != null ? start + plan.durationS * 1000 : null,
      extra: stops.filter(s => s.kind === 'fora' || (s.kind === 'cliente' && !s.planned)).length,
      missed: planned.filter(p => !p.stop && !p.realAt)
    };
  }

  /* Números do período [lo, t]: distância, velocidades, alertas e tempos. */
  function stats(pts, lo, t, limit) {
    let first = null, last = null, vmax = 0, vSum = 0, tMove = 0, idle = 0, alerts = 0, over = false;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.t < lo) continue;
      if (p.t > t) break;
      if (first === null) first = p;
      last = p;
      if (p.v > 0) { vmax = Math.max(vmax, p.v); if (p.v > limit && !over) alerts++; over = p.v > limit; } else over = false;
      const n = pts[i + 1];
      if (!n) continue;
      const dt = Math.min(Math.min(n.t, t) - p.t, (p.v > 0 ? GAP_MIN : IDLE_GAP_MIN) * MIN);
      if (dt <= 0) continue;
      if (p.v > 0) { tMove += dt; vSum += p.v * dt; } else if (p.ign) idle += dt;
    }
    return { km: first && last ? last.km - first.km : 0, vmax, avg: tMove ? vSum / tMove : 0, moving: tMove / MIN, idle: idle / MIN, alerts };
  }

  /* Posição no instante t, entre os dois pontos vizinhos. */
  function at(pts, t) {
    if (!pts.length) return null;
    if (t <= pts[0].t) return pts[0];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].t >= t) {
        const a = pts[i - 1], b = pts[i], f = (t - a.t) / (b.t - a.t);
        if (b.t - a.t > GAP_MIN * MIN || (a.v === 0 && b.v === 0)) return { ...a };
        const ll = b.path ? along(b.path, f) : { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
        return { t, lat: ll.lat, lng: ll.lng, v: Math.round(a.v + (b.v - a.v) * f), ign: b.ign };
      }
    }
    return pts[pts.length - 1];
  }

  return { clean, findStops, analyze, stats, at, km, along, pathKm };
});
