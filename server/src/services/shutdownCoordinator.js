/** Stop accepting work, drain resources, then disconnect the database. */
export function createShutdownCoordinator({
  stopSimulator, closeHttp, closeWebSockets, disconnectDatabase, drainHttpWork = () => {}, timeoutMs = 10000
}) {
  let shutdownPromise;
  let timedOut = false;

  async function run() {
    const failures = [];
    const settle = async (name, operation) => {
      try { await operation(); }
      catch (error) { failures.push({ name, error }); }
    };
    // Start closing listeners immediately while the simulator drains.
    const http = settle('http', closeHttp);
    const sockets = settle('websockets', closeWebSockets);
    const work = settle('http work', drainHttpWork);
    await settle('simulator', stopSimulator);
    await Promise.all([http, sockets, work]);
    if (timedOut) throw new Error('Shutdown timed out.');
    // A failed drain may leave work using the database.
    if (failures.length) {
      throw new AggregateError(failures.map(item => item.error),
        'Shutdown failed during ' + failures.map(item => item.name).join(', ') + '.');
    }
    await settle('database', disconnectDatabase);
    if (failures.length) throw new AggregateError(failures.map(item => item.error), 'Database shutdown failed.');
  }

  return function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error('Shutdown timed out.'));
      }, timeoutMs);
    });
    shutdownPromise = Promise.race([run(), deadline]).finally(() => clearTimeout(timer));
    return shutdownPromise;
  };
}

export function closeHttpServer(server) {
  return new Promise((resolve, reject) => {
    server.close(error => {
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
      else resolve();
    });
    server.closeIdleConnections?.();
  });
}
