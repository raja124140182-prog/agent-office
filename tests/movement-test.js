'use strict';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3100';
const { authHeaders } = require('../scripts/api-token.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function state() {
  return (await fetch(BASE + '/api/state', { headers: authHeaders() })).json();
}

async function main() {
  console.log('\n=== TES KELANCARAN GERAK ===');
  const before = await state();
  console.log(`tickMs = ${before.settings.tickMs}`);

  fetch(BASE + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ agentId: 'mira', message: 'Halo, uji gerak sebentar.', scope: 'office', conversationId: 'office' }),
  }).catch(() => {});

  const samples = [];
  let prev = null;
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    const s = await state();
    const mira = s.agents.find((a) => a.id === 'mira');
    if (prev) samples.push(Math.hypot(mira.pos.x - prev.x, mira.pos.y - prev.y));
    prev = { x: mira.pos.x, y: mira.pos.y };
  }

  const moving = samples.filter((d) => d > 0.5);
  const max = Math.max(...samples);
  const avg = moving.reduce((a, b) => a + b, 0) / (moving.length || 1);
  console.log(`Sampel: ${samples.length}, bergerak: ${moving.length}`);
  console.log(`Delta per 100ms — rata-rata: ${avg.toFixed(1)} px, maks: ${max.toFixed(1)} px`);
  if (max <= 12) console.log('HASIL: LANCAR (tidak ada lonjakan besar)');
  else console.log('HASIL: MASIH PATAH (lonjakan > 12 px)');
  console.log('');
  if (max > 12) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
