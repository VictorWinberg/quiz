// The self-hosted stand-in for the Claude artifact platform.
//
// server/server.py adds this script to the page before the app starts. It
// sets up window.claude with the same interface the app uses on claude.ai
// (db, user, assets, room), backed by the quiz server's /api/ calls, so the
// app's own code doesn't need to know where it is running.
//
// Live updates come through one Server-Sent Events connection (/api/events).
// The server announces every change by path; listeners whose path matches
// fetch the new data.

(() => {
  const TOKEN_KEY = 'quizToken';

  // The address phones use to join, for QR codes and join links
  window.QUIZ_PAGE_URL = location.origin + '/';

  // ---------- Talking to the server ----------

  async function api(method, url, body, contentType) {
    const headers = { 'X-Quiz-Token': localStorage.getItem(TOKEN_KEY) || '' };
    let payload;
    if (body instanceof Blob) {
      payload = body;
      headers['Content-Type'] = contentType || body.type || 'application/octet-stream';
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(url, { method, headers, body: payload });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Server error ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  /** Who this browser is. Made once per browser and kept in localStorage. */
  let me = null;
  async function loadIdentity() {
    if (localStorage.getItem(TOKEN_KEY)) {
      try {
        me = await api('GET', '/api/me');
        return;
      } catch (error) {
        if (error.status !== 401) throw error;
        // The server forgot this browser (for example a new database); start over
      }
    }
    const created = await api('POST', '/api/identity');
    localStorage.setItem(TOKEN_KEY, created.token);
    me = { uid: created.uid, admin: created.admin };
  }
  const ready = loadIdentity();

  // ---------- Live events ----------

  const eventListeners = new Set();
  let events = null;
  let wasConnected = false;

  function connectEvents() {
    if (events) return;
    events = new EventSource('/api/events');
    events.onopen = () => {
      // After a lost connection, everyone re-reads in case they missed something
      if (wasConnected) eventListeners.forEach((listener) => listener({ t: 'resync' }));
      wasConnected = true;
    };
    events.onmessage = (message) => {
      const event = JSON.parse(message.data);
      eventListeners.forEach((listener) => listener(event));
    };
    // EventSource reconnects by itself when the connection drops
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
  function watch(matches, fetchNow, onNext, onError) {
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
    const stopListening = listen((event) => {
      if (event.t === 'resync' || (event.t === 'change' && matches(event.path))) run();
    });
    run();
    return () => {
      stopped = true;
      stopListening();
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
      onSnapshot: (onNext, onError) => watch((changed) => changed === path, get, onNext, onError),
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
      onSnapshot: (onNext, onError) => watch((changed) => changed.startsWith(path + '/'), get, onNext, onError),
    };
  }

  const db = { doc, collection };

  // ---------- Identity, uploads and room ----------

  const user = {
    id: async () => me.uid,
    canEdit: async () => me.admin,
    can: async () => true,
    // Only in the self-hosted version: the host logs in with the admin password
    login: async (password) => {
      me = await api('POST', '/api/login', { password });
      return me.admin;
    },
    logout: async () => {
      await api('POST', '/api/logout');
      me = { ...me, admin: false };
    },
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

  window.claude = {
    standalone: true,
    async use(name) {
      await ready;
      if (name === 'db') return db;
      if (name === 'user') return user;
      if (name === 'assets') return me.admin ? assets : null;
      if (name === 'room') return room;
      return null;
    },
  };
})();
