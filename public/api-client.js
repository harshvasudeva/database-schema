(function (global) {
  const STORAGE_KEY = 'db-explorer-api-key';
  let promptInFlight = null;

  function getKey() {
    try { return sessionStorage.getItem(STORAGE_KEY) || ''; } catch { return ''; }
  }

  function setKey(key) {
    try {
      if (key) sessionStorage.setItem(STORAGE_KEY, key);
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch { /* private mode */ }
  }

  function authHeaders(extra) {
    const headers = Object.assign({ Accept: 'application/json' }, extra || {});
    const key = getKey();
    if (key) headers.Authorization = 'Bearer ' + key;
    return headers;
  }

  function ensureOverlay() {
    if (document.getElementById('dbx-auth-overlay')) return;

    const style = document.createElement('style');
    style.textContent = [
      '#dbx-auth-overlay{position:fixed;inset:0;z-index:99999;background:rgba(8,10,16,.78);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;font-family:Inter,system-ui,sans-serif}',
      '#dbx-auth-card{width:min(420px,calc(100vw - 32px));background:#13161e;border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:28px 24px 22px;box-shadow:0 16px 48px rgba(0,0,0,.5);color:#e8eaf2}',
      '#dbx-auth-card h2{font-size:16px;font-weight:600;margin:0 0 6px}',
      '#dbx-auth-card p{font-size:13px;color:#8b90a8;margin:0 0 16px;line-height:1.45}',
      '#dbx-auth-card code{font-family:ui-monospace,monospace;font-size:12px;color:#e8eaf2}',
      '#dbx-auth-card input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:#0d0f14;color:#e8eaf2;font-size:13px;font-family:ui-monospace,monospace;outline:none}',
      '#dbx-auth-card input:focus{border-color:#4f8ef7}',
      '#dbx-auth-card button{margin-top:12px;width:100%;padding:10px 12px;border:none;border-radius:8px;background:#4f8ef7;color:#fff;font-weight:600;font-size:13px;cursor:pointer}',
      '#dbx-auth-card .dbx-auth-err{color:#ef4444;font-size:12px;margin-top:8px;min-height:16px}',
    ].join('');
    document.head.appendChild(style);

    const overlay = document.createElement('div');
    overlay.id = 'dbx-auth-overlay';
    overlay.innerHTML = [
      '<form id="dbx-auth-card" autocomplete="off">',
      '<h2>API key required</h2>',
      '<p>This server is protected. Enter the <code>APP_API_KEY</code> to continue.</p>',
      '<input id="dbx-auth-input" type="password" name="api-key" placeholder="APP_API_KEY" autofocus />',
      '<div class="dbx-auth-err" id="dbx-auth-err"></div>',
      '<button type="submit">Continue</button>',
      '</form>',
    ].join('');
    document.body.appendChild(overlay);
  }

  function promptForKey() {
    if (promptInFlight) return promptInFlight;
    promptInFlight = new Promise((resolve) => {
      ensureOverlay();
      const overlay = document.getElementById('dbx-auth-overlay');
      const form = document.getElementById('dbx-auth-card');
      const input = document.getElementById('dbx-auth-input');
      const err = document.getElementById('dbx-auth-err');
      overlay.style.display = 'flex';
      input.value = getKey();
      err.textContent = getKey() ? 'That key was rejected. Try again.' : '';
      setTimeout(() => { input.focus(); input.select(); }, 0);

      const onSubmit = (e) => {
        e.preventDefault();
        const value = input.value.trim();
        if (!value) {
          err.textContent = 'Enter an API key.';
          return;
        }
        setKey(value);
        form.removeEventListener('submit', onSubmit);
        overlay.style.display = 'none';
        resolve(value);
      };
      form.addEventListener('submit', onSubmit);
    }).finally(() => { promptInFlight = null; });
    return promptInFlight;
  }

  async function apiFetch(url, options) {
    const opts = Object.assign({}, options);
    opts.headers = authHeaders(opts.headers);
    let res = await fetch(url, opts);
    if (res.status === 401 || res.status === 403) {
      await promptForKey();
      opts.headers = authHeaders(options && options.headers);
      res = await fetch(url, opts);
    }
    return res;
  }

  global.DbExplorerApi = { apiFetch, getKey, setKey };
})(window);
