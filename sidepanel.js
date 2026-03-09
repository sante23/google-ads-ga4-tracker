// ============================================================
// Google Ads & GA4 Tracker v2.3 - Side Panel UI
// Persistent sidebar with tab-aware auto-refresh
// ============================================================

let currentTabId = null;
let currentFilter = 'all';
let events = [];
let isRecording = false;
let refreshInterval = null;
let lastEventCount = 0;

// --- Init ---
document.addEventListener('DOMContentLoaded', async () => {
  await detectActiveTab();

  // Controls
  document.getElementById('btn-record').addEventListener('click', startRecording);
  document.getElementById('btn-stop').addEventListener('click', stopRecording);
  document.getElementById('btn-reset').addEventListener('click', resetEvents);
  document.getElementById('btn-export').addEventListener('click', exportJSON);

  // Filters
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilter = btn.dataset.filter;
      renderEvents();
    });
  });

  // Listen for tab changes — update when user switches tab
  chrome.tabs.onActivated.addListener(async (activeInfo) => {
    currentTabId = activeInfo.tabId;
    await loadState();
    updateTabInfo();
  });

  // Auto-refresh every 600ms
  startAutoRefresh();
});

async function detectActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) {
      currentTabId = tab.id;
      updateTabInfo(tab);
      await loadState();
    }
  } catch (e) {
    console.error('Tab detection error:', e);
  }
}

function updateTabInfo(tab) {
  const el = document.getElementById('tab-info');
  if (tab && tab.url) {
    try {
      const u = new URL(tab.url);
      el.textContent = `Tab: ${u.hostname}${u.pathname.substring(0, 40)}`;
    } catch (e) {
      el.textContent = `Tab ID: ${currentTabId}`;
    }
  } else {
    el.textContent = `Tab ID: ${currentTabId || '—'}`;
  }
}

// --- Communication ---
function sendMessage(action) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action, tabId: currentTabId }, (resp) => {
      resolve(resp || {});
    });
  });
}

async function loadState() {
  if (!currentTabId) return;
  const resp = await sendMessage('getEvents');
  events = resp.events || [];
  isRecording = resp.recording || false;
  lastEventCount = events.length;
  updateUI();
}

async function startRecording() {
  if (!currentTabId) return;
  await sendMessage('startRecording');
  isRecording = true;
  updateUI();
}

async function stopRecording() {
  if (!currentTabId) return;
  await sendMessage('stopRecording');
  isRecording = false;
  updateUI();
}

async function resetEvents() {
  if (!currentTabId) return;
  await sendMessage('resetEvents');
  events = [];
  isRecording = false;
  lastEventCount = 0;
  updateUI();
}

function startAutoRefresh() {
  refreshInterval = setInterval(async () => {
    if (!currentTabId) return;
    const resp = await sendMessage('getEvents');
    if (!resp) return;
    const newEvents = resp.events || [];
    const newRecording = resp.recording || false;
    if (newEvents.length !== lastEventCount || newRecording !== isRecording) {
      events = newEvents;
      isRecording = newRecording;
      lastEventCount = events.length;
      updateUI();
    }
  }, 600);
}

// --- UI ---
function updateUI() {
  updateControls();
  updateCounters();
  renderEvents();
}

function updateControls() {
  const recBtn = document.getElementById('btn-record');
  const stopBtn = document.getElementById('btn-stop');
  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');

  if (isRecording) {
    recBtn.style.display = 'none';
    stopBtn.style.display = 'flex';
    recBtn.classList.add('recording');
    statusDot.className = 'status-dot recording';
    statusText.textContent = `Registrazione... (${events.length} eventi)`;
    statusText.style.color = '#e53935';
  } else {
    recBtn.style.display = 'flex';
    stopBtn.style.display = 'none';
    recBtn.classList.remove('recording');
    statusDot.className = 'status-dot idle';
    statusText.textContent = events.length > 0
      ? `Stop — ${events.length} eventi catturati`
      : 'Idle — Premi REC per iniziare';
    statusText.style.color = '#8892a4';
  }
}

function updateCounters() {
  const total = events.length;
  const conv = events.filter(e => e.type === 'Google Ads Conversion').length;
  const rmkt = events.filter(e => e.type === 'Google Ads Remarketing').length;
  const ga4 = events.filter(e => e.type === 'GA4 Event').length;

  document.getElementById('cnt-total').textContent = total;
  document.getElementById('cnt-conversion').textContent = conv;
  document.getElementById('cnt-remarketing').textContent = rmkt;
  document.getElementById('cnt-ga4').textContent = ga4;
}

// --- Render ---
function renderEvents() {
  const container = document.getElementById('events-list');

  let filtered = events;
  if (currentFilter !== 'all') {
    const typeMap = {
      'gads_conversion': 'Google Ads Conversion',
      'gads_remarketing': 'Google Ads Remarketing',
      'ga4': 'GA4 Event'
    };
    filtered = events.filter(e => e.type === typeMap[currentFilter]);
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="icon">${isRecording ? '&#128308;' : '&#9898;'}</div>
        <p>${isRecording
          ? 'Registrazione in corso...<br>Naviga la pagina per catturare le richieste.'
          : 'Nessun evento registrato.<br>Premi <strong>REC</strong> e naviga la pagina.'
        }</p>
      </div>`;
    return;
  }

  // Newest first
  const reversed = [...filtered].reverse();
  container.innerHTML = reversed.map((ev, i) => renderEventCard(ev, filtered.length - 1 - i)).join('');

  // Attach listeners
  container.querySelectorAll('.event-header').forEach(header => {
    header.addEventListener('click', () => {
      header.parentElement.classList.toggle('expanded');
    });
  });

  container.querySelectorAll('.params-toggle').forEach(toggle => {
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const grid = toggle.nextElementSibling;
      grid.classList.toggle('show');
      toggle.innerHTML = grid.classList.contains('show')
        ? '&#9660; Nascondi parametri raw'
        : '&#9654; Mostra parametri raw';
    });
  });
}

function renderEventCard(ev, index) {
  const time = new Date(ev.timestamp).toLocaleTimeString('it-IT');
  const badgeClass = getBadgeClass(ev.type);
  const typeLabel = getTypeLabel(ev.type);

  // For GA4, show measurement ID as separate badge
  const tidBadge = ev.summary && ev.summary.measurement_id
    ? `<span class="event-type-badge badge-tid">${esc(ev.summary.measurement_id)}</span>`
    : '';

  // For GA4, show event names in summary
  let summaryText = ev.summaryLine || ev.type;
  if (ev.type === 'GA4 Event' && ev.summary && ev.summary.events) {
    summaryText = ev.summary.events.join(', ');
  }

  // Transport badges
  let transportBadge = '';
  if (ev.transport) {
    if (ev.transport.mode === 'server') {
      transportBadge = '<span class="event-type-badge badge-server">sGTM</span>';
    } else if (ev.transport.capi) {
      transportBadge = '<span class="event-type-badge badge-browser">BROWSER</span><span class="event-type-badge badge-capi">CAPI</span>';
    } else {
      transportBadge = '<span class="event-type-badge badge-browser">BROWSER</span>';
    }
  }

  // Duplicate badge — check if any warnings mention "DUPLICATA"
  const hasDuplicate = (ev.warnings && ev.warnings.some(w => w.includes('DUPLICATA'))) ||
    (ev.ga4Events && ev.ga4Events.some(ge => ge.warnings && ge.warnings.some(w => w.includes('DUPLICATA'))));
  const duplicateBadge = hasDuplicate ? '<span class="event-type-badge badge-duplicate">DUP</span>' : '';

  // Shopify Web Pixel badge
  const webPixelBadge = ev.shopifyWebPixel ? '<span class="event-type-badge badge-webpixel">WEB PIXEL</span>' : '';

  return `
    <div class="event-card" data-index="${index}">
      <div class="event-header">
        <span class="event-type-badge ${badgeClass}">${typeLabel}</span>
        ${transportBadge}
        ${tidBadge}
        ${ev.sandbox ? '<span class="event-type-badge badge-sandbox">SANDBOX</span>' : ''}
        ${webPixelBadge}
        ${duplicateBadge}
        <span class="event-summary">${esc(summaryText)}</span>
        <span class="event-time">${time}</span>
        <span class="event-chevron">&#9654;</span>
      </div>
      <div class="event-detail">
        ${renderAnalysis(ev)}
      </div>
    </div>`;
}

function renderAnalysis(ev) {
  let html = '';

  // GA4 Measurement ID callout
  if (ev.summary && ev.summary.measurement_id) {
    html += `<div style="background:rgba(171,71,188,0.1); border:1px solid rgba(171,71,188,0.3); border-radius:4px; padding:5px 8px; margin-bottom:8px; font-size:10px;">
      <strong style="color:var(--purple);">Measurement ID:</strong> <span style="color:#fff; font-family:monospace;">${esc(ev.summary.measurement_id)}</span>
    </div>`;
  }

  // Conversion ID callout
  if (ev.summary && ev.summary.conversion_id && ev.type !== 'GA4 Event') {
    html += `<div style="background:rgba(76,175,80,0.1); border:1px solid rgba(76,175,80,0.3); border-radius:4px; padding:5px 8px; margin-bottom:8px; font-size:10px;">
      <strong style="color:var(--green);">Conversion ID:</strong> <span style="color:#fff; font-family:monospace;">${esc(ev.summary.conversion_id)}</span>
      ${ev.summary.label ? ` &nbsp;|&nbsp; <strong style="color:var(--green);">Label:</strong> <span style="color:#fff; font-family:monospace;">${esc(ev.summary.label)}</span>` : ''}
    </div>`;
  }

  // Transport callout
  if (ev.transport) {
    html += renderTransportBox(ev.transport);
  }

  // ✅ Good
  if (ev.good && ev.good.length > 0) {
    html += `
      <div class="analysis-section">
        <div class="section-title good">&#10003; Quello che funziona bene</div>
        ${ev.good.map(g => `<div class="analysis-item good">${esc(g)}</div>`).join('')}
      </div>`;
  }

  // ⚠️ Warnings
  if (ev.warnings && ev.warnings.length > 0) {
    html += `
      <div class="analysis-section">
        <div class="section-title warn">&#9888; Cose da verificare</div>
        ${ev.warnings.map(w => `<div class="analysis-item warn">${esc(w)}</div>`).join('')}
      </div>`;
  }

  // ℹ️ Info
  if (ev.info && ev.info.length > 0) {
    html += `
      <div class="analysis-section">
        <div class="section-title info">&#8505; Informazioni</div>
        ${ev.info.map(i => `<div class="analysis-item info">${esc(i)}</div>`).join('')}
      </div>`;
  }

  // GA4 sub-events
  if (ev.ga4Events && ev.ga4Events.length > 0) {
    html += renderGA4Events(ev.ga4Events);
  }

  // Consent detail
  if (ev.consent && ev.consent.gcd) {
    html += renderConsentDetail(ev.consent);
  }

  // Products
  if (ev.ga4Events) {
    for (const ge of ev.ga4Events) {
      if (ge.params && ge.params.products && ge.params.products.length > 0) {
        html += renderProductsTable(ge.params.products);
      }
    }
  }

  // Verdict
  html += renderVerdict(ev);

  // Raw params
  html += renderRawParams(ev.params);

  return html;
}

function renderTransportBox(transport) {
  if (!transport) return '';

  if (transport.mode === 'server') {
    return `
      <div class="transport-box server">
        <div class="transport-icon">&#9729;</div>
        <div>
          <div class="transport-label">Server-Side (sGTM)</div>
          <div class="transport-detail">
            Hit inviato a <span class="transport-domain">${esc(transport.domain)}</span> → il tuo server container forwarda a Google
          </div>
          ${transport.capi ? '<div class="transport-detail" style="color:#81c784;">+ CAPI attivo lato server</div>' : ''}
        </div>
      </div>`;
  }

  if (transport.capi) {
    return `
      <div class="transport-box browser-capi">
        <div class="transport-icon">&#127760;&#8644;&#9729;</div>
        <div>
          <div class="transport-label">Browser + CAPI (Server-Side)</div>
          <div class="transport-detail">
            Il browser invia a <span class="transport-domain">${esc(transport.domain)}</span> (questo hit)
          </div>
          <div class="transport-detail" style="color:#81c784;">
            + La Conversion API invia lo stesso evento server-to-server (non visibile qui)
          </div>
        </div>
      </div>`;
  }

  return `
    <div class="transport-box browser">
      <div class="transport-icon">&#127760;</div>
      <div>
        <div class="transport-label">Browser-Side</div>
        <div class="transport-detail">
          Hit diretto a <span class="transport-domain">${esc(transport.domain)}</span> — nessun server container intermedio
        </div>
      </div>
    </div>`;
}

function renderGA4Events(ga4Events) {
  return ga4Events.map(ge => {
    let inner = `<div class="ga4-subevent-name">&#9670; ${esc(ge.name)}</div>`;

    if (ge.good && ge.good.length > 0) {
      inner += ge.good.map(g => `<div class="analysis-item good">${esc(g)}</div>`).join('');
    }
    if (ge.warnings && ge.warnings.length > 0) {
      inner += ge.warnings.map(w => `<div class="analysis-item warn">${esc(w)}</div>`).join('');
    }
    if (ge.info && ge.info.length > 0) {
      inner += ge.info.map(i => `<div class="analysis-item info">${esc(i)}</div>`).join('');
    }

    // Event params
    const paramEntries = Object.entries(ge.params || {}).filter(([k]) => k !== 'products');
    if (paramEntries.length > 0) {
      inner += `<div style="margin-top:5px; font-size:9px; color:#8892a4;">Parametri:</div>`;
      inner += `<div style="background:var(--bg); border-radius:3px; padding:5px 7px; margin-top:2px;">`;
      for (const [k, v] of paramEntries) {
        const dv = typeof v === 'object' ? JSON.stringify(v) : v;
        inner += `<div class="param-row"><span class="param-key">${esc(k)}</span><span class="param-val">${esc(String(dv))}</span></div>`;
      }
      inner += `</div>`;
    }

    return `<div class="ga4-subevent">${inner}</div>`;
  }).join('');
}

function renderConsentDetail(consent) {
  let html = `
    <div class="analysis-section">
      <div class="section-title info">&#128274; Consent Mode Detail</div>`;

  if (consent.gcd) {
    // Detect consent mismatch for visual highlight
    const adStorageOk = consent.gcd.ad_storage && (consent.gcd.ad_storage.state === 'granted' || consent.gcd.ad_storage.state === 'not_required');
    const adPersDenied = consent.gcd.ad_personalization && consent.gcd.ad_personalization.state === 'denied';
    const hasMismatch = adStorageOk && adPersDenied;

    html += `<div class="consent-grid">`;
    for (const [key, val] of Object.entries(consent.gcd)) {
      if (typeof val !== 'object' || !val.state) continue;
      let stateClass = 'default';
      const st = val.state;
      if (st === 'granted') stateClass = 'granted';
      else if (st === 'denied') stateClass = 'denied';
      else if (st === 'not_required') stateClass = 'not_required';

      const stateLabel = st === 'not_required' ? 'granted*' : st;
      const sourceLabel = val.source || '';

      // Highlight mismatch on ad_personalization
      const mismatchStyle = (hasMismatch && key === 'ad_personalization')
        ? 'border: 1px solid var(--red); background: rgba(229,57,53,0.1);'
        : '';

      html += `
        <div class="consent-item" style="${mismatchStyle}">
          <span class="consent-key">${esc(key)}${hasMismatch && key === 'ad_personalization' ? ' &#9888;' : ''}</span>
          <span class="consent-val ${stateClass}">${esc(stateLabel)}</span>
          <span style="font-size:8px; color:var(--text-dim);">${esc(sourceLabel)}</span>
          ${hasMismatch && key === 'ad_personalization'
            ? '<span style="font-size:7px; color:var(--red); display:block; margin-top:1px;">CMP mapping?</span>'
            : ''}
        </div>`;
    }
    html += `</div>`;

    // Show raw gcd for reference
    if (consent.gcd._raw) {
      html += `<div style="font-size:8px; color:var(--text-dim); margin-top:3px;">Raw: ${esc(consent.gcd._raw)}</div>`;
    }
  }

  html += `</div>`;
  return html;
}

function renderProductsTable(products) {
  const cols = ['id', 'name', 'price', 'quantity', 'brand', 'category', 'variant', 'coupon', 'discount'];
  const presentCols = cols.filter(c => products.some(p => p[c]));
  if (presentCols.length === 0) return '';

  let html = `
    <div class="analysis-section">
      <div class="section-title info">&#128722; Prodotti (${products.length})</div>
      <div style="overflow-x:auto;">
      <table class="products-table">
        <thead><tr>${presentCols.map(c => `<th>${c}</th>`).join('')}</tr></thead>
        <tbody>`;

  for (const p of products) {
    html += `<tr>${presentCols.map(c => `<td>${esc(String(p[c] || ''))}</td>`).join('')}</tr>`;
  }

  html += `</tbody></table></div></div>`;
  return html;
}

function renderVerdict(ev) {
  let totalWarnings = (ev.warnings || []).length;
  let totalGood = (ev.good || []).length;

  if (ev.ga4Events) {
    for (const ge of ev.ga4Events) {
      totalWarnings += (ge.warnings || []).length;
      totalGood += (ge.good || []).length;
    }
  }

  let cls = 'ok';
  let title, text;

  if (totalWarnings === 0 && totalGood > 0) {
    title = '&#10003; Verdetto: Tutto OK';
    text = 'Hit tecnicamente corretto, verrà ricevuto da Google. Nessun problema rilevato.';
    cls = 'ok';
  } else if (totalWarnings > 0) {
    title = `&#9888; Verdetto: ${totalWarnings} punto${totalWarnings > 1 ? 'i' : ''} da verificare`;
    text = 'Hit verrà ricevuto da Google, ma ci sono aspetti da controllare.';
    cls = 'warning';
  } else {
    title = '&#8505; Hit registrato';
    text = 'Hit intercettato correttamente.';
    cls = 'ok';
  }

  return `
    <div class="verdict ${cls}">
      <div class="verdict-title">${title}</div>
      <div class="verdict-text">${text}</div>
    </div>`;
}

function renderRawParams(params) {
  if (!params || Object.keys(params).length === 0) return '';

  let rows = '';
  function flatten(obj, prefix) {
    for (const [k, v] of Object.entries(obj)) {
      const fk = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        flatten(v, fk);
      } else {
        const dv = Array.isArray(v) ? JSON.stringify(v) : String(v);
        rows += `<div class="param-row"><span class="param-key">${esc(fk)}</span><span class="param-val">${esc(dv)}</span></div>`;
      }
    }
  }
  flatten(params, '');

  return `
    <div>
      <div class="params-toggle">&#9654; Mostra parametri raw</div>
      <div class="params-grid">${rows}</div>
    </div>`;
}

// --- Export ---
function exportJSON() {
  const data = {
    exported_at: new Date().toISOString(),
    total_events: events.length,
    events: events
  };
  const json = JSON.stringify(data, null, 2);

  navigator.clipboard.writeText(json).then(() => {
    showToast('JSON copiato negli appunti');
  }).catch(() => {
    const ta = document.createElement('textarea');
    ta.value = json;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('JSON copiato negli appunti');
  });
}

function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2000);
}

// --- Helpers ---
function getBadgeClass(type) {
  switch (type) {
    case 'Google Ads Conversion': return 'badge-conversion';
    case 'Google Ads Remarketing': return 'badge-remarketing';
    case 'GA4 Event': return 'badge-ga4';
    case 'DoubleClick': return 'badge-doubleclick';
    default: return '';
  }
}

function getTypeLabel(type) {
  switch (type) {
    case 'Google Ads Conversion': return 'CONV';
    case 'Google Ads Remarketing': return 'RMKT';
    case 'GA4 Event': return 'GA4';
    case 'DoubleClick': return 'DBLCLK';
    default: return type;
  }
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
