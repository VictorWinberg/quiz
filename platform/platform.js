// The stand-in for the Claude artifact platform when the quiz-night app runs on this server.
//
// The server adds this script to the page before the app starts. It sets up window.claude with
// the interface the app uses on claude.ai (db, user, assets, room), backed by this server's /api/
// calls. It follows server/platform.js in the quiz-night repository, with these differences:
//
//   * The browser is identified by an HttpOnly cookie, so this script never sees a token.
//   * Hosts sign in with Google instead of a shared admin password.
//   * The page tells the server what it watches, and only hears about changes to those things.

(() => {
  // The address phones use to join, for QR codes and join links
  window.QUIZ_PAGE_URL = location.origin + '/';

  // ---------- Talking to the server ----------

  async function api(method, url, body) {
    const headers = { 'X-Quiz': '1' };
    let payload;
    if (body instanceof Blob) {
      payload = body;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Server error ${response.status}`);
      error.status = response.status;
      error.code = data.code;
      throw error;
    }
    return data;
  }

  /** Who this browser is: { uid, host, admin, email }. The server makes an identity on the first visit. */
  let me = null;
  const ready = api('POST', '/api/identity').then((identity) => {
    me = identity;
  });

  // ---------- Live events ----------

  const eventListeners = new Set();
  const watches = new Set(); // what this page watches: { path, field, value }
  let events = null;
  let connectionId = null;
  let hadConnection = false;
  let syncing = null;

  /** Tells the server what this page watches. Runs again whenever the list or the connection changes. */
  function syncWatches() {
    if (!connectionId || syncing) return syncing;
    syncing = Promise.resolve().then(async () => {
      const id = connectionId;
      const list = [...watches];
      syncing = null;
      await api('POST', '/api/watch', { id, watches: list }).catch(() => {});
    });
    return syncing;
  }

  function connectEvents() {
    if (events) return;
    events = new EventSource('/api/events');
    events.onmessage = async (message) => {
      const event = JSON.parse(message.data);
      if (event.t === 'hello') {
        connectionId = event.id;
        await syncWatches();
        // After a lost connection, everyone re-reads in case they missed something
        if (hadConnection) eventListeners.forEach((listener) => listener({ t: 'resync' }));
        hadConnection = true;
        return;
      }
      eventListeners.forEach((listener) => listener(event));
    };
    events.onerror = () => {
      connectionId = null; // EventSource reconnects by itself; a new "hello" follows
    };
  }

  function listen(listener) {
    connectEvents();
    eventListeners.add(listener);
    return () => eventListeners.delete(listener);
  }

  /**
   * Calls fetchNow() at once and again after every matching change.
   * If changes arrive while a fetch is running, one more fetch follows.
   */
  function watch(spec, matches, fetchNow, onNext, onError) {
    let running = false;
    let again = false;
    let stopped = false;
    const run = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        const snapshot = await fetchNow();
        if (!stopped) onNext(snapshot);
      } catch (error) {
        if (!stopped) onError?.(error);
      }
      running = false;
      if (again && !stopped) {
        again = false;
        run();
      }
    };
    watches.add(spec);
    const stopListening = listen((event) => {
      if (event.t === 'resync' || (event.t === 'change' && matches(event.path))) run();
    });
    syncWatches();
    run();
    return () => {
      stopped = true;
      stopListening();
      watches.delete(spec);
      syncWatches();
    };
  }

  // ---------- Database ----------

  const docSnapshot = (path, result) => ({
    id: path.split('/').pop(),
    exists: result.exists,
    data: () => result.data ?? undefined,
  });

  const querySnapshot = (path, result) => {
    const docs = result.docs.map((doc) => docSnapshot(path + '/' + doc.id, { exists: true, data: doc.data }));
    return { docs, size: docs.length, empty: !docs.length };
  };

  function doc(path) {
    const address = '/api/doc?path=' + encodeURIComponent(path);
    const get = async () => docSnapshot(path, await api('GET', address));
    return {
      id: path.split('/').pop(),
      path,
      get,
      set: (value) => api('PUT', address, value),
      delete: () => api('DELETE', address),
      onSnapshot: (onNext, onError) => watch({ path }, (changed) => changed === path, get, onNext, onError),
    };
  }

  /** A collection, optionally filtered with one where(field, '==', value). */
  function collection(path, filter) {
    let address = '/api/query?path=' + encodeURIComponent(path);
    if (filter) {
      address += '&field=' + encodeURIComponent(filter.field) + '&value=' + encodeURIComponent(JSON.stringify(filter.value));
    }
    const get = async () => querySnapshot(path, await api('GET', address));
    return {
      where: (field, operator, value) => {
        if (operator !== '==' || filter) throw new Error('Only one where(field, "==", value) is supported');
        return collection(path, { field, value });
      },
      get,
      onSnapshot: (onNext, onError) =>
        watch({ path, ...filter }, (changed) => changed.startsWith(path + '/'), get, onNext, onError),
    };
  }

  const db = { doc, collection };

  // ---------- Identity, uploads and room ----------

  const user = {
    id: async () => me.uid,
    canEdit: async () => me.host,
    can: async () => true,
    // The app shows its "Host login" box when login exists. The box gets a Google button (below),
    // so this is never reached with a password.
    login: async () => {
      throw Object.assign(new Error('Sign in with Google to host.'), { status: 400 });
    },
    logout: async () => {
      await api('POST', '/api/logout');
      me = { ...me, host: false, admin: false };
    },
    /** Draws the host sign-in (a Google button) into an element. Reloads the page after signing in. */
    renderLogin,
  };

  const assets = {
    upload: (file) => api('POST', '/api/upload', file),
  };

  const room = {
    on: (topic, handler) => listen((event) => {
      if (event.t === 'room' && event.topic === topic) handler(event.data);
    }),
    emit: (topic, data) => {
      api('POST', '/api/room', { topic, data }).catch(() => {});
    },
  };

  // ---------- Host sign-in with Google ----------

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load ' + src));
      document.head.append(script);
    });
  }

  async function renderLogin(container) {
    const message = document.createElement('p');
    message.className = 'msg';
    const finish = async (path, body) => {
      message.className = 'msg';
      message.textContent = 'Signing in…';
      try {
        await api('POST', path, body);
        location.reload();
      } catch (error) {
        message.className = 'msg err';
        message.textContent = error.message;
      }
    };
    const loginForm = container.closest?.('#adminForm');
    if (loginForm) loginForm.dataset.platformLogin = '1';
    const config = await api('GET', '/api/config');
    const button = document.createElement('div');
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = `Sign in with your @${config.allowedDomain} Google account to make and host quizzes.`;
    container.replaceChildren(button, note, message);

    if (config.googleClientId) {
      try {
        await loadScript('https://accounts.google.com/gsi/client');
        google.accounts.id.initialize({
          client_id: config.googleClientId,
          hd: config.allowedDomain,
          callback: ({ credential }) => finish('/api/auth/google', { credential }),
        });
        google.accounts.id.renderButton(button, { theme: 'outline', size: 'large', text: 'signin_with' });
      } catch {
        message.className = 'msg err';
        message.textContent = 'Could not load Google sign-in. Check your connection and reload.';
      }
    } else if (!config.devAuth) {
      message.textContent = 'Google sign-in is not set up on this server yet.';
    }

    if (config.devAuth) {
      // Local development only: the server offers this when it runs with DEV_AUTH=1
      // (not a <form>: this sits inside the app's own login form)
      const form = document.createElement('div');
      form.className = 'adminrow';
      const email = Object.assign(document.createElement('input'), { type: 'email', value: 'dev@' + config.allowedDomain, ariaLabel: 'Development sign-in email' });
      const submit = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Dev sign-in' });
      form.append(email, submit);
      submit.addEventListener('click', () => finish('/api/auth/dev', { email: email.value }));
      container.prepend(form);
    }
    return config;
  }

  /**
   * Fits the Google button into the app's "Host login" box, which was made for a password.
   * Used until the app calls user.renderLogin itself.
   */
  async function adaptHostLoginBox() {
    await ready;
    const form = document.querySelector('#adminForm');
    if (!form || form.dataset.platformLogin) return;
    const row = form.querySelector('.adminrow');
    const note = form.querySelector('.note');
    if (me.host) {
      const out = document.querySelector('#adminOut');
      if (out && me.email) {
        const who = document.createElement('span');
        who.className = 'note';
        who.textContent = ' Signed in as ' + me.email + '. ';
        out.append(who);
        if (me.admin) out.append(Object.assign(document.createElement('a'), { href: '/_admin/', textContent: 'Admin' }));
      }
      return;
    }
    if (!row) return;
    // The password field must not submit anything
    form.addEventListener('submit', (event) => { event.preventDefault(); event.stopImmediatePropagation(); }, true);
    const slot = document.createElement('div');
    row.replaceWith(slot);
    note?.remove(); // it asks for a password
    await renderLogin(slot).catch(() => {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', adaptHostLoginBox);
  else adaptHostLoginBox();

  window.claude = {
    standalone: true,
    async use(name) {
      await ready;
      if (name === 'db') return db;
      if (name === 'user') return user;
      if (name === 'assets') return me.host ? assets : null;
      if (name === 'room') return room;
      return null;
    },
  };
})();
