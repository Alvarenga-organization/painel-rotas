'use strict';
/* Rastro como app: registra o service worker e oferece a instalação no celular.
   Android (Chrome): botão "Instalar". iPhone (Safari): explica Compartilhar > Adicionar à Tela de Início. */
(function () {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone) return;
  const KEY = 'rastro.instalar.ate';
  let until = 0; try { until = Number(localStorage.getItem(KEY)) || 0; } catch (e) { /* sem armazenamento */ }
  if (Date.now() < until) return;
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
  const mobile = /Android|iPhone|iPad|iPod/.test(ua);
  if (!mobile) return;   // no computador o navegador já mostra o ícone de instalar na barra de endereço

  function bar(text, actionLabel, onAction) {
    const b = document.createElement('div');
    b.setAttribute('role', 'region'); b.setAttribute('aria-label', 'Instalar o Rastro');
    b.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:9999;display:flex;align-items:center;gap:12px;padding:12px 12px 12px 14px;border-radius:14px;background:#08182a;color:#eaf6f8;box-shadow:0 6px 24px rgba(0,0,0,.35);font:14px/1.4 Inter,system-ui,sans-serif;max-width:520px;margin:0 auto';
    b.innerHTML = '<img src="/marca/icone-192.png" alt="" width="40" height="40" style="border-radius:10px;flex:none"><span style="flex:1;min-width:0"></span>';
    b.querySelector('span').textContent = text;
    const btn = (label, primary) => { const x = document.createElement('button'); x.type = 'button'; x.textContent = label; x.style.cssText = 'flex:none;min-height:44px;padding:0 14px;border-radius:10px;font:600 14px Inter,system-ui,sans-serif;cursor:pointer;' + (primary ? 'border:0;background:#36d6e7;color:#08182a' : 'border:1px solid #2a4560;background:none;color:#eaf6f8'); return x; };
    if (actionLabel) { const a = btn(actionLabel, true); a.addEventListener('click', () => { onAction(); b.remove(); }); b.append(a); }
    const no = btn(actionLabel ? 'Agora não' : 'Entendi', !actionLabel);
    no.addEventListener('click', () => { try { localStorage.setItem(KEY, String(Date.now() + 30 * 86400000)); } catch (e) { /* sem armazenamento */ } b.remove(); });
    b.append(no);
    document.body.append(b);
  }

  if (ios) {
    setTimeout(() => bar('Use o Rastro como app: toque em Compartilhar e depois em "Adicionar à Tela de Início".'), 1500);
    return;
  }
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    bar('Instale o Rastro no celular: abre em tela cheia, direto da tela inicial.', 'Instalar', () => e.prompt());
  });
})();
