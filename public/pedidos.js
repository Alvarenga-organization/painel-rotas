'use strict';
/* Lê o relatório "Pedidos de Venda" (Não faturados ou Geral) exportado em PDF pelo ERP (CDSFIVE).
   De cada pedido: caixas, valor de venda, CMV (quando o relatório traz) e data de faturamento.
   Recebe os textos do PDF com a posição de cada um e devolve os pedidos. Usado no navegador e nos testes. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Pedidos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const br = s => Number(String(s).replace(/\./g, '').replace(',', '.'));
  const NUM = '(-?[\\d.]+,\\d{2,3})';
  const RX_ORDER = /^(\d+)\s+(\d{2})\/(\d{2})\/(\d{4})\s+(\d+)\s*-\s*(.+)$/;
  const RX_ITEM = new RegExp('^(\\d+)\\s+(.+?)\\s+' + NUM + '\\s+' + NUM + '\\s+' + NUM + '\\s+' + NUM + '(?:\\s+' + NUM + ')?(?:\\s|$)');
  const RX_MONEY = /^-?[\d.]+,\d{2}$/, RX_DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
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
    const orders = [], reported = { orders: null, boxes: null }; let cur = null, vendX = null, billX = null, period = '';
    for (const items of pages) {
      for (const row of toLines(items)) {
        const t = row.text; let m;
        if (/^Pedido\b/.test(t) && /\bCliente\b/.test(t)) { const v = row.cells.find(c => /^Vendedor/.test(c.s.trim())); if (v) vendX = v.x; const f = row.cells.find(c => /^Faturado/.test(c.s.trim())); billX = f ? f.x : null; continue; }
        if ((m = t.match(/de:\s*(\d{2}\/\d{2}\/\d{4})\s*a:\s*(\d{2}\/\d{2}\/\d{4})/))) period = m[1] + ' a ' + m[2];
        /* Daqui em diante vêm os totais e o resumo por produto, que não são itens de pedido. */
        if (/^(Total dos pedidos|Quantidade de pedidos|RESUMO DE PRODUTOS)\b/.test(t)) cur = null;
        if ((m = t.match(/Quantidade de pedidos\s+(\d+)/))) reported.orders = Number(m[1]);
        if ((m = t.match(/Quantidade vendida\s+([\d.]+,\d{2})/))) { reported.boxes = br(m[1]); const d = t.match(/Quantidade devolvida\s+([\d.]+,\d{2})/); if (d) reported.boxes -= br(d[1]); }
        if ((m = t.match(RX_ORDER))) {
          /* O nome do cliente vai até a coluna do vendedor. */
          const left = vendX === null ? t : row.cells.filter(c => c.x < vendX - 1).map(c => c.s.trim()).join(' ').replace(/\s+/g, ' ');
          const name = (left.match(RX_ORDER) || m)[6].replace(/\s+[\d.]+,\d{2}.*$/, '').trim();
          cur = { number: m[1], date: m[4] + '-' + m[3] + '-' + m[2], code: m[5], client: name, boxes: 0, sale: null, cmv: 0, billed: '', items: [] };
          const money = row.cells.find(c => (vendX === null || c.x > vendX) && RX_MONEY.test(c.s.trim())); if (money) cur.sale = br(money.s.trim());
          const bill = billX === null ? null : row.cells.map(c => (Math.abs(c.x - billX) < 25 ? c.s.trim().match(RX_DATE) : null)).find(Boolean); if (bill) cur.billed = bill[3] + '-' + bill[2] + '-' + bill[1];
          orders.push(cur); continue;
        }
        if (cur && (m = t.match(RX_ITEM))) {
          const sold = br(m[3]), back = br(m[6]);
          const qty = Math.round((br(m[3]) - br(m[6])) * 100) / 100;
          if (qty > 0) { cur.items.push({ code: m[1], name: m[2], qty }); cur.boxes += qty; }
          if (back && cur.sale !== null) cur.sale -= back * br(m[4]);
          if (m[7] === undefined) cur.cmv = null; else if (cur.cmv !== null) cur.cmv += sold > 0 ? br(m[7]) * Math.max(0, qty) / sold : 0;
        }
      }
    }
    const cents = x => (x === null ? null : Math.round(x * 100) / 100);
    for (const o of orders) { o.boxes = Math.ceil(o.boxes - 1e-6); o.sale = cents(o.sale); o.cmv = o.items.length ? cents(o.cmv) : null; }
    return { orders, boxes: orders.reduce((s, o) => s + o.boxes, 0), reported, period };
  }
  return { parse, toLines };
});
