'use strict';
/*
 * Monta as cargas da semana: junta os clientes em viagens que cabem na van, com o menor número de viagens
 * (melhor ocupação) e, entre as combinações possíveis, a que roda menos. Depois distribui as viagens por van e dia.
 * Só cálculo: não lê nem grava nada.
 */
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const LOW = 0.8;          // abaixo disso a ocupação é considerada baixa
const W_OVER = 25, W_LOW = 0.6, W_TIME = 3;

/* boxes[i] é do ponto i (0 = depósito); min[i][j] em minutos. Devolve k rotas (listas de pontos). */
function cluster(boxes, min, cap, k, o, seed) {
  const n = boxes.length - 1, rand = rng(seed), routes = Array.from({ length: k }, () => []), load = new Array(k).fill(0);
  const drive = r => { if (!r.length) return 0; let t = min[0][r[0]]; for (let i = 1; i < r.length; i++) t += min[r[i - 1]][r[i]]; return t + min[r[r.length - 1]][0]; };
  const cost = (r, q) => {
    const d = drive(r); let c = d;
    if (q > cap) c += (q - cap) * W_OVER;
    if (r.length && q < LOW * cap) c += (LOW * cap - q) * W_LOW;
    const t = d + r.length * o.stopMin + q * o.boxMin; if (t > o.workMin) c += (t - o.workMin) * W_TIME;
    return c;
  };
  /* Começo: maiores primeiro, na viagem com espaço em que o desvio é menor. */
  const idx = Array.from({ length: n }, (_, i) => i + 1).sort((a, b) => boxes[b] - boxes[a]);
  for (const s of idx) {
    let best = null;
    for (let r = 0; r < k; r++) for (let p = 0; p <= routes[r].length; p++) {
      const c = routes[r].slice(); c.splice(p, 0, s);
      const dv = drive(c) - drive(routes[r]) + Math.max(0, load[r] + boxes[s] - cap) * W_OVER;
      if (!best || dv < best.dv) best = { dv, r, c };
    }
    routes[best.r] = best.c; load[best.r] += boxes[s];
  }
  const cs = routes.map((r, i) => cost(r, load[i]));
  let total = cs.reduce((a, b) => a + b, 0), bestT = total, best = routes.map(r => r.slice());
  const iters = Math.min(1200000, 12000 * n), T0 = 40, T1 = 0.3;
  for (let it = 0; it < iters && n > 1; it++) {
    const T = T0 * Math.pow(T1 / T0, it / iters), a = Math.floor(rand() * k), mv = rand();
    if (!routes[a].length) continue;
    const i = Math.floor(rand() * routes[a].length); let b = a, ra, rb = null, qa = load[a], qb = 0;
    if (mv < 0.2) { // inverte um trecho da mesma viagem
      const j = Math.floor(rand() * routes[a].length), x = Math.min(i, j), y = Math.max(i, j); if (x === y) continue;
      ra = routes[a].slice(0, x).concat(routes[a].slice(x, y + 1).reverse(), routes[a].slice(y + 1));
    } else {
      b = Math.floor(rand() * k); const s = routes[a][i];
      if (b === a) { ra = routes[a].slice(); ra.splice(i, 1); ra.splice(Math.floor(rand() * (ra.length + 1)), 0, s); }
      else if (mv < 0.55) { // muda de viagem
        ra = routes[a].slice(); ra.splice(i, 1); rb = routes[b].slice(); rb.splice(Math.floor(rand() * (rb.length + 1)), 0, s);
        qa = load[a] - boxes[s]; qb = load[b] + boxes[s];
      } else { // troca clientes entre duas viagens
        if (!routes[b].length) continue;
        const j = Math.floor(rand() * routes[b].length), z = routes[b][j];
        ra = routes[a].slice(); rb = routes[b].slice(); ra[i] = z; rb[j] = s;
        qa = load[a] - boxes[s] + boxes[z]; qb = load[b] - boxes[z] + boxes[s];
      }
    }
    const ca = cost(ra, qa), cb = rb ? cost(rb, qb) : 0, dv = ca - cs[a] + (rb ? cb - cs[b] : 0);
    if (dv <= 0 || rand() < Math.exp(-dv / T)) {
      routes[a] = ra; load[a] = qa; cs[a] = ca; total += dv;
      if (rb) { routes[b] = rb; load[b] = qb; cs[b] = cb; }
      if (total < bestT - 1e-6) { bestT = total; best = routes.map(r => r.slice()); }
    }
  }
  const used = best.filter(r => r.length).map(r => twoOpt(r, min));
  return { routes: used, over: used.some(r => r.reduce((s, x) => s + boxes[x], 0) > cap), cost: bestT };
}
/* Melhora a ordem das paradas invertendo trechos. */
function twoOpt(r, min) {
  const len = x => { let t = min[0][x[0]]; for (let i = 1; i < x.length; i++) t += min[x[i - 1]][x[i]]; return t + min[x[x.length - 1]][0]; };
  let again = true;
  while (again) {
    again = false;
    for (let i = 0; i < r.length - 1; i++) for (let j = i + 1; j < r.length; j++) {
      const c = r.slice(0, i).concat(r.slice(i, j + 1).reverse(), r.slice(j + 1));
      if (len(c) < len(r) - 1e-6) { r = c; again = true; }
    }
  }
  return r;
}

/* Viagens -> van/dia. trips: [{ min, age }]. Usa o menor número de dias, juntando viagem longa com curta, sem passar da jornada.
   Dias com os pedidos mais antigos vêm primeiro. Devolve os índices por vaga e os que não couberam na semana. */
function schedule(trips, slots, o) {
  const left = trips.map((t, i) => i).sort((a, b) => trips[b].min - trips[a].min), bins = [];
  while (left.length) {
    const bin = [left.shift()]; let t = trips[bin[0]].min;
    while (bin.length < o.tripsPerDay) {
      const j = left.findIndex(i => t + o.loadMin + trips[i].min <= o.workMin);
      if (j < 0) break;
      t += o.loadMin + trips[left[j]].min; bin.push(left.splice(j, 1)[0]);
    }
    bins.push(bin);
  }
  /* Faltou dia: junta as sobras nos dias com menos viagens, mesmo passando da jornada (a avaliação avisa). */
  const sum = b => b.reduce((s, i) => s + trips[i].min, 0) + (b.length - 1) * o.loadMin;
  while (bins.length > slots) {
    bins.sort((a, b) => a.length - b.length || sum(a) - sum(b));
    const b = bins[0], host = bins.slice(1).filter(x => x.length + b.length <= o.tripsPerDay).sort((x, y) => sum(x) - sum(y))[0];
    if (!host) break;
    host.push(...b); bins.shift();
  }
  const age = b => Math.min(...b.map(i => trips[i].age));
  const mean = b => b.reduce((s, i) => s + trips[i].avg, 0) / b.length;
  bins.sort((a, b) => mean(a) - mean(b) || age(a) - age(b));
  for (const b of bins) b.sort((x, y) => trips[y].min - trips[x].min); // a mais longa sai cedo
  return { bins: bins.slice(0, slots), rest: bins.slice(slots).flat() };
}

/* units: [{ boxes, day }] (day: dia do pedido mais antigo, em número); min: matriz com o depósito na posição 0. */
function solve(units, min, o) {
  const boxes = [0, ...units.map(u => u.boxes)], total = boxes.reduce((a, b) => a + b, 0);
  if (!units.length) return [];
  let best = null;
  for (let k = Math.ceil(total / o.cap), tries = 0; tries < 6 && k <= units.length; k++, tries++) {
    /* Três tentativas com sorteios diferentes; fica a melhor que cabe na capacidade. */
    const c = [1, 2, 3].map(x => cluster(boxes, min, o.cap, k, o, 1000 * x + k)).sort((a, b) => a.over - b.over || a.cost - b.cost)[0];
    best = c; if (!c.over) break;
  }
  return best.routes.map(r => r.map(i => i - 1));
}
module.exports = { solve, schedule, twoOpt, LOW };
