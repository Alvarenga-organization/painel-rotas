'use strict';
/* Service worker do Rastro: deixa o app instalável e mostra uma tela própria quando não há conexão.
   Não guarda dados do painel: as páginas e a API sempre vêm do servidor, para não mostrar nada velho. */
const VERSION = 'rastro-1';
const SHELL = ['/offline.html', '/favicon.svg', '/marca/icone-192.png', '/manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  /* Abrir uma página sem internet: mostra a tela "sem conexão" em vez do erro do navegador. */
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }
  if (SHELL.includes(url.pathname)) e.respondWith(caches.match(req).then(r => r || fetch(req)));
});
