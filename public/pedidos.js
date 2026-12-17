'use strict';
/* Lê o relatório "Pedidos de Venda Não faturados" exportado em PDF pelo ERP (CDSFIVE).
   Recebe os textos do PDF com a posição de cada um e devolve os pedidos. Usado no navegador e nos testes. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Pedidos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const br = s => Number(String(s).replace(/\./g, '').replace(',', '.'));
  const NUM = '(-?[\\d.]+,\\d{2,3})';
  const RX_ORDER = /^(\d+)\s+(\d{2})\/(\d{2})\/(\d{4})\s+(\d+)\s*-\s*(.+)$/;
  const RX_ITEM = new RegExp('^(\\d+)\\s+(.+?)\\s+' + NUM + '\\s+' + NUM + '\\s+' + NUM + '\\s+' + NUM + '(?:\\s|$)');
  /* Junta em linhas os textos que estão na mesma altura da página. */
  function toLines(items) {
    const rows = [];
    for (const it of items.filter(i => i.s.trim()).sort((a, b) => b.y - a.y)) {
      const r = rows[rows.length - 1];
      if (r && Math.abs(r.y - it.y) <= 2.5) r.cells.push(it); else rows.push({ y: it.y, cells: [it] });
    }
    for (const r of rows) { r.cells.sort((a, b) => a.x - b.x); r.text = r.cells.map(c => c.s.trim()).join(' ').replace(/\s+/g, ' '); }
    return rows;
  }
  /* pages: [[{ s, x, y }]] -> { orders, boxes, reported: { orders, boxes } } */
  function parse(pages) {
    const orders = [], reported = { orders: null, boxes: null }; let cur = null, vendX = null, period = '';
    for (const items of pages) {
      for (const row of toLines(items)) {
        const t = row.text; let m;
        if (/^Pedido\b/.test(t) && /\bCliente\b/.test(t)) { const v = row.cells.find(c => /^Vendedor/.test(c.s.trim())); if (v) vendX = v.x; continue; }
        if ((m = t.match(/de:\s*(\d{2}\/\d{2}\/\d{4})\s*a:\s*(\d{2}\/\d{2}\/\d{4})/))) period = m[1] + ' a ' + m[2];
        if ((m = t.match(/Quantidade de pedidos\s+(\d+)/))) reported.orders = Number(m[1]);
        if ((m = t.match(/Quantidade vendida\s+([\d.]+,\d{2})/))) { reported.boxes = br(m[1]); const d = t.match(/Quantidade devolvida\s+([\d.]+,\d{2})/); if (d) reported.boxes -= br(d[1]); }
        if ((m = t.match(RX_ORDER))) {
          /* O nome do cliente vai até a coluna do vendedor. */
          const left = vendX === null ? t : row.cells.filter(c => c.x < vendX - 1).map(c => c.s.trim()).join(' ').replace(/\s+/g, ' ');
          const name = (left.match(RX_ORDER) || m)[6].replace(/\s+[\d.]+,\d{2}.*$/, '').trim();
          cur = { number: m[1], date: m[4] + '-' + m[3] + '-' + m[2], code: m[5], client: name, boxes: 0, items: [] };
          orders.push(cur); continue;
        }
        if (cur && (m = t.match(RX_ITEM))) {
          const qty = Math.round((br(m[3]) - br(m[6])) * 100) / 100;
          if (qty > 0) { cur.items.push({ code: m[1], name: m[2], qty }); cur.boxes += qty; }
        }
      }
    }
    for (const o of orders) o.boxes = Math.ceil(o.boxes - 1e-6);
    return { orders, boxes: orders.reduce((s, o) => s + o.boxes, 0), reported, period };
  }
  return { parse, toLines };
});
