'use strict';
// FMS sync test: the phone side. This file is public. Never put real data in it.
const VERSION = 'test 1';
const $ = id => document.getElementById(id);
const money = cents => (cents < 0 ? '-$' : '$') + (Math.abs(cents) / 100).toFixed(2);

// ---- On-device database ----
const dbReady = new Promise((resolve, reject) => {
  const r = indexedDB.open('fms-sync-test', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('kv');
    r.result.createObjectStore('purchases', { keyPath: 'seq' });
  };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

// Runs `work` in one transaction and resolves only once it is safely saved.
async function tx(mode, work) {
  const t = (await dbReady).transaction(['kv', 'purchases'], mode);
  const out = {};
  work(t.objectStore('kv'), t.objectStore('purchases'), out);
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(out);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

async function load() {
  const o = await tx('readonly', (kv, purchases, out) => {
    for (const name of ['device', 'code', 'results']) {
      const r = kv.get(name);
      r.onsuccess = () => { out[name] = r.result; };
    }
    const all = purchases.getAll();
    all.onsuccess = () => { out.purchases = all.result; };
  });
  o.results ||= {};
  return o;
}

function note(name, value) {
  return tx('readwrite', kv => {
    const r = kv.get('results');
    r.onsuccess = () => kv.put({ ...r.result, [name]: value }, 'results');
  });
}

function confirmUpTo(seq) {
  return tx('readwrite', (kv, purchases) => {
    const r = purchases.getAll();
    r.onsuccess = () => {
      for (const p of r.result) if (p.seq <= seq && !p.confirmed) purchases.put({ ...p, confirmed: true });
    };
  });
}

// ---- Screen ----
let current;

function payload() {
  return {
    k: current.code.k,
    d: current.device,
    p: current.purchases.filter(p => !p.confirmed).map(p => [p.seq, p.cat, p.cents, p.at]),
  };
}

function pack(object) {
  let s = '';
  for (const b of new TextEncoder().encode(JSON.stringify(object))) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function render() {
  current = await load();
  const { code, purchases, results } = current;
  const waiting = purchases.filter(p => !p.confirmed).length;

  const chosen = $('cat').value;
  $('cat').replaceChildren(...(code?.c ?? []).map(([id, name, budget]) => {
    const spent = purchases.filter(p => p.cat === id).reduce((sum, p) => sum + p.cents, 0);
    return new Option(`${name}: ${money(budget - spent)} left`, id);
  }));
  if (chosen) $('cat').value = chosen;
  $('save').disabled = !code;

  $('waiting').textContent = !code ? 'Scan the code first.'
    : `${waiting} waiting, ${purchases.length - waiting} confirmed by the Mac.`;
  for (const i of [0, 1]) {
    const address = code?.u[i];
    const ready = Boolean(address && waiting);
    $('send' + i).setAttribute('aria-disabled', !ready);
    if (ready) {
      $('send' + i).href = `${address}/receive#` + pack({ ...payload(), r: location.origin + location.pathname });
    } else {
      $('send' + i).removeAttribute('href');
    }
  }
  $('direct').disabled = $('share').disabled = !(code && waiting);

  const ios = navigator.userAgent.match(/Version\/([\d.]+)/)?.[1] ?? 'unknown';
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const rows = {
    'App version': VERSION,
    'Safari version': ios,
    'Opened from Home Screen': standalone ? 'yes' : 'no',
    'Ready to work offline': navigator.serviceWorker?.controller ? 'yes' : 'not yet',
    'Storage protected': (await navigator.storage?.persisted?.()) ? 'yes' : 'no',
    'Scan with camera': 'not tried',
    'Method C, number address': 'not tried',
    'Method C, name address': 'not tried',
    'Method D, file': 'not tried',
    'Confirmed by return link': 'not yet',
    'Confirmed by scanning': 'not yet',
    ...results,
    'Waiting / confirmed': `${waiting} / ${purchases.length - waiting}`,
  };
  $('results').replaceChildren(...Object.entries(rows).flatMap(([name, value]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = name; dd.textContent = value;
    return [dt, dd];
  }));
}

// ---- 1. Code from the Mac ----
async function useCode(text, how) {
  let code;
  try { code = JSON.parse(text); } catch { /* handled below */ }
  if (code?.v !== 1 || !Array.isArray(code.u) || !Array.isArray(code.c) || typeof code.k !== 'string') {
    $('scanmsg').textContent = 'That is not an FMS code.';
    return false;
  }
  await tx('readwrite', kv => kv.put(code, 'code'));
  const before = current.purchases.filter(p => !p.confirmed).length;
  await confirmUpTo(code.a?.[current.device] ?? 0);
  if (how === 'camera') await note('Scan with camera', 'worked');
  await render();
  const cleared = before - current.purchases.filter(p => !p.confirmed).length;
  if (cleared) { await note('Confirmed by scanning', 'worked'); await render(); }
  $('scanmsg').textContent = `Budget received: ${code.c.length} categories.` +
    (cleared ? ` The Mac confirmed ${cleared} of your purchases.` : '');
  return true;
}

let stream;
function stopCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  $('video').hidden = true;
  $('scan').textContent = 'Scan code';
}

$('scan').onclick = async () => {
  if (stream) return stopCamera();
  $('scanmsg').textContent = '';
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 1280 } },
    });
  } catch (e) {
    await note('Scan with camera', 'failed: ' + e.name);
    await render();
    $('scanmsg').textContent = 'The camera did not open. You can paste the code instead.';
    return;
  }
  const video = $('video');
  video.srcObject = stream;
  video.hidden = false;
  $('scan').textContent = 'Stop camera';
  await video.play();
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  const look = async () => {
    if (!stream) return;
    if (video.videoWidth) {
      const scale = Math.min(1, 1000 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = video.videoWidth * scale;
      canvas.height = video.videoHeight * scale;
      pen.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = pen.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' });
      if (found?.data && await useCode(found.data, 'camera')) return stopCamera();
    }
    setTimeout(look, 120);
  };
  look();
};
$('usepaste').onclick = async () => {
  if (await useCode($('paste').value.trim(), 'paste')) $('paste').value = '';
};

// ---- 2. Add a purchase ----
$('add').onsubmit = async e => {
  e.preventDefault();
  const text = $('amount').value.trim().replace(',', '.');
  const m = text.match(/^\$?(\d{1,6})(?:\.(\d{1,2}))?$/);
  const cents = m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : 0;
  if (!cents) { $('addmsg').textContent = 'Enter an amount like 12.34.'; return; }
  const cat = $('cat').value;
  await tx('readwrite', (kv, purchases) => {
    // Numbering and saving share one transaction, so a number is never reused.
    const r = kv.get('lastSeq');
    r.onsuccess = () => {
      const seq = (r.result ?? 0) + 1;
      kv.put(seq, 'lastSeq');
      purchases.put({ seq, cat, cents, at: Math.floor(Date.now() / 1000), confirmed: false });
    };
  });
  $('amount').value = '';
  await render();
  $('addmsg').textContent = `Saved ${money(cents)}. ${$('cat').selectedOptions[0].text}`;
};

// ---- 3. Send ----
$('direct').onclick = async () => {
  $('sendmsg').textContent = 'Trying…';
  const labels = ['Method C, number address', 'Method C, name address'];
  let ack = 0;
  await Promise.all(current.code.u.slice(0, 2).map(async (address, i) => {
    let outcome;
    try {
      const r = await fetch(address + '/api/receive', {
        method: 'POST', body: JSON.stringify(payload()), signal: AbortSignal.timeout(8000),
      });
      const j = await r.json();
      if (r.ok) ack = Math.max(ack, j.ack);
      outcome = r.ok ? 'worked' : 'refused';
    } catch (e) { outcome = e.name === 'TimeoutError' ? 'no answer' : 'blocked'; }
    await note(labels[i], outcome);
  }));
  if (ack) await confirmUpTo(ack);
  await render();
  $('sendmsg').textContent = ack ? 'The direct method worked.'
    : 'The direct method did not work. That is expected, so use another method.';
};

$('share').onclick = async () => {
  const file = new File([JSON.stringify(payload())], 'fms-purchases.txt', { type: 'text/plain' });
  let outcome;
  if (!navigator.canShare?.({ files: [file] })) {
    outcome = 'not supported';
  } else {
    try { await navigator.share({ files: [file] }); outcome = 'shared'; }
    catch (e) { outcome = e.name === 'AbortError' ? 'cancelled' : 'failed: ' + e.name; }
  }
  await note('Method D, file', outcome);
  await render();
  $('sendmsg').textContent = outcome === 'shared'
    ? 'Import the file on the Mac, then scan its code again to confirm.' : `File: ${outcome}.`;
};

// ---- Confirmation carried back by the Mac's "Return to FMS" link ----
async function readReturnLink() {
  const back = new URLSearchParams(location.hash.slice(1));
  if (!back.has('ack')) return;
  history.replaceState(null, '', location.pathname);
  if (back.get('d') !== current.device) {
    $('sendmsg').textContent = 'The Mac confirmed, but this page is separate from your Home Screen app. ' +
      'Close it, open the app, and scan the code again.';
  } else if (back.get('k') === current.code?.k) {
    await confirmUpTo(Number(back.get('ack')) || 0);
    await note('Confirmed by return link', 'worked');
    await render();
    $('sendmsg').textContent = 'The Mac confirmed your purchases.';
  }
}

(async () => {
  await tx('readwrite', kv => {
    const r = kv.get('device');
    r.onsuccess = () => {
      if (!r.result) kv.put(crypto.randomUUID().replaceAll('-', '').slice(0, 12), 'device');
    };
  });
  await render();
  await readReturnLink();
  addEventListener('hashchange', readReturnLink);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); else render(); });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', render);
    try { await navigator.serviceWorker.register('sw.js'); await note('Offline setup', 'worked'); }
    catch (e) { await note('Offline setup', 'failed: ' + e.name); }
  }
  await navigator.storage?.persist?.();
  await render();
})();
