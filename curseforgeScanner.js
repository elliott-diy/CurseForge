export async function enhancedScan({
  start = 49152,
  end = 65535,
  tcpTimeout = 50,
  wsTimeout = 5000,
  concurrency = navigator.hardwareConcurrency * 3 || 100,
  signal,
} = {}) {

  function pLimit(concurrency) {
    let activeCount = 0;
    const queue = [];
    const next = () => {
      if (queue.length === 0) return;
      if (activeCount >= concurrency) return;
      activeCount++;
      const fn = queue.shift();
      fn().finally(() => {
        activeCount--;
        next();
      });
    };
    return (fn) => new Promise((resolve, reject) => {
      queue.push(() => fn().then(resolve).catch(reject));
      next();
    });
  }
  const limit = pLimit(concurrency);

  function isAborted() {
    return signal?.aborted ?? false;
  }

  function tcpPortScan(port, timeout) {
    return new Promise(resolve => {
      if (isAborted()) return resolve(false);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        controller.abort();
        resolve(false);
      }, timeout);

      fetch(`http://127.0.0.1:${port}`, {
        signal: controller.signal,
        mode: 'no-cors',
        method: 'GET',
      }).then(() => {
        clearTimeout(timeoutId);
        resolve(true);
      }).catch((error) => {
        clearTimeout(timeoutId);
        if (error.name === 'AbortError') {
          resolve(false);
        } else {
          resolve(true);
        }
      });
    });
  }


  function tcpPortScanWS(port, timeout) {
    return new Promise(resolve => {
      if (isAborted()) return resolve(false);

      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      let resolved = false;
      let hasActivity = false;

      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          try { ws.close(); } catch {}
          resolve(hasActivity);
        }
      }, timeout);

      ws.onopen = () => {
        hasActivity = true;
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          try { ws.close(); } catch {}
          resolve(true);
        }
      };
      ws.onclose = () => {
        hasActivity = true;
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve(true);
        }
      };
      ws.onerror = () => {
        hasActivity = true;
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve(true);
        }
      };
    });
  }

  function validateWebSocket(port, timeout) {
    return new Promise(resolve => {
      if (isAborted()) return resolve({ success: false, details: 'aborted' });

      const ws = new WebSocket(`ws://127.0.0.1:${port}/CurseForge`);
      let resolved = false;
      let connectionOpened = false;

      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          try { ws.close(); } catch {}
          resolve({
            success: connectionOpened,
            details: connectionOpened ? 'opened-timeout' : 'connection-timeout',
          });
        }
      }, timeout);

      ws.onopen = () => {
        connectionOpened = true;
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          try { ws.close(); } catch {}
          resolve({ success: true, details: 'websocket-open' });
        }
      };
      ws.onclose = (event) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve({
            success: connectionOpened || event.code === 1000 || event.code === 1006,
            details: `close-${event.code}${connectionOpened ? '-after-open' : ''}`,
          });
        }
      };
      ws.onerror = () => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve({
            success: connectionOpened,
            details: connectionOpened ? 'error-after-open' : 'connection-error',
          });
        }
      };
    });
  }

  async function deepWebSocketTest(port, timeout) {
    const paths = ['/CurseForge', '/', '/ws', '/websocket', '/api/websocket'];
    const results = [];

    for (const path of paths) {
      if (isAborted()) break;

      const result = await new Promise(resolve => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
        let resolved = false;
        let opened = false;

        const timer = setTimeout(() => {
          if (!resolved) {
            resolved = true;
            try { ws.close(); } catch {}
            resolve({ path, success: opened, details: 'timeout' });
          }
        }, timeout / paths.length);

        ws.onopen = () => {
          opened = true;
          if (!resolved) {
            resolved = true;
            clearTimeout(timer);
            try { ws.close(); } catch {}
            resolve({ path, success: true, details: 'opened' });
          }
        };
        ws.onclose = (event) => {
          if (!resolved) {
            resolved = true;
            clearTimeout(timer);
            resolve({
              path,
              success: opened || event.code === 1000,
              details: `close-${event.code}`,
            });
          }
        };
        ws.onerror = () => {
          if (!resolved) {
            resolved = true;
            clearTimeout(timer);
            resolve({ path, success: opened, details: 'error' });
          }
        };
      });

      if (result.success) results.push(result);
    }
    return results;
  }

  const ports = [];
  for (let p = start; p <= end; p++) ports.push(p);

  for (let i = ports.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ports[i], ports[j]] = [ports[j], ports[i]];
  }

  const openPorts = [];
  const wsCapablePorts = [];

  await Promise.all(ports.map(port =>
    limit(async () => {
      if (isAborted()) return;
      const [httpResult, wsResult] = await Promise.all([
        tcpPortScan(port, tcpTimeout),
        tcpPortScanWS(port, tcpTimeout),
      ]);
      if (httpResult || wsResult) {
        openPorts.push(port);
      }
    })
  ));

  if (isAborted()) return [];

  if (openPorts.length === 0) return [];

  await Promise.all(openPorts.map(port =>
    limit(async () => {
      if (isAborted()) return;
      const result = await validateWebSocket(port, wsTimeout);
      if (result.success) {
        wsCapablePorts.push(port);
      }
    })
  ));

  if (isAborted()) return [];

  if (wsCapablePorts.length === 0) return [];

  const curseForgeCandidates = [];
  await Promise.all(wsCapablePorts.map(port =>
    limit(async () => {
      if (isAborted()) return;
      const results = await deepWebSocketTest(port, wsTimeout * 2);
      if (results.length > 0) curseForgeCandidates.push(port);
    })
  ));

  if (isAborted()) return [];

  return curseForgeCandidates;
}
